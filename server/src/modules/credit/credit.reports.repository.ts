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
         select si.customer_id, (sp.created_at at time zone ${TZ})::date::text, (-sp.amount)::float8
           from public.settlement_payments sp join public.settlement_invoices si on si.id = sp.settlement_invoice_id
          where si.restaurant_id = $1 and ($2::uuid is null or si.customer_id = $2)
            and not exists (select 1 from public.sales_transactions l where l.settlement_invoice_id = si.id)`,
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
