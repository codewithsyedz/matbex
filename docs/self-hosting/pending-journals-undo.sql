-- Undoes one run of pending-journals-fix.sql: the entries become pending again and the
-- notifications it marked read become unread. Entries changed since are left alone.
--   psql -v ON_ERROR_STOP=1 -v run=<run id the fix printed> -f pending-journals-undo.sql
\if :{?run}
\else
  \echo 'Stopped, nothing changed: pass -v run=<run id the fix printed>'
  \quit
\endif
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT set_config('app.run', :'run', true) IS NOT NULL AS ok \gset
ALTER TABLE public.journal_entry_batches DISABLE TRIGGER zz_realtime_notify;
ALTER TABLE public.in_app_notifications DISABLE TRIGGER zz_realtime_notify;
ALTER TABLE public.audit_logs DISABLE TRIGGER zz_realtime_notify;
DO $$
DECLARE v_run text := current_setting('app.run'); v_n int; v_notes int; v_all int;
BEGIN
  PERFORM set_config('app.settlement_maintenance', 'on', true);
  CREATE TEMP TABLE _undo ON COMMIT DROP AS
  SELECT a.entity_id AS id, a.tenant_id, a.old_data, a.new_data FROM public.audit_logs a
   WHERE a.action = 'JOURNAL_ENTRY_BULK_MARKED_POSTED' AND a.new_data->>'run' = v_run
     AND NOT EXISTS (SELECT 1 FROM public.audit_logs u WHERE u.action = 'JOURNAL_ENTRY_BULK_MARK_UNDONE' AND u.entity_id = a.entity_id AND u.new_data->>'run' = v_run);
  SELECT count(*) INTO v_all FROM _undo;
  IF v_all = 0 THEN RAISE EXCEPTION 'Stopped, nothing changed: no entries left to undo for run %', v_run; END IF;

  CREATE TEMP TABLE _done (id uuid) ON COMMIT DROP;
  WITH u AS (
    UPDATE public.journal_entry_batches b
       SET approval_status = 'pending', is_posted = (x.old_data->>'is_posted')::boolean,
           posted_at = (x.old_data->>'posted_at')::timestamptz, posted_by = (x.old_data->>'posted_by')::uuid
      FROM _undo x WHERE x.id = b.id AND b.approval_status = 'approved' AND b.approved_by IS NULL AND b.is_posted
    RETURNING b.id)
  INSERT INTO _done SELECT id FROM u;
  SELECT count(*) INTO v_n FROM _done;
  UPDATE public.in_app_notifications n SET is_read = false, read_at = NULL
    FROM _undo x JOIN _done d ON d.id = x.id CROSS JOIN LATERAL jsonb_array_elements_text(x.new_data->'notifications_marked_read') i(nid)
   WHERE n.id = i.nid::uuid;
  GET DIAGNOSTICS v_notes = ROW_COUNT;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  SELECT x.tenant_id, NULL, 'JOURNAL_ENTRY_BULK_MARK_UNDONE', 'journal_entry_batches', x.id, NULL, jsonb_build_object('run', v_run)
    FROM _undo x JOIN _done d ON d.id = x.id;
  RAISE NOTICE 'Run % undone: % of % entries pending again, % notifications unread again', v_run, v_n, v_all, v_notes;
END $$;
ALTER TABLE public.journal_entry_batches ENABLE TRIGGER zz_realtime_notify;
ALTER TABLE public.in_app_notifications ENABLE TRIGGER zz_realtime_notify;
ALTER TABLE public.audit_logs ENABLE TRIGGER zz_realtime_notify;
COMMIT;
