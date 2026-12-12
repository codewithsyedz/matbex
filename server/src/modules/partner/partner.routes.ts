/**
 * Partner ordering API routes (rules in partner.schema.ts).
 *
 * /public/*:       401 invalid_api_key, 404 location_not_found, 429 over the key's limit
 * /partner-keys:   400 name_required | mixed_businesses, 401 no token, 403 restaurant_forbidden |
 *                  role_forbidden, 404 key_not_found
 */
import type { FastifyInstance } from "fastify";
import { requireUser } from "../shared/auth.js";
import { rateLimitKey } from "./partner.auth.js";
import { createKeyBody, keyParams, keysQuery, menuQuery, quoteBody, revokeBody, type CreateKeyInput, type QuoteInput } from "./partner.schema.js";
import { createKey, getMenu, listBranches, listKeys, quote, revokeKey } from "./partner.service.js";

export async function partnerRoutes(app: FastifyInstance) {
  const read = { rateLimit: { max: 120, timeWindow: "1 minute", keyGenerator: rateLimitKey } };
  app.get("/public/branches", { config: read }, async (req) => listBranches(req.headers["x-matbex-key"]));
  app.get<{ Querystring: { restaurant_id: string } }>("/public/menu", { schema: { querystring: menuQuery }, config: read },
    async (req) => getMenu(req.headers["x-matbex-key"], req.query.restaurant_id));
  app.post<{ Body: QuoteInput }>("/public/quote", { schema: { body: quoteBody }, config: read },
    async (req) => quote(req.headers["x-matbex-key"], req.body));

  const manage = { rateLimit: { max: 30, timeWindow: "1 minute" } };
  app.get<{ Querystring: { restaurantId: string } }>("/partner-keys", { schema: { querystring: keysQuery }, config: manage },
    async (req) => ({ keys: await listKeys(req.query.restaurantId, await requireUser(req)) }));
  app.post<{ Body: CreateKeyInput }>("/partner-keys", { schema: { body: createKeyBody }, config: manage }, async (req, reply) => {
    const created = await createKey(req.body, await requireUser(req));
    return reply.code(201).header("cache-control", "no-store").send(created);
  });
  app.post<{ Params: { id: string }; Body: { restaurantId: string } }>("/partner-keys/:id/revoke", { schema: { params: keyParams, body: revokeBody }, config: manage },
    async (req) => revokeKey(req.params.id, req.body.restaurantId, await requireUser(req)));
}
