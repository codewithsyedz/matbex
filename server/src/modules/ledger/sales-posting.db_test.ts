/**
 * Automatic posting of closed sales days against a real database (npm run test:db). Each test
 * runs in one rolled-back transaction; now() does not move inside it, so "closed a while ago" is
 * set by hand and runs use no grace period unless the test is about it.
 */
import { after, before, test } from "node:test";
import { ok, rejects, strictEqual } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { HttpError } from "../../lib/errors.js";
import { closeModuleDb, moduleSql, withTestTransaction } from "../shared/db.js";
import { alertMissingSalesDays, describeFailure, getSalesPosting, postClosedSalesDays, postSalesDay, saveSalesPosting } from "./sales-posting.js";
import { getApprovalCount } from "../approvals/approvals.service.js";

type Fixture = { restaurantId: string; tenantId: string; ownerId: string; branchId: string };
let fx: Fixture | null = null;
const as = (sub: string) => ({ sub, role: "authenticated" as const });
const code = (c: string) => (e: unknown) => e instanceof HttpError && e.code === c;

before(async () => {
  const [row] = await moduleSql<{ restaurant_id: string; tenant_id: string; user_id: string; branch_id: string }[]>`
    select r.id as restaurant_id, r.tenant_id, utr.user_id, b.id as branch_id
      from public.user_tenant_roles utr join public.restaurants r on r.tenant_id = utr.tenant_id
      join public.branches b on b.restaurant_id = r.id and b.deleted_at is null and coalesce(b.is_active, true) and b.vat_rate is not null
     where utr.role = 'owner' and (select count(distinct c.account_code) from public.chart_of_accounts c
                                    where c.tenant_id = r.tenant_id and c.is_active and c.account_code in ('1000', '1010', '2200', '4000')) = 4
     limit 1`;
  if (row) fx = { restaurantId: row.restaurant_id, tenantId: row.tenant_id, ownerId: row.user_id, branchId: row.branch_id };
});
after(() => closeModuleDb());

const ROLLBACK = new Error("rollback");
type T = postgres.TransactionSql;
async function rolledBack(fn: (tx: T) => Promise<void>) {
  await moduleSql
    .begin((tx) => withTestTransaction(tx, async () => { await fn(tx); throw ROLLBACK; }))
    .catch((e) => { if (e !== ROLLBACK) throw e; });
}
const run = (graceMinutes = 0) => postClosedSalesDays({ restaurantId: fx!.restaurantId, graceMinutes });

async function user(tx: T, role: "accountant" | "cashier") {
  await tx`select set_config('request.jwt.claims', '{}', true)`;
  const [u] = await tx<{ id: string }[]>`insert into auth.users (email) values (${`posting-test-${randomUUID()}@matbex.test`}) returning id`;
  await tx`insert into public.profiles (id, tenant_id) values (${u.id}, ${fx!.tenantId}) on conflict (id) do update set tenant_id = excluded.tenant_id`;
  await tx`insert into public.user_roles (user_id, restaurant_id, role) values (${u.id}, ${fx!.restaurantId}, ${role})`;
  if (role === "accountant") await tx`insert into public.user_tenant_roles (user_id, tenant_id, role) values (${u.id}, ${fx!.tenantId}, 'accountant')`;
  return u.id;
}
/** Runs SQL the way a browser does: as authenticated, with the user's claims and RLS. */
async function asBrowser(tx: T, sub: string, fn: (sp: T) => Promise<unknown>) {
  await tx.savepoint(async (sp) => {
    await sp`select set_config('request.jwt.claims', ${JSON.stringify(as(sub))}, true)`;
    await sp`set local role authenticated`;
    await fn(sp as unknown as T);
    await sp`reset role`;
  });
}
async function closedDay(tx: T, closedBy: string | null, over: { date?: string; cash?: number; card?: number } = {}) {
  const [d] = await tx<{ id: string }[]>`
    insert into public.daily_sales_summary (tenant_id, restaurant_id, branch_id, sales_date, cash_sales, card_sales, created_by)
    values (${fx!.tenantId}, ${fx!.restaurantId}, ${fx!.branchId}, ${over.date ?? "2019-03-01"}, ${over.cash ?? 115}, ${over.card ?? 230}, ${fx!.ownerId}) returning id`;
  await tx`select set_config('request.jwt.claims', ${closedBy ? JSON.stringify(as(closedBy)) : "{}"}, true)`;
  await tx`update public.daily_sales_summary set status = 'closed' where id = ${d.id}`;
  return d.id;
}
const day = async (tx: T, id: string) =>
  (await tx<{ ledger_posted: boolean; ledger_batch_id: string | null; closed_at: string | null; closed_by: string | null; status: string }[]>`
    select coalesce(ledger_posted, false) as ledger_posted, ledger_batch_id, closed_at, closed_by, status from public.daily_sales_summary where id = ${id}`)[0];
