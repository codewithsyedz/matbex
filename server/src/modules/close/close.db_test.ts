/**
 * Month-end checklist against a real database (npm run test:db), in rolled-back transactions. March
 * 2019 keeps the rows clear of any local data. Skips without a restaurant that has a branch and an owner.
 */
import { after, before, test } from "node:test";
import { ok, rejects, strictEqual } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { HttpError } from "../../lib/errors.js";
import { closeModuleDb, moduleSql, withTestTransaction } from "../shared/db.js";
import { getChecklist, restaurantChecklist } from "./close.service.js";
import { CHECK_KEYS, type Checklist, type CheckKey } from "./close.schema.js";

type Fixture = { restaurantId: string; tenantId: string; ownerId: string; branchId: string };
let fx: Fixture | null = null;
const as = (sub: string) => ({ sub, role: "authenticated" as const });
const code = (c: string) => (e: unknown) => e instanceof HttpError && e.code === c;
const MONTH = "2019-03";

before(async () => {
  const [row] = await moduleSql<{ restaurant_id: string; tenant_id: string; user_id: string; branch_id: string }[]>`
    select r.id as restaurant_id, r.tenant_id, utr.user_id, b.id as branch_id
      from public.user_tenant_roles utr join public.restaurants r on r.tenant_id = utr.tenant_id
      join public.branches b on b.restaurant_id = r.id and b.deleted_at is null and coalesce(b.is_active, true)
     where utr.role = 'owner' limit 1`;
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
async function user(tx: T, role: string | null) {
  await tx`select set_config('request.jwt.claims', '{}', true)`;
  const [u] = await tx<{ id: string }[]>`insert into auth.users (email) values (${`close-test-${randomUUID()}@matbex.test`}) returning id`;
  await tx`insert into public.profiles (id, tenant_id) values (${u.id}, ${fx!.tenantId}) on conflict (id) do update set tenant_id = excluded.tenant_id`;
  if (role) await tx`insert into public.user_roles (user_id, restaurant_id, role) values (${u.id}, ${fx!.restaurantId}, ${role})`;
  return u.id;
}
const get = (sub: string, over: { restaurantId?: string; branch?: string } = {}) =>
  getChecklist({ restaurantId: fx!.restaurantId, month: MONTH, ...over }, as(sub));
const row = (c: Checklist, key: CheckKey) => c.checks.find((r) => r.key === key)!;

test("owner, manager and accountant get every check; other roles are refused", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    for (const sub of [fx!.ownerId, await user(tx, "manager"), await user(tx, "accountant")]) {
      strictEqual((await get(sub)).checks.map((r) => r.key).join(), CHECK_KEYS.join());
    }
    for (const role of ["cashier", "waiter", null]) await rejects(get(await user(tx, role)), code("role_forbidden"));
  });
});

test("another business's restaurant and branch are refused", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const [other] = await tx<{ id: string; branch_id: string }[]>`
      select r.id, b.id as branch_id from public.restaurants r join public.branches b on b.restaurant_id = r.id
       where r.tenant_id is not null and r.tenant_id <> ${fx!.tenantId}
         and not exists (select 1 from public.user_tenant_roles u where u.user_id = ${fx!.ownerId} and u.tenant_id = r.tenant_id)
         and not exists (select 1 from public.user_roles u where u.user_id = ${fx!.ownerId} and u.restaurant_id = r.id) limit 1`;
    const sub = await user(tx, "accountant");
    await rejects(get(sub, { restaurantId: randomUUID() }), code("restaurant_forbidden"));
    await rejects(get(sub, { branch: randomUUID() }), code("branch_forbidden"));
    ok(other, "needs a second business in the local database");
    await rejects(get(sub, { restaurantId: other.id }), code("role_forbidden"));
    await rejects(get(sub, { branch: other.branch_id }), code("branch_forbidden"));
  });
});

