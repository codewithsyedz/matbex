# Customer aging and statements of account

Status: built (2026-11-30), not yet deployed. This is item #3 in `docs/research/matbex-vs-wafeq.md`.

## What it does

- **`/reports/customer-aging`** (`src/pages/CustomerAging.tsx`, linked from the Customers page as "Aging"):
  - what each credit customer owes, in 0–30 / 31–60 / 61–90 / 90+ day buckets;
  - totals per bucket and a CSV export;
  - an over-limit flag, any credit left on the account, the last payment date, and a link to each customer's statement.
- **`/customers/:id/statement`** (`src/pages/CustomerStatement.tsx`, linked from the customer page as "Statement"):
  - a statement of account for a period (default: this month to date);
  - opening balance, each charge and payment with a running balance, closing balance, and the amount due by age;
  - prints, or saves as a PDF, through the browser (the controls are hidden in print).
- **API:**
  - `GET /api/v1/credit/aging?restaurantId=`;
  - `GET /api/v1/credit/customers/:id/statement?restaurantId=&from=&to=`.

  Both are read-only, for owners, managers and accountants, with rules in `server/src/modules/credit/credit.reports.ts`.
- **Strings:** `arAging.*` and `arStatement.*`, in English and Arabic.

## How the numbers are made

- **Aging** uses the open items of `customers.current_balance` (`recompute_customer_balance`):
  - plus what is still owed on unpaid credit sales;
  - plus manual debit and correction adjustments;
  - minus manual credits and write-offs;
  - minus payments on invoices that have no sales linked.

  Credits are applied to the oldest debits first, and the rest is bucketed by days since the item's date. The aging total therefore equals the stored balance (local check: 11 customers, 676.00 = 676.00).
- **The statement** lists actual events:
  - credit sales (+);
  - invoice payments (−);
  - payments on sales (−);
  - write-offs (−) and their reversals (+);
  - manual debits (+) and credits (−).

  `settlement` adjustments are skipped, because they duplicate the invoice payment.

## Finding: the stored balance can be wrong (staging, 1 of 13 customers)

On the staging copy of production, one customer's transactions add up to 95.00 owed, but `current_balance` is 0.00:
- **What they were charged:** 503.00 of credit sales and a 282.00 correction.
- **What they paid:** a 459.00 "custom" invoice (no sales linked) and a 231.00 invoice with sales linked.
- **Why the formula disagrees:** it subtracts the custom invoice's payment in full, while the sales that invoice billed are also marked `settled` through the linked invoice. Those sales are credited twice, the result goes negative (−82), and the floor at 0 hides it.

**Decided (2026-11-30): keep the formula, detect, and repair each customer with the owner's approval.** Migration `20261129224737_customer_balance_repair.sql` adds:
- **`customers.balance_repair`:** a per-customer correction that `recompute_customer_balance` adds. It posts nothing to the ledger, which is built from the transactions.
- **`customer_balance_repairs`:** an audit row for each repair.
- **`customer_balance_formula()`:** the shared formula.
- **A guard** so that only the recompute and the repair can write `current_balance` and `balance_repair`. A browser could write `current_balance` before this.

The API side:
- **`GET /api/v1/credit/balance-check`** lists every mismatch. The aging page shows them in "Balances to review".
- **`POST /api/v1/credit/customers/:id/repair-balance`** (owner only, with a reason, refused if the transactions changed since review) sets the stored balance to what the transactions add up to.

A rolled-back dry run on staging showed the shared formula reproduces all 13 stored balances, and the detector finds exactly this one customer.

The statement shows a warning when its total and the stored balance disagree. It doesn't silently use either figure. The options that were considered: either stop custom invoices from covering sales that are (or later get) linked to another invoice, or base `recompute_customer_balance` on events. The account itself needs a manual review.

## Overdue statement emails (built 2026-11-30, opt-in, off by default)

- **Settings per restaurant:** `credit_reminder_settings` (on/off, threshold of 30, 60 or 90 days, reply-to address). Owners and managers set them on the aging page (`GET/PUT /api/v1/credit/reminder-settings`). The page shows how many customers would receive an email.
- **The job:** the `credit-reminders` server function, Sundays 09:00 Riyadh (`server/src/jobs/schedules.ts`). It emails each customer who has an email address and an amount older than the threshold: what they owe by age, and their last 90 days of activity. One email per customer per ISO week (`credit_reminder_log`). Each email is claimed in its own committed transaction before it is sent, and no transaction is open during sending. An unknown outcome (`sending` or `error: …`) is not repeated that week; only `not_configured` is retried. Emails go through `server/src/email/send.ts`, which respects the suppression list. It has no staging allow-list: staging is protected by having no email key and by reminders being off.
- **Code:** `server/src/modules/credit/credit.reminders.ts`, tests in `credit.reminders.db_test.ts`.

## Not done

- Aging as of a past date. Today the report is as of today.
