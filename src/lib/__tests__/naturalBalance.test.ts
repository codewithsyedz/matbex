import { describe, expect, it } from "vitest";
import { accountTypeTotals, naturalBalance } from "@/lib/naturalBalance";

describe("naturalBalance", () => {
  it.each(["revenue", "liability", "equity"])("shows a %s credit balance as positive", (type) => {
    expect(naturalBalance(type, -100)).toBe(100);
    expect(naturalBalance(type, 40)).toBe(-40);
  });

  it.each(["asset", "expense", "cogs"])("shows a %s debit balance as positive", (type) => {
    expect(naturalBalance(type, 100)).toBe(100);
    expect(naturalBalance(type, -285)).toBe(-285);
  });

  it("never returns negative zero", () => {
    expect(Object.is(naturalBalance("revenue", 0), 0)).toBe(true);
  });
});

describe("accountTypeTotals", () => {
  const accounts = [
    { id: "cash", account_type: "asset", balance: -285 },
    { id: "vat", account_type: "liability", balance: -3465 },
    { id: "sales", account_type: "revenue", balance: -150 },
    { id: "refunds", account_type: "revenue", balance: 50 },
    { id: "rent", account_type: "expense", balance: null },
  ];

  it("turns stored debit-minus-credit balances into natural-sign totals", () => {
    expect(accountTypeTotals(accounts)).toEqual({
      asset: -285,
      liability: 3465,
      revenue: 100,
      expense: 0,
    });
  });

  it("uses one branch's lines instead of stored balances, with the same signs", () => {
    const lines = [
      { account_id: "cash", debit: 115, credit: null },
      { account_id: "sales", debit: null, credit: 100 },
      { account_id: "vat", debit: 0, credit: 15 },
      { account_id: "inactive", debit: 999, credit: 0 },
    ];
    expect(accountTypeTotals(accounts, lines)).toEqual({ asset: 115, revenue: 100, liability: 15 });
  });

  it("returns no totals for a branch with no lines", () => {
    expect(accountTypeTotals(accounts, [])).toEqual({});
  });
});
