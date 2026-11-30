/**
 * Overdue statement emails against a real database (npm run test:db), with a fake sender that
 * captures emails. Each test runs in one rolled-back transaction.
 */
import { after, before, test } from "node:test";
import { ok, strictEqual } from "node:assert/strict";
import type postgres from "postgres";
import { closeModuleDb, moduleSql, withTestTransaction } from "../shared/db.js";
import type { OutboundEmail } from "../../email/send.js";
import { getReminderSettings, runCreditReminders, saveReminderSettings, weekKey } from "./credit.reminders.js";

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

test("week key", () => {
  strictEqual(weekKey("2026-11-30"), "2026-W49");
  strictEqual(weekKey("2026-01-01"), "2026-W01");
  strictEqual(weekKey("2027-01-03"), "2026-W53");
});

test("off by default; once switched on, one email per overdue customer per week", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    // Other restaurants' settings would make this test send for them too: scope the run.
    const [c] = await tx<{ id: string }[]>`
      insert into public.customers (restaurant_id, name, email, credit_limit) values (${fx!.restaurantId}, 'Reminder <Test> Co', 'ap@reminder-test.example', 5000)
      returning id`;
    await tx`insert into public.sales_transactions (restaurant_id, payment_method, subtotal, total, customer_id, settlement_status, created_at)
             values (${fx!.restaurantId}, 'cash', 250, 250, ${c.id}, 'unpaid', now() - interval '45 days')`;
    const sent: OutboundEmail[] = [];
    const send = async (m: OutboundEmail) => { sent.push(m); return { sent: true as const, id: "test" }; };

    const off = await runCreditReminders(send, { restaurantId: fx!.restaurantId });
    strictEqual(off.restaurants, 0);
    strictEqual(sent.length, 0);

    await saveReminderSettings({ restaurantId: fx!.restaurantId, enabled: true, minDaysOverdue: 30, replyTo: "accounts@restaurant.example" }, as(fx!.ownerId));
    const settings = await getReminderSettings(fx!.restaurantId, as(fx!.ownerId));
    ok(settings.enabled);
    ok(settings.wouldReceive >= 1);

    await runCreditReminders(send, { restaurantId: fx!.restaurantId });
    const mine = sent.filter((m) => m.to === "ap@reminder-test.example");
    strictEqual(mine.length, 1);
    strictEqual(mine[0].replyTo, "accounts@restaurant.example");
    ok(mine[0].subject.includes("250.00"));
    ok(mine[0].html.includes("Reminder &lt;Test&gt; Co"));
    ok(!mine[0].html.includes("<Test>"));

    await runCreditReminders(send, { restaurantId: fx!.restaurantId });
    strictEqual(sent.filter((m) => m.to === "ap@reminder-test.example").length, 1);
    const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from public.credit_reminder_log where customer_id = ${c.id} and sent`;
    strictEqual(n, 1);
  });
});
