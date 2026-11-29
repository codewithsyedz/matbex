/**
 * Customer aging and statement of account (pure; data comes from credit.reports.repository.ts).
 *
 * Aging uses the same open items as customers.current_balance (recompute_customer_balance):
 * unpaid credit sales (what is still owed), manual debit/correction adjustments, less manual
 * credits/write-offs and payments on invoices with no sales linked. Credits are applied to the
 * oldest debits first, and what is left is bucketed by days since the item's date. The total
 * therefore equals the customer's balance.
 *
 * The statement lists every event with a running balance: credit sales (+), payments on invoices
 * and on sales (−), write-offs (−) and their reversals (+), manual debits (+) and credits (−).
 */
export interface OpenItem {
  customerId: string;
  date: string;
  /** + owed (sale remainder, debit adjustment); − credit (manual credit, write-off, unlinked invoice payment). */
  amount: number;
}

export type BucketKey = "current" | "d31_60" | "d61_90" | "d90_plus";
export const BUCKETS: { key: BucketKey; min: number; max: number | null }[] = [
  { key: "current", min: 0, max: 30 },
  { key: "d31_60", min: 31, max: 60 },
  { key: "d61_90", min: 61, max: 90 },
  { key: "d90_plus", min: 91, max: null },
];

export interface AgingRow {
  customerId: string;
  buckets: Record<BucketKey, number>;
  total: number;
  oldestOpenDate: string | null;
  /** Credits left after every debit is covered (shown as credit on account; the balance floors at 0). */
  unappliedCredit: number;
}

const cents = (n: number) => Math.round(n * 100);
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const bucketOf = (age: number): BucketKey => BUCKETS.find((b) => age >= b.min && (b.max == null || age <= b.max))?.key ?? "current";
const emptyBuckets = (): Record<BucketKey, number> => ({ current: 0, d31_60: 0, d61_90: 0, d90_plus: 0 });

export function ageCustomers(items: OpenItem[], asOf: string): AgingRow[] {
  const byCustomer = new Map<string, OpenItem[]>();
  for (const i of items) byCustomer.set(i.customerId, [...(byCustomer.get(i.customerId) ?? []), i]);
  const rows: AgingRow[] = [];
  for (const [customerId, list] of byCustomer) {
    const debits = list.filter((i) => cents(i.amount) > 0).sort((a, b) => a.date.localeCompare(b.date)).map((i) => ({ date: i.date, left: cents(i.amount) }));
    let credit = list.filter((i) => cents(i.amount) < 0).reduce((s, i) => s - cents(i.amount), 0);
    for (const d of debits) {
      const used = Math.min(d.left, credit);
      d.left -= used;
      credit -= used;
    }
    const buckets = emptyBuckets();
    let oldest: string | null = null;
    for (const d of debits) {
      if (d.left <= 0) continue;
      const k = bucketOf(Math.max(0, days(d.date, asOf)));
      buckets[k] += d.left;
      if (!oldest || d.date < oldest) oldest = d.date;
    }
    const total = Object.values(buckets).reduce((s, v) => s + v, 0);
    if (total === 0 && credit === 0) continue;
    rows.push({
      customerId,
      buckets: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, v / 100])) as Record<BucketKey, number>,
      total: total / 100,
      oldestOpenDate: oldest,
      unappliedCredit: credit / 100,
    });
  }
  return rows.sort((a, b) => b.total - a.total);
}

export interface StatementEvent {
  date: string;
  kind: "sale" | "invoice_payment" | "sale_payment" | "write_off" | "write_off_reversal" | "debit" | "credit";
  reference: string | null;
  description: string | null;
  /** + increases what the customer owes, − reduces it. */
  amount: number;
  /** Tie-breaker within a day (creation time). */
  at: string;
}

export interface StatementLine extends StatementEvent {
  debit: number;
  credit: number;
  balance: number;
}

export function buildStatement(events: StatementEvent[], from: string, to: string) {
  const sorted = [...events].sort((a, b) => a.date.localeCompare(b.date) || a.at.localeCompare(b.at));
  let running = sorted.filter((e) => e.date < from).reduce((s, e) => s + cents(e.amount), 0);
  const opening = running / 100;
  const lines: StatementLine[] = [];
  let charges = 0;
  let payments = 0;
  for (const e of sorted.filter((x) => x.date >= from && x.date <= to)) {
    const c = cents(e.amount);
    running += c;
    if (c > 0) charges += c; else payments -= c;
    lines.push({ ...e, debit: c > 0 ? c / 100 : 0, credit: c < 0 ? -c / 100 : 0, balance: running / 100 });
  }
  return { openingBalance: opening, charges: charges / 100, payments: payments / 100, closingBalance: running / 100, lines };
}
