/**
 * Bank reconciliation, phase 1 (docs/plans/bank-reconciliation.md). Each call runs in one
 * transaction. Nothing here writes the ledger.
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
import { badRequest, HttpError, notFound } from "../../lib/errors.js";
import type { DbClaims } from "../../db.js";
import { inServiceTx, type ServiceTx } from "../shared/db.js";
import { requireRestaurantRole, type RestaurantRole } from "../shared/access.js";
import { bankRepository, type BankAccount } from "./bank.repository.js";
import { fingerprintRows } from "./bank.fingerprint.js";
import type {
  CreateAccountInput, IgnoreInput, ImportInput, LinesQuery, MatchInput, ReconcileInput, UpdateAccountInput,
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

export async function createMatch(input: MatchInput, claims: Claims) {
  const ledgerIds = input.ledgerLineIds ?? [];
  return inServiceTx(claims, async (t) => {
    const repo = bankRepository(t);
    const access = await requireRestaurantRole(t.tx, claims.sub, input.restaurantId, BANK_ROLES);
    const account = await loadAccount(repo, access.tenantId, input.bankAccountId, true);

    const stmt = await repo.statementLines(account.id, { status: "all", ids: input.statementLineIds, lock: true });
    if (stmt.length !== input.statementLineIds.length) throw notFound("Statement line not found on this bank account", "statement_line_not_found");
    if (stmt.some((l) => l.status !== "unmatched")) throw conflict("A statement line is already matched or ignored", "statement_line_taken");
    const ledger = ledgerIds.length ? await repo.ledgerLines(access.tenantId, account.account_id, account.opening_date, { status: "all", ids: ledgerIds }) : [];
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
      tenantId: access.tenantId, bankAccountId: account.id, statementTotal, ledgerTotal, note: input.note?.trim() || null,
      snapshot: { statementLineIds: stmt.map((l) => l.id), ledgerLineIds: ledger.map((l) => l.id) }, userId: claims.sub,
    });
    try {
      await repo.attachLedgerLines(access.tenantId, matchId, ledger.map((l) => l.id));
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw conflict("A book entry is already matched", "ledger_line_taken");
      throw e;
    }
    await repo.setStatementStatus(stmt.map((l) => l.id), "matched", { matchId, userId: claims.sub });
    return { matchId, statementTotal, statementLines: stmt.length, ledgerLines: ledger.length };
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