test("rows count this month's items only, and the pipeline follows the day", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const before = await get(fx!.ownerId);
    for (const d of ["2019-03-05", "2019-04-05"]) {
      const [s] = await tx<{ id: string }[]>`
        insert into public.daily_sales_summary (tenant_id, restaurant_id, branch_id, sales_date, cash_sales, card_sales, created_by)
        values (${fx!.tenantId}, ${fx!.restaurantId}, ${fx!.branchId}, ${d}, 100, 15, ${fx!.ownerId}) returning id`;
      await tx`update public.daily_sales_summary set status = 'closed' where id = ${s.id}`;
      await tx`insert into public.journal_entry_batches (tenant_id, branch_id, batch_date, description, entry_type, journal_type, created_by, is_posted, approval_status, pending_lines)
        values (${fx!.tenantId}, ${fx!.branchId}, ${d}, 'close test', 'adjustment', 'manual', ${fx!.ownerId}, false, 'pending',
                ${JSON.stringify([{ debit: 40, credit: 0 }, { debit: 0, credit: 40 }])}::text::jsonb)`;
    }
    const c = await get(fx!.ownerId, { branch: fx!.branchId });
    strictEqual(row(c, "closed_days_not_posted").count, 1);
    strictEqual(row(c, "closed_days_not_posted").amount, 115);
    strictEqual(row(c, "journals_pending_approval").count, 1);
    strictEqual(row(c, "journals_pending_approval").amount, 40);
    strictEqual(row(c, "period_locked").status, "blocked");
    const day = c.pipeline.find((x) => x.date === "2019-03-05")!;
    ok(day.endOfDay === "closed" && !day.posted && !day.approved && day.endOfDayTotal === 115);
    ok(!c.pipeline.some((x) => x.date > "2019-03-31"));
    strictEqual(row(before, "closed_days_not_posted").count, 0);
  });
});

test("an End of Day left open is its own row until the day is closed", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const count = async () => row(await get(fx!.ownerId, { branch: fx!.branchId }), "days_end_of_day_open");
    strictEqual((await count()).count, 0);
    const [s] = await tx<{ id: string }[]>`
      insert into public.daily_sales_summary (tenant_id, restaurant_id, branch_id, sales_date, cash_sales, card_sales, created_by)
      values (${fx!.tenantId}, ${fx!.restaurantId}, ${fx!.branchId}, '2019-03-07', 100, 15, ${fx!.ownerId}) returning id`;
    const r = await count();
    ok(r.status === "todo" && r.count === 1 && r.amount === 115);
    strictEqual((await get(fx!.ownerId)).pipeline.find((x) => x.date === "2019-03-07")!.endOfDay, "open");
    await tx`update public.daily_sales_summary set status = 'closed' where id = ${s.id}`;
    strictEqual((await count()).status, "ok");
  });
});

test("a locked month is ok", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const p = await get(fx!.ownerId);
    await tx`insert into public.fiscal_period_locks (tenant_id, restaurant_id, period_start, period_end, locked_by, is_locked)
             values (${fx!.tenantId}, ${fx!.restaurantId}, ${p.periodStart}, ${p.periodEnd}, ${fx!.ownerId}, true)`;
    strictEqual(row(await get(fx!.ownerId), "period_locked").status, "ok");
  });
});

test("the job checklist (no signed-in user) matches the owner's whole-restaurant checklist", async (t) => {
  if (!fx) return t.skip("no local fixture");
  const job = await restaurantChecklist(fx.restaurantId);
  const owner = await getChecklist({ restaurantId: fx.restaurantId }, as(fx.ownerId));
  strictEqual(job.month, owner.month);
  strictEqual(job.branchId, null);
  strictEqual(JSON.stringify(job.checks), JSON.stringify(owner.checks));
  await rejects(restaurantChecklist(randomUUID()), (e: unknown) => e instanceof HttpError && e.code === "restaurant_not_found");
});
