/**
 * Health checks overview route (rules in health.schema.ts).
 *
 * 400 bad query, 401 no token, 403 restaurant_forbidden | role_forbidden | branch_forbidden
 */
import type { FastifyInstance } from "fastify";
import { requireUser } from "../shared/auth.js";
import { checksQuery, type ChecksQuery } from "./health.schema.js";
import { getHealthChecks } from "./health.service.js";

export async function healthRoutes(app: FastifyInstance) {
  const config = { rateLimit: { max: 60, timeWindow: "1 minute" } };
  app.get<{ Querystring: ChecksQuery }>("/health/checks", { schema: { querystring: checksQuery }, config },
    async (req) => getHealthChecks(req.query, await requireUser(req)));
}
