-- API keys for a restaurant's own website or app (COD-68, docs/integrations/karahi-guyz-website.md).
-- The partner ordering API (/api/v1/public/*) is called server to server with X-Matbex-Key. A key
-- belongs to one tenant and covers a list of its restaurants. Only a SHA-256 hash is stored; the key
-- itself is shown once, when an owner creates it. Browsers never read this table: owners list,
-- create and revoke keys through /api/v1/partner-keys.

CREATE TABLE IF NOT EXISTS public.partner_api_keys (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  key_prefix     text NOT NULL,
  key_hash       text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  restaurant_ids uuid[] NOT NULL CHECK (cardinality(restaurant_ids) BETWEEN 1 AND 50),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz,
  revoked_at     timestamptz,
  revoked_by     uuid
);
CREATE INDEX IF NOT EXISTS idx_partner_api_keys_tenant ON public.partner_api_keys (tenant_id, created_at DESC);
COMMENT ON COLUMN public.partner_api_keys.key_prefix IS 'First characters of the key, so an owner can tell keys apart. Not enough to use it.';

ALTER TABLE public.partner_api_keys ENABLE ROW LEVEL SECURITY;
-- Defence in depth: even if a grant is added later, only superadmins match.
CREATE POLICY "Superadmins can view partner_api_keys" ON public.partner_api_keys FOR SELECT TO authenticated
  USING (public.is_superadmin(auth.uid()));
REVOKE ALL ON public.partner_api_keys FROM anon, authenticated;
