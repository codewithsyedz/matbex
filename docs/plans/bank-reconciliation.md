# Bank reconciliation v1

Status: **phases 1 and 2 built (2026-11-29).** Phase 1 is on staging; phase 2 is not yet deployed. Phase 3 is partly done: a matched book entry can no longer be voided (database trigger `aac_guard_bank_matched_line_void`, and a 409 `bank_matched` from the ledger void route). Undo the match first, or reverse the entry. Still to do: bank presets (decision 2), the link to month-end close (UX sprint workstream B), and AI suggestions.

Phase 2 as built:
- **Suggestions:** `server/src/modules/bank/bank.matcher.ts`, a pure module with unit tests, applies rules 1–5 below. Each line is used at most once, and an ambiguous candidate (more than one on either side) gets no suggestion. Suggestions are computed when asked for (`GET /bank/accounts/:id/suggestions`), not by a worker task: volumes per account are small. `POST /bank/accounts/:id/confirm-exact` recomputes them on the server and confirms rules 1–3 in one transaction.
- **Fee on match:** `POST /bank/matches` takes `adjustment {accountId, description}`. It posts statement − books as a manual journal entry through the ledger module (`postJournalInTx`), so balance, period lock and entry numbering all apply, and includes it in the match. Owner or manager only (`adjustment_needs_owner`).
- **Post entry from a line:** `POST /bank/statement-lines/:id/post {accountId, description?, vatIncluded?}` posts the missing entry dated on the line and matches it. `vatIncluded` (money out only) splits 15% to input VAT, 1180. An accountant's entry goes to the journal approval queue, and the line stays unmatched until it is approved.
- **Decision 3:** taken as recommended. Accountants' postings go through the approval queue; posting a difference while matching needs an owner or manager.
- **Ledger module:** `postJournalInTx` is the in-transaction core of `createJournalEntry`, now shared with the bank module.
- **UI:** a suggestions strip with reasons and "Confirm N exact"; "Match + post difference" when the selection doesn't balance; a "Post entry" action on each unmatched statement line. Strings are in English and Arabic.
- **Tests:**
  - `bank.matcher_test.ts` (5);
  - `bank.db_test.ts`, now 8: suggestions and confirm-exact, card payout with the fee posted, posting from a line with VAT, the accountant's pending entry and the refused adjustment.
  - End-to-end over HTTP on the local API: exact suggestion confirmed, payout matched with the fee posted, bank charge posted with VAT (23.00 = 20.00 + 3.00 VAT) and matched, reconciliation difference 0.

Phase 1 as built:
- **Database:** `db/migrations/20261129115526_bank_reconciliation_phase1.sql`. Six `bank_*` tables, RLS read for tenant members, no browser writes.
- **API:** `server/src/modules/bank/`, routes as in the API table below except `POST /lines/:id/post` (phase 2). Statement lines are inserted in bulk with postgres.js and de-duplicated by `bank.fingerprint.ts`.
- **Page:** `/accounting/bank-reconciliation` (`src/pages/BankReconciliation.tsx`, `src/components/bank/*`). The sidebar link is under "Bank & cards". CSV/XLSX parsing lives in `src/lib/bankStatementParse.ts`. Strings are in `bankRec.*` in `en.json` and `ar.json`.
- **Decisions taken for phase 1:**
  - Decision 4 uses the recommended default: nothing dated on or before `reconciled_through` can be matched, unmatched, ignored or imported.
  - Phase 1 posts no ledger entries, so decision 3 doesn't apply yet.
  - Decisions 1 and 2 are still open.
- **Sign-off rule:** every statement line up to the date is matched or ignored; the statement balance equals the opening balance plus the imported lines; and statement − ignored − unmatched + outstanding book entries = book balance.
- **Tests:**
  - `bank.db_test.ts` (4): linking, import de-duplication and rejections, matching and undo, sign-off and the lock.
  - `bank.fingerprint_test.ts` (3) and `bankStatementParse.test.ts` (5).
  - End-to-end over HTTP on the local API: link, import, re-import, matching (wrong totals refused), sign-off refused with an open line then accepted, and changes after sign-off refused.
- **Not checked in a browser:** the browser pane couldn't open localhost. This is item #2 in `docs/research/matbex-vs-wafeq.md`, and the largest functional gap against Wafeq. It is outside the accounting UX sprint (`docs/plans/accounting-ux-sprint.md`, "Not in this sprint").

## Goal

