-- Sales day posting failures are recorded by the server only (server/src/modules/ledger/sales-posting.ts):
-- one per closing, shown on the Sale Posting Monitor, closed when the day posts or is reopened.
-- Before, the Day-End screen also logged each failed click and alerted everyone with a finance
-- role in any restaurant of the business, any cashier could log or resolve one, and nothing closed.
-- Failures recorded before this are not changed here.

ALTER TABLE public.sale_posting_failures
  ADD COLUMN IF NOT EXISTS sales_day_id uuid REFERENCES public.daily_sales_summary(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS sale_posting_failures_open_day ON public.sale_posting_failures (sales_day_id)
  WHERE resolved_at IS NULL AND sales_day_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sale_posting_failures_day ON public.sale_posting_failures (sales_day_id) WHERE sales_day_id IS NOT NULL;

DROP POLICY IF EXISTS "Insert sale posting failures in accessible restaurants" ON public.sale_posting_failures;
DROP POLICY IF EXISTS "Managers can resolve sale posting failures" ON public.sale_posting_failures;
REVOKE ALL ON public.sale_posting_failures FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.sale_posting_failures FROM authenticated;

DROP FUNCTION IF EXISTS public.log_sale_posting_failure(uuid, date, text, uuid, uuid, text, text, jsonb);

-- The day reached the ledger, or is open again: its failures are over.
CREATE OR REPLACE FUNCTION public.close_sale_posting_failures()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  UPDATE sale_posting_failures SET resolved_at = now(), resolved_by = NULL
   WHERE restaurant_id = NEW.restaurant_id AND resolved_at IS NULL
     AND (sales_day_id = NEW.id OR (sales_day_id IS NULL AND context->>'daily_sales_id' = NEW.id::text));
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.close_sale_posting_failures() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_close_sale_posting_failures ON public.daily_sales_summary;
CREATE TRIGGER trg_close_sale_posting_failures AFTER UPDATE OF ledger_posted, status ON public.daily_sales_summary
  FOR EACH ROW WHEN ((COALESCE(NEW.ledger_posted, false) AND NOT COALESCE(OLD.ledger_posted, false))
                     OR (NEW.status NOT IN ('closed', 'approved') AND OLD.status IN ('closed', 'approved')))
  EXECUTE FUNCTION public.close_sale_posting_failures();

CREATE OR REPLACE FUNCTION public.resolve_sale_posting_failure(_failure_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_user uuid := auth.uid();
BEGIN
  UPDATE public.sale_posting_failures f
  SET resolved_at = now(), resolved_by = v_user
  WHERE f.id = _failure_id AND f.resolved_at IS NULL
    AND (public.is_superadmin(v_user)
         OR (public.can_access_restaurant(f.restaurant_id)
             AND (f.branch_id IS NULL OR public.user_can_access_branch(v_user, f.restaurant_id, f.branch_id))
             AND (EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_user AND ur.restaurant_id = f.restaurant_id
                                                               AND ur.role IN ('owner', 'manager', 'accountant'))
                  OR EXISTS (SELECT 1 FROM public.user_tenant_roles utr WHERE utr.user_id = v_user AND utr.tenant_id = f.tenant_id
                                                                          AND utr.role IN ('owner', 'manager')))));

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Failure not found, already resolved or not authorised';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.resolve_sale_posting_failure(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_sale_posting_failure(uuid) TO authenticated, service_role;
