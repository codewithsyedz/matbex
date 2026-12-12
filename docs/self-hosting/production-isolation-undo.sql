-- Puts back the policies production-isolation-fix.sql replaced. THIS REOPENS BOTH LEAKS: use it only
-- if the fix locks people out of their own data, and tell engineering at once.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP POLICY IF EXISTS "Tenant members read receipt templates" ON public.receipt_templates;
CREATE POLICY "Tenant members read receipt templates" ON public.receipt_templates FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT receipt_templates.tenant_id FROM public.user_roles WHERE user_roles.user_id = auth.uid()));
DROP POLICY IF EXISTS "Owners/managers manage receipt templates" ON public.receipt_templates;
CREATE POLICY "Owners/managers manage receipt templates" ON public.receipt_templates FOR ALL TO authenticated
  USING (tenant_id IN (SELECT receipt_templates.tenant_id FROM public.user_roles WHERE user_roles.user_id = auth.uid() AND user_roles.role IN ('owner', 'manager', 'superadmin')))
  WITH CHECK (tenant_id IN (SELECT receipt_templates.tenant_id FROM public.user_roles WHERE user_roles.user_id = auth.uid() AND user_roles.role IN ('owner', 'manager', 'superadmin')));
DROP POLICY IF EXISTS "Branch pin restriction" ON public.staff_advance_repayments;
CREATE POLICY "Branch pin restriction" ON public.staff_advance_repayments FOR ALL TO authenticated
  USING (branch_id IS NULL OR public.user_can_access_branch(auth.uid(), restaurant_id, branch_id))
  WITH CHECK (branch_id IS NULL OR public.user_can_access_branch(auth.uid(), restaurant_id, branch_id));
COMMIT;
