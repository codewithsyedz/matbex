-- READ-ONLY. Does production have the two policies that let one business reach another's rows
-- (fixed in db/migrations/20261130081027_fix_cross_business_policies.sql)? Changes nothing.
-- Run as the database owner (SQL editor). One result table; "status" says what to do:
--   LEAK    run production-isolation-fix.sql        ok   nothing to do
--   REVIEW  differs from what we expect: do not run the fix, send the result first
WITH p AS (
  SELECT tablename, policyname, permissive, cmd, coalesce(qual, '') || ' ' || coalesce(with_check, '') AS expr
    FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('receipt_templates', 'staff_advance_repayments')
), expected(tablename, policyname) AS (VALUES
  ('receipt_templates', 'Tenant members read receipt templates'),
  ('receipt_templates', 'Owners/managers manage receipt templates'),
  ('staff_advance_repayments', 'Branch pin restriction'),
  ('staff_advance_repayments', 'Managers and owners can view advance repayments'),
  ('staff_advance_repayments', 'Managers and owners can create advance repayments'),
  ('staff_advance_repayments', 'Managers and owners can update advance repayments'),
  ('staff_advance_repayments', 'Owners can delete advance repayments')
)
SELECT 1 AS n, 'policy ' || tablename || ' / ' || policyname AS item,
       CASE WHEN tablename = 'receipt_templates' AND expr ~ 'SELECT receipt_templates\.tenant_id\s+FROM user_roles' THEN 'LEAK'
            WHEN tablename = 'staff_advance_repayments' AND policyname = 'Branch pin restriction' AND permissive = 'PERMISSIVE' THEN 'LEAK'
            WHEN NOT EXISTS (SELECT 1 FROM expected e WHERE e.tablename = p.tablename AND e.policyname = p.policyname) THEN 'REVIEW'
            ELSE 'ok' END AS status,
       permissive || ' ' || cmd AS detail
  FROM p
UNION ALL
SELECT 2, 'missing policy ' || e.tablename || ' / ' || e.policyname, 'REVIEW', ''
  FROM expected e WHERE NOT EXISTS (SELECT 1 FROM p WHERE p.tablename = e.tablename AND p.policyname = e.policyname)
UNION ALL
SELECT 3, 'RLS on ' || relname, CASE WHEN relrowsecurity THEN 'ok' ELSE 'LEAK' END, CASE WHEN relrowsecurity THEN 'on' ELSE 'OFF' END
  FROM pg_class WHERE oid IN ('public.receipt_templates'::regclass, 'public.staff_advance_repayments'::regclass)
UNION ALL
SELECT 4, 'businesses on this database', 'info', count(*)::text FROM public.tenants
UNION ALL
SELECT 5, 'receipt_templates: rows / businesses', 'info', count(*) || ' / ' || count(DISTINCT tenant_id) FROM public.receipt_templates
UNION ALL
SELECT 6, 'staff_advance_repayments: rows / businesses', 'info', count(*) || ' / ' || count(DISTINCT tenant_id) FROM public.staff_advance_repayments
UNION ALL
-- Repayments entered by someone with no role in that business. Absence proves nothing: reads leave
-- no trace here, created_by is set by the browser, and receipt_templates records no author.
SELECT 7, 'repayments whose author has no role in that business',
       CASE WHEN count(*) = 0 THEN 'ok' ELSE 'REVIEW' END, count(*)::text
  FROM public.staff_advance_repayments s
 WHERE s.created_by IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.user_tenant_roles u WHERE u.user_id = s.created_by AND u.tenant_id = s.tenant_id)
   AND NOT EXISTS (SELECT 1 FROM public.user_roles u JOIN public.restaurants r ON r.id = u.restaurant_id
                    WHERE u.user_id = s.created_by AND r.tenant_id = s.tenant_id)
ORDER BY 1, 2;
