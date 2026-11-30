-- Two tables let one business reach another's rows (found by db/check-tenant-isolation.mjs).
--
-- receipt_templates: "tenant_id IN (SELECT tenant_id FROM user_roles ...)", but user_roles has no
-- tenant_id, so it resolved to the row's own column and was always true: anyone with any role
-- could read every business's templates, and any owner or manager could change or delete them.
DROP POLICY IF EXISTS "Tenant members read receipt templates" ON public.receipt_templates;
CREATE POLICY "Tenant members read receipt templates" ON public.receipt_templates
  FOR SELECT TO authenticated
  USING (public.has_role_in_tenant(tenant_id, enum_range(NULL::public.app_role)));

DROP POLICY IF EXISTS "Owners/managers manage receipt templates" ON public.receipt_templates;
CREATE POLICY "Owners/managers manage receipt templates" ON public.receipt_templates
  FOR ALL TO authenticated
  USING (public.has_role_in_tenant(tenant_id, ARRAY['owner', 'manager']::public.app_role[]))
  WITH CHECK (public.has_role_in_tenant(tenant_id, ARRAY['owner', 'manager']::public.app_role[]));

-- staff_advance_repayments: the branch pin was created PERMISSIVE (a grant) instead of RESTRICTIVE
-- as on its 16 sibling tables, so every signed-in user who is not pinned to a branch had full access.
DROP POLICY IF EXISTS "Branch pin restriction" ON public.staff_advance_repayments;
CREATE POLICY "Branch pin restriction" ON public.staff_advance_repayments
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (branch_id IS NULL OR public.user_can_access_branch(auth.uid(), restaurant_id, branch_id))
  WITH CHECK (branch_id IS NULL OR public.user_can_access_branch(auth.uid(), restaurant_id, branch_id));
