/**
 * Overdue statement emails to credit customers (opt-in per restaurant, off by default).
 *
 * Weekly (credit-reminders server function, server/src/jobs/schedules.ts): for each restaurant
 * with credit_reminder_settings.enabled, every customer with an email address and an amount older
 * than min_days_overdue gets one email: what they owe by age and their last 90 days of activity.
 * One email per customer per ISO week (credit_reminder_log unique key). Each email is claimed in
 * its own committed transaction before it is sent, so a run that dies midway neither loses the log
 * nor repeats an email: an unknown outcome stays as "sending" or "error: ..." and waits for the
 * next week. Emails go through server/src/email/send.ts, which honours the suppression list.
 */
import { badRequest } from "../../lib/errors.js";
import type { DbClaims } from "../../db.js";
import { inServiceTx } from "../shared/db.js";
import { requireRestaurantRole } from "../shared/access.js";
import { creditReportsRepository } from "./credit.reports.repository.js";
import { ageCustomers, buildStatement, type AgingRow, type StatementLine } from "./credit.reports.js";
import type { OutboundEmail, SendResult } from "../../email/send.js";

type Claims = DbClaims & { sub: string };
export type Sender = (msg: OutboundEmail) => Promise<SendResult>;

export interface ReminderSettings {
  enabled: boolean;
  minDaysOverdue: 30 | 60 | 90;
  replyTo: string | null;
}

const DEFAULTS: ReminderSettings = { enabled: false, minDaysOverdue: 30, replyTo: null };

export async function getReminderSettings(restaurantId: string, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    await requireRestaurantRole(t.tx, claims.sub, restaurantId, ["owner", "manager", "accountant"]);
    const [s] = await t.tx<{ enabled: boolean; min_days_overdue: 30 | 60 | 90; reply_to: string | null }[]>`
      select enabled, min_days_overdue, reply_to from public.credit_reminder_settings where restaurant_id = ${restaurantId}`;
    const settings: ReminderSettings = s ? { enabled: s.enabled, minDaysOverdue: s.min_days_overdue, replyTo: s.reply_to } : DEFAULTS;
    const repo = creditReportsRepository(t);
    const asOf = await repo.today(restaurantId);
    const rows = ageCustomers(await repo.openItems(restaurantId, null), asOf);
    const customers = rows.length ? await repo.customers(restaurantId, rows.map((r) => r.customerId)) : [];
    const withEmail = new Set(customers.filter((c) => c.email).map((c) => c.id));
    const eligible = rows.filter((r) => overdue(r, settings.minDaysOverdue) > 0 && withEmail.has(r.customerId)).length;
    const [last] = await t.tx<{ at: string | null; n: number }[]>`
      select max(created_at)::text as at, count(*) filter (where sent)::int as n from public.credit_reminder_log
       where restaurant_id = ${restaurantId} and created_at > now() - interval '7 days'`;
    // Emails of the last 30 days that did not go out: failed, outcome unknown, or no email service.
    const notDelivered = await t.tx<{ customer: string; to: string; week: string; at: string; reason: string }[]>`
      select c.name as customer, l.sent_to as to, l.period_key as week, l.created_at::text as at,
             case when l.detail = ${SENDING} and l.created_at < now() - interval '1 hour' then 'unknown'
                  when l.detail like 'error:%' then 'failed'
                  when l.detail = 'not_configured' then 'not_configured'
                  when l.detail = ${SENDING} then 'sending'
                  else 'not_sent' end as reason
        from public.credit_reminder_log l join public.customers c on c.id = l.customer_id
       where l.restaurant_id = ${restaurantId} and not l.sent and l.created_at > now() - interval '30 days'
       order by l.created_at desc limit 50`;
    return { ...settings, wouldReceive: eligible, lastRunAt: last?.at ?? null, sentLast7Days: last?.n ?? 0, notDelivered };
  });
}

export async function saveReminderSettings(input: { restaurantId: string } & ReminderSettings, claims: Claims) {
  if (input.replyTo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.replyTo)) throw badRequest("Enter a valid reply-to email", "reply_to_invalid");
  return inServiceTx(claims, async (t) => {
    const access = await requireRestaurantRole(t.tx, claims.sub, input.restaurantId, ["owner", "manager"]);
    await t.tx`
      insert into public.credit_reminder_settings (restaurant_id, tenant_id, enabled, min_days_overdue, reply_to, updated_by, updated_at)
      values (${input.restaurantId}, ${access.tenantId}, ${input.enabled}, ${input.minDaysOverdue}, ${input.replyTo ?? null}, ${claims.sub}, now())
      on conflict (restaurant_id) do update
        set enabled = excluded.enabled, min_days_overdue = excluded.min_days_overdue, reply_to = excluded.reply_to,
            updated_by = excluded.updated_by, updated_at = now()`;
    return { enabled: input.enabled, minDaysOverdue: input.minDaysOverdue, replyTo: input.replyTo ?? null };
  });
}

