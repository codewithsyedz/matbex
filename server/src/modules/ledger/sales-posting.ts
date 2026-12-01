/**
 * Posting closed sales days to the ledger (docs/plans/automatic-sales-posting.md).
 *
 * - The worker (post-closed-sales-days, every 5 minutes) posts every day closed after automatic
 *   posting was released, once it has been closed for GRACE_MINUTES (the Day-End "Undo" window),
 *   to the branch's revenue account or 4000. No AI. Days closed before have no closed_at and are
 *   left for a person.
 * - A day closed by someone without a finance role, or without a branch, waits for a person.
 * - Each day is posted in its own transaction; a failure is recorded in sales_day_postings and
 *   retried with growing delays, and finance users are told once per closing.
 * - A finance user can post any closed day at once (POST /ledger/sales-days/:id/post).
 * The rules on the day itself (closed, not posted, no live lines, account) are in post_closed_sales_day().
 */
import { badRequest, forbidden, HttpError, notFound } from "../../lib/errors.js";
import type { DbClaims } from "../../db.js";
import type { Tx } from "../../db.js";
import { inServiceTx } from "../shared/db.js";
import { requireRestaurantRole, type RestaurantRole } from "../shared/access.js";

type Claims = DbClaims & { sub: string };
const SERVICE: DbClaims = { role: "service_role" };
const FINANCE: RestaurantRole[] = ["owner", "manager", "accountant"];
export const GRACE_MINUTES = 5;
/** Minutes until the next try, by number of failed attempts; the last one repeats. */
const RETRY_MINUTES = [5, 15, 60, 360];
/** Failures that may pass by themselves: finance users hear about them only if they last. */
const TRANSIENT = /^(08|40|53|55P03|57)/;
const TRANSIENT_ATTEMPTS_BEFORE_ALERT = 3;

/** What a finance user should see: our own messages as they are, anything else without internals. */
export function describeFailure(e: unknown): { code: string; message: string; transient: boolean } {
  const err = e as { code?: string; message?: string };
  const raw = err.message ?? "Posting failed";
  const tagged = /^([A-Z][A-Z_]+):\s*(.+)$/s.exec(raw);
  if (tagged) return { code: tagged[1], message: tagged[2], transient: false };
  if (err.code === "55006" || /locked period|period .*locked|locked fiscal/i.test(raw)) {
    return { code: "PERIOD_LOCKED", message: "This day is in a locked period.", transient: false };
  }
  if (err.code === "P0001") return { code: "REJECTED", message: raw, transient: false };
  const code = err.code ?? "UNEXPECTED";
  return { code, message: `Posting failed (${code}). It will be tried again.`, transient: TRANSIENT.test(code) || !err.code };
}

interface Day {
  id: string;
  tenant_id: string;
  restaurant_id: string;
  branch_id: string | null;
  sales_date: string;
  status: string;
  ledger_posted: boolean | null;
}

const dayById = async (tx: Tx, id: string) =>
  (await tx<Day[]>`select id, tenant_id, restaurant_id, branch_id, sales_date::text, status, ledger_posted
                     from public.daily_sales_summary where id = ${id}`)[0];

