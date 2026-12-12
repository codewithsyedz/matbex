/**
* Health checks overview against a real database (npm run test:db), in rolled-back transactions.
 * Skips without a restaurant that has a branch and an owner.
 */
import { after, before, test } from "node:test";
import { rejects, strictEqual } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { HttpError } from "../../lib/errors.js";
import { closeModuleDb, moduleSql, withTestTransaction } from "../shared/db.js";
import { getHealthChecks } from "./health.service.js";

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
  const [u] = await tx<{ id: string }[]>`insert into auth.users (email) values (${`health-test-${randomUUID()}@matbex.test`}) returning id`;
  await tx`insert into public.profiles (id, tenant_id) values (${u.id}, ${fx!.tenantId}) on conflict (id) do update set tenant_id = excluded.tenant_id`;
  if (role) await tx`insert into public.user_roles (user_id, restaurant_id, role) values (${u.id}, ${fx!.restaurantId}, ${role})`;
  // Accountants hold the role on the restaurant and on the tenant, as on staging.
  if (role === "accountant") await tx`insert into public.user_tenant_roles (user_id, tenant_id, role) values (${u.id}, ${fx!.tenantId}, 'accountant')`;
  return u.id;
}
const run = (sub: string) => getHealthChecks({ restaurantId: fx!.restaurantId }, as(sub));

test("owners and accountants get one entry per check; cashiers are refused", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const r = await run(fx!.ownerId);
    strictEqual(r.checks.length, 15);
    strictEqual(new Set(r.checks.map((c) => c.key)).size, 15);
    for (const c of r.checks) {
      if (c.status === "not_counted") strictEqual(c.count, null);
      else strictEqual(c.status, (c.count ?? 0) > 0 ? "attention" : "ok");
    }
    strictEqual((await run(await user(tx, "accountant"))).checks.length, 15);
    await rejects(run(await user(tx, "cashier")), code("role_forbidden"));
  });
});

test("an unresolved sale posting failure turns the Sale Posting Monitor red; resolving it clears it", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const before = (await run(fx!.ownerId)).checks.find((c) => c.key === "sale_posting")!.count!;
    const [f] = await tx<{ id: string }[]>`
      insert into public.sale_posting_failures (tenant_id, restaurant_id, business_date, error_message)
      values (${fx!.tenantId}, ${fx!.restaurantId}, '2019-06-01', 'health test') returning id`;
    const red = (await run(fx!.ownerId)).checks.find((c) => c.key === "sale_posting")!;
    strictEqual(red.count, before + 1);
    strictEqual(red.status, "attention");
    await tx`update public.sale_posting_failures set resolved_at = now() where id = ${f.id}`;
    strictEqual((await run(fx!.ownerId)).checks.find((c) => c.key === "sale_posting")!.count, before);
  });
});
