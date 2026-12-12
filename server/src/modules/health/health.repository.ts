/**
 * Problem counts for the checks whose rules already live in SQL or are a single condition.
 * Every query is scoped by restaurant (and branch when one is chosen).
 */
import type { ServiceTx } from "../shared/db.js";

export interface Scope { restaurantId: string; branchId: string | null; today: string }

export function healthRepository({ tx }: ServiceTx) {
  const branch = (s: Scope) => (s.branchId ? tx`and branch_id = ${s.branchId}` : tx``);
  const one = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;
  return {
    async today(restaurantId: string) {
      const [r] = await tx<{ d: string }[]>`
        select ((now() at time zone coalesce(timezone, 'Asia/Riyadh'))::date)::text as d from public.restaurants where id = ${restaurantId}`;
      return r?.d ?? new Date().toISOString().slice(0, 10);
    },
    /** Sale Posting Monitor: unresolved posting failures, and days closed since automatic posting that are not in the ledger. */
    salePosting: (s: Scope) => one(tx<{ n: number }[]>`
      select ((select count(*) from public.sale_posting_failures where restaurant_id = ${s.restaurantId} and resolved_at is null ${branch(s)})
            + (select count(*) from public.daily_sales_summary where restaurant_id = ${s.restaurantId} and closed_at is not null
                 and status in ('closed', 'approved') and not coalesce(ledger_posted, false) ${branch(s)}))::int as n`),
    /** Daily Reconciliation: stored reports of the last 30 days that are not balanced. */
    dailyReconciliation: (s: Scope) => one(tx<{ n: number }[]>`
      select count(*)::int as n from public.daily_reconciliation_reports
       where restaurant_id = ${s.restaurantId} and business_date > ${s.today}::date - 30
         and status not in ('balanced', 'no_activity') ${branch(s)}`),
    /** Price Reconciliation: sale lines of the last 30 days priced away from the menu (sales_price_variance). */
    priceReconciliation: (s: Scope) => one(tx<{ n: number }[]>`
      select count(*)::int as n from public.sales_price_variance(${s.restaurantId}::uuid, ${s.today}::date - 30, ${s.today}::date, ${s.branchId}::uuid)`),
    /** Expense ledger / Ledger mapping: approved expenses not posted to the ledger. */
    expensesNotPosted: (s: Scope) => one(tx<{ n: number }[]>`
      select count(*)::int as n from public.expenses
       where restaurant_id = ${s.restaurantId} and deleted_at is null and approval_status = 'approved'
         and not coalesce(ledger_posted, false) ${branch(s)}`),
    /** Overhead Reconciliation: this month's overhead closings not posted (or whose posting failed). */
    overheadNotPosted: (s: Scope) => one(tx<{ n: number }[]>`
      select count(*)::int as n from public.daily_overhead_closures
       where restaurant_id = ${s.restaurantId} and business_date >= date_trunc('month', ${s.today}::date)::date
         and status in ('finalized', 'posting_failed') ${branch(s)}`),
  };
}
