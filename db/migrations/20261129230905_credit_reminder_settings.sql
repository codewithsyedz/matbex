-- Overdue statement emails to credit customers (docs/plans/customer-aging-and-statements.md).
-- Opt-in per restaurant and off by default: nothing is sent until an owner or manager switches
-- it on (PUT /api/v1/credit/reminder-settings). The weekly credit-reminders job emails each
-- customer with an email address and an amount older than min_days_overdue, and logs each email.

CREATE TABLE IF NOT EXISTS public.credit_reminder_settings (
  restaurant_id    uuid PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  tenant_id        uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  enabled          boolean NOT NULL DEFAULT false,
  min_days_overdue integer NOT NULL DEFAULT 30 CHECK (min_days_overdue IN (30, 60, 90)),
  reply_to         text CHECK (reply_to IS NULL OR reply_to ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  updated_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.credit_reminder_log (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  restaurant_id  uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  customer_id    uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  sent_to        text NOT NULL,
  amount_due     numeric(14,2) NOT NULL,
  amount_overdue numeric(14,2) NOT NULL,
  period_key     text NOT NULL,
  sent           boolean NOT NULL,
  detail         text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT credit_reminder_log_once UNIQUE (customer_id, period_key)
);
CREATE INDEX IF NOT EXISTS idx_credit_reminder_log_restaurant ON public.credit_reminder_log (restaurant_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['credit_reminder_settings', 'credit_reminder_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "Tenant members can view %s" ON public.%I', t, t);
    EXECUTE format('CREATE POLICY "Tenant members can view %s" ON public.%I FOR SELECT USING '
                   '(public.is_superadmin(auth.uid()) OR public.user_belongs_to_tenant(auth.uid(), tenant_id))', t, t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM authenticated', t);
  END LOOP;
END $$;
