/**
 * Bank reconciliation, phases 1–2 (docs/plans/bank-reconciliation.md). Each call runs in one
 * transaction. Ledger entries are posted only through the ledger module (postJournalInTx): the
 * difference when matching (owner/manager) and an entry posted from a statement line (accountants'
 * go to the approval queue).
 *
 * - A bank account links one cash-or-bank chart account. Its statement starts at openingDate with
 *   openingBalance; ledger lines before that date are history and are not matched.
 * - Import: rows are de-duplicated by a fingerprint of (date, amount, description, reference,
 *   balance, nth identical row in the file), so re-importing a file or an overlapping one adds
 *   only new lines. Rows before the opening date or inside a signed-off period are rejected.
 * - Match: one or more statement lines with zero or more live ledger lines on the bank's chart
 *   account. The totals must be equal (statement + in / − out = ledger debit − credit); with no
 *   ledger lines the statement lines must net to zero (e.g. a bank error and its correction).
 * - Sign-off through a date: every statement line up to it is matched or ignored, the statement
 *   balance equals opening balance + imported lines, and statement balance − ignored lines +
 *   outstanding book entries = book balance. Afterwards nothing dated on or before that date can
 *   be matched, unmatched or ignored.
 */
import { badRequest, forbidden, HttpError, notFound } from "../../lib/errors.js";
import type { DbClaims } from "../../db.js";
import { inServiceTx, type ServiceTx } from "../shared/db.js";
import { requireRestaurantRole, type RestaurantRole } from "../shared/access.js";
import { bankRepository, type BankAccount } from "./bank.repository.js";
import { fingerprintRows } from "./bank.fingerprint.js";
import { suggestCardPayout, suggestMatches } from "./bank.matcher.js";
import { ledgerRepository } from "../ledger/ledger.repository.js";
import { postJournalInTx } from "../ledger/ledger.service.js";
import type {
  CardPayoutInput, CreateAccountInput, IgnoreInput, ImportInput, LinesQuery, MatchInput, PostFromLineInput, ReconcileInput, UpdateAccountInput,
} from "./bank.schema.js";
import { roundMoney, sumMoney } from "../../../../src/lib/vatInclusive.ts";

type Claims = DbClaims & { sub: string };
const BANK_ROLES: RestaurantRole[] = ["owner", "manager", "accountant"];
const conflict = (msg: string, code: string, details?: unknown) => new HttpError(409, msg, code, details);
const accountNotFound = () => notFound("Bank account not found", "bank_account_not_found");
const inReconciledPeriod = (through: string) =>
  conflict(`This is on or before ${through}, which is already reconciled.`, "period_reconciled", { reconciledThrough: through });


async function riyadhToday(t: ServiceTx, restaurantId: string) {
  const [r] = await t.tx<{ day: string }[]>`
    select ((now() at time zone coalesce(r.timezone, 'Asia/Riyadh'))::date)::text as day from public.restaurants r where r.id = ${restaurantId}`;
  return r.day;
}

async function loadAccount(repo: ReturnType<typeof bankRepository>, tenantId: string, id: string, lock = false) {
  const a = await repo.account(tenantId, id, lock);
  if (!a) throw accountNotFound();
  return a;
}

const afterReconciled = (a: BankAccount, day: string) => !a.reconciled_through || day > a.reconciled_through;

export async function listAccounts(restaurantId: string, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const access = await requireRestaurantRole(t.tx, claims.sub, restaurantId, BANK_ROLES);
    return { accounts: await bankRepository(t).listAccounts(access.tenantId) };
  });
}

export async function createAccount(input: CreateAccountInput, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, input.restaurantId, ["owner", "manager"]);
    const chart = await repo.chartAccount(access.tenantId, input.accountId);
    if (!chart) throw badRequest("Account not found in this business's chart of accounts", "account_invalid");
    if (!chart.is_active) throw badRequest("That account is inactive", "account_inactive");
    if (chart.account_type !== "asset" || !chart.cash_or_bank) {
      throw badRequest("Choose a cash or bank account from the chart of accounts", "not_a_bank_account");
    }
    if (input.branchId && !(await repo.branchInTenant(access.tenantId, input.branchId))) {
      throw badRequest("Branch does not belong to this business", "branch_invalid");
    }
    const id = await repo.insertAccount({
      tenantId: access.tenantId, accountId: input.accountId, name: input.name.trim(), bankName: input.bankName?.trim() || null,
      iban: input.iban?.replace(/\s+/g, "").toUpperCase() || null, branchId: input.branchId ?? null,
      openingBalance: roundMoney(input.openingBalance ?? 0), openingDate: input.openingDate, userId: claims.sub,
    });
    if (!id) throw conflict("This chart account already has a bank account", "account_already_linked");
    return { account: await repo.account(access.tenantId, id) };
  });
}

