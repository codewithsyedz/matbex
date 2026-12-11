import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { consolidateProfitLoss, notYetBooked } from "@/lib/profitLossTotals";

const group = (currencyCode: string, revenue: number, cogs: number, expenses: number) => ({
  currencyCode, revenue, cogs, grossProfit: revenue - cogs, expenses, netProfit: revenue - cogs - expenses,
});
const toSar = (amount: number, from: string) => (from === "USD" ? amount * 3.75 : amount);

describe("consolidateProfitLoss", () => {
  it("adds branches up in one currency and works out the margins", () => {
    const t = consolidateProfitLoss([group("SAR", 100, 0, 400), group("USD", 20, 5, 0)], toSar);
    expect(t).toEqual({ revenue: 175, cogs: 18.75, grossProfit: 156.25, expenses: 400, netProfit: -243.75, grossMargin: (156.25 / 175) * 100, netMargin: (-243.75 / 175) * 100 });
  });

  it("matches the staging ledger example: revenue 100, expenses 400, net -300", () => {
    expect(consolidateProfitLoss([group("SAR", 100, 0, 400)], toSar)).toMatchObject({ revenue: 100, netProfit: -300, netMargin: -300 });
  });

  it("gives zero margins without revenue", () => {
    expect(consolidateProfitLoss([], toSar)).toMatchObject({ revenue: 0, netProfit: 0, grossMargin: 0, netMargin: 0 });
  });
});

describe("notYetBooked", () => {
  it("adds sales with no End of Day, an open End of Day, or not posted", () => {
    expect(notYetBooked([
      { key: "days_without_end_of_day", amount: 10.1 },
      { key: "days_end_of_day_open", amount: 5 },
      { key: "closed_days_not_posted", amount: 20.2 },
      { key: "expenses_pending", amount: 999 },
      { key: "vat_return", amount: null },
    ])).toBe(35.3);
  });
});

describe("one source of truth", () => {
  const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

  it("the Finance Dashboard and the Profit & Loss report use the same ledger totals", () => {
    for (const page of ["src/pages/FinanceDashboard.tsx", "src/pages/ProfitLoss.tsx"]) {
      const source = read(page);
      expect(source).toContain("useProfitLossReport(");
      expect(source).toContain("consolidateProfitLoss(");
    }
    expect(read("src/pages/FinanceDashboard.tsx")).not.toContain("useMonthlyPL");
  });
});
