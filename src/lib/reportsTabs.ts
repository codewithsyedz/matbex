export const REPORTS_TABS = [
  "overview", "financial", "pl", "analysis", "margins", "sales", "expenses", "shifts", "branches", "comparison",
] as const;
export type ReportsTab = (typeof REPORTS_TABS)[number];

const ADVANCED_TABS: ReportsTab[] = ["financial", "pl", "analysis", "margins"];

/** The Reports hub tab to show for `?tab=`; Overview when it is missing, unknown or not available. */
export function resolveReportsTab(
  requested: string | null,
  available: { advanced: boolean; branches: boolean; comparison: boolean },
): ReportsTab {
  const tab = REPORTS_TABS.find((t) => t === requested);
  if (!tab) return "overview";
  if (ADVANCED_TABS.includes(tab) && !available.advanced) return "overview";
  if (tab === "branches" && !available.branches) return "overview";
  if (tab === "comparison" && !available.comparison) return "overview";
  return tab;
}
