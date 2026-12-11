/** Month-end checklist: what is left before a restaurant's fiscal month can be locked. Read only. */
import type { DbClaims } from "../../db.js";
import { forbidden, notFound } from "../../lib/errors.js";
import { requireRestaurantRole } from "../shared/access.js";
import { inServiceTx, type ServiceTx } from "../shared/db.js";
import { closeRepository } from "./close.repository.js";
import { fiscalMonth, lastEndedMonth, lockStatus, open, vatReturnStatus } from "./close.rules.js";
import type { Checklist, ChecklistQuery, CheckRow } from "./close.schema.js";

const CENT = 0.005;
const round2 = (n: number) => Math.round(n * 100) / 100;

export async function getChecklist(q: ChecklistQuery, claims: DbClaims & { sub: string }): Promise<Checklist> {
  return inServiceTx(claims, async (t) => {
    const access = await requireRestaurantRole(t.tx, claims.sub, q.restaurantId, ["owner", "manager", "accountant"]);
    const branchId = q.branch && q.branch !== "all" ? q.branch : null;
    if (branchId && !(await closeRepository(t).branchInRestaurant(q.restaurantId, branchId, claims.sub))) {
      throw forbidden("You do not have access to this branch", "branch_forbidden");
    }
    return buildChecklist(t, { restaurantId: q.restaurantId, tenantId: access.tenantId, branchId, month: q.month });
  });
}

/**
 * The whole restaurant's checklist for the last fiscal month that has ended, for server jobs that
 * run without a signed-in user (the accountant-pending-alerts email). Callers decide who may see it.
 */
export async function restaurantChecklist(restaurantId: string): Promise<Checklist> {
  return inServiceTx({ role: "service_role" }, async (t) => {
    const [r] = await t.tx<{ tenant_id: string | null }[]>`select tenant_id from public.restaurants where id = ${restaurantId}`;
    if (!r?.tenant_id) throw notFound("Restaurant not found", "restaurant_not_found");
    return buildChecklist(t, { restaurantId, tenantId: r.tenant_id, branchId: null });
  });
}

async function buildChecklist(t: ServiceTx, q: { restaurantId: string; tenantId: string; branchId: string | null; month?: string }): Promise<Checklist> {
  const repo = closeRepository(t);
  const branchId = q.branchId;
  const { timezone, today, start_day } = await repo.settings(q.restaurantId);
  const month = q.month ?? lastEndedMonth(today, start_day);
  const { start, end } = fiscalMonth(month, start_day);
  const p = { restaurantId: q.restaurantId, tenantId: q.tenantId, branchId, start, end };

  const sum = (key: CheckRow["key"], s: { n: number; amount: number }, fixUrl: string): CheckRow =>
    ({ key, status: open(s.n), count: s.n, amount: round2(s.amount), fixUrl });
  const card = round2(await repo.cardClearing(p));
  const stock = await repo.stockCounts(p);
  const vat = vatReturnStatus(await repo.vatReturns(q.restaurantId), end);
  const vatOk = ["submitted", "paid", "not_due"].includes(vat);
  const difference = round2(await repo.trialBalanceDifference(p));
  const unlocked = await repo.unlockedDays(p);
  const ended = end < today;

  const checks: CheckRow[] = [
    sum("days_without_end_of_day", await repo.daysWithoutEndOfDay(p), "/sales"),
    sum("days_end_of_day_open", await repo.endOfDayOpen(p, today), "/sales"),
    sum("closed_days_not_posted", await repo.closedNotPosted(p), "/daily-profit"),
    sum("journals_pending_approval", await repo.journalsPending(p), "/accounting?tab=ledger"),
    sum("expenses_pending", await repo.expensesPending(p), "/expenses"),
    sum("vat_splits_pending", await repo.vatSplitsPending(p), "/expenses/pending-vat-split"),
    { key: "card_clearing_outstanding", status: Math.abs(card) > CENT ? "todo" : "ok", count: Math.abs(card) > CENT ? 1 : 0, amount: card, fixUrl: "/accounting/card-settlement-clearing" },
    { key: "stock_count_posted", status: stock ? "ok" : "todo", count: stock ? 0 : 1, amount: null, fixUrl: "/cogs-trueup" },
    sum("overhead_accrual_posted", await repo.overheadMissing(p), "/accounting/daily-overhead"),
    sum("payroll_not_posted", await repo.payrollNotPosted(p), "/staff/payroll-journal"),
    { key: "vat_return", status: vatOk ? "ok" : "todo", count: vatOk ? 0 : 1, amount: null, fixUrl: "/reports/vat-return", detail: vat },
    { key: "trial_balance", status: Math.abs(difference) > CENT ? "blocked" : "ok", count: Math.abs(difference) > CENT ? 1 : 0, amount: difference, fixUrl: "/reports/trial-balance" },
  ];
  checks.push({ key: "period_locked", status: lockStatus(unlocked === 0, ended, checks), count: unlocked, amount: null, fixUrl: "/accounting?tab=period-close" });

  return { month, periodStart: start, periodEnd: end, periodEnded: ended, timezone, branchId, checks, pipeline: await repo.pipeline(p, timezone) };
}