export async function updateAccount(id: string, input: UpdateAccountInput, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    // Saving the import column mapping is part of importing; other changes are owner/manager.
    const mappingOnly = input.columnMapping !== undefined && Object.keys(input).every((k) => k === "restaurantId" || k === "columnMapping");
    const roles: RestaurantRole[] = mappingOnly ? BANK_ROLES : ["owner", "manager"];
    const access = await requireRestaurantRole(t.tx, claims.sub, input.restaurantId, roles);
    await loadAccount(repo, access.tenantId, id, true);
    await repo.updateAccount(access.tenantId, id, {
      name: input.name?.trim(), bankName: input.bankName === undefined ? undefined : input.bankName?.trim() || null,
      iban: input.iban === undefined ? undefined : input.iban?.replace(/\s+/g, "").toUpperCase() || null,
      isActive: input.isActive, columnMapping: input.columnMapping,
    });
    return { account: await repo.account(access.tenantId, id) };
  });
}

export async function importStatement(id: string, input: ImportInput, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, input.restaurantId, BANK_ROLES);
    const account = await loadAccount(repo, access.tenantId, id, true);
    if (!account.is_active) throw conflict("This bank account is inactive", "account_inactive");

    const fingerprints = fingerprintRows(input.rows);
    const rejected: { row: number; reason: string }[] = [];
    const valid: Parameters<typeof repo.insertLines>[3] = [];
    input.rows.forEach((r, i) => {
      const amount = roundMoney(r.amount);
      if (amount === 0) return void rejected.push({ row: i + 1, reason: "zero_amount" });
      if (r.date < account.opening_date) return void rejected.push({ row: i + 1, reason: "before_opening_date" });
      if (!afterReconciled(account, r.date)) return void rejected.push({ row: i + 1, reason: "in_reconciled_period" });
      valid.push({
        date: r.date, valueDate: r.valueDate ?? null, description: r.description?.trim() || null, reference: r.reference?.trim() || null,
        amount, balance: r.balance == null ? null : roundMoney(r.balance), fingerprint: fingerprints[i],
      });
    });

    const importId = await repo.insertImport({ tenantId: access.tenantId, bankAccountId: id, fileName: input.fileName ?? null, userId: claims.sub });
    const added = await repo.insertLines(access.tenantId, id, importId, valid);
    const dates = valid.map((v) => v.date).sort();
    await repo.finishImport(importId, {
      periodFrom: dates[0] ?? null, periodTo: dates[dates.length - 1] ?? null, rows: input.rows.length,
      added, duplicates: valid.length - added, rejected: rejected.length,
    });
    return { importId, rows: input.rows.length, added, duplicates: valid.length - added, rejected: rejected.slice(0, 100), rejectedCount: rejected.length };
  });
}

export async function statementLines(id: string, q: LinesQuery, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, q.restaurantId, BANK_ROLES);
    await loadAccount(repo, access.tenantId, id);
    return { lines: await repo.statementLines(id, { status: q.status ?? "unmatched", from: q.from, to: q.to }) };
  });
}

export async function ledgerLines(id: string, q: LinesQuery, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, q.restaurantId, BANK_ROLES);
    const account = await loadAccount(repo, access.tenantId, id);
    return { lines: await repo.ledgerLines(access.tenantId, account.account_id, account.opening_date, { status: q.status ?? "unmatched", from: q.from, to: q.to }) };
  });
}

