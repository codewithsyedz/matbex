-- Bank reconciliation, phase 1 (docs/plans/bank-reconciliation.md).
--
-- Bank accounts linked to a chart account, imported statement lines (de-duplicated by
-- fingerprint), manual matches between statement lines and ledger lines on that chart account,
-- and signed-off reconciliations. Nothing here writes the ledger. Browsers read through RLS;
-- every write goes through /api/v1/bank/* (server/src/modules/bank), which checks the role and
-- scopes by tenant.

CREATE TABLE IF NOT EXISTS public.bank_accounts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id          uuid REFERENCES public.branches(id) ON DELETE SET NULL,
  account_id         uuid NOT NULL REFERENCES public.chart_of_accounts(id),
  name               text NOT NULL CHECK (length(btrim(name)) > 0),
  bank_name          text,
  iban               text,
  currency           text NOT NULL DEFAULT 'SAR' CHECK (currency = 'SAR'),
  opening_balance    numeric(14,2) NOT NULL DEFAULT 0,
  opening_date       date NOT NULL,
  reconciled_through date,
  column_mapping     jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active          boolean NOT NULL DEFAULT true,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  -- One bank account per chart account, so "the ledger balance" of a bank account is unambiguous.
  CONSTRAINT bank_accounts_one_per_chart_account UNIQUE (tenant_id, account_id)
);

CREATE TABLE IF NOT EXISTS public.bank_statement_imports (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  bank_account_id  uuid NOT NULL REFERENCES public.bank_accounts(id) ON DELETE CASCADE,
  file_name        text,
  period_from      date,
  period_to        date,
  row_count        integer NOT NULL DEFAULT 0,
  new_count        integer NOT NULL DEFAULT 0,
  duplicate_count  integer NOT NULL DEFAULT 0,
  rejected_count   integer NOT NULL DEFAULT 0,
  imported_by      uuid,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.bank_matches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  bank_account_id uuid NOT NULL REFERENCES public.bank_accounts(id) ON DELETE CASCADE,
  statement_total numeric(14,2) NOT NULL,
  ledger_total    numeric(14,2) NOT NULL,
  rule            text NOT NULL DEFAULT 'manual',
  note            text,
  -- The members at the time of the match; kept after an undo for the audit trail.
  snapshot        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  undone_by       uuid,
  undone_at       timestamptz
);

CREATE TABLE IF NOT EXISTS public.bank_statement_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  bank_account_id uuid NOT NULL REFERENCES public.bank_accounts(id) ON DELETE CASCADE,
  import_id       uuid REFERENCES public.bank_statement_imports(id) ON DELETE SET NULL,
  txn_date        date NOT NULL,
  value_date      date,
  description     text,
  reference       text,
  amount          numeric(14,2) NOT NULL CHECK (amount <> 0),
  running_balance numeric(14,2),
  fingerprint     text NOT NULL,
  status          text NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched', 'matched', 'ignored')),
  match_id        uuid REFERENCES public.bank_matches(id),
  ignore_reason   text,
  status_by       uuid,
  status_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bank_statement_lines_fingerprint_unique UNIQUE (bank_account_id, fingerprint),
  CONSTRAINT bank_statement_lines_status_match CHECK ((status = 'matched') = (match_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_bank_statement_lines_account_date
  ON public.bank_statement_lines (bank_account_id, txn_date, id);

-- A ledger line is in at most one live match (rows are removed when a match is undone).
CREATE TABLE IF NOT EXISTS public.bank_match_ledger_lines (
  match_id       uuid NOT NULL REFERENCES public.bank_matches(id) ON DELETE CASCADE,
  ledger_line_id uuid NOT NULL REFERENCES public.account_transactions(id),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  PRIMARY KEY (match_id, ledger_line_id),
  CONSTRAINT bank_match_ledger_line_once UNIQUE (ledger_line_id)
);

CREATE TABLE IF NOT EXISTS public.bank_reconciliations (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                 uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  bank_account_id           uuid NOT NULL REFERENCES public.bank_accounts(id) ON DELETE CASCADE,
  through_date              date NOT NULL,
  statement_balance         numeric(14,2) NOT NULL,
  ledger_balance            numeric(14,2) NOT NULL,
  outstanding_ledger_total  numeric(14,2) NOT NULL,
  outstanding_ledger_count  integer NOT NULL,
  ignored_statement_total   numeric(14,2) NOT NULL,
  signed_off_by             uuid,
  signed_off_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bank_reconciliations_account
  ON public.bank_reconciliations (bank_account_id, through_date DESC);

-- RLS: tenant members read; no browser writes.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_accounts', 'bank_statement_imports', 'bank_matches', 'bank_statement_lines',
                           'bank_match_ledger_lines', 'bank_reconciliations'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "Tenant members can view %s" ON public.%I', t, t);
    EXECUTE format('CREATE POLICY "Tenant members can view %s" ON public.%I FOR SELECT USING '
                   '(public.is_superadmin(auth.uid()) OR public.user_belongs_to_tenant(auth.uid(), tenant_id))', t, t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM authenticated', t);
  END LOOP;
END $$;
