-- Customer balance repair (docs/plans/customer-aging-and-statements.md, "Finding").
--
-- Some legacy accounts have a stored balance that disagrees with their transactions: a "custom"
-- invoice and a linked invoice both credited the same sales, so recompute_customer_balance
-- counts them as paid twice (one customer on the staging copy of production: 0.00 recorded,
-- 95.00 owed). The formula stays as it is. Instead:
--   * customers.balance_repair is a per-customer correction that recompute_customer_balance adds;
--     an owner sets it after reviewing the account (POST /api/v1/credit/customers/:id/repair-balance),
--     and every repair is kept in customer_balance_repairs. It posts nothing to the ledger: the
--     ledger is built from the transactions and isn't affected by this bug.
--   * current_balance and balance_repair are written only by recompute_customer_balance and the
--     repair. A guard keeps any other UPDATE (including a browser's) from changing them.

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS balance_repair numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS balance_repair_at timestamptz;

CREATE TABLE IF NOT EXISTS public.customer_balance_repairs (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  restaurant_id        uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  customer_id          uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  recorded_before      numeric(14,2) NOT NULL,
  transactions_total   numeric(14,2) NOT NULL,
  repair_before        numeric(14,2) NOT NULL,
  repair_after         numeric(14,2) NOT NULL,
  recorded_after       numeric(14,2) NOT NULL,
  reason               text NOT NULL,
  approved_by          uuid,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_customer_balance_repairs_customer ON public.customer_balance_repairs (customer_id, created_at DESC);
ALTER TABLE public.customer_balance_repairs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Tenant members can view balance repairs"
  ON public.customer_balance_repairs FOR SELECT
  USING (public.is_superadmin(auth.uid()) OR public.user_belongs_to_tenant(auth.uid(), tenant_id));
REVOKE ALL ON public.customer_balance_repairs FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.customer_balance_repairs FROM authenticated;

-- Only the balance recompute and the repair change these two columns.
CREATE OR REPLACE FUNCTION public.guard_customer_balance_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
BEGIN
  IF current_setting('matbex.customer_balance_sync', true) IS DISTINCT FROM 'on' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.balance_repair := 0;
      NEW.balance_repair_at := NULL;
    ELSE
      NEW.current_balance := OLD.current_balance;
      NEW.balance_repair := OLD.balance_repair;
      NEW.balance_repair_at := OLD.balance_repair_at;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_customer_balance_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_customer_balance_columns ON public.customers;
CREATE TRIGGER trg_guard_customer_balance_columns
  BEFORE INSERT OR UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.guard_customer_balance_columns();

-- The formula of 20261110172707, before the floor at 0 and without the repair. Internal.
CREATE OR REPLACE FUNCTION public.customer_balance_formula(_customer_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT COALESCE((SELECT SUM(GREATEST(st.total - COALESCE(st.paid_amount, 0), 0))
                     FROM public.sales_transactions st
                    WHERE st.customer_id = _customer_id
                      AND st.settlement_status = 'unpaid'
                      AND st.voided_at IS NULL), 0)
       + COALESCE((SELECT SUM(CASE WHEN a.adjustment_type IN ('debit', 'correction') THEN a.amount
                                   WHEN a.adjustment_type IN ('credit', 'write_off') THEN -a.amount
                                   ELSE 0 END)
                     FROM public.customer_balance_adjustments a
                    WHERE a.customer_id = _customer_id AND a.transaction_id IS NULL), 0)
       - COALESCE((SELECT SUM(si.amount_paid)
                     FROM public.settlement_invoices si
                    WHERE si.customer_id = _customer_id
                      AND NOT EXISTS (SELECT 1 FROM public.sales_transactions l WHERE l.settlement_invoice_id = si.id)), 0)
$$;
REVOKE ALL ON FUNCTION public.customer_balance_formula(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.customer_balance_formula(uuid) TO service_role;

-- Same balance as before, plus the customer's repair.
CREATE OR REPLACE FUNCTION public.recompute_customer_balance(_customer_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  PERFORM set_config('matbex.customer_balance_sync', 'on', true);
  UPDATE public.customers c
     SET current_balance = GREATEST(0, public.customer_balance_formula(c.id) + c.balance_repair),
         updated_at = now()
   WHERE c.id = _customer_id;
  PERFORM set_config('matbex.customer_balance_sync', 'off', true);
END;
$$;
