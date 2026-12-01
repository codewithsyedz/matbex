-- Closes the two cross-business leaks on production. Run production-isolation-check.sql first and
-- run this only if it shows LEAK and no policy is marked REVIEW.
--
-- Changes three policies and no data, in one transaction: if anything is not as expected it stops
-- and nothing changes. Safe to run twice. Uses only functions production already has (the repo's
-- migration 20261130081027 uses has_role_in_tenant, which production does not). That migration
-- replaces these policies at cutover. Undo: production-isolation-undo.sql (reopens the leaks).
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE missing text;
BEGIN
  SELECT string_agg(f, ', ') INTO missing
    FROM unnest(ARRAY['public.is_superadmin(uuid)', 'public.user_belongs_to_tenant(uuid,uuid)', 'public.get_restaurant_tenant_id(uuid)',
                      'public.user_can_access_branch(uuid,uuid,uuid)']) f
   WHERE to_regprocedure(f) IS NULL;
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'Stopped, nothing changed: missing function(s) %', missing; END IF;

  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('receipt_templates', 'staff_advance_repayments')
                AND permissive = 'PERMISSIVE' AND policyname NOT IN (
                  'Tenant members read receipt templates', 'Owners/managers manage receipt templates', 'Branch pin restriction',
                  'Managers and owners can view advance repayments', 'Managers and owners can create advance repayments',
                  'Managers and owners can update advance repayments', 'Owners can delete advance repayments')) THEN
    RAISE EXCEPTION 'Stopped, nothing changed: unexpected extra policy on one of the two tables';
  END IF;
  -- Without these, making the branch pin a restriction would lock owners and managers out.
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'staff_advance_repayments' AND permissive = 'PERMISSIVE'
        AND policyname IN ('Managers and owners can view advance repayments', 'Managers and owners can create advance repayments',
                           'Managers and owners can update advance repayments', 'Owners can delete advance repayments')) <> 4 THEN
    RAISE EXCEPTION 'Stopped, nothing changed: the owner/manager policies on staff_advance_repayments are not all there';
  END IF;
END $$;

ALTER TABLE public.receipt_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_advance_repayments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Tenant members read receipt templates" ON public.receipt_templates;
CREATE POLICY "Tenant members read receipt templates" ON public.receipt_templates
  FOR SELECT TO authenticated
  USING (public.is_superadmin(auth.uid())
         OR public.user_belongs_to_tenant(auth.uid(), receipt_templates.tenant_id)
         OR EXISTS (SELECT 1 FROM public.user_roles ur
                     WHERE ur.user_id = auth.uid() AND public.get_restaurant_tenant_id(ur.restaurant_id) = receipt_templates.tenant_id));

DROP POLICY IF EXISTS "Owners/managers manage receipt templates" ON public.receipt_templates;
CREATE POLICY "Owners/managers manage receipt templates" ON public.receipt_templates
  FOR ALL TO authenticated
  USING (public.is_superadmin(auth.uid())
         OR EXISTS (SELECT 1 FROM public.user_tenant_roles u
                     WHERE u.user_id = auth.uid() AND u.tenant_id = receipt_templates.tenant_id AND u.role IN ('owner', 'manager'))
         OR EXISTS (SELECT 1 FROM public.user_roles ur
                     WHERE ur.user_id = auth.uid() AND ur.role IN ('owner', 'manager')
                       AND public.get_restaurant_tenant_id(ur.restaurant_id) = receipt_templates.tenant_id))
  WITH CHECK (public.is_superadmin(auth.uid())
         OR EXISTS (SELECT 1 FROM public.user_tenant_roles u
                     WHERE u.user_id = auth.uid() AND u.tenant_id = receipt_templates.tenant_id AND u.role IN ('owner', 'manager'))
         OR EXISTS (SELECT 1 FROM public.user_roles ur
                     WHERE ur.user_id = auth.uid() AND ur.role IN ('owner', 'manager')
                       AND public.get_restaurant_tenant_id(ur.restaurant_id) = receipt_templates.tenant_id));

DROP POLICY IF EXISTS "Branch pin restriction" ON public.staff_advance_repayments;
CREATE POLICY "Branch pin restriction" ON public.staff_advance_repayments
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (branch_id IS NULL OR public.user_can_access_branch(auth.uid(), restaurant_id, branch_id))
  WITH CHECK (branch_id IS NULL OR public.user_can_access_branch(auth.uid(), restaurant_id, branch_id));

COMMIT;
-- Now run production-isolation-check.sql again: every policy should say ok.