async function recordFailure(day: Day, status: "failed" | "needs_person", f: { code: string; message: string; transient: boolean }) {
  return inServiceTx(SERVICE, async ({ tx }) => {
    // Posted meanwhile (by a person, say): nothing failed any more.
    const [open] = await tx`select 1 from public.daily_sales_summary where id = ${day.id} and not coalesce(ledger_posted, false) and status in ('closed', 'approved') for update`;
    if (!open) return;
    const [row] = await tx<{ attempts: number; notify: boolean }[]>`
      insert into public.sales_day_postings as p (sales_day_id, tenant_id, restaurant_id, status, attempts, error_code, error_message, last_attempt_at)
      values (${day.id}, ${day.tenant_id}, ${day.restaurant_id}, ${status}, 1, ${f.code}, ${f.message}, clock_timestamp())
      on conflict (sales_day_id) do update set
        status = excluded.status, error_code = excluded.error_code, error_message = excluded.error_message, last_attempt_at = excluded.last_attempt_at,
        -- A new closing starts the count again.
        attempts = case when p.last_attempt_at < (select closed_at from public.daily_sales_summary d where d.id = p.sales_day_id) then 1 else p.attempts + 1 end
      returning attempts,
        (notified_at is null or notified_at < (select closed_at from public.daily_sales_summary d where d.id = p.sales_day_id)) as notify`;
    const minutes = RETRY_MINUTES[Math.min(row.attempts, RETRY_MINUTES.length) - 1];
    await tx`update public.sales_day_postings set next_attempt_at = last_attempt_at + make_interval(mins => ${minutes}::int) where sales_day_id = ${day.id}`;
    // The Sale Posting Monitor: one failure per closing. If a person marked this closing's failure
    // resolved, it stays resolved. A trigger closes it when the day posts or is reopened.
    const updated = await tx`update public.sale_posting_failures set error_code = ${f.code}, error_message = ${f.message}
      where sales_day_id = ${day.id} and resolved_at is null returning id`;
    if (!updated.length) {
      await tx`
        insert into public.sale_posting_failures (tenant_id, restaurant_id, branch_id, business_date, source, error_code, error_message, sales_day_id, context)
        select d.tenant_id, d.restaurant_id, d.branch_id, d.sales_date, 'daily_sales', ${f.code}, ${f.message}, d.id, jsonb_build_object('daily_sales_id', d.id)
          from public.daily_sales_summary d
         where d.id = ${day.id} and not exists (select 1 from public.sale_posting_failures x where x.sales_day_id = d.id and (d.closed_at is null or x.created_at >= d.closed_at))`;
    }
    if (!row.notify || (f.transient && row.attempts < TRANSIENT_ATTEMPTS_BEFORE_ALERT)) return;
    await notifyFinance(tx, day, {
      title: status === "needs_person" ? "Sales day waiting to be posted" : "Sales day not posted",
      message: `${day.sales_date}: ${f.message}`,
      action: "sales_day_not_posted", entity: "daily_sales_summary", entityId: day.id,
    });
    await tx`update public.sales_day_postings set notified_at = clock_timestamp() where sales_day_id = ${day.id}`;
  });
}

async function notifyFinance(
  tx: Tx,
  at: { tenant_id: string; restaurant_id: string; branch_id: string | null; sales_date: string },
  n: { title: string; message: string; action: string; entity: string; entityId: string },
) {
  await tx`
    insert into public.in_app_notifications (user_id, tenant_id, title, message, action_type, entity_type, entity_id, metadata)
    select u.user_id, ${at.tenant_id}::uuid, ${n.title}, ${n.message}, ${n.action}, ${n.entity}, ${n.entityId}::uuid,
           jsonb_build_object('restaurant_id', ${at.restaurant_id}::uuid, 'branch_id', ${at.branch_id}::uuid, 'sales_date', ${at.sales_date}::text)
      from (select user_id from public.user_roles where restaurant_id = ${at.restaurant_id} and role::text in ('owner', 'manager', 'accountant')
            union
            select user_id from public.user_tenant_roles where tenant_id = ${at.tenant_id} and role::text in ('owner', 'manager')) u
     where ${at.branch_id}::uuid is null or public.user_can_access_branch(u.user_id, ${at.restaurant_id}::uuid, ${at.branch_id}::uuid)`;
}

/** Posts one day and records it, in the caller's transaction. */
async function postDay(tx: Tx, day: Day, actor: string | null, accountId: string | null) {
  const [{ batch }] = await tx<{ batch: string | null }[]>`
    select public.post_closed_sales_day(${day.id}::uuid, ${accountId}::uuid, ${actor}::uuid) as batch`;
  await tx`
    insert into public.sales_day_postings as p (sales_day_id, tenant_id, restaurant_id, status, last_attempt_at, posted_by)
    values (${day.id}, ${day.tenant_id}, ${day.restaurant_id}, 'posted', clock_timestamp(), ${actor})
    on conflict (sales_day_id) do update set status = 'posted', attempts = p.attempts + 1, error_code = null, error_message = null,
      last_attempt_at = excluded.last_attempt_at, next_attempt_at = null, posted_by = excluded.posted_by`;
  return batch;
}

