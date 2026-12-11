/**
 * Accountant pending-work email setting against a real database (npm run test:db), in rolled-back
 * transactions. Skips without a restaurant that has an owner.
 */
import { after, before, test } from "node:test";
import { deepStrictEqual, rejects } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { HttpError } from "../../lib/errors.js";
import { closeModuleDb, moduleSql, withTestTransaction } from "../shared/db.js";
import { getAlertSettings, saveAlertSettings } from "./accounting-alerts.service.js";

type Fixture = { restaurantId: string; tenantId: string; ownerId: string };
let fx: Fixture | null = null;
const as = (sub: string) => ({ sub, role: "authenticated" as const });
const code = (c: string) => (e: unknown) => e instanceof HttpError && e.code === c;

before(async () => {
  const [row] = await moduleSql<{ restaurant_id: string; tenant_id: string; user_id: string }[]>`
    select r.id as restaurant_id, r.tenant_id, utr.user_id
      from public.user_tenant_roles utr join public.restaurants r on r.tenant_id = utr.tenant_id
     where utr.role = 'owner' limit 1`;
  if (row) fx = { restaurantId: row.restaurant_id, tenantId: row.tenant_id, ownerId: row.user_id };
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
  const [u] = await tx<{ id: string }[]>`insert into auth.users (email) values (${`alerts-test-${randomUUID()}@matbex.test`}) returning id`;
  await tx`insert into public.profiles (id, tenant_id) values (${u.id}, ${fx!.tenantId}) on conflict (id) do update set tenant_id = excluded.tenant_id`;
  if (role) await tx`insert into public.user_roles (user_id, restaurant_id, role) values (${u.id}, ${fx!.restaurantId}, ${role})`;
  return u.id;
}
const save = (sub: string, enabled: boolean, recipientEmail: string | null) =>
  saveAlertSettings({ restaurantId: fx!.restaurantId, enabled, recipientEmail }, as(sub));

test("owners save the setting; accountants read it but cannot change it", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    await tx`delete from public.accountant_alert_settings where restaurant_id = ${fx!.restaurantId}`;
    deepStrictEqual(await getAlertSettings(fx!.restaurantId, as(fx!.ownerId)), { enabled: false, recipientEmail: null });
    deepStrictEqual(await save(fx!.ownerId, true, "  books@matbex.test "), { enabled: true, recipientEmail: "books@matbex.test" });
    const accountant = await user(tx, "accountant");
    deepStrictEqual(await getAlertSettings(fx!.restaurantId, as(accountant)), { enabled: true, recipientEmail: "books@matbex.test" });
    await rejects(save(accountant, false, null), code("role_forbidden"));
    await rejects(getAlertSettings(fx!.restaurantId, as(await user(tx, "cashier"))), code("role_forbidden"));
    await rejects(getAlertSettings(fx!.restaurantId, as(await user(tx, null))), code("role_forbidden"));
    deepStrictEqual(await save(await user(tx, "manager"), false, null), { enabled: false, recipientEmail: null });
  });
});

test("switching on needs a valid recipient", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rejects(save(fx.ownerId, true, null), code("recipient_required"));
  await rejects(save(fx.ownerId, true, "  "), code("recipient_required"));
  await rejects(save(fx.ownerId, false, "not-an-email"), code("recipient_invalid"));
});
