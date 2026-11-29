/**
 * Queries for customer aging and statements. Every query is scoped by restaurant_id; dates are
 * business days in the restaurant's timezone.
 */
import type { ServiceTx } from "../shared/db.js";
import type { OpenItem, StatementEvent } from "./credit.reports.js";

const TZ = `coalesce((select timezone from public.restaurants where id = $1), 'Asia/Riyadh')`;

/** A sale that went on a customer's tab (as opposed to a paid POS sale with a customer attached). */
const CREDIT_SALE = `st.customer_id is not null and st.voided_at is null
  and (st.settlement_status in ('unpaid', 'settled') or st.settlement_invoice_id is not null
       or exists (select 1 from public.customer_balance_adjustments x where x.transaction_id = st.id))`;

export function creditReportsRepository({ tx }: ServiceTx) {
  return {
    async today(restaurantId: string) {
      const [r] = await tx.unsafe<{ d: string }[]>(`select ((now() at time zone ${TZ})::date)::text as d`, [restaurantId]);
      return r.d;
    },

    /** The terms of recompute_customer_balance, item by item. */
    async openItems(restaurantId: string, customerId: string | null) {
      return tx.unsafe<{ customer_id: string; d: string; amount: number }[]>(
        `select st.customer_id, (st.created_at at time zone ${TZ})::date::text as d,
                greatest(st.total - coalesce(st.paid_amount, 0), 0)::float8 as amount
           from public.sales_transactions st
          where st.restaurant_id = $1 and st.customer_id is not null and st.settlement_status = 'unpaid' and st.voided_at is null
            and ($2::uuid is null or st.customer_id = $2)
         union all
         select a.customer_id, (a.created_at at time zone ${TZ})::date::text,
                (case when a.adjustment_type in ('debit', 'correction') then a.amount
                      when a.adjustment_type in ('credit', 'write_off') then -a.amount else 0 end)::float8
           from public.customer_balance_adjustments a join public.customers c on c.id = a.customer_id
          where c.restaurant_id = $1 and a.transaction_id is null and ($2::uuid is null or a.customer_id = $2)
         union all
         -- Same term as the formula: what an invoice with no sales linked records as paid, dated on its last payment.
         select si.customer_id,
                (coalesce((select max(sp.created_at) from public.settlement_payments sp where sp.settlement_invoice_id = si.id), si.created_at)
                   at time zone ${TZ})::date::text,
                (-si.amount_paid)::float8
           from public.settlement_invoices si
          where si.restaurant_id = $1 and ($2::uuid is null or si.customer_id = $2) and coalesce(si.amount_paid, 0) <> 0
            and not exists (select 1 from public.sales_transactions l where l.settlement_invoice_id = si.id)
         union all
         select c.id, (coalesce(c.balance_repair_at, c.updated_at) at time zone ${TZ})::date::text, c.balance_repair::float8
           from public.customers c
          where c.restaurant_id = $1 and c.balance_repair <> 0 and ($2::uuid is null or c.id = $2)`,
        [restaurantId, customerId],
      ).then((rows) => rows.map<OpenItem>((r) => ({ customerId: r.customer_id, date: r.d, amount: r.amount })));
    },

    async customers(restaurantId: string, ids: string[] | null) {
      return tx<{ id: string; name: string; phone: string | null; email: string | null; credit_limit: number | null; current_balance: number }[]>`
        select id, name, phone, email, credit_limit::float8 as credit_limit, coalesce(current_balance, 0)::float8 as current_balance
          from public.customers
         where restaurant_id = ${restaurantId} and (${ids}::uuid[] is null or id = any(${ids}::uuid[]))`;
    },

    /** Last payment day per customer (invoice payments and payments on sales). */
    async lastPayments(restaurantId: string) {
      return tx.unsafe<{ customer_id: string; d: string }[]>(
        `select customer_id, max(d)::text as d from (
           select si.customer_id, (sp.created_at at time zone ${TZ})::date as d
             from public.settlement_payments sp join public.settlement_invoices si on si.id = sp.settlement_invoice_id
            where si.restaurant_id = $1
           union all
           select a.customer_id, (a.created_at at time zone ${TZ})::date
             from public.customer_balance_adjustments a join public.customers c on c.id = a.customer_id
            where c.restaurant_id = $1 and a.adjustment_type = 'credit' and a.transaction_id is not null
         ) p group by customer_id`,
        [restaurantId],
      );
    },

    /** Sum of each customer's statement events (what their transactions add up to). */
    async eventTotals(restaurantId: string, customerId: string | null) {
      return tx.unsafe<{ customer_id: string; total: number }[]>(
        `select customer_id, round(sum(amount), 2)::float8 as total from (
           select st.customer_id, st.total as amount from public.sales_transactions st
            where st.restaurant_id = $1 and ($2::uuid is null or st.customer_id = $2) and ${CREDIT_SALE}
           union all
           select si.customer_id, -sp.amount from public.settlement_payments sp join public.settlement_invoices si on si.id = sp.settlement_invoice_id
            where si.restaurant_id = $1 and ($2::uuid is null or si.customer_id = $2)
           union all
           select a.customer_id, case when a.adjustment_type in ('debit', 'correction') then a.amount
                                      when a.adjustment_type in ('credit', 'write_off') then -a.amount else 0 end
             from public.customer_balance_adjustments a join public.customers c on c.id = a.customer_id
            where c.restaurant_id = $1 and ($2::uuid is null or a.customer_id = $2)
         ) e group by customer_id`,
        [restaurantId, customerId],
      );
    },

    async lockCustomer(restaurantId: string, customerId: string) {
      const [c] = await tx<{ id: string; tenant_id: string; name: string; current_balance: number; balance_repair: number; formula: number }[]>`
        select c.id, r.tenant_id, c.name, coalesce(c.current_balance, 0)::float8 as current_balance, c.balance_repair::float8 as balance_repair,
               public.customer_balance_formula(c.id)::float8 as formula
          from public.customers c join public.restaurants r on r.id = c.restaurant_id
         where c.id = ${customerId} and c.restaurant_id = ${restaurantId}
         for update of c`;
      return c ?? null;
    },

    async applyRepair(r: {
      tenantId: string; restaurantId: string; customerId: string; recordedBefore: number; transactions: number;
      repairBefore: number; repairAfter: number; reason: string; userId: string;
    }) {
      await tx`select set_config('matbex.customer_balance_sync', 'on', true)`;
      await tx`update public.customers set balance_repair = ${r.repairAfter}, balance_repair_at = now() where id = ${r.customerId}`;
      await tx`select set_config('matbex.customer_balance_sync', 'off', true)`;
      await tx`select public.recompute_customer_balance(${r.customerId})`;
      const [{ b }] = await tx<{ b: number }[]>`select current_balance::float8 as b from public.customers where id = ${r.customerId}`;
      await tx`
        insert into public.customer_balance_repairs
          (tenant_id, restaurant_id, customer_id, recorded_before, transactions_total, repair_before, repair_after, recorded_after, reason, approved_by)
        values (${r.tenantId}, ${r.restaurantId}, ${r.customerId}, ${r.recordedBefore}, ${r.transactions}, ${r.repairBefore},
                ${r.repairAfter}, ${b}, ${r.reason}, ${r.userId})`;
      return b;
    },

    async statementEvents(restaurantId: string, customerId: string): Promise<StatementEvent[]> {
      const rows = await tx.unsafe<{ d: string; kind: StatementEvent["kind"]; reference: string | null; description: string | null; amount: number; at: string }[]>(
        `select (st.created_at at time zone ${TZ})::date::text as d, 'sale' as kind, st.receipt_number as reference,
                'Sale on account' as description, st.total::float8 as amount, st.created_at::text as at
           from public.sales_transactions st
          where st.restaurant_id = $1 and st.customer_id = $2 and ${CREDIT_SALE}
         union all
         select (sp.created_at at time zone ${TZ})::date::text, 'invoice_payment', si.invoice_number,
                'Payment on invoice' || coalesce(' (' || sp.payment_method || ')', ''), (-sp.amount)::float8, sp.created_at::text
           from public.settlement_payments sp join public.settlement_invoices si on si.id = sp.settlement_invoice_id
          where si.restaurant_id = $1 and si.customer_id = $2
         union all
         select (a.created_at at time zone ${TZ})::date::text,
                case when a.transaction_id is not null and a.adjustment_type = 'credit' then 'sale_payment'
                     when a.adjustment_type = 'write_off' then 'write_off'
                     when a.transaction_id is not null and a.adjustment_type = 'debit' then 'write_off_reversal'
                     when a.adjustment_type in ('debit', 'correction') then 'debit'
                     else 'credit' end,
                a.reference_number, coalesce(a.reason, a.adjustment_type),
                (case when a.adjustment_type in ('debit', 'correction') then a.amount else -a.amount end)::float8,
                a.created_at::text
           from public.customer_balance_adjustments a join public.customers c on c.id = a.customer_id
          where c.restaurant_id = $1 and a.customer_id = $2 and a.adjustment_type in ('debit', 'correction', 'credit', 'write_off')`,
        [restaurantId, customerId],
      );
      return rows.map((r) => ({ date: r.d, kind: r.kind, reference: r.reference, description: r.description, amount: r.amount, at: r.at }));
    },
  };
}
