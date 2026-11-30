/**
 * Overdue statement emails to credit customers (opt-in per restaurant, off by default).
 *
 * Weekly (credit-reminders server function, server/src/jobs/schedules.ts): for each restaurant
 * with credit_reminder_settings.enabled, every customer with an email address and an amount older
 * than min_days_overdue gets one email: what they owe by age and their last 90 days of activity.
 * One email per customer per ISO week (credit_reminder_log unique key and the sender's
 * idempotency key), so a second run in the same week sends nothing new. Emails go through
 * server/src/email/send.ts (suppression list, staging allow-list).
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
    return { ...settings, wouldReceive: eligible, lastRunAt: last?.at ?? null, sentLast7Days: last?.n ?? 0 };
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

/** The weekly run. `send` is the email sender (injected so tests can capture emails). */
export async function runCreditReminders(send: Sender, opts: { restaurantId?: string } = {}) {
  return inServiceTx({ role: "service_role" } as Claims, async (t) => {
    const settings = await t.tx<{ restaurant_id: string; tenant_id: string; name: string; min_days_overdue: 30 | 60 | 90; reply_to: string | null }[]>`
      select s.restaurant_id, s.tenant_id, r.name, s.min_days_overdue, s.reply_to
        from public.credit_reminder_settings s join public.restaurants r on r.id = s.restaurant_id
       where s.enabled and (${opts.restaurantId ?? null}::uuid is null or s.restaurant_id = ${opts.restaurantId ?? null}::uuid)`;
    const summary = { restaurants: settings.length, emailed: 0, skipped: 0 };
    for (const s of settings) {
      const repo = creditReportsRepository(t);
      const asOf = await repo.today(s.restaurant_id);
      const period = weekKey(asOf);
      const rows = ageCustomers(await repo.openItems(s.restaurant_id, null), asOf);
      const due = rows.filter((r) => overdue(r, s.min_days_overdue) > 0);
      if (!due.length) continue;
      const customers = new Map((await repo.customers(s.restaurant_id, due.map((r) => r.customerId))).map((c) => [c.id, c]));
      const from90 = new Date(Date.parse(`${asOf}T00:00:00Z`) - 90 * 86_400_000).toISOString().slice(0, 10);
      for (const r of due) {
        const c = customers.get(r.customerId);
        if (!c?.email) { summary.skipped++; continue; }
        const [already] = await t.tx<{ n: number }[]>`
          select count(*)::int as n from public.credit_reminder_log where customer_id = ${c.id} and period_key = ${period}`;
        if (already.n) continue;
        const statement = buildStatement(await repo.statementEvents(s.restaurant_id, c.id), from90, asOf);
        const mail = reminderEmail({ restaurant: s.name, customer: c.name, asOf, aging: r, overdue: overdue(r, s.min_days_overdue), minDays: s.min_days_overdue, statement });
        const result = await send({
          to: c.email, subject: mail.subject, html: mail.html, replyTo: s.reply_to ?? undefined, template: "credit-overdue-statement",
          idempotencyKey: `credit-reminder-${c.id}-${period}`, metadata: { restaurant_id: s.restaurant_id, customer_id: c.id },
        }).catch((e: unknown) => ({ sent: false as const, reason: (e as Error).message }));
        await t.tx`
          insert into public.credit_reminder_log (tenant_id, restaurant_id, customer_id, sent_to, amount_due, amount_overdue, period_key, sent, detail)
          values (${s.tenant_id}, ${s.restaurant_id}, ${c.id}, ${c.email}, ${r.total}, ${overdue(r, s.min_days_overdue)}, ${period}, ${result.sent},
                  ${result.sent ? null : String((result as { reason?: string }).reason ?? "not sent")})
          on conflict (customer_id, period_key) do nothing`;
        if (result.sent) summary.emailed++; else summary.skipped++;
      }
    }
    return summary;
  });
}
