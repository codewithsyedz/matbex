/**
 * Accountant practice mode against a real database (npm run test:db): an accountant who belongs to
 * two businesses lists them and switches the active one; nothing else can be switched to. Each test
 * runs in one rolled-back transaction.
 */
import { after, before, test } from "node:test";
import { ok, rejects, strictEqual } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { HttpError } from "../../lib/errors.js";
import { closeModuleDb, moduleSql, withTestTransaction } from "../shared/db.js";
import { listBusinesses, setActiveBusiness } from "./account.js";

type T = postgres.TransactionSql;
let fx: { tenantId: string; restaurantId: string } | null = null;
const as = (sub: string) => ({ sub, role: "authenticated" as const });
const code = (c: string) => (e: unknown) => e instanceof HttpError && e.code === c;

before(async () => {
  const [row] = await moduleSql<{ tenant_id: string; id: string }[]>`select tenant_id, id from public.restaurants limit 1`;
  if (row) fx = { tenantId: row.tenant_id, restaurantId: row.id };
});
after(() => closeModuleDb());

const ROLLBACK = new Error("rollback");
async function rolledBack(fn: (tx: T) => Promise<void>) {
  await moduleSql.begin((tx) => withTestTransaction(tx, async () => { await fn(tx); throw ROLLBACK; }))
    .catch((e) => { if (e !== ROLLBACK) throw e; });
}

async function business(tx: T, name: string) {
  const [t] = await tx<{ id: string }[]>`insert into public.tenants (name, status) values (${name}, 'active') returning id`;
  const [r] = await tx<{ id: string }[]>`insert into public.restaurants (tenant_id, name) values (${t.id}, ${name + " Restaurant"}) returning id`;
  return { tenantId: t.id, restaurantId: r.id };
}
/** An accountant of the given businesses, the way accepting each invite leaves them; the first is active. */
async function accountant(tx: T, of: { tenantId: string; restaurantId: string }[]) {
  await tx`select set_config('request.jwt.claims', '{}', true)`;
  const [u] = await tx<{ id: string }[]>`insert into auth.users (email) values (${`practice-${randomUUID()}@matbex.test`}) returning id`;
  for (const b of of) {
    await tx`insert into public.user_roles (user_id, restaurant_id, role) values (${u.id}, ${b.restaurantId}, 'accountant')`;
    await tx`insert into public.user_tenant_roles (user_id, tenant_id, role) values (${u.id}, ${b.tenantId}, 'accountant')`;
  }
  await tx`insert into public.profiles (id, tenant_id, restaurant_id) values (${u.id}, ${of[0].tenantId}, ${of[0].restaurantId})
           on conflict (id) do update set tenant_id = excluded.tenant_id, restaurant_id = excluded.restaurant_id`;
  return u.id;
}
const profile = async (tx: T, id: string) =>
  (await tx<{ tenant_id: string; restaurant_id: string | null }[]>`select tenant_id, restaurant_id from public.profiles where id = ${id}`)[0];

test("an accountant of two businesses lists both and switches between them", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const a = await business(tx, "Practice A"), b = await business(tx, "Practice B");
    const acc = await accountant(tx, [a, b]);
    const list = (await listBusinesses(as(acc))).businesses;
    strictEqual(list.length, 2);
    ok(list.find((x) => x.tenantId === a.tenantId)?.active && !list.find((x) => x.tenantId === b.tenantId)?.active);
    strictEqual(list[0].roles.join(), "accountant");

    const r = await setActiveBusiness(b.tenantId, as(acc));
    strictEqual(r.restaurantId, b.restaurantId);
    const p = await profile(tx, acc);
    ok(p.tenant_id === b.tenantId && p.restaurant_id === b.restaurantId);
    ok((await listBusinesses(as(acc))).businesses.find((x) => x.tenantId === b.tenantId)?.active);
    const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from public.audit_logs where action = 'ACTIVE_BUSINESS_SWITCHED' and entity_id = ${acc}`;
    strictEqual(n, 1);
    // What the policies keyed on the profile now see.
    const [{ tid }] = await tx<{ tid: string }[]>`select public.get_user_tenant_id(${acc}::uuid) as tid`;
    strictEqual(tid, b.tenantId);
  });
});

test("a business the user does not belong to cannot be made active, by the API or directly", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const a = await business(tx, "Practice A"), other = await business(tx, "Someone else");
    const acc = await accountant(tx, [a]);
    await rejects(setActiveBusiness(other.tenantId, as(acc)), code("business_forbidden"));
    await rejects(setActiveBusiness(randomUUID(), as(acc)), code("business_forbidden"));
    strictEqual((await profile(tx, acc)).tenant_id, a.tenantId);
    strictEqual((await listBusinesses(as(acc))).businesses.length, 1);
    // The browser still cannot change its own profile's business.
    await rejects(tx.savepoint(async (sp) => {
      await sp`select set_config('request.jwt.claims', ${JSON.stringify(as(acc))}, true)`;
      await sp`set local role authenticated`;
      await sp`update public.profiles set tenant_id = ${other.tenantId} where id = ${acc}`;
    }), /not allowed/);
  });
});

test("a superadmin role alone is not a business to switch to", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const a = await business(tx, "Practice A"), b = await business(tx, "Practice B");
    const acc = await accountant(tx, [a]);
    await tx`insert into public.user_tenant_roles (user_id, tenant_id, role) values (${acc}, ${b.tenantId}, 'superadmin')`;
    await rejects(setActiveBusiness(b.tenantId, as(acc)), code("business_forbidden"));
    strictEqual((await listBusinesses(as(acc))).businesses.length, 1);
  });
});
