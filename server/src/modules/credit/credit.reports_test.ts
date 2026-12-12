import { test } from "node:test";
import { deepStrictEqual, strictEqual } from "node:assert/strict";
import { ageCustomers, buildStatement, type StatementEvent } from "./credit.reports.js";

test("aging: credits pay the oldest items first; the rest is bucketed by age", () => {
  const rows = ageCustomers([
    { customerId: "c1", date: "2026-08-01", amount: 300 }, // 120 days old
    { customerId: "c1", date: "2026-10-15", amount: 200 }, // 45 days
    { customerId: "c1", date: "2026-11-20", amount: 100 }, // 9 days
    { customerId: "c1", date: "2026-11-25", amount: -350 }, // payment / credit
  ], "2026-11-29");
  strictEqual(rows.length, 1);
  deepStrictEqual(rows[0].buckets, { current: 100, d31_60: 150, d61_90: 0, d90_plus: 0 });
  strictEqual(rows[0].total, 250);
  strictEqual(rows[0].oldestOpenDate, "2026-10-15");
  strictEqual(rows[0].unappliedCredit, 0);
});

test("aging: bucket edges at 30/31, 60/61, 90/91 days; overpayment shows as unapplied credit", () => {
  const rows = ageCustomers([
    { customerId: "a", date: "2026-10-30", amount: 1 }, // 30 days
    { customerId: "a", date: "2026-10-29", amount: 2 }, // 31
    { customerId: "a", date: "2026-09-30", amount: 4 }, // 60
    { customerId: "a", date: "2026-09-29", amount: 8 }, // 61
    { customerId: "a", date: "2026-08-31", amount: 16 }, // 90
    { customerId: "a", date: "2026-08-30", amount: 32 }, // 91
    { customerId: "b", date: "2026-11-01", amount: 10 },
    { customerId: "b", date: "2026-11-02", amount: -25 },
  ], "2026-11-29");
  const a = rows.find((r) => r.customerId === "a")!;
  deepStrictEqual(a.buckets, { current: 1, d31_60: 6, d61_90: 24, d90_plus: 32 });
  const b = rows.find((r) => r.customerId === "b")!;
  strictEqual(b.total, 0);
  strictEqual(b.unappliedCredit, 15);
});

test("statement: opening balance from earlier events, running balance, totals", () => {
  const ev = (date: string, kind: StatementEvent["kind"], amount: number): StatementEvent =>
    ({ date, kind, amount, reference: null, description: null, at: `${date}T10:00:00Z` });
  const s = buildStatement([
    ev("2026-10-05", "sale", 120),
    ev("2026-10-20", "sale_payment", -20),
    ev("2026-11-02", "sale", 80),
    ev("2026-11-10", "invoice_payment", -150),
    ev("2026-11-12", "debit", 15),
    ev("2026-12-01", "sale", 999),
  ], "2026-11-01", "2026-11-30");
  strictEqual(s.openingBalance, 100);
  deepStrictEqual(s.lines.map((l) => l.balance), [180, 30, 45]);
  strictEqual(s.charges, 95);
  strictEqual(s.payments, 150);
  strictEqual(s.closingBalance, 45);
});
