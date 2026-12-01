/**
 * Month-end checklist: GET /api/v1/close/checklist (server/src/modules/close). The month is the
 * fiscal month starting in that calendar month; without it, the last one that has ended.
 */
import { apiRequest } from "./http";

export type CheckKey = (typeof CHECK_KEYS)[number];
export const CHECK_KEYS = [
  "days_without_end_of_day", "days_end_of_day_open", "closed_days_not_posted", "journals_pending_approval", "expenses_pending", "vat_splits_pending",
  "card_clearing_outstanding", "stock_count_posted", "overhead_accrual_posted", "payroll_not_posted", "vat_return",
  "trial_balance", "period_locked",
] as const;
export type CheckStatus = "ok" | "todo" | "blocked";

export interface CheckRow {
  key: CheckKey;
  status: CheckStatus;
  /** How many items are behind the row (0 when ok). */
  count: number;
  /** Money behind the row; null when the check has no amount. */
  amount: number | null;
  fixUrl: string;
  /** vat_return only: draft | ready | submitted | paid | missing | not_due. */
  detail?: string;
}
export interface PipelineDay {
  date: string;
  branchId: string | null;
  posTotal: number;
  /** "none" = POS sales but no End of Day, or a day with neither. */
  endOfDay: "none" | "open" | "closed";
  endOfDayTotal: number | null;
  posted: boolean;
  approved: boolean;
}
export interface Checklist {
  month: string;
  periodStart: string;
  periodEnd: string;
  /** False while the fiscal month is still running. */
  periodEnded: boolean;
  timezone: string;
  branchId: string | null;
  checks: CheckRow[];
  pipeline: PipelineDay[];
}

export async function getCloseChecklist(input: { restaurantId: string; month?: string; branch?: string | null }) {
  const q = new URLSearchParams({ restaurantId: input.restaurantId });
  if (input.month) q.set("month", input.month);
  if (input.branch) q.set("branch", input.branch);
  const { data } = await apiRequest<Checklist>(`/close/checklist?${q}`);
  return data;
}
