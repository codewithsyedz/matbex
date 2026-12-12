-- Accountant pending-work emails become a per-restaurant setting (COD-18).
-- Until now the accountant-pending-alerts function served one hard-coded restaurant and mailed a
-- fixed address. Now each restaurant opts in (off by default) and names the recipient; an owner or
-- manager changes it through PUT /api/v1/accounting-alerts/settings. The daily schedule
-- (server/src/jobs/schedules.ts) checks every restaurant with enabled = true.

CREATE TABLE IF NOT EXISTS public.accountant_alert_settings (
  restaurant_id   uuid PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  enabled         boolean NOT NULL DEFAULT false,
  recipient_email text CHECK (recipient_email IS NULL OR recipient_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  updated_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT accountant_alert_settings_recipient_when_enabled CHECK (NOT enabled OR recipient_email IS NOT NULL)
);

ALTER TABLE public.accountant_alert_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Tenant members can view accountant_alert_settings" ON public.accountant_alert_settings;
CREATE POLICY "Tenant members can view accountant_alert_settings" ON public.accountant_alert_settings FOR SELECT USING
  (public.is_superadmin(auth.uid()) OR public.user_belongs_to_tenant(auth.uid(), tenant_id));
REVOKE ALL ON public.accountant_alert_settings FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.accountant_alert_settings FROM authenticated;

-- Keep the one restaurant that already received these emails as it was (same recipient).
INSERT INTO public.accountant_alert_settings (restaurant_id, tenant_id, enabled, recipient_email)
SELECT r.id, r.tenant_id, true, 'dev@matbex.com'
  FROM public.restaurants r
 WHERE r.id = 'fe1a4d9e-1595-43ba-a47a-37575a9a55b9' AND r.tenant_id IS NOT NULL
ON CONFLICT (restaurant_id) DO NOTHING;
