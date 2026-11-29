/**
 * Match suggestions for one bank account (docs/plans/bank-reconciliation.md, phase 2). Pure: takes
 * the unmatched statement lines and unmatched book entries, returns suggested matches. Nothing is
 * matched without a person; rules 1–3 (no difference) can be confirmed in bulk.
 *
 * Rules, in priority order; each line is used at most once:
 *  1 reference   statement description/reference contains the book entry's reference (≥ 4 chars), same amount
 *  2 same_day    same amount, same day, the only candidate on both sides
 *  3 window      same amount within ±windowDays, the only candidate on both sides
 *  4 card_payout a statement credit = consecutive days of card sales minus a fee of at most feePct
 *  5 name        same amount within ±10 days and the descriptions share a distinctive word
 */
export interface MatcherStatementLine {
  id: string;
  txn_date: string;
  description: string | null;
  reference: string | null;
  amount: number;
}

export interface MatcherLedgerLine {
  id: string;
  transaction_date: string;
  description: string | null;
  reference_type: string | null;
  batch_reference: string | null;
  amount: number;
}

export type Rule = "reference" | "same_day" | "window" | "card_payout" | "name";

export interface Suggestion {
  rule: Rule;
  /** True for rules 1–3: equal totals, safe to confirm in bulk. */
  exact: boolean;
  statementLineIds: string[];
  ledgerLineIds: string[];
  statementTotal: number;
  ledgerTotal: number;
  /** statementTotal − ledgerTotal (negative for a card fee). */
  difference: number;
  /** Machine-readable reason for the UI: days apart, matching word or reference, fee %. */
  reason: { days?: number; word?: string; reference?: string; days_covered?: number; fee_pct?: number };
}

export interface MatcherOptions {
  windowDays?: number;
  /** Largest card fee accepted for rule 4, as a fraction (0.03 = 3%). */
  feePct?: number;
}

const cents = (n: number) => Math.round(n * 100);
const dayNum = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
const fold = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Words that say nothing about who the money is from or to. */
const STOP = new Set([
  "transfer", "payment", "pos", "mada", "visa", "card", "settlement", "deposit", "withdrawal", "charge", "charges", "fee",
  "fees", "bank", "sar", "riyal", "online", "sadad", "from", "with", "invoice", "purchase", "expense", "sale", "sales",
  "daily", "cash", "credit", "debit", "account", "ref", "reference", "trf", "incoming", "outgoing", "local", "the", "and",
]);
const words = (s: string | null | undefined) =>
  new Set(fold(s).split(" ").filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)));

const CARD_TYPES = new Set(["sale", "daily_sales", "card_sale", "sale_card"]);

