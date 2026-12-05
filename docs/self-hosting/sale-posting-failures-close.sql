-- Closes sale posting failures logged before migration *_sale_posting_failures_server_side whose day
-- has reached the ledger since, and marks their alerts read. Failures for days still not posted
-- stay open; they close by themselves when the day posts.
--   rehearsal (rolls back): psql -v ON_ERROR_STOP=1 -v expected=<n> -v commit=no -f sale-posting-failures-close.sql
--   for real:               psql -v ON_ERROR_STOP=1 -v expected=<n> -f sale-posting-failures-close.sql
-- Changes nothing unless exactly <n> failures match. Prints their ids. Undo: set resolved_at = NULL
-- for those ids (their alerts stay read).
\if :{?expected}
\else
  \echo 'Stopped, nothing changed: pass -v expected=<number of failures to close>'
  \quit
\endif
\if :{?commit}
\else
  \set commit yes
\endif
BEGIN;
SELECT set_config('app.expected', :'expected', true) IS NOT NULL AS ok \gset
CREATE TEMP TABLE _close ON COMMIT DROP AS
SELECT f.id FROM public.sale_posting_failures f JOIN public.daily_sales_summary d ON d.id::text = f.context->>'daily_sales_id'
 WHERE f.resolved_at IS NULL AND d.restaurant_id = f.restaurant_id AND COALESCE(d.ledger_posted, false);
DO $$
DECLARE v_n int;
BEGIN
  SELECT count(*) INTO v_n FROM _close;
  IF v_n <> current_setting('app.expected')::int THEN
    RAISE EXCEPTION 'Stopped, nothing changed: % failures match, % expected', v_n, current_setting('app.expected');
  END IF;
END $$;
UPDATE public.sale_posting_failures f SET resolved_at = now(), resolved_by = NULL FROM _close c WHERE c.id = f.id RETURNING f.id;
WITH n AS (UPDATE public.in_app_notifications n SET is_read = true, read_at = now() FROM _close c
            WHERE n.entity_id = c.id AND n.action_type = 'sale_posting_failure' AND NOT n.is_read RETURNING 1)
SELECT 'alerts marked read', count(*) FROM n;
\if :commit
  COMMIT;
  \echo 'Committed.'
\else
  ROLLBACK;
  \echo 'Rehearsal: rolled back, nothing changed.'
\endif
