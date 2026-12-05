/** Month-end checklist rules (pure; data comes from close.repository.ts). Dates are yyyy-mm-dd. */
import type { CheckRow, CheckStatus } from "./close.schema.js";

const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);

/** The fiscal month starting in `month`. month_start_day is 1–28 (database check). */
export function fiscalMonth(month: string, startDay: number) {
  const [y, m] = month.split("-").map(Number);
  return { start: iso(y, m - 1, startDay), end: iso(y, m, startDay - 1) };
}

/** Month of the last fiscal month that ended before `today`. Same months as getFiscalMonthRange in the web app. */
export function lastEndedMonth(today: string, startDay: number) {
  const [y, m, d] = today.split("-").map(Number);
  return iso(y, m - 1 - (d >= startDay ? 1 : 2), 1).slice(0, 7);
}

export interface VatReturnRow { start: string; end: string; status: string }
/**
 * The return covering the month's last day, or whether one is due. VAT periods are calendar months
 * or quarters. With no return for the period, the length of the latest earlier one says which is
 * filed (quarter when there is none); a period that ends after the month is not due yet.
 */
export function vatReturnStatus(returns: VatReturnRow[], monthEnd: string): string {
  const covering = returns.filter((r) => r.start <= monthEnd && r.end >= monthEnd);
  if (covering.length) return covering.find((r) => r.status === "submitted" || r.status === "paid")?.status ?? covering[0].status;
  const [y, m] = monthEnd.split("-").map(Number);
  const earlier = returns.filter((r) => r.end < monthEnd).sort((a, b) => b.end.localeCompare(a.end))[0];
  const monthly = earlier != null && Date.parse(earlier.end) - Date.parse(earlier.start) < 45 * 86_400_000;
  const vatEnd = monthly ? iso(y, m, 0) : iso(y, Math.ceil(m / 3) * 3, 0);
  return vatEnd > monthEnd ? "not_due" : "missing";
}

export const open = (n: number): CheckStatus => (n > 0 ? "todo" : "ok");

/** Locked is ok; otherwise to do, or blocked while the month runs or another check is open. */
export function lockStatus(locked: boolean, ended: boolean, others: CheckRow[]): CheckStatus {
  if (locked) return "ok";
  return ended && others.every((c) => c.status === "ok") ? "todo" : "blocked";
}
