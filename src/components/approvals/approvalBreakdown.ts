import type { TFunction } from "i18next";

/**
 * "2 journal entries · 1 expense waiting for approval". Each count picks its own plural form;
 * Arabic uses a "label: count" form, which reads correctly for every number.
 */
export function approvalBreakdown(t: TFunction, count: { journals: number; expenses: number }): string {
  return t("app.approvals.breakdown", {
    journals: t("app.approvals.journalCount", { count: count.journals }),
    expenses: t("app.approvals.expenseCount", { count: count.expenses }),
  });
}
