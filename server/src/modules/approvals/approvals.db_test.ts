/**
 * Approval count against a real database (npm run test:db), in rolled-back transactions.
 * Skips without a restaurant that has a branch and an owner.
 */
import { after, before, test } from "node:test";
import { rejects, strictEqual } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { HttpError } from "../../lib/errors.js";
import { closeModuleDb, moduleSql, withTestTransaction } from "../shared/db.js";
import { getApprovalCount, getPeople } from "./approvals.service.js";

type Fixture = { restaurantId: string; tenantId: string; ownerId: string; branchId: string };
let fx: Fixture | null = null;
const as = (sub: string) => ({ sub, role: "authenticated" as const });
const code = (c: string) => (e: unknown) => e instanceof HttpError && e.code === c;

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
  const [u] = await tx<{ id: string }[]>`insert into auth.users (email) values (${`approvals-test-${randomUUID()}@matbex.test`}) returning id`;
  await tx`insert into public.profiles (id, tenant_id) values (${u.id}, ${fx!.tenantId}) on conflict (id) do update set tenant_id = excluded.tenant_id`;
  if (role) await tx`insert into public.user_roles (user_id, restaurant_id, role) values (${u.id}, ${fx!.restaurantId}, ${role})`;
  return u.id;
}
const count = (sub: string) => getApprovalCount({ restaurantId: fx!.restaurantId }, as(sub));

test("owners and managers get the count; accountants, cashiers and outsiders are refused", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    for (const sub of [fx!.ownerId, await user(tx, "manager")]) strictEqual(typeof (await count(sub)).total, "number");
    for (const role of ["accountant", "cashier", null]) await rejects(count(await user(tx, role)), code("role_forbidden"));
  });
});

test("counts pending journal entries and pending expenses, not approved, rejected or deleted ones", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const before = await count(fx!.ownerId);
    const batch = (status: string) => tx`
      insert into public.journal_entry_batches (tenant_id, branch_id, batch_date, description, entry_type, journal_type, created_by, is_posted, approval_status, pending_lines)
      values (${fx!.tenantId}, ${fx!.branchId}, '2019-03-10', 'approvals test', 'adjustment', 'manual', ${fx!.ownerId}, false, ${status},
              ${JSON.stringify([{ debit: 40, credit: 0 }, { debit: 0, credit: 40 }])}::text::jsonb)`;
    await batch("pending");
    await batch("pending");
    await batch("rejected");
    const expense = (status: string, deleted = false) => tx`
      insert into public.expenses (tenant_id, restaurant_id, branch_id, created_by, amount, expense_date, description, status, approval_status, deleted_at)
      values (${fx!.tenantId}, ${fx!.restaurantId}, ${fx!.branchId}, ${fx!.ownerId}, 25, '2019-03-10', 'approvals test', 'unpaid', ${status}, ${deleted ? "2019-03-11T00:00:00Z" : null}::timestamptz)`;
    await expense("pending");
    await expense("pending", true);
    await expense("approved");
    const after = await count(fx!.ownerId);
    strictEqual(after.journals - before.journals, 2);
    strictEqual(after.expenses - before.expenses, 1);
    strictEqual(after.total, after.journals + after.expenses);
  });
});

test("another business's restaurant is refused", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rejects(getApprovalCount({ restaurantId: randomUUID() }, as(fx.ownerId)), code("restaurant_forbidden"));
});

// COD-21: approval histories show names. A person with a role in this business is named even when
// their profile row points at no tenant (browsers can't read that profile); outsiders are not named.
test("people: names for users with a role here, whatever their profile's tenant; nobody else", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    await tx`select set_config('request.jwt.claims', '{}', true)`;
    const mk = async (name: string) => {
      const [u] = await tx<{ id: string }[]>`insert into auth.users (email) values (${`people-test-${randomUUID()}@matbex.test`}) returning id`;
      await tx`insert into public.profiles (id, tenant_id, full_name) values (${u.id}, null, ${name})
               on conflict (id) do update set tenant_id = null, full_name = excluded.full_name`;
      return u.id;
    };
    const reviewer = await mk("Reviewer With No Profile Tenant");
    await tx`insert into public.user_roles (user_id, restaurant_id, role) values (${reviewer}, ${fx!.restaurantId}, 'manager')`;
    const outsider = await mk("Someone Elsewhere");
    const ids = [fx!.ownerId, reviewer, outsider].join(",");
    const names = await getPeople({ restaurantId: fx!.restaurantId, ids }, as(fx!.ownerId));
    strictEqual(names[reviewer], "Reviewer With No Profile Tenant");
    strictEqual(names[outsider], undefined);
    // Accountants read the audit trail too; cashiers don't.
    const accountant = await user(tx, "accountant");
    strictEqual((await getPeople({ restaurantId: fx!.restaurantId, ids: reviewer }, as(accountant)))[reviewer], "Reviewer With No Profile Tenant");
    await rejects(getPeople({ restaurantId: fx!.restaurantId, ids: reviewer }, as(await user(tx, "cashier"))), code("role_forbidden"));
  });
});

