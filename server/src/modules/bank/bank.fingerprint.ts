/**
 * Statement row fingerprints: the key that makes re-importing a statement (or an overlapping
 * one) add only new lines. Built from date, amount, description, reference and running balance,
 * plus the row's position among identical rows in the same file, so two genuine identical lines
 * on one day (e.g. two transfers of the same amount) are both kept.
 */
import { createHash } from "node:crypto";
import { roundMoney } from "../../../../src/lib/vatInclusive.ts";
import type { StatementRowInput } from "./bank.schema.js";

const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim().toLowerCase();

export function fingerprintRows(rows: StatementRowInput[]) {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = [r.date, roundMoney(r.amount).toFixed(2), norm(r.description), norm(r.reference),
      r.balance == null ? "" : roundMoney(r.balance).toFixed(2)].join("|");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return createHash("sha256").update(`${base}|${n}`).digest("hex");
  });
}