/** The worker's run: every due day, oldest first. */
export async function postClosedSalesDays(opts: { restaurantId?: string; graceMinutes?: number; limit?: number } = {}) {
  const grace = opts.graceMinutes ?? GRACE_MINUTES;
  const due = await inServiceTx(SERVICE, ({ tx }) => tx<(Day & { finance_closer: boolean })[]>`
    select d.id, d.tenant_id, d.restaurant_id, d.branch_id, d.sales_date::text, d.status, d.ledger_posted,
           coalesce(public.is_superadmin(d.closed_by), false)
           or exists (select 1 from public.user_roles ur where ur.user_id = d.closed_by and ur.restaurant_id = d.restaurant_id and ur.role::text in ('owner', 'manager', 'accountant'))
           or exists (select 1 from public.user_tenant_roles utr where utr.user_id = d.closed_by and utr.tenant_id = d.tenant_id and utr.role::text in ('owner', 'manager'))
             as finance_closer
      from public.daily_sales_summary d
      left join public.branch_sales_posting s on s.branch_id = d.branch_id
      left join public.sales_day_postings p on p.sales_day_id = d.id
     where d.status in ('closed', 'approved') and not coalesce(d.ledger_posted, false)
       and d.closed_at is not null and d.closed_at <= now() - make_interval(mins => ${grace}::int)
       and coalesce(s.auto_post, true)
       and (p.sales_day_id is null or p.status = 'posted' or p.last_attempt_at < d.closed_at or p.next_attempt_at <= now())
       and (${opts.restaurantId ?? null}::uuid is null or d.restaurant_id = ${opts.restaurantId ?? null}::uuid)
     order by d.sales_date, d.id
     limit ${opts.limit ?? 500}`);

  const summary = { due: due.length, posted: 0, failed: 0, needsPerson: 0 };
  for (const day of due) {
    const wait = !day.branch_id
      ? { code: "BRANCH_MISSING", message: "The day has no branch. Check it and post it yourself." }
      : !day.finance_closer
        ? { code: "CLOSED_WITHOUT_FINANCE_ROLE", message: "It was closed by someone without a finance role. Check it and post it." }
        : null;
    try {
      if (wait) {
        await recordFailure(day, "needs_person", { ...wait, transient: false });
        summary.needsPerson++;
        continue;
      }
      await inServiceTx(SERVICE, ({ tx }) => postDay(tx, day, null, null));
      summary.posted++;
    } catch (e) {
      const f = describeFailure(e);
      if (f.code === "ALREADY_POSTED" || f.code === "DAY_NOT_CLOSED") continue; // a person was faster
      summary.failed++;
      if (f.code === "UNEXPECTED" || f.transient) console.error("sales day posting failed", day.id, (e as Error).message);
      await recordFailure(day, "failed", f);
    }
  }
  return summary;
}

/** A finance user posts a closed day now; onClose = the automatic try when the Day-End screen closes it. */
export async function postSalesDay(salesDayId: string, input: { revenueAccountId?: string | null; onClose?: boolean }, claims: Claims) {
  let day: Day | undefined;
  try {
    return await inServiceTx(claims, async ({ tx }) => {
      day = await dayById(tx, salesDayId);
      if (!day) throw notFound("Sales day not found");
      const access = await requireRestaurantRole(tx, claims.sub, day.restaurant_id, FINANCE);
      if (day.branch_id && !access.superadmin) {
        const [{ ok }] = await tx<{ ok: boolean }[]>`select public.user_can_access_branch(${claims.sub}::uuid, ${day.restaurant_id}::uuid, ${day.branch_id}::uuid) as ok`;
        if (!ok) throw forbidden("No access to this branch", "branch_forbidden");
      }
      if (input.onClose) {
        const [s] = await tx<{ auto_post: boolean }[]>`select auto_post from public.branch_sales_posting where branch_id = ${day.branch_id}`;
        if (s && !s.auto_post) return { posted: false as const, reason: "auto_post_off" };
      }
      // The entry is the day's own posting, not a manual journal: post it as the system
      // (an accountant's auth.uid() would leave its journal "pending approval").
      await tx`select set_config('request.jwt.claims', ${JSON.stringify(SERVICE)}, true)`;
      const batchId = await postDay(tx, day, claims.sub, input.revenueAccountId ?? null);
      const [account] = await tx<{ code: string; name: string }[]>`
        select c.account_code as code, c.account_name as name from public.daily_sales_summary d
          join public.chart_of_accounts c on c.id = d.ai_revenue_account_id where d.id = ${salesDayId}`;
      return { posted: true as const, batchId, account: batchId ? account : null };
    });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    const f = describeFailure(e);
    if (day && f.code !== "ALREADY_POSTED" && f.code !== "DAY_NOT_CLOSED") await recordFailure(day, "failed", f);
    if (f.code === "UNEXPECTED" || f.transient) throw e;
    throw new HttpError(409, f.message, f.code.toLowerCase());
  }
}

