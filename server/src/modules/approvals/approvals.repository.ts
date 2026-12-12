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

    /** Display names of users who hold a role in this business (tenant or one of its restaurants). */
    async peopleNames(tenantId: string, ids: string[]) {
      const rows = await tx<{ id: string; name: string }[]>`
        select p.id, p.full_name as name from public.profiles p
         where p.id = any(${ids}::uuid[]) and coalesce(btrim(p.full_name), '') <> ''
           and (exists (select 1 from public.user_tenant_roles utr where utr.user_id = p.id and utr.tenant_id = ${tenantId})
             or exists (select 1 from public.user_roles ur join public.restaurants r on r.id = ur.restaurant_id
                         where ur.user_id = p.id and r.tenant_id = ${tenantId}))`;
      return Object.fromEntries(rows.map((r) => [r.id, r.name]));
    },
  };
}
