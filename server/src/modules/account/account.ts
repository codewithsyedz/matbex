/**
 * The businesses a user belongs to, and which one is active (accountant practice mode, Wafeq
 * comparison item 5; docs/plans/accountant-practice-mode.md).
 *
 * Membership is user_tenant_roles: accepting an invite from another business adds a row there, so an
 * accountant can already belong to many businesses. The active one is profiles.tenant_id (and the
 * restaurant in profiles.restaurant_id), which many policies and screens read. Switching changes only
 * those two columns, to a business the user is a member of, and records it in audit_logs.
 *
 *   GET  /api/v1/account/businesses        the user's businesses, the active one marked
 *   POST /api/v1/account/active-business   { tenantId } make one active
 */
import { forbidden } from "../../lib/errors.js";
import type { DbClaims } from "../../db.js";
import { inServiceTx } from "../shared/db.js";

type Claims = DbClaims & { sub: string };
const SERVICE: DbClaims = { role: "service_role" };

export interface Business {
  tenantId: string;
  name: string;
  roles: string[];
  status: string;
  restaurants: number;
  active: boolean;
}

export async function listBusinesses(claims: Claims): Promise<{ businesses: Business[] }> {
  return inServiceTx(claims, async ({ tx }) => {
    const businesses = await tx<Business[]>`
      select t.id as "tenantId", t.name, t.status,
             array_agg(distinct utr.role::text order by utr.role::text) as roles,
             (select count(*)::int from public.restaurants r where r.tenant_id = t.id) as restaurants,
             coalesce(t.id = (select p.tenant_id from public.profiles p where p.id = ${claims.sub}), false) as active
        from public.user_tenant_roles utr join public.tenants t on t.id = utr.tenant_id
       where utr.user_id = ${claims.sub} and utr.role::text <> 'superadmin'
       group by t.id
       order by t.name`;
    return { businesses };
  });
}

export async function setActiveBusiness(tenantId: string, claims: Claims) {
  return inServiceTx(claims, async ({ tx }) => {
    // Same answer for "no such business" and "not yours".
    const [member] = await tx<{ ok: boolean }[]>`
      select true as ok from public.user_tenant_roles
       where user_id = ${claims.sub} and tenant_id = ${tenantId} and role::text <> 'superadmin' limit 1`;
    if (!member) throw forbidden("You are not a member of this business", "business_forbidden");
    // A restaurant of that business where the user has a role, the primary one first; else its primary.
    const [restaurant] = await tx<{ id: string }[]>`
      select r.id from public.restaurants r
       where r.tenant_id = ${tenantId}
       order by exists (select 1 from public.user_roles ur where ur.user_id = ${claims.sub} and ur.restaurant_id = r.id) desc,
                coalesce(r.is_primary, false) desc, r.created_at
       limit 1`;
    const [before] = await tx<{ tenant_id: string | null }[]>`select tenant_id from public.profiles where id = ${claims.sub}`;
    // Profiles refuse tenant changes made as the user (prevent_profile_tenant_self_assignment); the
    // membership check above is what allows this one.
    await tx`select set_config('request.jwt.claims', ${JSON.stringify(SERVICE)}, true)`;
    await tx`
      insert into public.profiles (id, tenant_id, restaurant_id) values (${claims.sub}, ${tenantId}, ${restaurant?.id ?? null})
      on conflict (id) do update set tenant_id = excluded.tenant_id, restaurant_id = excluded.restaurant_id, updated_at = now()`;
    if (before?.tenant_id !== tenantId) {
      await tx`
        insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
        values (${tenantId}, ${claims.sub}, 'ACTIVE_BUSINESS_SWITCHED', 'profile', ${claims.sub},
                jsonb_build_object('tenant_id', ${before?.tenant_id ?? null}::uuid), jsonb_build_object('tenant_id', ${tenantId}::uuid))`;
    }
    return { tenantId, restaurantId: restaurant?.id ?? null };
  });
}