export async function getSalesPosting(restaurantId: string, claims: Claims) {
  return inServiceTx(claims, async ({ tx }) => {
    await requireRestaurantRole(tx, claims.sub, restaurantId, FINANCE);
    const branches = await tx<{ branchId: string; name: string; autoPost: boolean; revenueAccountId: string | null }[]>`
      select b.id as "branchId", b.name, coalesce(s.auto_post, true) as "autoPost", s.revenue_account_id as "revenueAccountId"
        from public.branches b left join public.branch_sales_posting s on s.branch_id = b.id
       where b.restaurant_id = ${restaurantId} and b.deleted_at is null and coalesce(b.is_active, true)
         and public.user_can_access_branch(${claims.sub}::uuid, b.restaurant_id, b.id)
       order by b.name`;
    const accounts = await tx<{ id: string; code: string; name: string; branchIds: string[] | null }[]>`
      select c.id, c.account_code as code, c.account_name as name,
             (select array_agg(v.branch_id::text) from public.account_branch_visibility v where v.account_id = c.id) as "branchIds"
        from public.chart_of_accounts c join public.restaurants r on r.tenant_id = c.tenant_id
       where r.id = ${restaurantId} and c.account_type = 'revenue' and c.is_active
       order by c.account_code`;
    const days = await tx<{ salesDayId: string; date: string; branchId: string | null; total: number; status: string; code: string | null; message: string | null; nextAttemptAt: string | null }[]>`
      select d.id as "salesDayId", d.sales_date::text as date, d.branch_id as "branchId", (d.total_sales + d.account_sales)::float8 as total,
             case when p.sales_day_id is not null and p.last_attempt_at >= d.closed_at then p.status
                  when not coalesce(s.auto_post, true) then 'auto_off' else 'waiting' end as status,
             case when p.last_attempt_at >= d.closed_at then p.error_code end as code,
             case when p.last_attempt_at >= d.closed_at then p.error_message end as message,
             case when p.last_attempt_at >= d.closed_at and p.status = 'failed' and coalesce(s.auto_post, true) then p.next_attempt_at::text end as "nextAttemptAt"
        from public.daily_sales_summary d
        left join public.sales_day_postings p on p.sales_day_id = d.id
        left join public.branch_sales_posting s on s.branch_id = d.branch_id
       where d.restaurant_id = ${restaurantId} and d.status in ('closed', 'approved') and not coalesce(d.ledger_posted, false) and d.closed_at is not null
         and (d.branch_id is null or public.user_can_access_branch(${claims.sub}::uuid, d.restaurant_id, d.branch_id))
       order by d.sales_date limit 200`;
    const [older] = await tx<{ n: number; total: number }[]>`
      select count(*)::int as n, coalesce(sum(d.total_sales + d.account_sales), 0)::float8 as total from public.daily_sales_summary d
       where d.restaurant_id = ${restaurantId} and d.status in ('closed', 'approved') and not coalesce(d.ledger_posted, false) and d.closed_at is null
         and (d.branch_id is null or public.user_can_access_branch(${claims.sub}::uuid, d.restaurant_id, d.branch_id))`;
    return { branches, accounts, days, older: { count: older.n, total: older.total } };
  });
}