/** What is older than `days` (the buckets past that age). */
export function overdue(r: AgingRow, days: 30 | 60 | 90) {
  const b = r.buckets;
  const v = days === 30 ? b.d31_60 + b.d61_90 + b.d90_plus : days === 60 ? b.d61_90 + b.d90_plus : b.d90_plus;
  return Math.round(v * 100) / 100;
}

/** ISO week key, e.g. 2026-W48, in the restaurant's local date. */
export function weekKey(isoDate: string) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d.getTime() - firstThursday.getTime()) / 86_400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const sar = (n: number) => `SAR ${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const KIND: Record<StatementLine["kind"], string> = {
  sale: "Purchase on account", invoice_payment: "Payment", sale_payment: "Payment", write_off: "Written off",
  write_off_reversal: "Write-off reversed", debit: "Charge", credit: "Credit",
};

export function reminderEmail(p: {
  restaurant: string; customer: string; asOf: string; aging: AgingRow; overdue: number; minDays: number;
  statement: ReturnType<typeof buildStatement>;
}) {
  const rows = p.statement.lines.map((l) => `<tr>
      <td style="padding:6px;border-bottom:1px solid #eee;white-space:nowrap">${esc(l.date)}</td>
      <td style="padding:6px;border-bottom:1px solid #eee">${esc(KIND[l.kind])}${l.reference ? ` · ${esc(l.reference)}` : ""}</td>
      <td style="padding:6px;border-bottom:1px solid #eee;text-align:right">${l.debit ? esc(sar(l.debit)) : ""}</td>
      <td style="padding:6px;border-bottom:1px solid #eee;text-align:right">${l.credit ? esc(sar(l.credit)) : ""}</td>
      <td style="padding:6px;border-bottom:1px solid #eee;text-align:right">${esc(sar(l.balance))}</td></tr>`).join("");
  const b = p.aging.buckets;
  const html = `<div style="font-family:system-ui,sans-serif;max-width:640px;margin:auto;color:#111">
  <h2 style="margin:0 0 8px">${esc(p.restaurant)}: statement of account</h2>
  <p style="line-height:1.5">Dear ${esc(p.customer)},<br>your account with ${esc(p.restaurant)} shows <b>${esc(sar(p.aging.total))}</b> due as of ${esc(p.asOf)},
  of which <b>${esc(sar(p.overdue))}</b> is more than ${p.minDays} days old. Please arrange payment, or reply to this email if anything looks wrong.</p>
  <table style="border-collapse:collapse;font-size:14px;margin:12px 0">
    <tr><td style="padding:4px 12px 4px 0">0–30 days</td><td style="text-align:right">${esc(sar(b.current))}</td></tr>
    <tr><td style="padding:4px 12px 4px 0">31–60 days</td><td style="text-align:right">${esc(sar(b.d31_60))}</td></tr>
    <tr><td style="padding:4px 12px 4px 0">61–90 days</td><td style="text-align:right">${esc(sar(b.d61_90))}</td></tr>
    <tr><td style="padding:4px 12px 4px 0">Over 90 days</td><td style="text-align:right">${esc(sar(b.d90_plus))}</td></tr>
  </table>
  <h3 style="margin:16px 0 4px;font-size:15px">Last 90 days</h3>
  <table style="border-collapse:collapse;font-size:13px;width:100%">
    <tr style="text-align:left"><th style="padding:6px">Date</th><th style="padding:6px">Details</th><th style="padding:6px;text-align:right">Charge</th>
      <th style="padding:6px;text-align:right">Payment</th><th style="padding:6px;text-align:right">Balance</th></tr>
    <tr><td style="padding:6px;color:#666" colspan="4">Balance brought forward</td><td style="padding:6px;text-align:right">${esc(sar(p.statement.openingBalance))}</td></tr>
    ${rows}
  </table>
  <p style="color:#666;font-size:12px;margin-top:16px">Sent by ${esc(p.restaurant)} through Matbex.</p></div>`;
  return { subject: `${p.restaurant}: ${sar(p.overdue)} overdue on your account`, html };
}

const SERVICE: DbClaims = { role: "service_role" };
/** Outcome recorded before an email goes out; it stays if the run dies before the result is known. */
const SENDING = "sending";

interface PendingReminder {
  tenantId: string;
  restaurantId: string;
  customerId: string;
  to: string;
  due: number;
  overdue: number;
  period: string;
  mail: OutboundEmail;
}

/** Everything one restaurant owes reminders for, read in one short transaction. */
async function collectReminders(restaurantId: string) {
  return inServiceTx(SERVICE, async (t) => {
    const [s] = await t.tx<{ tenant_id: string; name: string; min_days_overdue: 30 | 60 | 90; reply_to: string | null }[]>`
      select s.tenant_id, r.name, s.min_days_overdue, s.reply_to
        from public.credit_reminder_settings s join public.restaurants r on r.id = s.restaurant_id
       where s.enabled and s.restaurant_id = ${restaurantId}`;
    const pending: PendingReminder[] = [];
    let noEmail = 0;
    if (!s) return { pending, noEmail };
    const repo = creditReportsRepository(t);
    const asOf = await repo.today(restaurantId);
    const period = weekKey(asOf);
    const from90 = new Date(Date.parse(`${asOf}T00:00:00Z`) - 90 * 86_400_000).toISOString().slice(0, 10);
    const due = ageCustomers(await repo.openItems(restaurantId, null), asOf).filter((r) => overdue(r, s.min_days_overdue) > 0);
    if (!due.length) return { pending, noEmail };
    const customers = new Map((await repo.customers(restaurantId, due.map((r) => r.customerId))).map((c) => [c.id, c]));
    for (const r of due) {
      const c = customers.get(r.customerId);
      if (!c?.email) { noEmail++; continue; }
      const amount = overdue(r, s.min_days_overdue);
      const statement = buildStatement(await repo.statementEvents(restaurantId, c.id), from90, asOf);
      const { subject, html } = reminderEmail({ restaurant: s.name, customer: c.name, asOf, aging: r, overdue: amount, minDays: s.min_days_overdue, statement });
      pending.push({
        tenantId: s.tenant_id, restaurantId, customerId: c.id, to: c.email, due: r.total, overdue: amount, period,
        mail: {
          to: c.email, subject, html, replyTo: s.reply_to ?? undefined, template: "credit-overdue-statement",
          idempotencyKey: `credit-reminder-${c.id}-${period}`, metadata: { restaurant_id: restaurantId, customer_id: c.id },
        },
      });
    }
    return { pending, noEmail };
  });
}

/**
 * Commits "about to send" before the email goes out. Returns null when this customer was already
 * handled this week (sent, or with an unknown outcome), or reminders were switched off meanwhile.
 * Only not_configured is claimed again: in that case nothing can have been sent.
 */
async function claim(p: PendingReminder) {
  return inServiceTx(SERVICE, async (t) => {
    const [row] = await t.tx<{ id: string }[]>`
      insert into public.credit_reminder_log as l
        (tenant_id, restaurant_id, customer_id, sent_to, amount_due, amount_overdue, period_key, sent, detail)
      select ${p.tenantId}::uuid, ${p.restaurantId}::uuid, ${p.customerId}::uuid, ${p.to}, ${p.due}::numeric, ${p.overdue}::numeric, ${p.period}, false, ${SENDING}
        from public.credit_reminder_settings s where s.restaurant_id = ${p.restaurantId}::uuid and s.enabled
      on conflict (customer_id, period_key) do update
        set detail = excluded.detail, sent_to = excluded.sent_to, amount_due = excluded.amount_due,
            amount_overdue = excluded.amount_overdue, created_at = now()
        where not l.sent and l.detail = 'not_configured'
      returning l.id::text as id`;
    return row?.id ?? null;
  });
}

async function record(id: string, sent: boolean, detail: string | null) {
  await inServiceTx(SERVICE, async (t) => {
    await t.tx`update public.credit_reminder_log set sent = ${sent}, detail = ${detail}::text where id = ${id}::bigint`;
  });
}

/**
 * The weekly run. `send` is the email sender (injected so tests can capture emails). No database
 * transaction is open while an email is being sent, and each result is committed on its own.
 */
export async function runCreditReminders(send: Sender, opts: { restaurantId?: string } = {}) {
  const only = opts.restaurantId ?? null;
  const restaurants = await inServiceTx(SERVICE, async (t) => t.tx<{ restaurant_id: string }[]>`
    select restaurant_id from public.credit_reminder_settings
     where enabled and (${only}::uuid is null or restaurant_id = ${only}::uuid)`);
  const summary = { restaurants: restaurants.length, emailed: 0, skipped: 0, failed: 0 };
  for (const { restaurant_id: restaurantId } of restaurants) {
    try {
      const { pending, noEmail } = await collectReminders(restaurantId);
      summary.skipped += noEmail;
      for (const p of pending) {
        const id = await claim(p);
        if (!id) { summary.skipped++; continue; }
        let sent = false;
        let detail: string | null = null;
        try {
          const r = await send(p.mail);
          sent = r.sent;
          if (r.sent === false) detail = r.reason;
        } catch (e) {
          // It may have been accepted before the error: not repeated this week.
          detail = `error: ${(e as Error).message}`.slice(0, 500);
        }
        await record(id, sent, detail);
        if (sent) summary.emailed++;
        else if (detail?.startsWith("error:")) summary.failed++;
        else summary.skipped++;
      }
    } catch (e) {
      // One restaurant's failure must not stop the others.
      summary.failed++;
      console.error("credit reminders failed for restaurant", restaurantId, (e as Error).message);
    }
  }
  return summary;
}
