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