Once a month, an owner or accountant imports each bank account's statement and matches every statement line to the books. Anything missing is posted from the statement line (bank fees, transfers). The result is a report that says "reconciled through 31 Oct: statement balance = ledger balance". Today nothing in Matbex does this for bank accounts.

## What exists today (and what the data says)

- **Bank and cash accounts are chart accounts:** 1000 Cash in Hand, 1010 Cash in Bank, 1020 Savings, 1030 Petty Cash, and `is_cash_or_bank_account()`. Nothing stores the IBAN, the bank, or a statement balance.
- **Staging (production copy):**
  - 1010 Cash in Bank has 105 live lines, mostly `sale` (card takings posted straight to the bank account) and `expense`.
  - `card_settlement_deposits` has **0** rows. The card-clearing flow (1015, `post_card_settlement_deposit`) exists but isn't used.

  A mada/card payout on the statement is therefore net of fees and often covers several days, so it won't match a single ledger line.
- **Reusable pieces:**
  - CSV statement import and matching for owner capital (`StatementCsvImportDialog.tsx`, `capital_statement_lines`, `CapitalStatementMatch.tsx`);
  - `parseCsv` (`src/lib/migration/parsers.ts`), the `xlsx` package, and `import_row_fingerprints` for de-duplication;
  - the ledger module (`server/src/modules/ledger`) for any entry a match needs to post;
  - BullMQ `tasks` for background matching;
  - phase C journal entry ids as stable match keys.

## Data model (new tables, RLS on all, tenant-scoped; browsers read only, the API writes)

