/**
 * Accountant pending-work emails, a per-restaurant setting (off by default):
 *   GET /api/v1/accounting-alerts/settings?restaurantId=   owner, manager, accountant
 *   PUT /api/v1/accounting-alerts/settings                  owner, manager
 *
 * When enabled, the daily accountant-pending-alerts job (server/src/jobs/schedules.ts) emails
 * recipientEmail a summary of the restaurant's open accounting work; unchanged summaries are not
 * re-sent. Opening or refreshing the accountant dashboard runs the same check.
 */
const uuid = { type: "string", format: "uuid" } as const;

export const settingsQuery = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId"],
  properties: { restaurantId: uuid },
} as const;

export const settingsBody = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId", "enabled", "recipientEmail"],
  properties: {
    restaurantId: uuid,
    enabled: { type: "boolean" },
    recipientEmail: { type: ["string", "null"], maxLength: 254 },
  },
} as const;

export interface AlertSettings {
  enabled: boolean;
  recipientEmail: string | null;
}
export type SaveAlertSettings = { restaurantId: string } & AlertSettings;