export async function saveSalesPosting(
  input: { restaurantId: string; branchId: string; autoPost: boolean; revenueAccountId: string | null }, claims: Claims,
) {
  return inServiceTx(claims, async ({ tx }) => {
    const access = await requireRestaurantRole(tx, claims.sub, input.restaurantId, FINANCE);
    const [branch] = await tx<{ ok: boolean }[]>`
      select public.user_can_access_branch(${claims.sub}::uuid, restaurant_id, id) as ok from public.branches
       where id = ${input.branchId} and restaurant_id = ${input.restaurantId} and deleted_at is null`;
    if (!branch) throw notFound("Branch not found");
    if (!branch.ok && !access.superadmin) throw forbidden("No access to this branch", "branch_forbidden");
    if (input.revenueAccountId) {
      const [a] = await tx<{ ok: boolean }[]>`
        select not exists (select 1 from public.account_branch_visibility v where v.account_id = c.id)
            or exists (select 1 from public.account_branch_visibility v where v.account_id = c.id and v.branch_id = ${input.branchId}) as ok
          from public.chart_of_accounts c
         where c.id = ${input.revenueAccountId} and c.tenant_id = ${access.tenantId} and c.account_type = 'revenue' and c.is_active`;
      if (!a?.ok) throw badRequest("Choose an active revenue account available to this branch", "revenue_account_invalid");
    }
    await tx`
      insert into public.branch_sales_posting (branch_id, restaurant_id, tenant_id, auto_post, revenue_account_id, updated_by, updated_at)
      values (${input.branchId}, ${input.restaurantId}, ${access.tenantId}, ${input.autoPost}, ${input.revenueAccountId}, ${claims.sub}, now())
      on conflict (branch_id) do update set auto_post = excluded.auto_post, revenue_account_id = excluded.revenue_account_id,
        updated_by = excluded.updated_by, updated_at = now()`;
    // Days that failed on their settings are tried again on the next run.
    await tx`update public.sales_day_postings p set next_attempt_at = now() from public.daily_sales_summary d
              where d.id = p.sales_day_id and d.branch_id = ${input.branchId} and p.status = 'failed'`;
    return { branchId: input.branchId, autoPost: input.autoPost, revenueAccountId: input.revenueAccountId };
  });
}

/**
 * Daily: branch-days of the last three days with POS sales and no day record, told once each.
 * Only restaurants that recorded a day in the last 30 days, so places that do not use Day-End are not nagged.
 */
export async function alertMissingSalesDays(opts: { restaurantId?: string } = {}) {
  return inServiceTx(SERVICE, async ({ tx }) => {
    const missing = await tx<{ tenant_id: string; restaurant_id: string; branch_id: string | null; sales_date: string; n: number; total: string; branch: string | null }[]>`
      with days as (
        select r.tenant_id, r.id as restaurant_id, s.branch_id, (s.created_at at time zone coalesce(nullif(r.timezone, ''), 'Asia/Riyadh'))::date as d,
               (now() at time zone coalesce(nullif(r.timezone, ''), 'Asia/Riyadh'))::date as today, count(*)::int as n, sum(s.total) as total
          from public.sales_transactions s join public.restaurants r on r.id = s.restaurant_id
         where s.created_at > now() - interval '5 days' and s.voided_at is null and s.voids_transaction_id is null
           and (${opts.restaurantId ?? null}::uuid is null or r.id = ${opts.restaurantId ?? null}::uuid)
         group by 1, 2, 3, 4, 5)
      insert into public.sales_day_missing_alerts as a (tenant_id, restaurant_id, branch_id, sales_date)
      select d.tenant_id, d.restaurant_id, d.branch_id, d.d from days d
       where d.d < d.today and d.d >= d.today - 3
         and not exists (select 1 from public.daily_sales_summary x where x.restaurant_id = d.restaurant_id and x.sales_date = d.d and x.branch_id is not distinct from d.branch_id)
         and exists (select 1 from public.daily_sales_summary x where x.restaurant_id = d.restaurant_id and x.sales_date >= d.today - 30)
      on conflict do nothing
      returning a.tenant_id, a.restaurant_id, a.branch_id, a.sales_date::text,
        (select d.n from days d where d.restaurant_id = a.restaurant_id and d.branch_id is not distinct from a.branch_id and d.d = a.sales_date) as n,
        (select round(d.total, 2)::text from days d where d.restaurant_id = a.restaurant_id and d.branch_id is not distinct from a.branch_id and d.d = a.sales_date) as total,
        (select b.name from public.branches b where b.id = a.branch_id) as branch`;
    for (const m of missing) {
      await notifyFinance(tx, m, {
        title: "No Day-End for a day with sales",
        message: `${m.sales_date}${m.branch ? ` (${m.branch})` : ""}: ${m.n} POS sales, SAR ${m.total}, and no day was recorded, so they are not in the ledger.`,
        action: "sales_day_missing", entity: "restaurant", entityId: m.restaurant_id,
      });
    }
    return { alerted: missing.length };
  });
}