const lines = (tx: T, id: string) => tx<{ code: string; debit: number; credit: number }[]>`
  select c.account_code as code, coalesce(t.debit, 0)::float8 as debit, coalesce(t.credit, 0)::float8 as credit
    from public.account_transactions t join public.chart_of_accounts c on c.id = t.account_id
   where t.reference_type = 'sale' and t.reference_id = ${id} order by c.account_code`;
const alerts = async (tx: T, id: string) =>
  (await tx<{ n: number }[]>`select count(*)::int as n from public.in_app_notifications where entity_id = ${id} and user_id = ${fx!.ownerId}`)[0].n;

test("failures are described without internals", () => {
  strictEqual(describeFailure({ code: "P0001", message: "VAT_CONFIG_ERROR: No rate" }).code, "VAT_CONFIG_ERROR");
  const f = describeFailure({ code: "40001", message: "could not serialize access due to x" });
  ok(f.transient && !f.message.includes("serialize"));
});

test("a day closed by an accountant posts once, balanced, approved, to 4000", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const id = await closedDay(tx, await user(tx, "accountant"));
    strictEqual((await run(5)).due, 0); // still in the undo window
    const s = await run();
    strictEqual(s.posted, 1);
    const d = await day(tx, id);
    ok(d.ledger_posted && d.ledger_batch_id);
    const ls = await lines(tx, id);
    const sum = (k: "debit" | "credit") => Math.round(ls.reduce((a, l) => a + l[k], 0) * 100) / 100;
    strictEqual(sum("debit"), 345);
    strictEqual(sum("credit"), 345);
    ok(ls.some((l) => l.code === "4000" && l.credit > 0));
    const [b] = await tx<{ approval_status: string; is_posted: boolean }[]>`select approval_status, is_posted from public.journal_entry_batches where id = ${d.ledger_batch_id}`;
    ok(b.approval_status === "approved" && b.is_posted);
    strictEqual((await run()).due, 0);
    strictEqual((await lines(tx, id)).length, ls.length);
  });
});

test("days closed before automatic posting, reopened days and switched-off branches are left alone", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const old = await closedDay(tx, fx!.ownerId);
    await tx`alter table public.daily_sales_summary disable trigger aa_guard_daily_sales_posting`;
    await tx`update public.daily_sales_summary set closed_at = null, closed_by = null where id = ${old}`;
    await tx`alter table public.daily_sales_summary enable trigger aa_guard_daily_sales_posting`;
    // An old day being edited does not make it due.
    await asBrowser(tx, fx!.ownerId, (sp) => sp`update public.daily_sales_summary set variance_notes = 'x', cash_sales = 116 where id = ${old}`);
    strictEqual((await day(tx, old)).closed_at, null);
    strictEqual((await run()).due, 0);
    // A person can still post it.
    strictEqual((await postSalesDay(old, {}, as(fx!.ownerId))).posted, true);

    const reopened = await closedDay(tx, fx!.ownerId, { date: "2019-04-01" });
    await tx`update public.daily_sales_summary set status = 'draft' where id = ${reopened}`;
    strictEqual((await day(tx, reopened)).closed_at, null);
    strictEqual((await run()).due, 0);
    await tx`update public.daily_sales_summary set status = 'closed' where id = ${reopened}`;
    await saveSalesPosting({ restaurantId: fx!.restaurantId, branchId: fx!.branchId, autoPost: false, revenueAccountId: null }, as(fx!.ownerId));
    strictEqual((await run()).due, 0);
    strictEqual(JSON.stringify(await postSalesDay(reopened, { onClose: true }, as(fx!.ownerId))), JSON.stringify({ posted: false, reason: "auto_post_off" }));
    ok((await getSalesPosting(fx!.restaurantId, as(fx!.ownerId))).days.some((d) => d.salesDayId === reopened && d.status === "auto_off"));
  });
});

