/**
 * Queries for the month-end checklist. Every query is scoped by the restaurant, and by the branch
 * when one is chosen. Ledger tables carry only tenant_id and branch_id, so a ledger row belongs to
 * a restaurant through its branch; a row with no branch counts only when the business has a single
 * restaurant, because it can't be told whose it is otherwise.
 */
import type { ServiceTx } from "../shared/db.js";
import type { PipelineDay } from "./close.schema.js";
import type { VatReturnRow } from "./close.rules.js";

export interface Scope { restaurantId: string; tenantId: string; branchId: string | null }
export interface Period extends Scope { start: string; end: string }
type Sum = { n: number; amount: number };

export function closeRepository({ tx }: ServiceTx) {
  const unassigned = (tenantId: string) =>
    tx`(select count(*) from public.restaurants r where r.tenant_id = ${tenantId}) = 1`;
  /** Ledger rows (alias x) of this restaurant, or of one branch of it. */
  const ledger = (s: Scope, branchId = s.branchId) => branchId
    ? tx`x.tenant_id = ${s.tenantId} and x.branch_id = ${branchId}::uuid`
    : tx`x.tenant_id = ${s.tenantId} and (x.branch_id in (select b.id from public.branches b where b.restaurant_id = ${s.restaurantId})
           or (x.branch_id is null and ${unassigned(s.tenantId)}))`;
  const rows = (s: Scope) => tx`x.restaurant_id = ${s.restaurantId} and (${s.branchId}::uuid is null or x.branch_id = ${s.branchId}::uuid)`;

  return {
    async settings(restaurantId: string) {
      const [r] = await tx<{ timezone: string; today: string; start_day: number }[]>`
        select tz.name as timezone, (now() at time zone tz.name)::date::text as today, coalesce(f.month_start_day, 1) as start_day
          from public.restaurants r
          cross join lateral (select coalesce(nullif(r.timezone, ''), 'Asia/Riyadh') as name) tz
          left join public.fiscal_settings f on f.restaurant_id = r.id
         where r.id = ${restaurantId}`;
      return r;
    },

    async branchInRestaurant(restaurantId: string, branchId: string, userId: string) {
      const [r] = await tx<{ ok: boolean }[]>`
        select public.user_can_access_branch(${userId}::uuid, b.restaurant_id, b.id) as ok
          from public.branches b where b.id = ${branchId} and b.restaurant_id = ${restaurantId}`;
      return r?.ok === true;
    },

    async daysWithoutEndOfDay(p: Period) {
      const [r] = await tx<Sum[]>`
        select count(*)::int as n, coalesce(sum(d.pos_total), 0)::float8 as amount
          from public.days_without_end_of_day(${p.restaurantId}::uuid, ${p.branchId}::uuid) d
         where d.sales_date between ${p.start}::date and ${p.end}::date`;
      return r;
    },

    /** Past days with an End of Day that was started but never closed. Today is still open. */
    async endOfDayOpen(p: Period, today: string) {
      const [r] = await tx<Sum[]>`
        select count(*)::int as n, coalesce(sum(coalesce(x.total_sales, 0) + coalesce(x.account_sales, 0)), 0)::float8 as amount
          from public.daily_sales_summary x
         where ${rows(p)} and x.sales_date between ${p.start}::date and ${p.end}::date and x.sales_date < ${today}::date
           and coalesce(x.status, '') not in ('closed', 'approved')`;
      return r;
    },

    async closedNotPosted(p: Period) {
      const [r] = await tx<Sum[]>`
        select count(*)::int as n, coalesce(sum(coalesce(x.total_sales, 0) + coalesce(x.account_sales, 0)), 0)::float8 as amount
          from public.daily_sales_summary x
         where ${rows(p)} and x.sales_date between ${p.start}::date and ${p.end}::date
           and x.status in ('closed', 'approved') and not coalesce(x.ledger_posted, false)`;
      return r;
    },

    /** A pending entry keeps its lines in pending_lines; older ones have them in the ledger. */
    async journalsPending(p: Period) {
      const [r] = await tx<Sum[]>`
        select count(*)::int as n, coalesce(sum(coalesce(
                 (select sum((l ->> 'debit')::numeric) from jsonb_array_elements(
                    case when jsonb_typeof(x.pending_lines) = 'array' then x.pending_lines else '[]'::jsonb end) l),
                 (select sum(t.debit) from public.account_transactions t where t.batch_id = x.id and not coalesce(t.is_voided, false)), 0)), 0)::float8 as amount
          from public.journal_entry_batches x
         where ${ledger(p)} and x.approval_status = 'pending' and x.batch_date between ${p.start}::date and ${p.end}::date`;
      return r;
    },

    /** Same rule as the accountant dashboard: no account, waiting for approval, or not posted. */
    async expensesPending(p: Period) {
      const [r] = await tx<Sum[]>`
        select count(*)::int as n, coalesce(sum(x.amount), 0)::float8 as amount from public.expenses x
         where ${rows(p)} and x.deleted_at is null and coalesce(x.approval_status, '') <> 'rejected'
           and x.expense_date between ${p.start}::date and ${p.end}::date
           and (x.account_id is null or x.approval_status = 'pending' or not coalesce(x.ledger_posted, false))`;
      return r;
    },

    async vatSplitsPending(p: Period) {
      const [r] = await tx<Sum[]>`
        select count(*)::int as n, coalesce(sum(x.amount), 0)::float8 as amount from public.expenses x
         where ${rows(p)} and x.deleted_at is null and coalesce(x.approval_status, '') <> 'rejected'
           and x.expense_date between ${p.start}::date and ${p.end}::date and x.vat_split_status = 'pending'`;
      return r;
    },

    /** Balance of 1015 at the month's end: card takings whose payout is not recorded. */
    async cardClearing(p: Period) {
      const [r] = await tx<{ amount: number }[]>`
        select coalesce(sum(coalesce(x.debit, 0) - coalesce(x.credit, 0)), 0)::float8 as amount
          from public.account_transactions x join public.chart_of_accounts c on c.id = x.account_id and c.tenant_id = x.tenant_id
         where ${ledger(p)} and c.account_code = '1015' and not coalesce(x.is_voided, false) and x.transaction_date <= ${p.end}::date`;
      return r.amount;
    },

    /** post_stock_count_true_up keeps one entry per account and month for the whole business. */
    async stockCounts(p: Period) {
      const [r] = await tx<{ n: number }[]>`
        select count(*)::int as n from public.journal_entry_batches x
         where x.tenant_id = ${p.tenantId} and x.approval_status is distinct from 'rejected'
           and x.reference_number like 'STOCK-%-' || to_char(${p.end}::date, 'YYYYMM')`;
      return r.n;
    },

    /** Branches with overheads and no accrual (post_overhead_month_accrual: OHACC-YYYYMM[-BRANCH]). */
    async overheadMissing(p: Period) {
      const [r] = await tx<Sum[]>`
        select count(*)::int as n, coalesce(sum(o.amount), 0)::float8 as amount from (
          select x.branch_id, sum(x.monthly_amount) as amount from public.overhead_allocation x
           where ${rows(p)} and x.is_active and coalesce(x.monthly_amount, 0) > 0
             and x.created_at::date <= (date_trunc('month', ${p.start}::date) + interval '1 month - 1 day')::date
           group by x.branch_id) o
         where not exists (select 1 from public.journal_entry_batches x
                where x.tenant_id = ${p.tenantId} and x.approval_status is distinct from 'rejected'
                  and x.reference_number = 'OHACC-' || to_char(${p.start}::date, 'YYYYMM')
                        || coalesce('-' || upper(substring(replace(o.branch_id::text, '-', '') from 1 for 6)), ''))`;
      return r;
    },

    async payrollNotPosted(p: Period) {
      const [r] = await tx<Sum[]>`
        select count(*)::int as n, coalesce(sum(x.amount), 0)::float8 as amount from public.payroll_records x
         where ${rows(p)} and not coalesce(x.ledger_posted, false) and x.period_end between ${p.start}::date and ${p.end}::date`;
      return r;
    },

    async vatReturns(restaurantId: string) {
      return tx<VatReturnRow[]>`
        select period_start::text as start, period_end::text as end, status from public.vat_returns
         where restaurant_id = ${restaurantId}`;
    },

    /** Debits less credits of the whole restaurant's books to the month's end (branches may lend to each other). */
    async trialBalanceDifference(p: Period) {
      const [r] = await tx<{ amount: number }[]>`
        select coalesce(sum(coalesce(x.debit, 0) - coalesce(x.credit, 0)), 0)::float8 as amount
          from public.account_transactions x
         where ${ledger(p, null)} and not coalesce(x.is_voided, false) and x.transaction_date <= ${p.end}::date`;
      return r.amount;
    },

    /** Days of the month outside any lock. */
    async unlockedDays(p: Period) {
      const [r] = await tx<{ n: number }[]>`
        select count(*)::int as n from generate_series(${p.start}::date, ${p.end}::date, interval '1 day') d
         where not exists (select 1 from public.fiscal_period_locks l
                where l.restaurant_id = ${p.restaurantId} and l.is_locked and d::date between l.period_start and l.period_end)`;
      return r.n;
    },

    /** One row per day and branch with POS sales or an End of Day. */
    async pipeline(p: Period, timezone: string) {
      return tx<PipelineDay[]>`
        with pos as (
          select (x.created_at at time zone ${timezone})::date as d, x.branch_id, round(sum(x.total), 2) as total
            from public.sales_transactions x
           where ${rows(p)} and x.voided_at is null and x.voids_transaction_id is null
             and x.created_at >= (${p.start}::date)::timestamp at time zone ${timezone}
             and x.created_at < (${p.end}::date + 1)::timestamp at time zone ${timezone}
           group by 1, 2),
        eod as (
          select x.sales_date as d, x.branch_id, sum(coalesce(x.total_sales, 0) + coalesce(x.account_sales, 0)) as total,
                 bool_and(coalesce(x.status, '') in ('closed', 'approved')) as closed, bool_and(coalesce(x.ledger_posted, false)) as posted,
                 bool_and(coalesce(x.ledger_posted, false) and coalesce(b.approval_status, 'approved') = 'approved') as approved
            from public.daily_sales_summary x left join public.journal_entry_batches b on b.id = x.ledger_batch_id
           where ${rows(p)} and x.sales_date between ${p.start}::date and ${p.end}::date
           group by 1, 2)
        select coalesce(pos.d, eod.d)::text as date, coalesce(pos.branch_id, eod.branch_id) as "branchId",
               coalesce(pos.total, 0)::float8 as "posTotal",
               case when eod.d is null then 'none' when eod.closed then 'closed' else 'open' end as "endOfDay",
               eod.total::float8 as "endOfDayTotal", coalesce(eod.posted, false) as posted, coalesce(eod.approved, false) as approved
          from pos full join eod on eod.d = pos.d and coalesce(eod.branch_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(pos.branch_id, '00000000-0000-0000-0000-000000000000'::uuid)
         order by 1, 2`;
    },
  };
}
