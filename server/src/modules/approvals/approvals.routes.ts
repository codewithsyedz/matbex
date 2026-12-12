/**
 * Approval count route (rules in approvals.service.ts).
 *
 * 400 bad restaurantId, 401 no token, 403 restaurant_forbidden | role_forbidden
 */
import type { FastifyInstance } from "fastify";
import { requireUser } from "../shared/auth.js";
import { countQuery, peopleQuery, type CountQuery, type PeopleQuery } from "./approvals.schema.js";
import { getApprovalCount, getPeople } from "./approvals.service.js";

export async function approvalsRoutes(app: FastifyInstance) {
  const config = { rateLimit: { max: 120, timeWindow: "1 minute" } };
  app.get<{ Querystring: CountQuery }>("/approvals/count", { schema: { querystring: countQuery }, config },
    async (req) => getApprovalCount(req.query, await requireUser(req)));
  app.get<{ Querystring: PeopleQuery }>("/approvals/people", { schema: { querystring: peopleQuery }, config },
    async (req) => getPeople(req.query, await requireUser(req)));
}
