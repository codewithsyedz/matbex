/**
 * Customer aging and statement against a real database (npm run test:db), using the credit
 * module's own flows for payments and adjustments. Each test runs in one rolled-back transaction.
 */
import { after, before, test } from "node:test";
import { strictEqual, ok } from "node:assert/strict";
import type postgres from "postgres";
import { closeModuleDb, moduleSql, withTestTransaction } from "../shared/db.js";
import { addAdjustment, paySale } from "./credit.service.js";
import { customerAging, customerStatement } from "./credit.reports.service.js";

type Fixture = { restaurantId: string; ownerId: string };
let fx: Fixture | null = null;
const as = (sub: string) => ({ sub, role: "authenticated" as const });

before(async () => {
  const [row] = await moduleSql<{ restaurant_id: string; user_id: string }[]>`
    select r.id as restaurant_id, utr.user_id from public.user_tenant_roles utr join public.restaurants r on r.tenant_id = utr.tenant_id
     where utr.role = 'owner' limit 1`;
  if (row) fx = { restaurantId: row.restaurant_id, ownerId: row.user_id };
});
after(() => closeModuleDb());

const ROLLBACK = new Error("rollback");
async function rolledBack(fn: (tx: postgres.TransactionSql) => Promise<void>) {
  await moduleSql
    .begin((tx) => withTestTransaction(tx, async () => { await fn(tx); throw ROLLBACK; }))
    .catch((e) => { if (e !== ROLLBACK) throw e; });
}

/** A sale put on the customer's tab `daysAgo` days ago. */
async function tabSale(tx: postgres.TransactionSql, customerId: string, total: number, daysAgo: number) {
  const [s] = await tx<{ id: string }[]>`
    insert into public.sales_transactions (restaurant_id, payment_method, subtotal, total, customer_id, settlement_status, created_at)
    values (${fx!.restaurantId}, 'cash', ${total}, ${total}, ${customerId}, 'unpaid', now() - make_interval(days => ${daysAgo}))
    returning id`;
  return s.id;
}

test("aging buckets add up to the customer's balance; the statement runs to the same figure", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const [c] = await tx<{ id: string }[]>`
      insert into public.customers (restaurant_id, name, phone, credit_limit) values (${fx!.restaurantId}, 'Aging Test Co', '0500000000', 1000)
      returning id`;
    const old = await tabSale(tx, c.id, 300, 100);   // 90+ days
    await tabSale(tx, c.id, 200, 45);                // 31–60
    await tabSale(tx, c.id, 150, 5);                 // current
    await paySale(old, { restaurantId: fx!.restaurantId, amount: 120, paymentMethod: "cash" }, as(fx!.ownerId));
    await addAdjustment({ restaurantId: fx!.restaurantId, customerId: c.id, type: "debit", amount: 40, reason: "Delivery charge" }, as(fx!.ownerId));
    await tx`select public.recompute_customer_balance(${c.id})`;
    await tx`update public.customers set credit_limit = 500 where id = ${c.id}`; // now over the limit
    const [{ b }] = await tx<{ b: string }[]>`select current_balance::text as b from public.customers where id = ${c.id}`;
    strictEqual(Number(b), 570); // 180 + 200 + 150 + 40

    const aging = await customerAging(fx!.restaurantId, as(fx!.ownerId));
    const row = aging.customers.find((r) => r.customerId === c.id);
    ok(row);
    strictEqual(row!.total, 570);
    strictEqual(row!.buckets.d90_plus, 180);
    strictEqual(row!.buckets.d31_60, 200);
    strictEqual(row!.buckets.current, 190);
    strictEqual(row!.recordedBalance, 570);
    strictEqual(row!.overLimit, true);
    ok(row!.lastPaymentDate);

    const s = await customerStatement(c.id, { restaurantId: fx!.restaurantId, from: "2000-01-01" }, as(fx!.ownerId));
    strictEqual(s.openingBalance, 0);
    strictEqual(s.closingBalance, 570);
    strictEqual(s.charges, 690);   // 300 + 200 + 150 + 40
    strictEqual(s.payments, 120);
    strictEqual(s.balanceMismatch, null);
    strictEqual(s.lines.at(-1)!.balance, 570);
    ok(s.lines.some((l) => l.kind === "sale_payment" && l.credit === 120));
  });
});
