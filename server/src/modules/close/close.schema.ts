/**
 * Month-end checklist contract: GET /api/v1/close/checklist
 *
 * `month` is the fiscal month that STARTS in that calendar month (fiscal_settings.month_start_day);
 * without it, the last fiscal month that has ended in the restaurant's timezone. Amounts are in
 * the restaurant's base currency. `status`: ok = nothing to do, todo = work to do, blocked =
 * can't be settled on its own screen (books out of balance, or locking while other rows are open).
 */
const uuid = { type: "string", format: "uuid" } as const;

export const checklistQuery = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId"],
  properties: {
    restaurantId: uuid,
    month: { type: "string", pattern: "^20\\d{2}-(0[1-9]|1[0-2])$" },
    /** One branch; omitted or "all" = the whole restaurant. */
    branch: { anyOf: [uuid, { type: "string", const: "all" }] },
  },
} as const;
export interface ChecklistQuery {
  restaurantId: string;
  month?: string;
  branch?: string;
}

export const CHECK_KEYS = [
  "days_without_end_of_day", "days_end_of_day_open", "closed_days_not_posted", "journals_pending_approval", "expenses_pending", "vat_splits_pending",
  "card_clearing_outstanding", "stock_count_posted", "overhead_accrual_posted", "payroll_not_posted", "vat_return",
  "trial_balance", "period_locked",
] as const;
export type CheckKey = (typeof CHECK_KEYS)[number];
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
