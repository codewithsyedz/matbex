# Day-end posting in the worker (design, COD-20)

Design only. Wafeq comparison recommendation #4 (`docs/research/matbex-vs-wafeq.md`): sales reach
the ledger from the operation, and the night summary becomes review and adjustment.

## What already exists (December 2026)

- **Posting is automatic once a day is closed** (`docs/plans/automatic-sales-posting.md`). The
  `post-closed-sales-days` worker runs every 5 minutes and posts each day closed for 5 minutes or
  more, to the branch's revenue account (`post_daily_sales_to_ledger`). Failures are recorded in
  `sales_day_postings`, retried, and told once. Owners, managers and accountants post at once from
  Day-End.
- **Shifts close by themselves** when their template has auto-close (`auto-shift-manager`, every 15
  minutes, per-template `auto_close_time`).
- **A day still needs a person to close it.** `daily_sales_summary` is created and closed from the
  Day-End screen. Days closed by a cashier wait for a finance user. Days with POS sales and no day
  record are only reported (`missing-sales-day-alerts`, 10:00).

So the gap is not posting. It is the step between "the branch's last shift closed" and "the day is
closed": today that is a person on Day-End, and when nobody does it, revenue never reaches the books.

## Proposal

1. **A branch-day job on the `tasks` queue.** `close-sales-day` with
   `{ restaurantId, branchId, businessDate }`, idempotent (`jobId = sales-day:<branch>:<date>`).
2. **Two triggers, both enqueue the same job:**
   - *Shift close.* When a shift closes (by a person or by `auto-shift-manager`) and no other shift of
     that branch is open for the business date, enqueue the job.
   - *Cutoff.* A schedule entry (every 15 minutes) enqueues the job for branch-days past their cutoff
     (`branch_sales_posting.day_cutoff`, default 04:00 next day, restaurant time zone) that have POS
     sales and no closed day record. This catches branches without shifts or with a shift left open.
3. **The job builds and closes the day from the POS** (server side, same figures the Day-End screen
   pre-fills: cash, card and delivery by payment type from the POS sales records, voids excluded), marks it closed by the
   system (`closed_by = null`, `close_source = 'system'`), and leaves posting to the existing worker.
   No new posting path.
4. **The night summary becomes review.** Day-End opens on a closed day. A person can add day-end
   adjustments (counted cash vs POS) and, if figures are wrong, reopen. Reopening a posted day
   reverses its posting first (existing rule). Nothing on that screen starts a posting any more.
5. **Who answers for a system-closed day.** Finance users get one in-app notice per branch-day with a
   variance above the branch threshold; days with no variance need no attention.

## What changes for cashiers

Closing a shift is enough. The "Close Day" button stays for branches that switch auto-close off
(`branch_sales_posting.auto_close_day = false`, default on for new branches, off for existing ones
until the owner turns it on, because it changes when revenue and VAT are reported).

## Risks and decisions for the owner

- **Turning it on for existing branches changes reported revenue timing.** Proposed: off by default
  for existing branches, with a Settings switch per branch.
- **Counted cash vs POS.** A system-closed day books POS figures. Cash differences arrive later as
  day-end adjustments (6999 Cash over/short), as today.
- **Days already missing** (the 80 old days on staging) stay untouched: the owner decided on
  6 December 2026 to leave them.

## Ticket breakdown (later sprint)

| # | Ticket | Estimate |
|---|---|---|
| 1 | Migration: `branch_sales_posting.auto_close_day`, `day_cutoff`; `daily_sales_summary.close_source`; DB function `build_sales_day_from_pos(branch, date)` shared with Day-End pre-fill | 1.5 d |
| 2 | `close-sales-day` task on the `tasks` queue (idempotent jobId), enqueue on shift close (API + `auto-shift-manager`) | 1 d |
| 3 | Cutoff schedule entry in `server/src/jobs/schedules.ts` | 0.5 d |
| 4 | Day-End screen: review mode for system-closed days; reopen keeps the reverse-first rule | 1 d |
| 5 | Settings → Branches: "Close the sales day automatically" switch and cutoff time | 0.5 d |
| 6 | Notices for variances on system-closed days; DB tests for triggers, idempotency, reopen | 1 d |

About 5.5 days. No build this sprint.
