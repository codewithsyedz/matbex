/**
 * Bank reconciliation: /api/v1/bank/* (server/src/modules/bank). Amounts are signed from the
 * bank's point of view: + money in, − money out.
 */
import { apiRequest } from "./http";
import type { StatementRow } from "@/lib/bankStatementParse";

export interface BankAccountRow {
  id: string;
  account_id: string;
  account_code: string;
  account_name: string;
  name: string;
  bank_name: string | null;
  iban: string | null;
  opening_balance: number;
  opening_date: string;
  reconciled_through: string | null;
  column_mapping: Record<string, string>;
  is_active: boolean;
  unmatched_count: number;
  last_line_date: string | null;
  ledger_balance: number;
}

export interface StatementLineRow {
  id: string;
  txn_date: string;
  value_date: string | null;
  description: string | null;
  reference: string | null;
  amount: number;
  running_balance: number | null;
  status: "unmatched" | "matched" | "ignored";
  match_id: string | null;
  ignore_reason: string | null;
}

export interface LedgerLineRow {
  id: string;
  transaction_date: string;
  description: string | null;
  reference_type: string | null;
  amount: number;
  entry_number: number | null;
  match_id: string | null;
}

export interface ReconciliationView {
  asOf: string;
  reconciledThrough: string | null;
  lastSignOff: { through_date: string; statement_balance: number; signed_off_at: string } | null;
  openingBalance: number;
  openingDate: string;
  computedStatementBalance: number;
  lastRunningBalance: number | null;
  lastRunningBalanceDate: string | null;
  statementBalance: number;
  ledgerBalance: number;
  unmatchedStatement: { count: number; total: number };
  ignoredStatement: { count: number; total: number };
  outstandingLedger: { count: number; total: number };
  adjustedStatementBalance: number;
  difference: number;
  statementMatchesImport: boolean;
}

type LineStatus = "unmatched" | "matched" | "ignored" | "all";
const qs = (o: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v != null) as [string, string][]).toString();

export async function listBankAccounts(restaurantId: string) {
  return (await apiRequest<{ accounts: BankAccountRow[] }>(`/bank/accounts?${qs({ restaurantId })}`)).data.accounts;
}

export async function createBankAccount(input: {
  restaurantId: string; accountId: string; name: string; bankName?: string | null; iban?: string | null;
  openingBalance?: number; openingDate: string;
}) {
  return (await apiRequest<{ account: BankAccountRow }>("/bank/accounts", { body: input })).data.account;
}

export async function updateBankAccount(id: string, input: {
  restaurantId: string; name?: string; bankName?: string | null; iban?: string | null; isActive?: boolean; columnMapping?: Record<string, string>;
}) {
  return (await apiRequest<{ account: BankAccountRow }>(`/bank/accounts/${id}`, { method: "PATCH", body: input })).data.account;
}

export async function importBankStatement(id: string, input: { restaurantId: string; fileName?: string | null; rows: StatementRow[] }) {
  return (await apiRequest<{
    importId: string; rows: number; added: number; duplicates: number; rejectedCount: number; rejected: { row: number; reason: string }[];
  }>(`/bank/accounts/${id}/statements`, { body: input })).data;
}

export async function listStatementLines(id: string, restaurantId: string, status: LineStatus = "unmatched", from?: string, to?: string) {
  return (await apiRequest<{ lines: StatementLineRow[] }>(`/bank/accounts/${id}/statement-lines?${qs({ restaurantId, status, from, to })}`)).data.lines;
}

export async function listBankLedgerLines(id: string, restaurantId: string, status: LineStatus = "unmatched", from?: string, to?: string) {
  return (await apiRequest<{ lines: LedgerLineRow[] }>(`/bank/accounts/${id}/ledger-lines?${qs({ restaurantId, status, from, to })}`)).data.lines;
}

export type MatchRule = "manual" | "reference" | "same_day" | "window" | "card_payout" | "name";

export interface MatchSuggestion {
  rule: Exclude<MatchRule, "manual">;
  exact: boolean;
  statementLineIds: string[];
  ledgerLineIds: string[];
  statementTotal: number;
  ledgerTotal: number;
  difference: number;
  reason: { days?: number; word?: string; reference?: string; days_covered?: number; fee_pct?: number };
}

export async function matchBankLines(input: {
  restaurantId: string; bankAccountId: string; statementLineIds: string[]; ledgerLineIds: string[]; note?: string | null;
  rule?: MatchRule; adjustment?: { accountId: string; description?: string | null };
}) {
  return (await apiRequest<{ matchId: string; adjustmentEntryId: string | null }>("/bank/matches", { body: input })).data;
}

export async function getMatchSuggestions(id: string, restaurantId: string) {
  return (await apiRequest<{ suggestions: MatchSuggestion[] }>(`/bank/accounts/${id}/suggestions?${qs({ restaurantId })}`)).data.suggestions;
}

export async function confirmExactMatches(id: string, restaurantId: string) {
  return (await apiRequest<{ matched: number }>(`/bank/accounts/${id}/confirm-exact`, { body: { restaurantId } })).data;
}

export async function postEntryFromStatementLine(lineId: string, input: { restaurantId: string; accountId: string; description?: string | null; vatIncluded?: boolean }) {
  return (await apiRequest<{ status: "posted" | "pending"; entryId: string; matchId: string | null }>(`/bank/statement-lines/${lineId}/post`, { body: input })).data;
}

export async function undoBankMatch(matchId: string, restaurantId: string) {
  return (await apiRequest<{ matchId: string }>(`/bank/matches/${matchId}/undo`, { body: { restaurantId } })).data;
}

export async function ignoreStatementLine(lineId: string, restaurantId: string, reason: string) {
  return (await apiRequest<{ id: string }>(`/bank/statement-lines/${lineId}/ignore`, { body: { restaurantId, reason } })).data;
}

export async function unignoreStatementLine(lineId: string, restaurantId: string) {
  return (await apiRequest<{ id: string }>(`/bank/statement-lines/${lineId}/unignore`, { body: { restaurantId } })).data;
}

export async function getBankReconciliation(id: string, restaurantId: string, asOf?: string) {
  return (await apiRequest<ReconciliationView>(`/bank/accounts/${id}/reconciliation?${qs({ restaurantId, asOf })}`)).data;
}

export async function signOffBankReconciliation(id: string, input: { restaurantId: string; throughDate: string; statementBalance: number }) {
  return (await apiRequest<ReconciliationView & { reconciliationId: string }>(`/bank/accounts/${id}/reconcile`, { body: input })).data;
}

export interface CardPayoutSuggestion {
  branchId: string | null;
  periodFrom: string;
  periodTo: string;
  gross: number;
  fee: number;
  feePct: number;
}

export async function getCardPayoutSuggestion(lineId: string, restaurantId: string) {
  return (await apiRequest<{ net: number; suggestion: CardPayoutSuggestion | null; unclearedDays: { date: string; branchId: string | null; gross: number }[] }>(
    `/bank/statement-lines/${lineId}/card-payout?${qs({ restaurantId })}`)).data;
}

export async function recordCardPayout(lineId: string, input: { restaurantId: string; gross: number; periodFrom: string; periodTo: string; branchId?: string | null }) {
  return (await apiRequest<{ depositId: string; matchId: string; gross: number; fee: number }>(`/bank/statement-lines/${lineId}/card-payout`, { body: input })).data;
}
