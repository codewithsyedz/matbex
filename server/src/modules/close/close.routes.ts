/**
 * Month-end close routes (rules in close.service.ts).
 *
 * 400 bad month/branch, 401 no token, 403 restaurant_forbidden | role_forbidden | branch_forbidden
 */
import type { FastifyInstance } from "fastify";
import { requireUser } from "../shared/auth.js";
import { checklistQuery, type ChecklistQuery } from "./close.schema.js";
import { getChecklist } from "./close.service.js";

export async function closeRoutes(app: FastifyInstance) {
  const config = { rateLimit: { max: 60, timeWindow: "1 minute" } };
  app.get<{ Querystring: ChecklistQuery }>("/close/checklist", { schema: { querystring: checklistQuery }, config },
    async (req) => getChecklist(req.query, await requireUser(req)));
}
