/**
 * Pending-approval counts. Scoped by tenant, like the approval queues, and by branch access:
 * journals through can_access_journal_branch (the ledger's rule), expenses through
 * user_can_access_branch. Rows with no branch count for anyone in the business.
 */
import type { ServiceTx } from "../shared/db.js";

export function approvalsRepository({ tx }: ServiceTx) {
  return {
    async pendingJournals(tenantId: string) {
      const [r] = await tx<{ n: number }[]>`
        select count(*)::int as n from public.journal_entry_batches x
         where x.tenant_id = ${tenantId} and x.approval_status = 'pending'
           and public.can_access_journal_branch(x.branch_id)`;
      return r.n;
    },

    async pendingExpenses(tenantId: string, userId: string) {
      const [r] = await tx<{ n: number }[]>`
        select count(*)::int as n from public.expenses x
         where x.tenant_id = ${tenantId} and x.approval_status = 'pending' and x.deleted_at is null
           and (x.branch_id is null or public.user_can_access_branch(${userId}::uuid, x.restaurant_id, x.branch_id))`;
      return r.n;
    },
  };
}