export function suggestMatches(
  statement: MatcherStatementLine[],
  ledger: MatcherLedgerLine[],
  opts: MatcherOptions = {},
): Suggestion[] {
  const windowDays = opts.windowDays ?? 5;
  const feePct = opts.feePct ?? 0.03;
  const usedS = new Set<string>();
  const usedL = new Set<string>();
  const out: Suggestion[] = [];
  const freeS = () => statement.filter((s) => !usedS.has(s.id));
  const freeL = () => ledger.filter((l) => !usedL.has(l.id));
  const take = (rule: Rule, s: MatcherStatementLine[], l: MatcherLedgerLine[], reason: Suggestion["reason"]) => {
    const st = s.reduce((a, x) => a + cents(x.amount), 0) / 100;
    const lt = l.reduce((a, x) => a + cents(x.amount), 0) / 100;
    s.forEach((x) => usedS.add(x.id));
    l.forEach((x) => usedL.add(x.id));
    const difference = (cents(st) - cents(lt)) / 100;
    out.push({
      rule, exact: difference === 0 && (rule === "reference" || rule === "same_day" || rule === "window"),
      statementLineIds: s.map((x) => x.id), ledgerLineIds: l.map((x) => x.id), statementTotal: st, ledgerTotal: lt, difference, reason,
    });
  };

  // 1. reference
  for (const s of freeS()) {
    const hay = fold(`${s.reference ?? ""} ${s.description ?? ""}`);
    const hit = freeL().find((l) => {
      const ref = fold(l.batch_reference);
      return ref.length >= 4 && cents(l.amount) === cents(s.amount) && hay.includes(ref);
    });
    if (hit) take("reference", [s], [hit], { reference: hit.batch_reference ?? undefined, days: Math.abs(dayNum(s.txn_date) - dayNum(hit.transaction_date)) });
  }

  // 2 and 3: same amount, unique both ways, same day first then within the window.
  for (const [rule, maxDays] of [["same_day", 0], ["window", windowDays]] as const) {
    const S = freeS();
    const L = freeL();
    const near = (a: string, b: string) => Math.abs(dayNum(a) - dayNum(b)) <= maxDays;
    for (const s of S) {
      if (usedS.has(s.id)) continue;
      const cands = L.filter((l) => !usedL.has(l.id) && cents(l.amount) === cents(s.amount) && near(l.transaction_date, s.txn_date));
      if (cands.length !== 1) continue;
      const back = S.filter((x) => !usedS.has(x.id) && cents(x.amount) === cents(cands[0].amount) && near(cands[0].transaction_date, x.txn_date));
      if (back.length !== 1) continue;
      take(rule, [s], cands, { days: Math.abs(dayNum(s.txn_date) - dayNum(cands[0].transaction_date)) });
    }
  }

  // 4. card payouts: runs of consecutive days of card sales, ending on or before the payout date.
  for (const s of freeS().filter((x) => x.amount > 0).sort((a, b) => a.txn_date.localeCompare(b.txn_date))) {
    const sales = freeL().filter((l) => l.amount > 0 && CARD_TYPES.has(l.reference_type ?? "")
      && dayNum(l.transaction_date) <= dayNum(s.txn_date) && dayNum(s.txn_date) - dayNum(l.transaction_date) <= windowDays);
    if (!sales.length) continue;
    const byDay = new Map<number, MatcherLedgerLine[]>();
    for (const l of sales) byDay.set(dayNum(l.transaction_date), [...(byDay.get(dayNum(l.transaction_date)) ?? []), l]);
    const days = [...byDay.keys()].sort((a, b) => a - b);
    let best: { lines: MatcherLedgerLine[]; fee: number; span: number } | null = null;
    for (let i = 0; i < days.length; i++) {
      let lines: MatcherLedgerLine[] = [];
      for (let j = i; j < days.length; j++) {
        if (j > i && days[j] !== days[j - 1] + 1) break; // consecutive days only
        lines = [...lines, ...byDay.get(days[j])!];
        const gross = lines.reduce((a, x) => a + cents(x.amount), 0);
        const fee = gross - cents(s.amount);
        if (fee > 0 && fee <= Math.round(gross * feePct) && (!best || fee < best.fee)) best = { lines, fee, span: j - i + 1 };
      }
    }
    if (best) {
      const gross = best.lines.reduce((a, x) => a + cents(x.amount), 0);
      take("card_payout", [s], best.lines, { days_covered: best.span, fee_pct: Math.round((best.fee / gross) * 10000) / 100 });
    }
  }

  // 5. same amount and a shared distinctive word (e.g. a supplier's name).
  for (const s of freeS()) {
    const sw = words(`${s.description ?? ""} ${s.reference ?? ""}`);
    if (!sw.size) continue;
    const hit = freeL().find((l) => cents(l.amount) === cents(s.amount)
      && Math.abs(dayNum(l.transaction_date) - dayNum(s.txn_date)) <= 10
      && [...words(l.description)].some((w) => sw.has(w)));
    if (hit) {
      const word = [...words(hit.description)].find((w) => sw.has(w));
      take("name", [s], [hit], { word, days: Math.abs(dayNum(s.txn_date) - dayNum(hit.transaction_date)) });
    }
  }

  return out;
}

/** One day of card takings still sitting in Card Settlements Receivable (1015). */
export interface UnclearedCardDay {
  date: string;
  branchId: string | null;
  gross: number;
}

export interface CardPayoutSuggestion {
  branchId: string | null;
  periodFrom: string;
  periodTo: string;
  gross: number;
  fee: number;
  feePct: number;
}

/**
 * Which uncleared card days a payout of `net` on `payoutDate` covers: a run of consecutive days
 * (one branch, or all branches together) ending on or before the payout, within `maxDays`, whose
 * gross less the payout is a fee of at most feePct. Smallest fee wins.
 */
export function suggestCardPayout(net: number, payoutDate: string, days: UnclearedCardDay[], feePct = 0.03, maxDays = 7): CardPayoutSuggestion | null {
  const target = cents(net);
  if (target <= 0) return null;
  const end = dayNum(payoutDate);
  const eligible = days.filter((d) => cents(d.gross) > 0 && dayNum(d.date) <= end && end - dayNum(d.date) <= maxDays);
  const groups = new Map<string, UnclearedCardDay[]>();
  for (const d of eligible) {
    groups.set(d.branchId ?? "", [...(groups.get(d.branchId ?? "") ?? []), d]);
    groups.set("*", [...(groups.get("*") ?? []), d]);
  }
  let best: CardPayoutSuggestion | null = null;
  for (const [key, list] of groups) {
    const byDay = new Map<number, number>();
    for (const d of list) byDay.set(dayNum(d.date), (byDay.get(dayNum(d.date)) ?? 0) + cents(d.gross));
    const keys = [...byDay.keys()].sort((a, b) => a - b);
    for (let i = 0; i < keys.length; i++) {
      let gross = 0;
      for (let j = i; j < keys.length; j++) {
        if (j > i && keys[j] !== keys[j - 1] + 1) break;
        gross += byDay.get(keys[j])!;
        const fee = gross - target;
        if (fee >= 0 && fee <= Math.round(gross * feePct) && (!best || fee < cents(best.fee))) {
          const iso = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
          best = {
            branchId: key === "*" ? null : key || null, periodFrom: iso(keys[i]), periodTo: iso(keys[j]),
            gross: gross / 100, fee: fee / 100, feePct: Math.round((fee / gross) * 10000) / 100,
          };
        }
      }
    }
  }
  return best;
}
