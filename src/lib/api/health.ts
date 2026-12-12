/** Health checks overview: GET /api/v1/health/checks (server/src/modules/health). */
import { apiRequest } from "./http";

export type CheckStatus = "ok" | "attention" | "not_counted";
export interface HealthCheck {
  key: string;
  kind: "check" | "log";
  status: CheckStatus;
  count: number | null;
  window: string | null;
}

export const CHECK_PAGES: Record<string, string> = {
  sale_posting: "/reports/sale-posting-monitor",
  daily_reconciliation: "/reports/daily-reconciliation",
  price_reconciliation: "/reports/price-reconciliation",
  expense_ledger: "/reports/expense-ledger-reconciliation",
  ledger_mapping: "/reports/ledger-mapping",
  overhead_reconciliation: "/reports/overhead-reconciliation",
  supplier_ap_reconciliation: "/reports/supplier-ap-reconciliation",
  invoice_ledger: "/reports/invoice-ledger-reconciliation",
  installment_reconciliation: "/accounting/installment-reconciliation",
  posting_rule_audit: "/accounting/posting-rule-audit",
  overhead_audit: "/reports/overhead-audit",
  vat_audit: "/reports/vat-audit",
  supplier_ap_head_audit: "/reports/supplier-ap-head-audit",
  ap_audit_trail: "/reports/ap-audit-trail",
  reversal_audit: "/reports/reversal-audit",
};

export async function getHealthChecks(restaurantId: string, branch: string | null) {
  const params = new URLSearchParams({ restaurantId, ...(branch ? { branch } : {}) });
  const { data } = await apiRequest<{ checks: HealthCheck[] }>(`/health/checks?${params}`);
  return data.checks;
}
