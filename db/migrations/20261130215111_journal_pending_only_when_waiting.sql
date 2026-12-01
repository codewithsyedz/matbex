-- Journal entries are "pending" only while their lines wait for approval (pending_lines).
-- Before, every entry made by someone below manager was marked pending, even when its lines were
-- written to the ledger at once: 5,069 on staging, with Approve refused (no lines), Acknowledge
-- failing on audit_logs columns that do not exist, and Reject leaving the amounts in the books.
-- Existing entries are not changed here.

CREATE OR REPLACE FUNCTION public.enforce_journal_entry_approval_state()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_is_privileged boolean := false;
BEGIN
  IF v_user IS NULL THEN
    RETURN NEW;
  END IF;

  v_is_privileged :=
    public.is_superadmin(v_user)
    OR public.has_tenant_role(v_user, NEW.tenant_id, 'owner'::app_role)
    OR public.has_tenant_role(v_user, NEW.tenant_id, 'manager'::app_role);

  -- Nothing is waiting: the caller (a posting function with its own access checks; browsers have
  -- no insert rights here) writes the lines itself in this transaction. Calling that "pending"
  -- left entries that already counted in the ledger with nothing to approve. Only an owner or
  -- manager is recorded as having approved something.
  IF NOT v_is_privileged AND NEW.pending_lines IS NULL THEN
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
    RETURN NEW;
  END IF;

  IF NOT v_is_privileged THEN
    NEW.approval_status := 'pending';
    NEW.is_posted := false;
    NEW.posted_at := NULL;
    NEW.posted_by := NULL;
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reject_journal_entry(p_batch_id uuid, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_tenant uuid;
  v_status text;
  v_branch uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF COALESCE(btrim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'Rejection reason is required';
  END IF;

  SELECT tenant_id, approval_status, branch_id INTO v_tenant, v_status, v_branch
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
    RAISE EXCEPTION 'Only owners or managers can reject journal entries';
  END IF;

  IF NOT public.can_access_journal_branch(v_branch) THEN
    RAISE EXCEPTION 'You do not have access to this branch''s journal entries';
  END IF;

  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'Batch is not pending (current status: %)', v_status;
  END IF;

  IF EXISTS (SELECT 1 FROM public.account_transactions
              WHERE batch_id = p_batch_id AND NOT COALESCE(is_voided, false)) THEN
    RAISE EXCEPTION 'This entry is already in the ledger, so rejecting it would not remove it. Reverse it from where it was made (the expense, purchase, sales day or adjustment), or acknowledge it.';
  END IF;

  UPDATE public.journal_entry_batches
     SET approval_status  = 'rejected',
         rejected_by      = v_user,
         rejected_at      = now(),
         rejection_reason = p_reason
   WHERE id = p_batch_id;

  RETURN p_batch_id;
END;
$function$;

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

  UPDATE public.journal_entry_batches
  SET approval_status = 'approved',
      approved_by = v_user,
      approved_at = now(),
      is_posted = true,
      posted_at = COALESCE(posted_at, now()),
      posted_by = COALESCE(posted_by, created_by)
  WHERE id = p_batch_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (
    v_tenant, v_user, 'JOURNAL_ENTRY_ACKNOWLEDGED', 'journal_entry_batches', p_batch_id,
    jsonb_build_object('reason', 'already posted directly to ledger', 'transaction_count', v_tx_count)
  );

  RETURN p_batch_id;
END;
$function$;
