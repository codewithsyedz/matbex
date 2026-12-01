# Void / reverse: acceptance criteria

For ledger Phase B (COD-5, `docs/plans/ledger-integrity.md`) and the sprint's G2 entry points
(COD-35). Source: review P9 (`docs/research/accounting-ux-review.md`) and COD-24.

"Status" is what the code on `custom-backend` at 98f2624 does (read, not run). Paths are
`server/src/modules/ledger/` and `src/components/accounting/TransactionLedger.tsx` unless given.

## 1. Whole entries only, with a reason

| # | Criterion | Status |
|---|---|---|
| 1.1 | Voiding or reversing acts on every line of the entry, in one transaction | Met: `voidJournalEntry`, `reverseJournalEntry` |
| 1.2 | A reason of at least 3 characters is required, in the UI and on the server | Met in the UI. The server checks the length before trimming, so three spaces pass; check it after `trim()` (COD-40) |
| 1.3 | No path voids a single line | **Gap:** `void_transaction(uuid, text)` still voids one line and is executable by `authenticated`, including accountants allowed to post journals. The screens no longer call it. Revoke it from `authenticated` (COD-40). Don't make it void the whole entry: `delete_staff_advance_repayment` calls it once per leg |
| 1.4 | Only owners and managers void or reverse; everyone else is told what to do | Server: met. UI: **gap**, accountants see no action and no explanation on manual entries |
| 1.5 | A second void or reverse is refused | Server: met (`already_voided`, `already_reversed`). UI: **gap**, a reversed entry still offers Void and fails only after a reason is typed |

## 2. Locked periods are not a dead end

| # | Criterion | Status |
|---|---|---|
| 2.1 | In a locked period the action is "Reverse in current period", posting a mirror entry dated today | Met |
| 2.2 | The lock check covers the entry, not only the picked line | Server: met. UI checks only the picked line's date, so another date's lock shows up as 2.4 |
| 2.3 | If today's period is locked too, the user can choose an open date | **Gap:** the server accepts `date`, but the UI never sends one, so the user gets an error |
| 2.4 | A `period_locked` error from Void offers Reverse in the same dialog, keeping the reason | Partly met: an error message, and the dialog stays open with the reason and "Reverse instead". Say so in the message |
| 2.5 | A bank-matched entry says to undo the match, or offers Reverse | Server: met (`bank_matched`). UI: partly met, as 2.4 |

## 3. Voided and reversed entries are visible

| # | Criterion | Status |
|---|---|---|
| 3.1 | A "Voided" badge shows who, when and why | **Gap:** the ledger and the account drill-down show the word only. `voided_at`, `voided_by` and `void_reason` are already loaded by `useAccountTransactions`; names must be resolved, not shown as user IDs (see COD-21) |
| 3.2 | A visible "Show voided" toggle | Met: the "Show Voided" button. A batch link to a fully voided entry opens an empty list until it is pressed; show voided lines there by default |
| 3.3 | A reversed entry is marked "Reversed" and links to its reversal, and the reversal links back | **Gap:** no marker. Lines carry `original_transaction_id` |
| 3.4 | The CSV export states void details | **Gap:** "voided" or "active" only |

## 4. Rows that can't be voided say what to do

| # | Criterion | Status |
|---|---|---|
| 4.1 | Supplier settlement rows explain the correction instead of hiding it | Met: "Reversal required" opens a "How to correct this" dialog. The dialog gives the "mark unpaid" steps for a reversal row too, where `settlementLockReason` says to post a new settlement |
| 4.2 | Rows posted by other flows point to their source document | Partly met: a tooltip names the source type without a link, and tooltips don't open on touch |
| 4.3 | Reversal rows explain that they can't be voided | **Gap:** they show "Posted automatically from journal entry reversal. Correct it from that document" |

## 5. For G2 (COD-35)

- The same dialog and the same API calls are used from the P&L drill-down, `AccountDrillDown`, the
  journal list, and the expense and supplier bill views. Extract the dialog from
  `TransactionLedger.tsx` once Phase B is done with that file.
- Entries posted from an expense or bill are corrected through that document. The journal routes
  answer `not_manual_entry` or `entry_protected`, so those views must not call them.
- New text uses keys in `en.json` and `ar.json` (`npm run lint:finance-i18n`).

## Tests expected

- DB: a whitespace-only reason is refused; `void_transaction` is refused for a browser role (1.2, 1.3).
- UI: locked entry, today locked, already reversed, accountant, bank-matched, settlement row.