// COD-19 (decision COD-8): journals the system makes from a sales day post without approval, so the
// day's revenue is in the ledger P&L at once, whoever posts it. Manual journal entries keep approval.
const revenue = async (tx: T, date: string) => {
  await tx`select set_config('request.jwt.claims', ${JSON.stringify(as(fx!.ownerId))}, true)`;
  const rows = await tx<{ amount: number }[]>`
    select coalesce(sum(period_amount), 0)::float8 as amount
      from public.get_profit_loss_by_branch(${fx!.tenantId}::uuid, ${date}::date, ${date}::date, ${fx!.branchId}::uuid)
     where account_type = 'revenue'`;
  return Math.round(rows[0].amount * 100) / 100;
};

test("a sales day posted by an accountant needs no approval: its revenue is in the ledger P&L at once", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const id = await closedDay(tx, await user(tx, "cashier"), { date: "2019-05-02" });
    strictEqual(await revenue(tx, "2019-05-02"), 0);
    const pendingBefore = (await getApprovalCount({ restaurantId: fx!.restaurantId }, as(fx!.ownerId))).journals;

    const accountant = await user(tx, "accountant");
    ok((await postSalesDay(id, {}, as(accountant))).posted);
    const d = await day(tx, id);
    const [b] = await tx<{ approval_status: string; is_posted: boolean; staged: boolean }[]>`
      select approval_status, is_posted, pending_lines is not null as staged from public.journal_entry_batches where id = ${d.ledger_batch_id}`;
    ok(b.approval_status === "approved" && b.is_posted && !b.staged, JSON.stringify(b));
    // 115 cash + 230 card, VAT included at 15%: 300 of revenue, booked now.
    strictEqual(await revenue(tx, "2019-05-02"), 300);
    strictEqual((await getApprovalCount({ restaurantId: fx!.restaurantId }, as(fx!.ownerId))).journals, pendingBefore);
  });
});

test("a manual journal entry by an accountant still waits for approval and stays out of the P&L", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const accountant = await user(tx, "accountant");
    const [rev] = await tx<{ id: string }[]>`select id from public.chart_of_accounts where tenant_id = ${fx!.tenantId} and account_code = '4000' and is_active limit 1`;
    const [cash] = await tx<{ id: string }[]>`select id from public.chart_of_accounts where tenant_id = ${fx!.tenantId} and account_code = '1000' and is_active limit 1`;
    await tx`select set_config('request.jwt.claims', ${JSON.stringify(as(accountant))}, true)`;
    const [b] = await tx<{ approval_status: string; is_posted: boolean }[]>`
      insert into public.journal_entry_batches (tenant_id, branch_id, batch_date, description, entry_type, journal_type, created_by, is_posted, approval_status, pending_lines)
      values (${fx!.tenantId}, ${fx!.branchId}, '2019-05-03', 'manual test', 'adjustment', 'manual', ${accountant}, true, 'approved',
              ${JSON.stringify([{ account_id: cash.id, debit: 50, credit: 0 }, { account_id: rev.id, debit: 0, credit: 50 }])}::text::jsonb)
      returning approval_status, is_posted`;
    ok(b.approval_status === "pending" && !b.is_posted, JSON.stringify(b));
    strictEqual(await revenue(tx, "2019-05-03"), 0);
  });
});

test("a day closed by a cashier waits for a finance user, who is told once", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const cashier = await user(tx, "cashier");
    const id = await closedDay(tx, cashier);
    strictEqual((await run()).needsPerson, 1);
    strictEqual(await alerts(tx, id), 1);
    await tx`update public.sales_day_postings set next_attempt_at = now() where sales_day_id = ${id}`;
    await run();
    strictEqual(await alerts(tx, id), 1);
    ok(!(await day(tx, id)).ledger_posted);
    await rejects(postSalesDay(id, {}, as(cashier)), code("role_forbidden"));
    const r = await postSalesDay(id, {}, as(await user(tx, "accountant")));
    ok(r.posted && r.account?.code === "4000");
    const [p] = await tx<{ status: string; error_message: string | null }[]>`select status, error_message from public.sales_day_postings where sales_day_id = ${id}`;
    ok(p.status === "posted" && p.error_message === null);
  });
});

