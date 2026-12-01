import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { REPORTS_TABS, resolveReportsTab } from "@/lib/reportsTabs";
import en from "@/i18n/locales/en.json";

const all = { advanced: true, branches: true, comparison: true };

describe("resolveReportsTab", () => {
  it.each(REPORTS_TABS)("opens %s when it is available", (tab) => {
    expect(resolveReportsTab(tab, all)).toBe(tab);
  });

  it("falls back to overview when missing or unknown", () => {
    expect(resolveReportsTab(null, all)).toBe("overview");
    expect(resolveReportsTab("nope", all)).toBe("overview");
  });

  it("falls back to overview when the tab is not available", () => {
    expect(resolveReportsTab("pl", { ...all, advanced: false })).toBe("overview");
    expect(resolveReportsTab("branches", { ...all, branches: false })).toBe("overview");
    expect(resolveReportsTab("comparison", { ...all, comparison: false })).toBe("overview");
    expect(resolveReportsTab("sales", { advanced: false, branches: false, comparison: false })).toBe("sales");
  });
});

describe("the Reports hub labels no operational figure as profit", () => {
  const { checkSource } = createRequire(import.meta.url)(resolve(process.cwd(), "scripts/check-finance-i18n.cjs")) as {
    checkSource: (source: string) => { kind: string; text: string }[];
  };
  const files = [
    "src/pages/Reports.tsx",
    ...["AdvancedReportMetrics", "CostBreakdownChart", "TopPerformersTable", "CategoryMarginReport", "BranchComparisonReport",
      "BranchShiftSummaryReport", "ComparisonChart", "KPIComparison"].map((c) => `src/components/reports/${c}.tsx`),
  ];

  it.each(files)("%s", (file) => {
    const source = readFileSync(resolve(process.cwd(), file), "utf8");
    const shown = checkSource(source).filter((f) => f.kind === "text").map((f) => f.text);
    const labels = [...source.matchAll(/\b(?:name|label|title): "([^"]+)"/g)].map((m) => m[1]);
    expect([...shown, ...labels].filter((text) => /profit/i.test(text))).toEqual([]);
  });

  it("in its translated labels", () => {
    const { hint, ...labels } = en.app.reports.operational;
    expect(Object.values(labels).filter((text) => /profit/i.test(text))).toEqual([]);
    expect(hint).toContain("ledger");
  });
});
