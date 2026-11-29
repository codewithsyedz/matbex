-- realign_advance_branch no longer edits ledger lines in place.
--
-- It moved a staff advance's ledger legs to the staff member's branch with
-- UPDATE account_transactions SET branch_id, which the phase C edit guard
-- (20261126121749) logs as a line_update and will refuse once enforce_append_only is on.
--
-- Now each live leg on the wrong branch is voided (flag) and posted again unchanged on the
-- same date with the new branch, inside the same journal entry, so the entry stays balanced and
-- history shows the original lines with the reason. Original legs are reposted before reversal
-- legs, and a reposted reversal points to the repost of its original (the reversal-link trigger
-- requires the same branch). Locked periods refuse this exactly as they refused the old UPDATE.
-- Return value and audit row are unchanged (legs_updated = legs moved).
CREATE OR REPLACE FUNCTION public.realign_advance_branch(p_advance_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_adv          record;
  v_staff_branch uuid;
  v_leg          public.account_transactions%ROWTYPE;
  v_new_id       uuid;
  v_map          jsonb := '{}'::jsonb;
  v_legs         int := 0;
  v_reason       text;
BEGIN
  SELECT a.* INTO v_adv FROM public.staff_advances a WHERE a.id = p_advance_id;
  IF v_adv.id IS NULL THEN
    RAISE EXCEPTION 'Advance not found';
  END IF;

  IF NOT (
    -- Owner/manager role must be held in the advance's own restaurant, not any restaurant
    public.has_role(auth.uid(), v_adv.restaurant_id, 'owner'::app_role)
    OR public.has_role(auth.uid(), v_adv.restaurant_id, 'manager'::app_role)
    OR public.is_superadmin(auth.uid())
    -- owners may hold their role at business level only (no row for each restaurant)
    OR public.has_role_in_tenant(public.get_restaurant_tenant_id(v_adv.restaurant_id), ARRAY['owner']::public.app_role[])
  ) THEN
    RAISE EXCEPTION 'Only owners or managers can realign an advance branch';
  END IF;

  IF NOT public.can_access_restaurant(v_adv.restaurant_id) THEN
    RAISE EXCEPTION 'Not authorised for this restaurant';
  END IF;

  SELECT s.branch_id INTO v_staff_branch FROM public.staff s WHERE s.id = v_adv.staff_id;
  IF v_staff_branch IS NULL THEN
    RAISE EXCEPTION 'Staff member has no branch assigned';
  END IF;

  IF v_staff_branch = v_adv.branch_id THEN
    RETURN jsonb_build_object('changed', false, 'branch_id', v_staff_branch, 'legs_updated', 0);
  END IF;

  UPDATE public.staff_advances
     SET branch_id = v_staff_branch
   WHERE id = p_advance_id;

  v_reason := 'Moved to the staff member''s branch (realign_advance_branch)';

  -- Originals first (reversal legs last), oldest first.
  FOR v_leg IN
    SELECT t.* FROM public.account_transactions t
     WHERE t.reference_id = p_advance_id
       AND t.reference_type IN ('staff_advance','staff_advance_reversal','staff_advance_repayment','advance_deduction')
       AND t.branch_id IS DISTINCT FROM v_staff_branch
       AND NOT coalesce(t.is_voided, false)
     ORDER BY (t.reference_type LIKE '%\_reversal'), t.created_at, t.id
  LOOP
    UPDATE public.account_transactions
       SET is_voided = true, voided_at = now(), voided_by = auth.uid(), void_reason = v_reason
     WHERE id = v_leg.id;

    INSERT INTO public.account_transactions (
      tenant_id, account_id, transaction_date, debit, credit, description, reference_type, reference_id,
      created_by, batch_id, channel, branch_id, project_id, original_transaction_id, entry_id
    ) VALUES (
      v_leg.tenant_id, v_leg.account_id, v_leg.transaction_date, v_leg.debit, v_leg.credit, v_leg.description,
      v_leg.reference_type, v_leg.reference_id, coalesce(auth.uid(), v_leg.created_by), v_leg.batch_id,
      v_leg.channel, v_staff_branch, v_leg.project_id,
      -- a reposted reversal follows its original to the reposted copy
      CASE WHEN v_leg.original_transaction_id IS NOT NULL AND v_map ? v_leg.original_transaction_id::text
           THEN (v_map ->> v_leg.original_transaction_id::text)::uuid
           ELSE v_leg.original_transaction_id END,
      v_leg.entry_id
    )
    RETURNING id INTO v_new_id;

    v_map := v_map || jsonb_build_object(v_leg.id::text, v_new_id);
    v_legs := v_legs + 1;
  END LOOP;

  UPDATE public.staff_advance_branch_audit
     SET ledger_legs_updated = v_legs,
         source = 'realign_rpc',
         note = 'Realigned to staff profile branch (legs voided and reposted)'
   WHERE id = (
     SELECT id FROM public.staff_advance_branch_audit
      WHERE advance_id = p_advance_id
      ORDER BY changed_at DESC
      LIMIT 1
   );

  RETURN jsonb_build_object(
    'changed', true,
    'from_branch_id', v_adv.branch_id,
    'branch_id', v_staff_branch,
    'legs_updated', v_legs
  );
END;
$$;
REVOKE ALL ON FUNCTION public.realign_advance_branch(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.realign_advance_branch(uuid) TO authenticated, service_role;