test("a failure leaves nothing behind, is recorded, told once, and retried until it works", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const id = await closedDay(tx, fx!.ownerId);
    const other = await closedDay(tx, fx!.ownerId, { date: "2019-05-01" });
    await tx`update public.branches set vat_rate = 15 where id = ${fx!.branchId}`;
    await tx`update public.chart_of_accounts set is_active = false where tenant_id = ${fx!.tenantId} and account_code = '2200'`;
    const s = await run();
    strictEqual(`${s.posted}/${s.failed}`, "0/2"); // one bad day does not stop the next
    strictEqual((await lines(tx, id)).length, 0);
    const [p] = await tx<{ error_code: string; error_message: string; next: boolean }[]>`
      select error_code, error_message, next_attempt_at > now() as next from public.sales_day_postings where sales_day_id = ${id}`;
    ok(p.error_code === "VAT_CONFIG_ERROR" && p.error_message.includes("2200") && p.next);
    strictEqual(await alerts(tx, id), 1);
    strictEqual((await run()).due, 0); // not due again yet
    await tx`update public.chart_of_accounts set is_active = true where tenant_id = ${fx!.tenantId} and account_code = '2200'`;
    await tx`update public.sales_day_postings set next_attempt_at = now() where sales_day_id in ${tx([id, other])}`;
    strictEqual((await run()).posted, 2);
    strictEqual(await alerts(tx, id), 1);
  });
});

test("the monitor shows one failure per closing, closed when the day posts or is reopened; only finance users resolve it", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const off = (on: boolean) => tx`update public.chart_of_accounts set is_active = ${on} where tenant_id = ${fx!.tenantId} and account_code = '2200'`;
    const failures = (id: string) => tx<{ id: string; resolved_at: string | null; resolved_by: string | null; error_code: string }[]>`
      select id, resolved_at, resolved_by, error_code from public.sale_posting_failures where sales_day_id = ${id} order by created_at, id`;
    await tx`update public.branches set vat_rate = 15 where id = ${fx!.branchId}`;
    await off(false);
    const id = await closedDay(tx, fx!.ownerId);
    const accountant = await user(tx, "accountant"), cashier = await user(tx, "cashier");
    await run();
    // A person retrying adds no second failure and no second alert.
    await rejects(postSalesDay(id, {}, as(fx!.ownerId)), code("vat_config_error"));
    await rejects(postSalesDay(id, {}, as(fx!.ownerId)), code("vat_config_error"));
    let f = await failures(id);
    ok(f.length === 1 && f[0].error_code === "VAT_CONFIG_ERROR" && f[0].resolved_at === null);
    strictEqual(await alerts(tx, id), 1);

    const resolve = (sub: string, fid: string) => asBrowser(tx, sub, (sp) => sp`select public.resolve_sale_posting_failure(${fid}::uuid)`);
    await rejects(resolve(cashier, f[0].id), /not authorised/);
    await rejects(asBrowser(tx, cashier, (sp) => sp`update public.sale_posting_failures set resolved_at = now() where id = ${f[0].id}`), /permission denied/);
    await rejects(asBrowser(tx, cashier, (sp) => sp`insert into public.sale_posting_failures (tenant_id, restaurant_id, business_date, error_message)
      values (${fx!.tenantId}, ${fx!.restaurantId}, current_date, 'x')`), /permission denied/);
    await resolve(accountant, f[0].id);
    strictEqual((await failures(id))[0].resolved_by, accountant);
    await rejects(postSalesDay(id, {}, as(fx!.ownerId)), code("vat_config_error"));
    strictEqual((await failures(id)).length, 1); // resolved by a person stays resolved

    const other = await closedDay(tx, fx!.ownerId, { date: "2019-08-01" });
    const reopened = await closedDay(tx, fx!.ownerId, { date: "2019-09-01" });
    // The way the old Day-End screen logged them.
    const [old] = await tx<{ id: string }[]>`insert into public.sale_posting_failures (tenant_id, restaurant_id, business_date, error_message, context)
      values (${fx!.tenantId}, ${fx!.restaurantId}, '2019-08-01', 'old', jsonb_build_object('daily_sales_id', ${other}::text)) returning id`;
    await run();
    strictEqual((await failures(reopened))[0].resolved_at, null);
    await tx`update public.daily_sales_summary set status = 'draft' where id = ${reopened}`;
    ok((await failures(reopened))[0].resolved_at);
    await off(true);
    await tx`update public.sales_day_postings set next_attempt_at = now() where sales_day_id = ${other}`;
    ok((await run()).posted >= 1);
    f = await failures(other);
    ok(f.length === 1 && f[0].resolved_at && f[0].resolved_by === null);
    const [o] = await tx<{ resolved_at: string | null }[]>`select resolved_at from public.sale_posting_failures where id = ${old.id}`;
    ok(o.resolved_at);
  });
});

