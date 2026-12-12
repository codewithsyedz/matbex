/** Health checks overview (rules in health.schema.ts). Read only. */
import type { DbClaims } from "../../db.js";
import { forbidden } from "../../lib/errors.js";
import { requireRestaurantRole } from "../shared/access.js";
import { inServiceTx } from "../shared/db.js";
import { closeRepository } from "../close/close.repository.js";
import { healthRepository, type Scope } from "./health.repository.js";
import type { HealthCheck, HealthChecks, ChecksQuery } from "./health.schema.js";

/** Card order on the page; matches the check pages. */
const COUNTED = ["sale_posting", "daily_reconciliation", "price_reconciliation", "expense_ledger", "ledger_mapping", "overhead_reconciliation"] as const;
const NOT_COUNTED = ["supplier_ap_reconciliation", "invoice_ledger", "installment_reconciliation", "posting_rule_audit", "overhead_audit", "vat_audit"] as const;
const LOGS = ["supplier_ap_head_audit", "ap_audit_trail", "reversal_audit"] as const;

const counted = (key: string, n: number, window: string): HealthCheck =>
  ({ key, kind: "check", status: n > 0 ? "attention" : "ok", count: n, window });

export async function getHealthChecks(q: ChecksQuery, claims: DbClaims & { sub: string }): Promise<HealthChecks> {
  return inServiceTx(claims, async (t) => {
    await requireRestaurantRole(t.tx, claims.sub, q.restaurantId, ["owner", "manager", "accountant"]);
    const branchId = q.branch && q.branch !== "all" ? q.branch : null;
    if (branchId && !(await closeRepository(t).branchInRestaurant(q.restaurantId, branchId, claims.sub))) {
      throw forbidden("You do not have access to this branch", "branch_forbidden");
    }
    const repo = healthRepository(t);
    const s: Scope = { restaurantId: q.restaurantId, branchId, today: await repo.today(q.restaurantId) };
    const notPosted = await repo.expensesNotPosted(s);
    const values: Record<(typeof COUNTED)[number], HealthCheck> = {
      sale_posting: counted("sale_posting", await repo.salePosting(s), "all dates"),
      daily_reconciliation: counted("daily_reconciliation", await repo.dailyReconciliation(s), "last 30 days"),
      price_reconciliation: counted("price_reconciliation", await repo.priceReconciliation(s), "last 30 days"),
      expense_ledger: counted("expense_ledger", notPosted, "all dates"),
      ledger_mapping: counted("ledger_mapping", notPosted, "all dates"),
      overhead_reconciliation: counted("overhead_reconciliation", await repo.overheadNotPosted(s), "this month"),
    };
    return {
      checks: [
        ...COUNTED.map((k) => values[k]),
        ...NOT_COUNTED.map((key): HealthCheck => ({ key, kind: "check", status: "not_counted", count: null, window: null })),
        ...LOGS.map((key): HealthCheck => ({ key, kind: "log", status: "not_counted", count: null, window: null })),
      ],
    };
  });
}
