-- Acknowledge refused supplier payment entries (reference EXPPAY-…): protect_ap_settlement_batches
-- blocks every update of them unless app.settlement_maintenance is on, which the payment functions
-- set. Acknowledge now sets it for its own status change; nothing else about the entry changes.

CREATE OR REPLACE FUNCTION public.acknowledge_posted_journal_entry(p_batch_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_tenant uuid;
  v_status text;
  v_lines jsonb;
  v_branch uuid;
  v_tx_count int := 0;
  v_maint text;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT tenant_id, approval_status, pending_lines, branch_id
    INTO v_tenant, v_status, v_lines, v_branch
  FROM public.journal_entry_batches
  WHERE id = p_batch_id
  FOR UPDATE;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'Journal entry batch not found';
  END IF;

  IF NOT (
    public.is_superadmin(v_user)
    OR public.has_tenant_role(v_user, v_tenant, 'owner'::app_role)
    OR public.has_tenant_role(v_user, v_tenant, 'manager'::app_role)
  ) THEN
    RAISE EXCEPTION 'Only owners or managers can acknowledge journal entries';
  END IF;

  IF NOT public.can_access_journal_branch(v_branch) THEN
    RAISE EXCEPTION 'You do not have access to this branch''s journal entries';
  END IF;

  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'Batch is not pending (current status: %)', v_status;
  END IF;

  IF v_lines IS NOT NULL AND jsonb_array_length(v_lines) >= 2 THEN
    RAISE EXCEPTION 'This entry has staged lines and must be approved, not acknowledged';
  END IF;

  SELECT count(*) INTO v_tx_count
  FROM public.account_transactions
  WHERE batch_id = p_batch_id AND NOT COALESCE(is_voided, false);

  IF v_tx_count = 0 THEN
    RAISE EXCEPTION 'Nothing to acknowledge: this batch has no live ledger transactions';
  END IF;

  -- Supplier payment entries (EXPPAY-…) refuse any update without this switch; only their status changes here.
  v_maint := current_setting('app.settlement_maintenance', true);
  PERFORM set_config('app.settlement_maintenance', 'on', true);

  UPDATE public.journal_entry_batches
  SET approval_status = 'approved',
      approved_by = v_user,
      approved_at = now(),
      is_posted = true,
      posted_at = COALESCE(posted_at, now()),
      posted_by = COALESCE(posted_by, created_by)
  WHERE id = p_batch_id;
  -- Only for this update, not for the rest of the caller's transaction.
  PERFORM set_config('app.settlement_maintenance', COALESCE(v_maint, ''), true);

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (
    v_tenant, v_user, 'JOURNAL_ENTRY_ACKNOWLEDGED', 'journal_entry_batches', p_batch_id,
    jsonb_build_object('reason', 'already posted directly to ledger', 'transaction_count', v_tx_count)
  );

  RETURN p_batch_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.acknowledge_posted_journal_entry(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acknowledge_posted_journal_entry(uuid) TO authenticated, service_role;
