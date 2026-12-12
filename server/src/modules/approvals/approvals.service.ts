/** How many journal entries and expenses wait for an owner or manager to approve them. Read only. */
import type { DbClaims } from "../../db.js";
import { requireRestaurantRole } from "../shared/access.js";
import { inServiceTx } from "../shared/db.js";
import { approvalsRepository } from "./approvals.repository.js";
import type { ApprovalCount, CountQuery, People, PeopleQuery } from "./approvals.schema.js";

export async function getApprovalCount(q: CountQuery, claims: DbClaims & { sub: string }): Promise<ApprovalCount> {
  return inServiceTx(claims, async (t) => {
    // Only the people who can approve get a count; everyone else has nothing to act on.
    const access = await requireRestaurantRole(t.tx, claims.sub, q.restaurantId, ["owner", "manager"]);
    const repo = approvalsRepository(t);
    const journals = await repo.pendingJournals(access.tenantId);
    const expenses = await repo.pendingExpenses(access.tenantId, claims.sub);
    return { journals, expenses, total: journals + expenses };
  });
}

/** Names for an approval or audit history; readable by anyone who works the books in this business. */
export async function getPeople(q: PeopleQuery, claims: DbClaims & { sub: string }): Promise<People> {
  const ids = [...new Set(q.ids.split(",").map((s) => s.trim().toLowerCase()))];
  return inServiceTx(claims, async (t) => {
    const access = await requireRestaurantRole(t.tx, claims.sub, q.restaurantId, ["owner", "manager", "accountant"]);
    return approvalsRepository(t).peopleNames(access.tenantId, ids);
  });
}
