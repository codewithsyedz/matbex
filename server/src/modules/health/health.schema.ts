/**
 * Health checks overview: GET /api/v1/health/checks?restaurantId=&branch=
 *
 * One entry per check page. `count` is the number of open problems when the server can count them
 * cheaply; `status` is "ok" (0), "attention" (> 0) or "not_counted" (the check works out its problems
 * on its own page; open it to run it). Logs ("kind: log") have no problem count.
 */
const uuid = { type: "string", format: "uuid" } as const;

export const checksQuery = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId"],
  properties: {
    restaurantId: uuid,
    branch: { anyOf: [uuid, { type: "string", const: "all" }] },
  },
} as const;
export interface ChecksQuery {
  restaurantId: string;
  branch?: string;
}

export type CheckStatus = "ok" | "attention" | "not_counted";
export interface HealthCheck {
  key: string;
  kind: "check" | "log";
  status: CheckStatus;
  count: number | null;
  /** What was counted, e.g. "last 30 days" or "all dates". */
  window: string | null;
}
export interface HealthChecks {
  checks: HealthCheck[];
}
