-- Bank reconciliation, phase 3 (docs/plans/bank-reconciliation.md, decision 4): a book entry that
-- is matched to a bank statement line can't be voided until the match is undone.
--
-- Without this, voiding a matched ledger line (from the ledger screen, an expense correction, a
-- day-end reopen...) left the match pointing at a line that no longer counts, and a signed-off
-- reconciliation silently stopped agreeing with the books. Undoing the match is refused inside a
-- signed-off period, so a reconciled month stays reconciled; the correction is a reversal dated
-- in an open period, which then shows as an outstanding entry to match.
CREATE OR REPLACE FUNCTION public.guard_bank_matched_line_void()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF coalesce(NEW.is_voided, false) AND NOT coalesce(OLD.is_voided, false)
     AND EXISTS (SELECT 1 FROM public.bank_match_ledger_lines m WHERE m.ledger_line_id = OLD.id) THEN
    RAISE EXCEPTION 'BANK_MATCHED: this entry is matched to a bank statement line; undo the bank match first, or post a reversal'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_bank_matched_line_void() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS aac_guard_bank_matched_line_void ON public.account_transactions;
CREATE TRIGGER aac_guard_bank_matched_line_void
  BEFORE UPDATE OF is_voided ON public.account_transactions
  FOR EACH ROW EXECUTE FUNCTION public.guard_bank_matched_line_void();
