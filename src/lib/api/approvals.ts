/**
 * Approvals waiting for an owner or manager: GET /api/v1/approvals/count (server/src/modules/approvals).
 * Counts pending journal entries and pending expenses the caller can see.
 */
import { apiRequest } from "./http";

export interface ApprovalCount {
  journals: number;
  expenses: number;
  total: number;
}

export async function getApprovalCount(restaurantId: string) {
  const { data } = await apiRequest<ApprovalCount>(`/approvals/count?${new URLSearchParams({ restaurantId })}`);
  return data;
}

/** Names for an approval history (GET /api/v1/approvals/people): only people with a role in this business. */
export async function getApprovalPeople(restaurantId: string, ids: string[]) {
  if (!ids.length) return {} as Record<string, string>;
  const { data } = await apiRequest<Record<string, string>>(`/approvals/people?${new URLSearchParams({ restaurantId, ids: ids.slice(0, 100).join(",") })}`);
  return data;
}
