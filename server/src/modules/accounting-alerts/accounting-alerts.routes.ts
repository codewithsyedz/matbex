/**
 * Accountant pending-work email setting routes (rules in accounting-alerts.schema.ts).
 *
 * 400 bad body | recipient_invalid | recipient_required, 401 no token,
 * 403 restaurant_forbidden | role_forbidden
 */
import type { FastifyInstance } from "fastify";
import { requireUser } from "../shared/auth.js";
import { settingsBody, settingsQuery, type SaveAlertSettings } from "./accounting-alerts.schema.js";
import { getAlertSettings, saveAlertSettings } from "./accounting-alerts.service.js";

export async function accountingAlertsRoutes(app: FastifyInstance) {
  const config = { rateLimit: { max: 60, timeWindow: "1 minute" } };
  app.get<{ Querystring: { restaurantId: string } }>("/accounting-alerts/settings", { schema: { querystring: settingsQuery }, config },
    async (req) => getAlertSettings(req.query.restaurantId, await requireUser(req)));
  app.put<{ Body: SaveAlertSettings }>("/accounting-alerts/settings", { schema: { body: settingsBody }, config },
    async (req) => saveAlertSettings(req.body, await requireUser(req)));
}