test("an old day that fails when a person posts it is told once, not on every click", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    await tx`update public.branches set vat_rate = 15 where id = ${fx!.branchId}`;
    const id = await closedDay(tx, fx!.ownerId);
    await tx`alter table public.daily_sales_summary disable trigger aa_guard_daily_sales_posting`;
    await tx`update public.daily_sales_summary set closed_at = null, closed_by = null where id = ${id}`;
    await tx`alter table public.daily_sales_summary enable trigger aa_guard_daily_sales_posting`;
    await tx`update public.chart_of_accounts set is_active = false where tenant_id = ${fx!.tenantId} and account_code = '2200'`;
    for (let i = 0; i < 3; i++) await rejects(postSalesDay(id, {}, as(fx!.ownerId)), code("vat_config_error"));
    strictEqual(await alerts(tx, id), 1);
    const [n] = await tx<{ n: number }[]>`select count(*)::int as n from public.sale_posting_failures where sales_day_id = ${id}`;
    strictEqual(n.n, 1);
    strictEqual((await run()).due, 0);
  });
});

test("the branch's revenue account is used; a bad one is refused", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const [acc] = await tx<{ id: string }[]>`
      insert into public.chart_of_accounts (tenant_id, account_code, account_name, account_type, is_active)
      values (${fx!.tenantId}, '4987', 'Branch sales test', 'revenue', true) returning id`;
    const [cash] = await tx<{ id: string }[]>`select id from public.chart_of_accounts where tenant_id = ${fx!.tenantId} and account_code = '1000'`;
    const save = (revenueAccountId: string) => saveSalesPosting({ restaurantId: fx!.restaurantId, branchId: fx!.branchId, autoPost: true, revenueAccountId }, as(fx!.ownerId));
    await rejects(save(cash.id), code("revenue_account_invalid"));
    await save(acc.id);
    const id = await closedDay(tx, fx!.ownerId);
    strictEqual((await run()).posted, 1);
    ok((await lines(tx, id)).some((l) => l.code === "4987"));
  });
});

test("a day whose lines are still in the ledger is never posted twice; a reversed day posts again", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const id = await closedDay(tx, fx!.ownerId);
    await run();
    const n = (await lines(tx, id)).length;
    await tx`update public.daily_sales_summary set ledger_posted = false, ledger_batch_id = null where id = ${id}`;
    await tx`delete from public.sales_day_postings where sales_day_id = ${id}`;
    strictEqual((await run()).failed, 1);
    await rejects(postSalesDay(id, {}, as(fx!.ownerId)), code("ledger_lines_exist"));
    strictEqual((await lines(tx, id)).length, n);

    const again = await closedDay(tx, fx!.ownerId, { date: "2019-06-01" });
    await run();
    await tx`select set_config('request.jwt.claims', ${JSON.stringify(as(fx!.ownerId))}, true)`;
    await tx`select public.reverse_daily_sales_posting(${again}::uuid, 'wrong figures entered')`;
    strictEqual((await day(tx, again)).status, "draft");
    await tx`update public.daily_sales_summary set status = 'closed', cash_sales = 57.5 where id = ${again}`;
    strictEqual((await run()).posted, 1);
  });
});

