-- Browsers can no longer void a single ledger line (COD-40, criterion 1.2 in
-- docs/plans/void-reverse-criteria.md).
--
-- public.void_transaction(uuid, text) flags one account_transactions line as voided, which leaves the
-- other side of its entry live and the entry out of balance. Signed-in users could call it directly
-- (accountants allowed to post journals included), although no screen does. Whole journal entries are
-- voided or reversed through POST /api/v1/ledger/journal-entries/:id/void and /reverse.
--
-- The function stays as it is: delete_staff_advance_repayment (SECURITY DEFINER, runs as the function
-- owner) calls it once for each leg of a repayment and keeps working. Server code keeps service_role.

REVOKE EXECUTE ON FUNCTION public.void_transaction(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.void_transaction(uuid, text) TO service_role;
