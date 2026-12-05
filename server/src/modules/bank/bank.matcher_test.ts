import { test } from "node:test";
import { deepStrictEqual, strictEqual } from "node:assert/strict";
import { suggestCardPayout, suggestMatches, type MatcherLedgerLine, type MatcherStatementLine } from "./bank.matcher.js";

const s = (id: string, txn_date: string, amount: number, description: string | null = null, reference: string | null = null): MatcherStatementLine =>
  ({ id, txn_date, amount, description, reference });
const l = (id: string, transaction_date: string, amount: number, o: Partial<MatcherLedgerLine> = {}): MatcherLedgerLine =>
  ({ id, transaction_date, amount, description: null, reference_type: "expense", batch_reference: null, ...o });

test("reference beats everything; the reference must be in the statement text and the amount equal", () => {
  const out = suggestMatches(
    [s("s1", "2026-11-03", -1150, "SADAD PAYMENT EXPPAY-2026-0042")],
    [l("l1", "2026-11-01", -1150, { batch_reference: "EXPPAY-2026-0042" }), l("l2", "2026-11-03", -1150)],
  );
  strictEqual(out.length, 1);
  strictEqual(out[0].rule, "reference");
  deepStrictEqual(out[0].ledgerLineIds, ["l1"]);
  strictEqual(out[0].exact, true);
});

test("same amount: same day first, then within the window, only when unique both ways", () => {
  const out = suggestMatches(
    [s("s1", "2026-11-05", -200), s("s2", "2026-11-09", -75), s("s3", "2026-11-10", -50), s("s4", "2026-11-10", -50)],
    [l("l1", "2026-11-05", -200), l("l2", "2026-11-06", -75), l("l3", "2026-11-09", -50)],
  );
  deepStrictEqual(out.map((x) => [x.rule, x.statementLineIds[0], x.ledgerLineIds[0]]), [["same_day", "s1", "l1"], ["window", "s2", "l2"]]);
  // s3/s4 are two identical statement lines for one book entry: ambiguous, so no suggestion.
});

test("card payout: consecutive days of sales minus a fee within the limit", () => {
  const out = suggestMatches(
    [s("p1", "2026-11-04", 2910, "MADA POS SETTLEMENT")],
    [
      l("a", "2026-11-01", 1000, { reference_type: "sale" }),
      l("b", "2026-11-02", 1000, { reference_type: "sale" }),
      l("c", "2026-11-03", 1000, { reference_type: "sale" }),
      l("x", "2026-11-02", 1000, { reference_type: "expense" }),
    ],
  );
  strictEqual(out.length, 1);
  strictEqual(out[0].rule, "card_payout");
  deepStrictEqual(out[0].ledgerLineIds.sort(), ["a", "b", "c"]);
  strictEqual(out[0].difference, -90);
  strictEqual(out[0].exact, false);
  strictEqual(out[0].reason.fee_pct, 3);
});

test("card payout over the fee limit is not suggested", () => {
  const out = suggestMatches([s("p1", "2026-11-02", 900)], [l("a", "2026-11-01", 1000, { reference_type: "sale" })], { feePct: 0.03 });
  strictEqual(out.length, 0);
});

test("name: same amount and a shared distinctive word; generic words don't count", () => {
  const out = suggestMatches(
    [s("s1", "2026-11-10", -640, "TRANSFER TO AZIZIA CENTRAL MARKET"), s("s2", "2026-11-11", -300, "BANK TRANSFER PAYMENT")],
    [
      l("l1", "2026-11-04", -640, { description: "Supplier payment - Azizia" }),
      l("l2", "2026-11-04", -640, { description: "Rent" }),
      l("l3", "2026-11-02", -300, { description: "Payment transfer" }),
      l("l4", "2026-11-03", -300, { description: "Other payment transfer" }),
    ],
  );
  strictEqual(out.length, 1);
  strictEqual(out[0].rule, "name");
  deepStrictEqual([out[0].statementLineIds[0], out[0].ledgerLineIds[0], out[0].reason.word], ["s1", "l1", "azizia"]);
});


test("card payout from the clearing account: consecutive uncleared days, smallest fee, per branch when it fits", () => {
  const days = [
    { date: "2026-11-01", branchId: "A", gross: 1000 },
    { date: "2026-11-02", branchId: "A", gross: 1500 },
    { date: "2026-11-02", branchId: "B", gross: 800 },
    { date: "2026-11-03", branchId: "A", gross: 700 },
  ];
  const s = suggestCardPayout(2425, "2026-11-03", days)!; // A: 1 + 2 Nov = 2500 gross, fee 75 (3%)
  deepStrictEqual([s.branchId, s.periodFrom, s.periodTo, s.gross, s.fee, s.feePct], ["A", "2026-11-01", "2026-11-02", 2500, 75, 3]);
  const exact = suggestCardPayout(700, "2026-11-04", days)!; // A on 3 Nov, no fee
  deepStrictEqual([exact.periodFrom, exact.fee], ["2026-11-03", 0]);
  strictEqual(suggestCardPayout(100, "2026-11-04", days), null);
  strictEqual(suggestCardPayout(-50, "2026-11-04", days), null);
});
