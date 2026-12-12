/** Who is calling /api/v1/public/*: a live partner API key, sent as X-Matbex-Key. */
import { createHash, randomBytes } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { HttpError, unauthorized } from "../../lib/errors.js";
import { inServiceTx, type ServiceTx } from "../shared/db.js";

export interface PartnerCaller { keyId: string; tenantId: string; restaurantIds: string[] }

const KEY = /^mbx_[A-Za-z0-9_-]{43}$/;
export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

export function newKey() {
  const key = `mbx_${randomBytes(32).toString("base64url")}`;
  return { key, prefix: key.slice(0, 10), hash: hashKey(key) };
}

/** One counter per key, so one website can't use up another's limit. Never puts the key itself in Redis. */
export const rateLimitKey = (req: FastifyRequest) => {
  const key = req.headers["x-matbex-key"];
  return typeof key === "string" && KEY.test(key) ? `pk:${hashKey(key).slice(0, 32)}` : `ip:${req.ip}`;
};

/** Same answer for a missing, unknown or revoked key. */
const refused = () => unauthorized("A valid X-Matbex-Key header is required", "invalid_api_key");

/** Runs `fn` for the key's owner; `fn` must scope every query by the caller's restaurants. */
export async function withPartner<T>(key: unknown, fn: (t: ServiceTx, caller: PartnerCaller) => Promise<T>): Promise<T> {
  if (typeof key !== "string" || !KEY.test(key)) throw refused();
  return inServiceTx({ role: "service_role" }, async (t) => {
    const [k] = await t.tx<{ id: string; tenant_id: string; restaurant_ids: string[]; stale: boolean }[]>`
      select k.id, k.tenant_id,
             array(select r.id from public.restaurants r
                    where r.id = any(k.restaurant_ids) and r.tenant_id = k.tenant_id and r.suspended_at is null) as restaurant_ids,
             (k.last_used_at is null or k.last_used_at < now() - interval '1 minute') as stale
        from public.partner_api_keys k
       where k.key_hash = ${hashKey(key)} and k.revoked_at is null`;
    if (!k) throw refused();
    if (k.stale) await t.tx`update public.partner_api_keys set last_used_at = now() where id = ${k.id}`;
    return fn(t, { keyId: k.id, tenantId: k.tenant_id, restaurantIds: k.restaurant_ids });
  });
}

/** A restaurant outside the key gets the same answer as one that doesn't exist. */
export function requireCovered(caller: PartnerCaller, restaurantId: string) {
  if (!caller.restaurantIds.includes(restaurantId.toLowerCase())) {
    throw new HttpError(404, "No such location for this key", "location_not_found");
  }
}