test("browsers cannot touch the posting fields or a posted day; edits after closing change who answers for it", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const cashier = await user(tx, "cashier");
    const id = await closedDay(tx, fx!.ownerId);
    await rejects(asBrowser(tx, fx!.ownerId, (sp) => sp`update public.daily_sales_summary set ledger_posted = true where id = ${id}`), /set by the server/);
    await asBrowser(tx, cashier, (sp) => sp`update public.daily_sales_summary set closed_by = ${fx!.ownerId}, closed_at = now() - interval '1 day' where id = ${id}`);
    const before = await day(tx, id);
    strictEqual(before.closed_by, fx!.ownerId);
    await asBrowser(tx, cashier, (sp) => sp`update public.daily_sales_summary set cash_sales = 9999 where id = ${id}`);
    strictEqual((await day(tx, id)).closed_by, cashier);
    strictEqual((await run()).needsPerson, 1);
    await postSalesDay(id, {}, as(fx!.ownerId));
    await rejects(asBrowser(tx, fx!.ownerId, (sp) => sp`update public.daily_sales_summary set cash_sales = 1 where id = ${id}`), /Reverse its posting/);
    await rejects(asBrowser(tx, fx!.ownerId, (sp) => sp`update public.daily_sales_summary set status = 'draft' where id = ${id}`), /Reverse its posting/);
    await asBrowser(tx, fx!.ownerId, (sp) => sp`update public.daily_sales_summary set variance_notes = 'noted' where id = ${id}`);
    await rejects(asBrowser(tx, fx!.ownerId, (sp) => sp`select public.post_closed_sales_day(${id}::uuid)`), /permission denied/);
    // Inserted as closed: never posts by itself.
    await asBrowser(tx, fx!.ownerId, (sp) => sp`
      insert into public.daily_sales_summary (tenant_id, restaurant_id, branch_id, sales_date, cash_sales, status, created_by, ledger_posted, closed_at, closed_by)
      values (${fx!.tenantId}, ${fx!.restaurantId}, ${fx!.branchId}, '2019-07-01', 10, 'closed', ${fx!.ownerId}, true, now(), ${fx!.ownerId})`);
    const [ins] = await tx<{ closed_at: string | null; ledger_posted: boolean }[]>`select closed_at, ledger_posted from public.daily_sales_summary where sales_date = '2019-07-01' and branch_id = ${fx!.branchId}`;
    ok(ins.closed_at === null && !ins.ledger_posted);
  });
});

test("a day with no sales is settled without an entry", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const id = await closedDay(tx, fx!.ownerId, { cash: 0, card: 0 });
    strictEqual((await run()).posted, 1);
    const d = await day(tx, id);
    ok(d.ledger_posted && d.ledger_batch_id === null);
    strictEqual((await lines(tx, id)).length, 0);
  });
});

test("a day with POS sales and no record is told once", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    await tx`delete from public.daily_sales_summary where restaurant_id = ${fx!.restaurantId} and sales_date >= current_date - 4 and ledger_batch_id is null`;
    await tx`insert into public.daily_sales_summary (tenant_id, restaurant_id, branch_id, sales_date, created_by)
             values (${fx!.tenantId}, ${fx!.restaurantId}, ${fx!.branchId}, current_date - 20, ${fx!.ownerId}) on conflict do nothing`;
    await tx`insert into public.sales_transactions (restaurant_id, branch_id, payment_method, subtotal, total, created_at)
             values (${fx!.restaurantId}, ${fx!.branchId}, 'cash', 50, 50, now() - interval '2 days')`;
    ok((await alertMissingSalesDays({ restaurantId: fx!.restaurantId })).alerted >= 1);
    strictEqual((await alertMissingSalesDays({ restaurantId: fx!.restaurantId })).alerted, 0);
    const [n] = await tx<{ n: number }[]>`select count(*)::int as n from public.in_app_notifications where action_type = 'sales_day_missing' and user_id = ${fx!.ownerId}`;
    ok(n.n >= 1);
  });
});
