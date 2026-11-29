import { test } from "node:test";
import { notStrictEqual, strictEqual, deepStrictEqual } from "node:assert/strict";
import { fingerprintRows } from "./bank.fingerprint.js";

const row = (o: Partial<{ date: string; amount: number; description: string | null; reference: string | null; balance: number | null }> = {}) =>
  ({ date: "2026-11-01", amount: 100, description: "POS SETTLEMENT", reference: null, balance: null, ...o });

test("the same file twice gives the same fingerprints", () => {
  const file = [row(), row({ amount: -50, description: "STC BILL" })];
  deepStrictEqual(fingerprintRows(file), fingerprintRows(file));
});

test("two identical lines in one file are kept apart, and re-import still matches them", () => {
  const [a, b] = fingerprintRows([row(), row()]);
  notStrictEqual(a, b);
  deepStrictEqual(fingerprintRows([row(), row()]), [a, b]);
});

test("whitespace and case in text do not change the key; amount, date and balance do", () => {
  const [base] = fingerprintRows([row()]);
  strictEqual(fingerprintRows([row({ description: "  pos   settlement " })])[0], base);
  strictEqual(fingerprintRows([row({ amount: 100.004 })])[0], base);
  notStrictEqual(fingerprintRows([row({ amount: 100.01 })])[0], base);
  notStrictEqual(fingerprintRows([row({ date: "2026-11-02" })])[0], base);
  notStrictEqual(fingerprintRows([row({ balance: 5000 })])[0], base);
});
