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

/**
 * Names of the people in an approval history: GET /api/v1/approvals/people?restaurantId=&ids=a,b
 * Only users who hold a role in this business (tenant or one of its restaurants) are named, whatever
 * tenant their profile row points at; anyone else is left out and shown as "Unknown user".
 */
export const peopleQuery = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId", "ids"],
  properties: {
    restaurantId: uuid,
    ids: { type: "string", pattern: "^[0-9a-fA-F-]{36}(,[0-9a-fA-F-]{36}){0,99}$" },
  },
} as const;
export interface PeopleQuery {
  restaurantId: string;
  ids: string;
}
export type People = Record<string, string>;