| Table | Purpose |
|---|---|
| `bank_accounts` | One per real account: `tenant_id`, `branch_id` (nullable), `account_id` (chart account, must be cash or bank), name, bank, IBAN (stored, shown masked), currency (SAR only in v1), `opening_balance` + `opening_date`, `reconciled_through`, `column_mapping` (saved import mapping), `is_active` |
| `bank_statement_imports` | One per uploaded file: file name, period, row count, opening and closing balance if the file has them, `imported_by` |
| `bank_statement_lines` | `bank_account_id`, `import_id`, `txn_date`, `value_date`, description, reference, `amount` (signed: + in, − out), running balance, `fingerprint` (unique per bank account, so re-imports skip duplicates), `status` (`unmatched` / `matched` / `ignored`) |
| `bank_matches` | A match groups **1..n statement lines** with **0..n ledger lines** (`account_transactions` on the bank's chart account). It may also carry an adjustment entry id (`journal_entries`) for a fee or rounding difference. Columns: who, when, rule, confidence |
| `bank_match_lines` | The members of a match: `match_id`, side (`statement` / `ledger`), line id. A ledger line can be in at most one live match |
| `bank_reconciliations` | One per sign-off: `bank_account_id`, `through_date`, `statement_balance`, `ledger_balance`, difference (must be 0), counts of unmatched items, `signed_off_by/at` |

Matching writes nothing to the ledger by itself. Fee adjustments and "post from statement line" go through the ledger module's service, so balance checks, approvals, period locks and entry numbers all apply.

## API (`server/src/modules/bank/`, schema → routes → service → repository; roles owner, manager, accountant)

| Route | Does |
|---|---|
| `GET/POST/PATCH /api/v1/bank/accounts` | List, create and edit bank accounts (link a chart account; save the column mapping) |
| `POST /api/v1/bank/accounts/:id/statements` | Import parsed rows. Validates and de-duplicates by fingerprint, then queues the matcher. Returns counts: new, duplicate, rejected with reasons |
| `GET /api/v1/bank/accounts/:id/lines?status=&from=&to=` | Statement lines with their suggestions |
| `POST /api/v1/bank/matches` | Confirm a match: statement line ids, ledger line ids, and an optional `adjustment {accountId, description}` that posts the difference (e.g. Dr 6xxx bank & card fees, Cr bank) |
| `DELETE /api/v1/bank/matches/:id` | Undo a match (refused once it falls inside `reconciled_through`) |
| `POST /api/v1/bank/lines/:id/ignore` | Mark a line ignored, with a reason (e.g. an internal transfer already matched on the other account) |
| `POST /api/v1/bank/lines/:id/post` | Post the missing entry from the line: chart account, description, optional VAT split. Then auto-match it |
| `GET /api/v1/bank/accounts/:id/reconciliation?asOf=` | Statement balance, ledger balance on the bank's chart account, outstanding items on each side, difference |
| `POST /api/v1/bank/accounts/:id/reconcile` | Sign off `{throughDate, statementBalance}`. Refused unless the difference is 0 |

## Matching engine (worker task after each import; also runnable on demand)

Candidates are live, unmatched ledger lines on the bank's chart account within ±5 days (configurable). Rules are tried in order. Each suggestion carries a reason the user can read:

1. **Reference:** the statement reference or description contains a known reference: Moyasar payout id, supplier payment reference, settlement invoice number, VAT SADAD number (`vat_returns.sadad_number`).
2. **Exact amount, same day**, and only one candidate.
3. **Exact amount within the window**, unique ("same amount, 2 days apart").
4. **Card payouts:** a statement credit equal to the sum of consecutive days' card `sale` lines minus a fee of up to N% (default 3%, set per account). Suggested as an n:1 match with a fee adjustment.
5. **Supplier name:** description tokens match a supplier's name, with the amount equal to an open supplier payment.

Nothing is matched without a person in v1. The UI offers "Confirm all exact matches" (rules 1–3) in one click. AI suggestions via `server/functions/_runtime/ai.ts` are left for v1.1.

## UI (`/accounting/bank-reconciliation`)

- **Account picker:** each account shows its last reconciled date and its unmatched count.
- **Import:** drop a CSV or XLSX file, then map columns once per account (date, description, reference, debit/credit or one signed amount, balance). Accepts dd/mm/yyyy and Arabic-Indic digits. Shows a preview with duplicates flagged.
- **Two columns:** statement lines on the left, book entries on the right, with suggested pairs highlighted. Selecting lines on both sides shows the difference live: Match, or "Match and post the difference as fees".
- **Unmatched statement line actions:** Post entry, Ignore, Find (search the books).
- **Reconcile tab:** statement balance versus book balance, outstanding items, "Sign off through <date>".
- **Coordination:** the UX sprint's workstream D owns `AppSidebar.tsx` and the navigation regrouping, so the menu link is added with them. Strings go in `en.json` and `ar.json` from the start, following workstream E's conventions.

## Phases and effort (one engineer who knows the codebase)

| Phase | Scope | Effort |
|---|---|---|
| 1 | Tables + RLS, bank accounts, CSV/XLSX import with mapping and de-duplication, manual match/unmatch/ignore, reconciliation report and sign-off, DB tests | ~2.5 weeks |
| 2 | Matching engine (rules 1–5) on the worker, "confirm all exact", fee adjustment on match, post entry from a line | ~2 weeks |
| 3 | Bank format presets (see the decision on banks below), reconciled-through feeding month-end close (UX sprint B), guard against voiding matched lines inside a reconciled period, AI suggestions | ~1–2 weeks |

## Decisions needed

1. **Decided (2026-11-30): use the clearing account.**
   - **Finding (staging):** card takings have *already* posted to 1015 since 4 Aug 2026 (`post_daily_sales_to_ledger`; 1010 before that). What was missing is the other side: no payout was ever recorded (0 `card_settlement_deposits`), so 1015 holds 126,298.00 that has never been cleared.
   - **Built:** "Card payout" on a money-in bank statement line (`GET/POST /api/v1/bank/statement-lines/:id/card-payout`). It suggests the run of uncleared card days (per branch or combined) that the payout covers, with the fee, records it through the existing `post_card_settlement_deposit` (Dr bank net, Dr 6620 fee, Cr 1015 gross), and matches the line.
   - **The backlog:** importing the bank statements for Aug–Nov and recording each payout clears it.

   The original question was: This is recommended. Each payout then clears exactly one balance, and matching becomes 1:1. Today a card payout has to be matched against several days of sales lines, net of fees. It changes the posting rules for card sales (day-end posting) and needs a migration plan for open balances, so it is its own decision and change. v1 works either way, using rule 4.
2. **Decided: Al Rajhi and SNB first.** Waiting on one anonymised statement export from each, because building a preset from a guessed layout risks misreading amounts. Until then, column mapping, with automatic English and Arabic header guessing, handles any CSV or XLSX.
3. **Accountants and adjustments:** may an accountant post the fee difference when matching, or does that go through the journal approval queue (pending until an owner or manager approves)? The recommendation is the queue, consistent with manual journals. The match is held as "awaiting approval" until then.
4. **After sign-off:** refuse to void or unmatch anything dated on or before `reconciled_through` (recommended), or only warn?

## Out of scope for v1

Live bank feeds (Open Banking via Lean / Tarabut), multi-currency accounts, and automatic matching without confirmation.
