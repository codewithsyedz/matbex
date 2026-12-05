-- Any signed-in user could make themselves owner of any business.
--
-- "First owner role during onboarding" allowed an owner role when the business "has no roles yet",
-- but that subquery runs with the CALLER's visibility: other businesses' roles are hidden by RLS,
-- so it was always true. "Authenticated users can create a tenant" let anyone create a business
-- on any plan, status and paid-until date. Nothing uses either: sign-up, trials, approvals and
-- invitations run on the server with the service key, and superadmins have their own policies.
DROP POLICY IF EXISTS "First owner role during onboarding" ON public.user_tenant_roles;
DROP POLICY IF EXISTS "Authenticated users can create a tenant during onboarding" ON public.tenants;

-- Same flawed subquery (it only failed safe because the tenant row itself was hidden).
DROP POLICY IF EXISTS "Tenant owners can create restaurants" ON public.restaurants;
CREATE POLICY "Tenant owners can create restaurants" ON public.restaurants
  FOR INSERT TO authenticated
  WITH CHECK (public.has_tenant_role(auth.uid(), tenant_id, 'owner'::public.app_role) OR public.is_superadmin(auth.uid()));

-- Owners manage roles in their business, but "superadmin" is not theirs to give: some policies
-- trust that label. Platform admin rights come from superadmin_users.
CREATE POLICY "Only superadmins assign superadmin (insert)" ON public.user_tenant_roles
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (role <> 'superadmin'::public.app_role OR public.is_superadmin(auth.uid()));
CREATE POLICY "Only superadmins assign superadmin (update)" ON public.user_tenant_roles
  AS RESTRICTIVE FOR UPDATE TO authenticated
  WITH CHECK (role <> 'superadmin'::public.app_role OR public.is_superadmin(auth.uid()));
CREATE POLICY "Only superadmins assign superadmin (insert)" ON public.user_roles
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (role <> 'superadmin'::public.app_role OR public.is_superadmin(auth.uid()));
CREATE POLICY "Only superadmins assign superadmin (update)" ON public.user_roles
  AS RESTRICTIVE FOR UPDATE TO authenticated
  WITH CHECK (role <> 'superadmin'::public.app_role OR public.is_superadmin(auth.uid()));
