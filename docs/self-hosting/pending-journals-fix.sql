-- Marks journal entries as posted whose lines already count in the ledger but which an old rule
-- left "pending" (see migration 20261130215111). Run pending-journals-check.sql first, then:
--   psql -v ON_ERROR_STOP=1 -v expected=<line 1 of the check> -f pending-journals-fix.sql
-- Add -v commit=no for a rehearsal that rolls back. Run while nobody is posting: it briefly locks
-- the entries table.
--
-- Changes no amounts, lines, dates or accounts. One transaction: it stops, changing nothing, if
-- the count is not the expected one, an entry is out of balance, or the ledger changed. Each entry
-- gets an audit record saying it was corrected in bulk and reviewed by no one (approved_by stays
-- empty). Its unread approval notifications are marked read. Nobody is notified.
-- Undo: pending-journals-undo.sql.
\if :{?expected}
\else
  \echo 'Stopped, nothing changed: pass -v expected=<line 1 of the check>'
  \quit
\endif
\if :{?commit}
\else
  \set commit yes
\endif
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT set_config('app.expected', :'expected', true) IS NOT NULL AS ok \gset
-- Creators must not get 5,000 "approved" messages, and browsers must not get a change event per row.
ALTER TABLE public.journal_entry_batches DISABLE TRIGGER trg_notify_journal_entry_decision;
ALTER TABLE public.journal_entry_batches DISABLE TRIGGER zz_realtime_notify;
ALTER TABLE public.in_app_notifications DISABLE TRIGGER zz_realtime_notify;
ALTER TABLE public.audit_logs DISABLE TRIGGER zz_realtime_notify;

DO $$
DECLARE
  v_run text := to_char(clock_timestamp(), 'YYYYMMDD"T"HH24MISS');
  v_n int; v_bad int; v_notes int; v_before numeric[]; v_after numeric[];
BEGIN
  -- Settlement payment entries (EXPPAY-…) refuse any update without this switch, which the payment
  -- functions also use. Only their status changes here.
  PERFORM set_config('app.settlement_maintenance', 'on', true);

  CREATE TEMP TABLE _fix ON COMMIT DROP AS
  SELECT b.id, b.tenant_id, b.is_posted, b.posted_at, b.posted_by, b.created_at, b.created_by
    FROM public.journal_entry_batches b
   WHERE b.approval_status = 'pending' AND b.pending_lines IS NULL
     AND EXISTS (SELECT 1 FROM public.account_transactions t WHERE t.batch_id = b.id AND NOT COALESCE(t.is_voided, false));
  SELECT count(*) INTO v_n FROM _fix;
  IF v_n <> current_setting('app.expected')::int THEN
    RAISE EXCEPTION 'Stopped, nothing changed: % entries found, % expected. Run the check again.', v_n, current_setting('app.expected');
  END IF;
  SELECT count(*) INTO v_bad FROM (SELECT t.batch_id FROM public.account_transactions t JOIN _fix f ON f.id = t.batch_id
    WHERE NOT COALESCE(t.is_voided, false) GROUP BY 1 HAVING abs(sum(COALESCE(t.debit, 0) - COALESCE(t.credit, 0))) > 0.005) x;
  IF v_bad > 0 THEN RAISE EXCEPTION 'Stopped, nothing changed: % entries are out of balance', v_bad; END IF;
  SELECT ARRAY[count(*), COALESCE(sum(debit), 0), COALESCE(sum(credit), 0), count(*) FILTER (WHERE is_voided)] INTO v_before FROM public.account_transactions;

  UPDATE public.journal_entry_batches b
     SET approval_status = 'approved', is_posted = true,
         posted_at = COALESCE(b.posted_at, b.created_at), posted_by = COALESCE(b.posted_by, b.created_by)
    FROM _fix f WHERE f.id = b.id;
  GET DIAGNOSTICS v_bad = ROW_COUNT;
  IF v_bad <> v_n THEN RAISE EXCEPTION 'Stopped, nothing changed: updated % of %', v_bad, v_n; END IF;

  CREATE TEMP TABLE _notes ON COMMIT DROP AS
  SELECT n.id, n.entity_id FROM public.in_app_notifications n JOIN _fix f ON f.id = n.entity_id
   WHERE n.action_type = 'journal_entry_pending' AND NOT n.is_read;
  UPDATE public.in_app_notifications n SET is_read = true, read_at = now() FROM _notes x WHERE x.id = n.id;
  GET DIAGNOSTICS v_notes = ROW_COUNT;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  SELECT f.tenant_id, NULL, 'JOURNAL_ENTRY_BULK_MARKED_POSTED', 'journal_entry_batches', f.id,
         jsonb_build_object('approval_status', 'pending', 'is_posted', f.is_posted, 'posted_at', f.posted_at, 'posted_by', f.posted_by),
         jsonb_build_object('run', v_run, 'approval_status', 'approved', 'is_posted', true,
           'reason', 'Already in the ledger; wrongly marked pending by an old rule. Corrected in bulk, reviewed by no one.',
           'notifications_marked_read', COALESCE((SELECT jsonb_agg(x.id) FROM _notes x WHERE x.entity_id = f.id), '[]'::jsonb))
    FROM _fix f;

  SELECT ARRAY[count(*), COALESCE(sum(debit), 0), COALESCE(sum(credit), 0), count(*) FILTER (WHERE is_voided)] INTO v_after FROM public.account_transactions;
  IF v_after <> v_before THEN RAISE EXCEPTION 'Stopped, nothing changed: the ledger changed meanwhile. Try again when nobody is posting.'; END IF;
  RAISE NOTICE 'Run %: % entries marked as posted, % notifications marked read, ledger unchanged', v_run, v_n, v_notes;
END $$;

ALTER TABLE public.journal_entry_batches ENABLE TRIGGER trg_notify_journal_entry_decision;
ALTER TABLE public.journal_entry_batches ENABLE TRIGGER zz_realtime_notify;
ALTER TABLE public.in_app_notifications ENABLE TRIGGER zz_realtime_notify;
ALTER TABLE public.audit_logs ENABLE TRIGGER zz_realtime_notify;
\if :commit
  COMMIT;
  \echo 'Committed.'
\else
  ROLLBACK;
  \echo 'Rehearsal: rolled back, nothing changed.'
\endif
