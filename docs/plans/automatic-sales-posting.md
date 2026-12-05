# Automatic posting of closed sales days

Built 1 December 2026. Closed sales days reach the ledger without a click and without AI.

**Why.** Closing a day tried to post it from the browser through AI, which picked the revenue account and refused below 82% confidence. On the staging copy, 60 of the 80 closed days missing from the ledger had at least one refused or failed try. Every day ever posted there went to account 4000.

## How it works
- The database stamps `daily_sales_summary.closed_at` / `closed_by` when a day is closed and clears them on reopen (`guard_daily_sales_posting`).
- The Day-End screen posts at once for owners, managers and accountants. The worker (`post-closed-sales-days`, every 5 minutes) posts whatever is closed for 5 minutes or more (the Undo window) and not posted.
- Revenue account: the branch's (`branch_sales_posting`), else 4000. Delivery revenue, VAT and receivables are unchanged (`post_daily_sales_to_ledger`).
- A failure is recorded in `sales_day_postings`, retried after 5, 15, 60 and then every 360 minutes, and told once per closing to owners, managers and the restaurant's accountants in the app. Temporary database errors are told only after three tries.
- **Waits for a person:** days closed by someone without a finance role (or whose figures such a person changed after closing), days with no branch, days inserted already closed, and branches switched off.
- **Never posted twice:** a day whose lines are still live in the ledger is refused even if it is marked not posted.
- **Old days are not touched.** Days closed before the release have no `closed_at`. They post only when a person posts them, because that changes reported revenue and VAT.
- `missing-sales-day-alerts` (10:00 daily) tells finance users once about each branch-day of the last three with POS sales and no day record, in restaurants that use Day-End.
- Browsers can no longer write the posting columns, or change the figures or status of a posted day (reverse the posting first).
- Automatic entries are approved and posted. The old path left an accountant's sales entries "pending approval" although their lines already counted.

## Left over
- `generate-income-journal` and `apply_ai_income_account_and_post` have no caller in the app any more. They stay for one release so that open browser tabs keep working, then can be removed.
- The old unposted days need an owner and accountant decision.
- **Decision (owner, 6 December 2026): the old unposted days stay as they are.** Only days closed from now on are checked and posted. The note below explains why posting them would also need the adjustments reversed.
- **Do not post the old days on their own.** Their day-end adjustments (SAR 113,379.10 on staging, made before 13 November 2026) already put cash in the ledger against 6999. Reverse them (`CUTOVER-DEA` in `server/scripts/cutover-ledger-fixes.mjs`) before or together with posting.
