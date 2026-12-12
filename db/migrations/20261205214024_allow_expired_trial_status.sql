-- expire_trials() (cron job expire-trials-hourly) moves an ended trial to the Free plan with status
-- 'expired', which the app expects (trial banner, admin "extend trial", health score), but the
-- status check never allowed 'expired' (20260526105607 replaced it without it). So every run that
-- found an ended trial failed and changed nothing: on staging every hour since 24 November 2026.
-- This allows 'expired' and records each expiry in audit_logs (the old insert named a column that
-- does not exist, and the error was swallowed).

ALTER TABLE public.tenants DROP CONSTRAINT IF EXISTS tenants_status_check;
ALTER TABLE public.tenants ADD CONSTRAINT tenants_status_check
  CHECK (status = ANY (ARRAY['active'::text, 'trial'::text, 'expired'::text, 'suspended'::text, 'archived'::text, 'past_due'::text, 'canceled'::text]));

CREATE OR REPLACE FUNCTION public.expire_trials()
 RETURNS TABLE(tenant_id uuid, previous_plan uuid, downgraded_to uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_free_plan_id uuid;
  v_row RECORD;
BEGIN
  SELECT id INTO v_free_plan_id FROM public.plans WHERE name = 'free' LIMIT 1;
  IF v_free_plan_id IS NULL THEN
    RAISE EXCEPTION 'Free plan not found - cannot expire trials';
  END IF;

  FOR v_row IN
    SELECT t.id, t.plan_id, t.trial_ends_at
    FROM public.tenants t
    WHERE t.status = 'trial'
      AND t.trial_ends_at IS NOT NULL
      AND t.trial_ends_at < now()
      AND (t.plan_id IS DISTINCT FROM v_free_plan_id)
    FOR UPDATE
  LOOP
    UPDATE public.tenants
    SET plan_id = v_free_plan_id,
        status = 'expired',
        updated_at = now()
    WHERE id = v_row.id;

    INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    VALUES (v_row.id, NULL, 'TENANT_TRIAL_EXPIRED', 'tenant', v_row.id,
            jsonb_build_object('status', 'trial', 'plan_id', v_row.plan_id, 'trial_ends_at', v_row.trial_ends_at),
            jsonb_build_object('status', 'expired', 'plan_id', v_free_plan_id));

    tenant_id := v_row.id;
    previous_plan := v_row.plan_id;
    downgraded_to := v_free_plan_id;
    RETURN NEXT;
  END LOOP;
END;
$function$;
REVOKE ALL ON FUNCTION public.expire_trials() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_trials() TO service_role;