/** Validates and records a match inside the caller's transaction (account row already locked). */
async function matchInTx(
  repo: ReturnType<typeof bankRepository>, account: BankAccount, tenantId: string, userId: string,
  statementLineIds: string[], ledgerIds: string[], note: string | null, rule: string,
) {
  const stmt = await repo.statementLines(account.id, { status: "all", ids: statementLineIds, lock: true });
  if (stmt.length !== statementLineIds.length) throw notFound("Statement line not found on this bank account", "statement_line_not_found");
  if (stmt.some((l) => l.status !== "unmatched")) throw conflict("A statement line is already matched or ignored", "statement_line_taken");
  const ledger = ledgerIds.length ? await repo.ledgerLines(tenantId, account.account_id, account.opening_date, { status: "all", ids: ledgerIds }) : [];
  if (ledger.length !== ledgerIds.length) {
    throw notFound("Book entry not found on this bank's account (voided, another account, or before the opening date)", "ledger_line_not_found");
  }
  if (ledger.some((l) => l.match_id)) throw conflict("A book entry is already matched", "ledger_line_taken");
  for (const day of [...stmt.map((l) => l.txn_date), ...ledger.map((l) => l.transaction_date)]) {
    if (!afterReconciled(account, day)) throw inReconciledPeriod(account.reconciled_through!);
  }

  const statementTotal = sumMoney(stmt.map((l) => l.amount));
  const ledgerTotal = sumMoney(ledger.map((l) => l.amount));
  if (statementTotal !== ledgerTotal) {
    throw new HttpError(400, `Statement lines (${statementTotal.toFixed(2)}) and book entries (${ledgerTotal.toFixed(2)}) must total the same`,
      "totals_differ", { statementTotal, ledgerTotal, difference: roundMoney(statementTotal - ledgerTotal) });
  }

  const matchId = await repo.insertMatch({
    tenantId, bankAccountId: account.id, statementTotal, ledgerTotal, note, rule,
    snapshot: { statementLineIds: stmt.map((l) => l.id), ledgerLineIds: ledger.map((l) => l.id) }, userId,
  });
  try {
    await repo.attachLedgerLines(tenantId, matchId, ledger.map((l) => l.id));
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw conflict("A book entry is already matched", "ledger_line_taken");
    throw e;
  }
  await repo.setStatementStatus(stmt.map((l) => l.id), "matched", { matchId, userId });
  return { matchId, statementTotal, statementLines: stmt.length, ledgerLines: ledger.length };
}

export async function createMatch(input: MatchInput, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, input.restaurantId, BANK_ROLES);
    const account = await loadAccount(repo, access.tenantId, input.bankAccountId, true);
    const ledgerIds = [...(input.ledgerLineIds ?? [])];
    let adjustmentEntryId: string | null = null;

    if (input.adjustment) {
      // Post the difference (e.g. the card fee kept from a payout) and match it with the rest.
      if (!(await ledgerRepository(t).canApprove(claims.sub, access.tenantId))) {
        throw forbidden("Only an owner or manager can post the difference while matching. Match without it, or ask them.", "adjustment_needs_owner");
      }
      if (input.adjustment.accountId === account.account_id) throw badRequest("Choose another account for the difference", "adjustment_account_invalid");
      const stmt = await repo.statementLines(account.id, { status: "all", ids: input.statementLineIds });
      if (stmt.length !== input.statementLineIds.length) throw notFound("Statement line not found on this bank account", "statement_line_not_found");
      const books = ledgerIds.length ? await repo.ledgerLines(access.tenantId, account.account_id, account.opening_date, { status: "all", ids: ledgerIds }) : [];
      const difference = roundMoney(sumMoney(stmt.map((l) => l.amount)) - sumMoney(books.map((l) => l.amount)));
      if (difference === 0) throw badRequest("There is no difference to post", "no_difference");
      const date = stmt.map((l) => l.txn_date).sort().at(-1)!;
      if (!afterReconciled(account, date)) throw inReconciledPeriod(account.reconciled_through!);
      const amount = Math.abs(difference);
      const posted = await postJournalInTx(t, claims, access.tenantId, {
        restaurantId: input.restaurantId, date, entryType: "adjustment", branchId: account.branch_id,
        description: input.adjustment.description?.trim() || `Bank difference on ${account.name} statement (${date})`,
        lines: [
          { accountId: account.account_id, debit: difference > 0 ? amount : null, credit: difference < 0 ? amount : null },
          { accountId: input.adjustment.accountId, debit: difference < 0 ? amount : null, credit: difference > 0 ? amount : null },
        ],
      });
      adjustmentEntryId = posted.id;
      ledgerIds.push(posted.lineIds[0]);
    }

    const result = await matchInTx(repo, account, access.tenantId, claims.sub, input.statementLineIds, ledgerIds,
      input.note?.trim() || null, input.rule ?? "manual");
    return { ...result, adjustmentEntryId };
  });
}

