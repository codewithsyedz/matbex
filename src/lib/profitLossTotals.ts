/**
 * Totals of the ledger P&L (get_profit_loss_by_branch), converted into one currency. Shared by
 * the Profit & Loss report and the Finance Dashboard, so both show the same figures.
 */
export interface ProfitLossGroupTotals {
  currencyCode: string;
  revenue: number;
  cogs: number;
  grossProfit: number;
  expenses: number;
  netProfit: number;
}

export interface ProfitLossTotals {
  revenue: number;
  cogs: number;
  grossProfit: number;
  expenses: number;
  netProfit: number;
  /** Percent of revenue; 0 when there is no revenue. */
  grossMargin: number;
  netMargin: number;
}

export function consolidateProfitLoss(
  groups: ProfitLossGroupTotals[],
  convert: (amount: number, fromCurrency: string) => number,
): ProfitLossTotals {
  const total = (field: "revenue" | "cogs" | "grossProfit" | "expenses" | "netProfit") =>
    groups.reduce((sum, group) => sum + convert(group[field], group.currencyCode), 0);
  const revenue = total("revenue");
  const grossProfit = total("grossProfit");
  const netProfit = total("netProfit");
  return {
    revenue,
    cogs: total("cogs"),
    grossProfit,
    expenses: total("expenses"),
    netProfit,
    grossMargin: revenue !== 0 ? (grossProfit / revenue) * 100 : 0,
    netMargin: revenue !== 0 ? (netProfit / revenue) * 100 : 0,
  };
}

/** Sales recorded at the POS that are not in the books yet, from the month-end checklist rows. */
export function notYetBooked(checks: { key: string; amount: number | null }[]): number {
  const keys = ["days_without_end_of_day", "days_end_of_day_open", "closed_days_not_posted"];
  const sum = checks.filter((c) => keys.includes(c.key)).reduce((s, c) => s + (c.amount ?? 0), 0);
  return Math.round(sum * 100) / 100;
}
