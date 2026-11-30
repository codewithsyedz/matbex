import { test } from "node:test";
import { deepStrictEqual, strictEqual } from "node:assert/strict";
import { fiscalMonth, lastEndedMonth, lockStatus, vatReturnStatus } from "./close.rules.js";

test("fiscal months follow the start day, across year end and February", () => {
  deepStrictEqual(fiscalMonth("2026-11", 1), { start: "2026-11-01", end: "2026-11-30" });
  deepStrictEqual(fiscalMonth("2026-12", 26), { start: "2026-12-26", end: "2027-01-25" });
  deepStrictEqual(fiscalMonth("2028-02", 1), { start: "2028-02-01", end: "2028-02-29" });
});
test("the default month is the last one that ended", () => {
  strictEqual(lastEndedMonth("2026-12-01", 1), "2026-11");
  strictEqual(lastEndedMonth("2027-01-10", 1), "2026-12");
  strictEqual(lastEndedMonth("2026-12-25", 26), "2026-10"); // 26 Nov – 25 Dec is still running
  strictEqual(lastEndedMonth("2026-12-26", 26), "2026-11");
});
test("VAT return: filed, missing, or not due yet", () => {
  const q3 = { start: "2026-07-01", end: "2026-09-30", status: "paid" };
  const nov = { start: "2026-11-01", end: "2026-11-30", status: "draft" };
  strictEqual(vatReturnStatus([], "2026-12-31"), "missing");
  strictEqual(vatReturnStatus([q3], "2026-11-30"), "not_due"); // quarterly, ends in December
  strictEqual(vatReturnStatus([q3], "2026-09-30"), "paid");
  strictEqual(vatReturnStatus([nov], "2026-11-30"), "draft");
  strictEqual(vatReturnStatus([{ start: "2026-10-01", end: "2026-10-31", status: "paid" }], "2026-11-30"), "missing"); // monthly
});
test("the lock row is blocked until the month has ended and the rest is ok", () => {
  const row = (status: "ok" | "todo") => ({ key: "trial_balance" as const, status, count: 0, amount: null, fixUrl: "/" });
  strictEqual(lockStatus(true, false, [row("todo")]), "ok");
  strictEqual(lockStatus(false, true, [row("ok")]), "todo");
  strictEqual(lockStatus(false, true, [row("todo")]), "blocked");
  strictEqual(lockStatus(false, false, [row("ok")]), "blocked");
});