async function unmatchedForSuggestions(repo: ReturnType<typeof bankRepository>, tenantId: string, account: BankAccount) {
  const from = account.reconciled_through ? addDay(account.reconciled_through) : undefined;
  const [stmt, ledger] = await Promise.all([
    repo.statementLines(account.id, { status: "unmatched", from }),
    repo.ledgerLines(tenantId, account.account_id, account.opening_date, { status: "unmatched", from }),
  ]);
  return { stmt, ledger };
}
const addDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export async function suggestions(id: string, restaurantId: string, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, restaurantId, BANK_ROLES);
    const account = await loadAccount(repo, access.tenantId, id);
    const { stmt, ledger } = await unmatchedForSuggestions(repo, access.tenantId, account);
    return { suggestions: suggestMatches(stmt, ledger) };
  });
}

/** Confirms every exact suggestion (rules 1–3: same amount, unique) in one transaction. */
export async function confirmExact(id: string, restaurantId: string, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, restaurantId, BANK_ROLES);
    const account = await loadAccount(repo, access.tenantId, id, true);
    const { stmt, ledger } = await unmatchedForSuggestions(repo, access.tenantId, account);
    const exact = suggestMatches(stmt, ledger).filter((s) => s.exact);
    for (const s of exact) {
      await matchInTx(repo, account, access.tenantId, claims.sub, s.statementLineIds, s.ledgerLineIds, null, s.rule);
    }
    return { matched: exact.length };
  });
}

/**
 * Posts the entry a statement line is missing from the books (bank charges, a transfer, a refund)
 * and matches it. An accountant's entry goes to the approval queue instead; the line stays
 * unmatched until it is approved and matched.
 */
export async function postFromLine(lineId: string, input: PostFromLineInput, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, input.restaurantId, BANK_ROLES);
    const line = await repo.statementLine(access.tenantId, lineId);
    if (!line) throw notFound("Statement line not found", "statement_line_not_found");
    const account = await loadAccount(repo, access.tenantId, line.bank_account_id, true);
    if (!afterReconciled(account, line.txn_date)) throw inReconciledPeriod(account.reconciled_through!);
    if (line.status !== "unmatched") throw conflict("Only an unmatched line can be posted", "statement_line_taken");
    if (input.accountId === account.account_id) throw badRequest("Choose the other side of the entry, not the bank account", "account_invalid");

    const [full] = await repo.statementLines(account.id, { status: "all", ids: [lineId] });
    const gross = Math.abs(full.amount);
    const out = full.amount < 0;
    if (input.vatIncluded && !out) throw badRequest("VAT can only be split out of money paid out", "vat_money_in");
    const lines: { accountId: string; debit: number | null; credit: number | null }[] = [
      { accountId: account.account_id, debit: out ? null : gross, credit: out ? gross : null },
    ];
    if (input.vatIncluded) {
      const vatAccount = await repo.inputVatAccount(access.tenantId);
      if (!vatAccount) throw badRequest("This business has no input VAT account (1180)", "no_input_vat_account");
      const vat = roundMoney((gross * 15) / 115);
      lines.push({ accountId: input.accountId, debit: roundMoney(gross - vat), credit: null }, { accountId: vatAccount, debit: vat, credit: null });
    } else {
      lines.push({ accountId: input.accountId, debit: out ? gross : null, credit: out ? null : gross });
    }

    const posted = await postJournalInTx(t, claims, access.tenantId, {
      restaurantId: input.restaurantId, date: full.txn_date, entryType: "adjustment", branchId: account.branch_id,
      referenceNumber: full.reference, description: input.description?.trim() || full.description || `Bank statement line ${full.txn_date}`,
      lines,
    });
    if (posted.status === "pending") return { status: "pending" as const, entryId: posted.id, matchId: null };
    const m = await matchInTx(repo, account, access.tenantId, claims.sub, [lineId], [posted.lineIds[0]], null, "posted_from_line");
    return { status: "posted" as const, entryId: posted.id, matchId: m.matchId };
  });
}

export async function undoMatch(matchId: string, restaurantId: string, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, restaurantId, BANK_ROLES);
    const match = await repo.match(access.tenantId, matchId);
    if (!match) throw notFound("Match not found", "match_not_found");
    if (match.undone_at) throw conflict("This match was already undone", "match_undone");
    const account = await loadAccount(repo, access.tenantId, match.bank_account_id, true);
    const members = await repo.matchMembers(matchId);
    for (const day of [...members.statement.map((l) => l.txn_date), ...members.ledger.map((l) => l.transaction_date)]) {
      if (!afterReconciled(account, day)) throw inReconciledPeriod(account.reconciled_through!);
    }
    await repo.undoMatch(matchId, claims.sub);
    return { matchId, statementLines: members.statement.length, ledgerLines: members.ledger.length };
  });
}

