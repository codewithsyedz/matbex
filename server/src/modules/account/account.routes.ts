/** Account routes (rules in account.ts). 401 no token, 403 business_forbidden. */
import type { FastifyInstance } from "fastify";
import { requireUser } from "../shared/auth.js";
import { listBusinesses, setActiveBusiness } from "./account.js";

const activeBusinessBody = {
  type: "object",
  additionalProperties: false,
  required: ["tenantId"],
  properties: { tenantId: { type: "string", format: "uuid" } },
} as const;

export async function accountRoutes(app: FastifyInstance) {
  app.get("/account/businesses", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req) => listBusinesses(await requireUser(req)));
  app.post<{ Body: { tenantId: string } }>("/account/active-business",
    { schema: { body: activeBusinessBody }, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req) => setActiveBusiness(req.body.tenantId, await requireUser(req)));
}
