-- Closed sales days post to the ledger automatically (docs/plans/automatic-sales-posting.md).
-- The worker (post-closed-sales-days, every 5 minutes) posts each day closed after this migration,
-- to the branch's revenue account or 4000, without AI. Days closed before it have no closed_at and
-- are never posted automatically: that changes reported revenue and VAT, so a person does it.

ALTER TABLE public.daily_sales_summary
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_by uuid;
COMMENT ON COLUMN public.daily_sales_summary.closed_at IS
  'Set by the database when the day is closed (cleared on reopen). NULL on days closed before automatic posting existed.';

CREATE TABLE IF NOT EXISTS public.branch_sales_posting (
  branch_id          uuid PRIMARY KEY REFERENCES public.branches(id) ON DELETE CASCADE,
  restaurant_id      uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  tenant_id          uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  auto_post          boolean NOT NULL DEFAULT true,
  revenue_account_id uuid REFERENCES public.chart_of_accounts(id) ON DELETE RESTRICT,
  updated_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- One row per day the server tried to post: what happened last and when it tries again.
CREATE TABLE IF NOT EXISTS public.sales_day_postings (
  sales_day_id    uuid PRIMARY KEY REFERENCES public.daily_sales_summary(id) ON DELETE CASCADE,
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  restaurant_id   uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  status          text NOT NULL CHECK (status IN ('posted', 'failed', 'needs_person')),
  attempts        integer NOT NULL DEFAULT 1,
  error_code      text,
  error_message   text,
  last_attempt_at timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz,
  notified_at     timestamptz,
  posted_by       uuid
);
CREATE INDEX IF NOT EXISTS idx_sales_day_postings_restaurant ON public.sales_day_postings (restaurant_id, status);

-- Days with POS sales and no day record: one alert per branch and day.
CREATE TABLE IF NOT EXISTS public.sales_day_missing_alerts (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  branch_id     uuid REFERENCES public.branches(id) ON DELETE CASCADE,
  sales_date    date NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_day_missing_alerts_once UNIQUE NULLS NOT DISTINCT (restaurant_id, branch_id, sales_date)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['branch_sales_posting', 'sales_day_postings', 'sales_day_missing_alerts'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY "View %s in accessible restaurants" ON public.%I FOR SELECT TO authenticated USING '
                   '(public.can_access_restaurant(restaurant_id))', t, t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM authenticated', t);
  END LOOP;
END $$;

-- Closing is recorded by the database, and browsers cannot touch the posting columns or the
-- figures of a posted day. Now that a closed day posts by itself, those columns decide what
-- reaches the books. SECURITY INVOKER on purpose: current_user tells browser writes
-- (authenticated) from the posting and reversal functions (SECURITY DEFINER).
CREATE OR REPLACE FUNCTION public.guard_daily_sales_posting()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_browser boolean := current_user IN ('authenticated', 'anon');
  v_figures boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF v_browser THEN
      NEW.ledger_posted := false; NEW.ledger_batch_id := NULL; NEW.ledger_posted_at := NULL; NEW.ai_revenue_account_id := NULL;
    END IF;
    -- A day inserted already closed skipped the close checks: it waits for a person to post it.
    NEW.closed_at := NULL; NEW.closed_by := NULL;
    RETURN NEW;
  END IF;

  v_figures := (NEW.cash_sales, NEW.card_sales, NEW.delivery_sales, NEW.other_sales, NEW.account_sales, NEW.sales_date, NEW.branch_id)
    IS DISTINCT FROM (OLD.cash_sales, OLD.card_sales, OLD.delivery_sales, OLD.other_sales, OLD.account_sales, OLD.sales_date, OLD.branch_id);

  IF v_browser THEN
    IF (COALESCE(NEW.ledger_posted, false), NEW.ledger_batch_id, NEW.ledger_posted_at, NEW.ai_revenue_account_id, NEW.tenant_id, NEW.restaurant_id)
       IS DISTINCT FROM
       (COALESCE(OLD.ledger_posted, false), OLD.ledger_batch_id, OLD.ledger_posted_at, OLD.ai_revenue_account_id, OLD.tenant_id, OLD.restaurant_id) THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Ledger posting fields are set by the server' USING ERRCODE = '42501';
    END IF;
    IF COALESCE(OLD.ledger_posted, false) AND (v_figures OR NEW.status IS DISTINCT FROM OLD.status) THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: This day is in the ledger. Reverse its posting before changing it.';
    END IF;
    NEW.closed_at := OLD.closed_at; NEW.closed_by := OLD.closed_by;
  END IF;

  IF NEW.status IN ('closed', 'approved') AND OLD.status NOT IN ('closed', 'approved') THEN
    NEW.closed_at := now(); NEW.closed_by := auth.uid();
  ELSIF NEW.status NOT IN ('closed', 'approved') THEN
    NEW.closed_at := NULL; NEW.closed_by := NULL;
  ELSIF v_browser AND v_figures AND OLD.closed_at IS NOT NULL THEN
    -- Figures changed after closing: whoever changed them now answers for the day.
    NEW.closed_at := now(); NEW.closed_by := auth.uid();
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS aa_guard_daily_sales_posting ON public.daily_sales_summary;
CREATE TRIGGER aa_guard_daily_sales_posting BEFORE INSERT OR UPDATE ON public.daily_sales_summary
  FOR EACH ROW EXECUTE FUNCTION public.guard_daily_sales_posting();

-- The day's lines that still count in the ledger (not voided, not reversed).
CREATE OR REPLACE FUNCTION public.sales_day_has_live_lines(p_sales_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM account_transactions t
     WHERE t.reference_type = 'sale' AND t.reference_id = p_sales_id AND NOT COALESCE(t.is_voided, false)
       AND NOT EXISTS (SELECT 1 FROM account_transactions r
                        WHERE r.original_transaction_id = t.id AND r.reference_type = 'sale_reversal' AND NOT COALESCE(r.is_voided, false)))
$function$;
REVOKE ALL ON FUNCTION public.sales_day_has_live_lines(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sales_day_has_live_lines(uuid) TO service_role;

-- Posts one closed day to a fixed revenue account: p_account_id, else the branch's, else 4000.
-- Server only: callers (the worker and POST /api/v1/ledger/sales-days/:id/post) check access.
CREATE OR REPLACE FUNCTION public.post_closed_sales_day(p_sales_id uuid, p_account_id uuid DEFAULT NULL, p_actor uuid DEFAULT NULL)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_day public.daily_sales_summary;
  v_account uuid;
  v_batch uuid;
BEGIN
  SELECT * INTO v_day FROM daily_sales_summary WHERE id = p_sales_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: Sales day not found'; END IF;
  IF COALESCE(v_day.ledger_posted, false) THEN RAISE EXCEPTION 'ALREADY_POSTED: This day is already in the ledger'; END IF;
  IF v_day.status NOT IN ('closed', 'approved') THEN RAISE EXCEPTION 'DAY_NOT_CLOSED: Close the sales day before posting it'; END IF;
  IF public.sales_day_has_live_lines(p_sales_id) THEN
    RAISE EXCEPTION 'LEDGER_LINES_EXIST: The ledger already has live entries for this day, although the day is marked not posted. Check them before posting again.';
  END IF;

  IF v_day.cash_sales + v_day.card_sales + v_day.delivery_sales + v_day.other_sales + v_day.account_sales = 0 THEN
    UPDATE daily_sales_summary SET ledger_posted = true, ledger_posted_at = now(), ledger_batch_id = NULL WHERE id = p_sales_id;
    RETURN NULL; -- nothing sold: no entry
  END IF;

  v_account := COALESCE(p_account_id,
    (SELECT s.revenue_account_id FROM branch_sales_posting s WHERE s.branch_id = v_day.branch_id),
    (SELECT c.id FROM chart_of_accounts c WHERE c.tenant_id = v_day.tenant_id AND c.account_code = '4000' AND c.account_type = 'revenue' AND c.is_active LIMIT 1));
  IF v_account IS NULL THEN
    RAISE EXCEPTION 'REVENUE_ACCOUNT_MISSING: Choose a revenue account for this branch (account 4000 is missing or inactive)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM chart_of_accounts c WHERE c.id = v_account AND c.tenant_id = v_day.tenant_id AND c.account_type = 'revenue' AND c.is_active) THEN
    RAISE EXCEPTION 'REVENUE_ACCOUNT_INVALID: The revenue account is inactive, not a revenue account, or not in this business';
  END IF;
  IF EXISTS (SELECT 1 FROM account_branch_visibility v WHERE v.account_id = v_account)
     AND NOT EXISTS (SELECT 1 FROM account_branch_visibility v WHERE v.account_id = v_account AND v.branch_id = v_day.branch_id) THEN
    RAISE EXCEPTION 'REVENUE_ACCOUNT_INVALID: The revenue account is not available for this branch';
  END IF;

  UPDATE daily_sales_summary SET ai_revenue_account_id = v_account WHERE id = p_sales_id;
  v_batch := public.post_daily_sales_to_ledger(p_sales_id);
  IF p_actor IS NOT NULL THEN
    UPDATE journal_entry_batches SET posted_by = p_actor WHERE id = v_batch;
  END IF;
  RETURN v_batch;
END;
$function$;
REVOKE ALL ON FUNCTION public.post_closed_sales_day(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_closed_sales_day(uuid, uuid, uuid) TO service_role;

-- The older confirm path gets the same double-posting check.
CREATE OR REPLACE FUNCTION public.apply_ai_income_account_and_post(p_sales_id uuid, p_account_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_sales record; v_account record; v_actor uuid:=auth.uid(); v_batch uuid;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED: Sign in is required'; END IF;
  SELECT * INTO v_sales FROM public.daily_sales_summary WHERE id=p_sales_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND: Sales day not found'; END IF;
  IF COALESCE(v_sales.ledger_posted,false) THEN RAISE EXCEPTION 'VALIDATION_ERROR: Sales already posted'; END IF;
  IF v_sales.status NOT IN ('closed','approved') THEN RAISE EXCEPTION 'VALIDATION_ERROR: Sales day must be closed'; END IF;
  IF NOT (public.is_superadmin(v_actor) OR (public.can_access_restaurant(v_sales.restaurant_id) AND EXISTS (SELECT 1 FROM public.user_tenant_roles utr WHERE utr.user_id=v_actor AND utr.tenant_id=v_sales.tenant_id AND utr.role IN ('owner','manager','accountant')))) THEN RAISE EXCEPTION 'FORBIDDEN: Finance role and restaurant access are required'; END IF;
  SELECT id,tenant_id,account_type,is_active INTO v_account FROM public.chart_of_accounts WHERE id=p_account_id;
  IF NOT FOUND OR v_account.tenant_id<>v_sales.tenant_id OR NOT v_account.is_active OR v_account.account_type<>'revenue' THEN RAISE EXCEPTION 'VALIDATION_ERROR: Select an active revenue account for this tenant'; END IF;
  IF EXISTS (SELECT 1 FROM public.account_branch_visibility WHERE account_id=p_account_id) AND NOT EXISTS (SELECT 1 FROM public.account_branch_visibility WHERE account_id=p_account_id AND branch_id=v_sales.branch_id) THEN RAISE EXCEPTION 'VALIDATION_ERROR: Revenue account is not available for this branch'; END IF;
  IF public.sales_day_has_live_lines(p_sales_id) THEN RAISE EXCEPTION 'VALIDATION_ERROR: The ledger already has live entries for this day. Check them before posting again.'; END IF;
  UPDATE public.daily_sales_summary SET ai_revenue_account_id=p_account_id WHERE id=p_sales_id;
  v_batch:=public.post_daily_sales_to_ledger(p_sales_id);
  RETURN v_batch;
END;
$function$;