export async function setIgnored(lineId: string, input: IgnoreInput | { restaurantId: string }, ignore: boolean, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, input.restaurantId, BANK_ROLES);
    const line = await repo.statementLine(access.tenantId, lineId);
    if (!line) throw notFound("Statement line not found", "statement_line_not_found");
    const account = await loadAccount(repo, access.tenantId, line.bank_account_id, true);
    if (!afterReconciled(account, line.txn_date)) throw inReconciledPeriod(account.reconciled_through!);
    if (ignore && line.status !== "unmatched") throw conflict("Only an unmatched line can be ignored", "statement_line_taken");
    if (!ignore && line.status !== "ignored") throw conflict("This line is not ignored", "not_ignored");
    await repo.setStatementStatus([lineId], ignore ? "ignored" : "unmatched", {
      reason: ignore ? (input as IgnoreInput).reason.trim() : null, userId: claims.sub,
    });
    return { id: lineId, status: ignore ? "ignored" : "unmatched" };
  });
}

function summarize(account: BankAccount, f: Awaited<ReturnType<ReturnType<typeof bankRepository>["reconciliationFigures"]>>, statementBalance: number) {
  const computedStatementBalance = roundMoney(account.opening_balance + f.statement_sum);
  // Statement balance, less bank lines the books won't have (ignored) or don't have yet
  // (unmatched), plus book entries the bank hasn't shown yet (outstanding) = book balance.
  const adjusted = roundMoney(statementBalance - f.ignored_total - f.unmatched_total + f.outstanding_total);
  return {
    openingBalance: account.opening_balance,
    openingDate: account.opening_date,
    computedStatementBalance,
    lastRunningBalance: f.last_balance,
    lastRunningBalanceDate: f.last_balance_date,
    statementBalance,
    ledgerBalance: roundMoney(f.ledger_balance),
    unmatchedStatement: { count: f.unmatched_count, total: roundMoney(f.unmatched_total) },
    ignoredStatement: { count: f.ignored_count, total: roundMoney(f.ignored_total) },
    outstandingLedger: { count: f.outstanding_count, total: roundMoney(f.outstanding_total) },
    adjustedStatementBalance: adjusted,
    difference: roundMoney(adjusted - f.ledger_balance),
    statementMatchesImport: roundMoney(statementBalance - computedStatementBalance) === 0,
  };
}

export async function reconciliation(id: string, q: { restaurantId: string; asOf?: string }, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, q.restaurantId, BANK_ROLES);
    const account = await loadAccount(repo, access.tenantId, id);
    const asOf = q.asOf ?? (await riyadhToday(t, q.restaurantId));
    const f = await repo.reconciliationFigures(account, asOf);
    const statementBalance = f.last_balance ?? roundMoney(account.opening_balance + f.statement_sum);
    return {
      asOf,
      reconciledThrough: account.reconciled_through,
      lastSignOff: await repo.lastReconciliation(account.id),
      ...summarize(account, f, statementBalance),
    };
  });
}

export async function reconcile(id: string, input: ReconcileInput, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, input.restaurantId, BANK_ROLES);
    const account = await loadAccount(repo, access.tenantId, id, true);
    if (input.throughDate < account.opening_date) throw badRequest("The date is before this account's opening date", "before_opening_date");
    if (!afterReconciled(account, input.throughDate)) {
      throw conflict(`Already reconciled through ${account.reconciled_through}`, "already_reconciled", { reconciledThrough: account.reconciled_through });
    }
    if (input.throughDate > (await riyadhToday(t, input.restaurantId))) throw badRequest("The date is in the future", "future_date");

    const f = await repo.reconciliationFigures(account, input.throughDate);
    const s = summarize(account, f, roundMoney(input.statementBalance));
    if (s.unmatchedStatement.count > 0) {
      throw conflict(`${s.unmatchedStatement.count} statement line(s) up to ${input.throughDate} are not matched or ignored`, "unmatched_lines", s);
    }
    if (!s.statementMatchesImport) {
      throw conflict(
        `The statement balance (${s.statementBalance.toFixed(2)}) differs from the opening balance plus imported lines (${s.computedStatementBalance.toFixed(2)}). Import the missing lines or correct the opening balance.`,
        "statement_mismatch", s);
    }
    if (s.difference !== 0) {
      throw conflict(`The statement and the books differ by ${s.difference.toFixed(2)} after outstanding items`, "out_of_balance", s);
    }
    const reconciliationId = await repo.insertReconciliation({
      tenantId: access.tenantId, bankAccountId: id, throughDate: input.throughDate, statementBalance: s.statementBalance,
      ledgerBalance: s.ledgerBalance, outstandingTotal: s.outstandingLedger.total, outstandingCount: s.outstandingLedger.count,
      ignoredTotal: s.ignoredStatement.total, userId: claims.sub,
    });
    return { reconciliationId, throughDate: input.throughDate, ...s };
  });
}

const shiftDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Loads a money-in statement line that can be recorded as a card payout. */
async function payoutLine(repo: ReturnType<typeof bankRepository>, tenantId: string, lineId: string, lock: boolean) {
  const line = await repo.statementLine(tenantId, lineId);
  if (!line) throw notFound("Statement line not found", "statement_line_not_found");
  const account = await loadAccount(repo, tenantId, line.bank_account_id, lock);
  if (!afterReconciled(account, line.txn_date)) throw inReconciledPeriod(account.reconciled_through!);
  if (line.status !== "unmatched") throw conflict("Only an unmatched line can be recorded", "statement_line_taken");
  const [full] = await repo.statementLines(account.id, { status: "all", ids: [lineId] });
  if (full.amount <= 0) throw badRequest("A card payout is money coming in", "not_money_in");
  return { account, full };
}

/**
 * Card takings since 4 Aug 2026 post to Card Settlements Receivable (1015); a mada/card payout
 * clears it. Suggests which uncleared card days a money-in statement line pays out, with the fee.
 */
export async function cardPayoutSuggestion(lineId: string, restaurantId: string, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, restaurantId, BANK_ROLES);
    const { full } = await payoutLine(repo, access.tenantId, lineId, false);
    const rows = await repo.unclearedCardDays(access.tenantId, shiftDays(full.txn_date, -14), full.txn_date);
    const days = rows.map((r) => ({ date: r.date, branchId: r.branch_id, gross: r.gross }));
    return { net: full.amount, suggestion: suggestCardPayout(full.amount, full.txn_date, days), unclearedDays: days };
  });
}

/**
 * Records the payout with the existing card settlement flow (Dr bank net, Dr bank charges 6620
 * fee, Cr 1015 gross; card_settlement_deposits row for the period) and matches it to the line.
 */
export async function recordCardPayout(lineId: string, input: CardPayoutInput, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, input.restaurantId, BANK_ROLES);
    const { account, full } = await payoutLine(repo, access.tenantId, lineId, true);
    if ((await repo.profileTenant(claims.sub)) !== access.tenantId) throw forbidden("Switch to this business first", "tenant_mismatch");
    if (input.periodFrom > input.periodTo) throw badRequest("The period ends before it starts", "period_invalid");
    if (input.periodTo > full.txn_date) throw badRequest("The card days can't be after the payout", "period_after_payout");
    const gross = roundMoney(input.gross);
    const fee = roundMoney(gross - full.amount);
    if (fee < 0) throw badRequest("The gross card takings can't be less than the payout", "gross_below_payout");
    let posted;
    try {
      posted = await repo.postCardSettlement({
        date: full.txn_date, gross, fee, branchId: input.branchId ?? null, bankAccountId: account.account_id,
        reference: full.reference, notes: full.description ?? "Card payout from bank statement",
        periodFrom: input.periodFrom, periodTo: input.periodTo,
      });
    } catch (e) {
      const msg = (e as { message?: string }).message ?? "";
      if (/not configured|Not authorised|Invalid bank account|between zero/i.test(msg)) throw badRequest(msg, "card_settlement_rejected");
      if (/locked/i.test(msg)) throw conflict(msg, "period_locked");
      throw e;
    }
    if (!posted.bankLineId) throw conflict("The payout was recorded without a bank line", "card_settlement_rejected");
    const m = await matchInTx(repo, account, access.tenantId, claims.sub, [lineId], [posted.bankLineId], null, "card_payout");
    return { depositId: posted.depositId, matchId: m.matchId, gross, fee };
  });
}
