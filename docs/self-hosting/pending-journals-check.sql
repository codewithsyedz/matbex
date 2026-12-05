-- Read-only. Journal entries marked "pending" although their lines already count in the ledger.
-- Run it before and after pending-journals-fix.sql. Shows counts and totals only.
--   psql -At -f pending-journals-check.sql
BEGIN READ ONLY;
WITH p AS (
  SELECT b.id, b.tenant_id, b.entry_type, b.batch_date, b.pending_lines IS NULL AS no_waiting_lines, l.n, l.debit, l.diff
    FROM public.journal_entry_batches b
    LEFT JOIN LATERAL (SELECT count(*) AS n, sum(COALESCE(t.debit, 0)) AS debit, sum(COALESCE(t.debit, 0) - COALESCE(t.credit, 0)) AS diff
                         FROM public.account_transactions t WHERE t.batch_id = b.id AND NOT COALESCE(t.is_voided, false)) l ON true
   WHERE b.approval_status = 'pending')
SELECT '1 to mark as posted (expected=)', count(*) FILTER (WHERE no_waiting_lines AND n > 0), count(DISTINCT tenant_id) FILTER (WHERE no_waiting_lines AND n > 0)::text || ' business(es)' FROM p
UNION ALL SELECT '2 of those, out of balance (must be 0)', count(*) FILTER (WHERE no_waiting_lines AND n > 0 AND abs(diff) > 0.005), '' FROM p
UNION ALL SELECT '3 left alone: no live lines', count(*) FILTER (WHERE no_waiting_lines AND n = 0), '' FROM p
UNION ALL SELECT '4 left alone: really waiting for approval', count(*) FILTER (WHERE NOT no_waiting_lines), '' FROM p
UNION ALL SELECT '5 unread approval notifications to mark read', (SELECT count(*) FROM public.in_app_notifications n JOIN p ON p.id = n.entity_id
     WHERE n.action_type = 'journal_entry_pending' AND NOT n.is_read AND p.no_waiting_lines AND p.n > 0), ''
UNION ALL SELECT '6 of those entries, total debits', sum(debit) FILTER (WHERE no_waiting_lines AND n > 0), 'unchanged by the fix' FROM p
UNION ALL SELECT '7 of those, type ' || entry_type, count(*), min(batch_date)::text || ' to ' || max(batch_date)::text FROM p WHERE no_waiting_lines AND n > 0 GROUP BY entry_type
UNION ALL SELECT '8 already marked by this fix, not undone', count(*), '' FROM public.audit_logs a WHERE a.action = 'JOURNAL_ENTRY_BULK_MARKED_POSTED'
     AND NOT EXISTS (SELECT 1 FROM public.audit_logs u WHERE u.action = 'JOURNAL_ENTRY_BULK_MARK_UNDONE' AND u.entity_id = a.entity_id AND u.new_data->>'run' = a.new_data->>'run')
 ORDER BY 1;
ROLLBACK;
