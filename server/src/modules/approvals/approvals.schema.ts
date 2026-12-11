/**
 * Approvals waiting for an owner or manager: GET /api/v1/approvals/count?restaurantId=
 *
 * Counts the same items the approval queues list: journal entries with approval_status 'pending'
 * and expenses with approval_status 'pending' (not deleted), in the caller's business, limited to
 * the branches the caller can access.
 */
const uuid = { type: "string", format: "uuid" } as const;

export const countQuery = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId"],
  properties: { restaurantId: uuid },
} as const;
export interface CountQuery {
  restaurantId: string;
}

export interface ApprovalCount {
  journals: number;
  expenses: number;
  total: number;
}
