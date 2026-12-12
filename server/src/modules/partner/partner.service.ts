/** Partner API rules: what a website may read with its key, and how owners manage keys (partner.schema.ts). */
import type { DbClaims } from "../../db.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { requireRestaurantRole } from "../shared/access.js";
import { inServiceTx } from "../shared/db.js";
import { newKey, requireCovered, withPartner } from "./partner.auth.js";
import { partnerRepository, type MenuRow } from "./partner.repository.js";
import type { BlockingReason, CreateKeyInput, PartnerKey, PublicBranch, PublicMenu, Quote, QuoteInput, Variant } from "./partner.schema.js";

type Claims = DbClaims & { sub: string };

export const listBranches = (key: unknown): Promise<{ branches: PublicBranch[] }> =>
  withPartner(key, async (t, caller) => ({ branches: await partnerRepository(t).branches(caller.restaurantIds) }));

/** The portions an item is sold in: the same price columns resolve_menu_item_price charges. */
export function variantsOf(i: Pick<MenuRow, "selling_price" | "quarter_price" | "half_price" | "full_price">) {
  const prices: [Variant, number | null][] = [
    ["regular", i.selling_price], ["quarter", i.quarter_price], ["half", i.half_price], ["full", i.full_price],
  ];
  return prices.filter((p): p is [Variant, number] => p[1] !== null && p[1] > 0)
    .map(([variant, price]) => ({ variant, price: Math.round(price * 100) / 100 }));
}

export const getMenu = (key: unknown, restaurantId: string): Promise<PublicMenu> =>
  withPartner(key, async (t, caller) => {
    requireCovered(caller, restaurantId);
    const repo = partnerRepository(t);
    const items = await repo.items(restaurantId);
    return {
      restaurant_id: restaurantId,
      currency: await repo.currency(restaurantId),
      prices_include_vat: true,
      categories: await repo.categories(restaurantId),
      items: items.map((i) => {
        const variants = variantsOf(i);
        return {
          id: i.id, name: i.name, description: i.description, category: i.category, image_url: i.image_url,
          allergens: i.allergens ?? [], dietary_tags: i.dietary_tags ?? [], display_order: i.display_order ?? 0,
          available: i.available_online !== false && variants.length > 0, variants,
        };
      }),
    };
  });

/**
 * Prices a cart the way the order will be charged. Stricter than public_create_online_order, which
 * charges the regular price for a portion the item isn't sold in: here that line is rejected, so a
 * customer never pays for something other than what the website showed.
 */
export const quote = (key: unknown, input: QuoteInput): Promise<Quote> =>
  withPartner(key, async (t, caller) => {
    requireCovered(caller, input.restaurant_id);
    const repo = partnerRepository(t);
    const [branch] = await repo.branches([input.restaurant_id]);
    const menu = new Map((await repo.items(input.restaurant_id)).map((i) => [i.id, i]));
    const wanted = input.items.map((l) => ({ ...l, menu_item_id: l.menu_item_id.toLowerCase(), variant: l.variant ?? ("regular" as const) }));
    const prices = await repo.prices(input.restaurant_id, wanted);

    const lines: Quote["lines"] = [];
    const rejected: Quote["rejected_lines"] = [];
    wanted.forEach((l, index) => {
      const item = menu.get(l.menu_item_id);
      const variants = item && item.available_online !== false ? variantsOf(item) : [];
      const price = prices[index].price;
      if (!item || !variants.length || price === null) {
        rejected.push({ index, menu_item_id: l.menu_item_id, reason: "item_unavailable" });
      } else if (!variants.some((v) => v.variant === l.variant)) {
        rejected.push({ index, menu_item_id: l.menu_item_id, reason: "variant_unavailable" });
      } else {
        lines.push({ index, menu_item_id: item.id, name: item.name, variant: l.variant, qty: l.qty, unit_price: price, line_total: Math.round(price * 100) * l.qty / 100 });
      }
    });

    const itemsTotal = lines.reduce((sum, l) => sum + Math.round(l.line_total * 100), 0) / 100;
    const blocking: BlockingReason[] = [];
    if (!branch.accepting_orders) blocking.push("not_accepting_orders");
    if (!(input.order_type === "delivery" ? branch.accept_delivery : branch.accept_pickup)) blocking.push("order_type_not_accepted");
    if (itemsTotal < branch.min_order_amount) blocking.push("below_min_order");
    return {
      restaurant_id: input.restaurant_id, order_type: input.order_type, currency: branch.currency,
      can_order: !blocking.length && !rejected.length, blocking_reasons: blocking, lines, rejected_lines: rejected,
      items_total: itemsTotal, ...(await repo.totals(input.restaurant_id, input.order_type, itemsTotal)), min_order_amount: branch.min_order_amount,
    };
  });

/** Owners only, and only for restaurants they own, all in one business. The key is returned once. */
export async function createKey(input: CreateKeyInput, claims: Claims): Promise<PartnerKey & { key: string }> {
  const name = input.name.trim();
  if (!name) throw badRequest("Give the key a name", "name_required");
  return inServiceTx(claims, async (t) => {
    const tenants = new Set<string>();
    for (const id of input.restaurantIds) tenants.add((await requireRestaurantRole(t.tx, claims.sub, id, ["owner"])).tenantId);
    if (tenants.size !== 1) throw badRequest("All locations of a key must belong to one business", "mixed_businesses");
    const [tenantId] = tenants;
    const repo = partnerRepository(t);
    const made = newKey();
    const id = await repo.insertKey({ tenantId, name, prefix: made.prefix, hash: made.hash, restaurantIds: input.restaurantIds, userId: claims.sub });
    await repo.audit("PARTNER_KEY_CREATED", tenantId, claims.sub, id, { name, restaurantIds: input.restaurantIds });
    const [saved] = await repo.keys(tenantId, input.restaurantIds[0], id);
    return { ...saved, key: made.key };
  });
}

export async function listKeys(restaurantId: string, claims: Claims): Promise<PartnerKey[]> {
  return inServiceTx(claims, async (t) => {
    const access = await requireRestaurantRole(t.tx, claims.sub, restaurantId, ["owner"]);
    return partnerRepository(t).keys(access.tenantId, restaurantId);
  });
}

/** Any owner of a covered restaurant may revoke; revoking twice changes nothing. */
export async function revokeKey(id: string, restaurantId: string, claims: Claims): Promise<PartnerKey> {
  return inServiceTx(claims, async (t) => {
    const access = await requireRestaurantRole(t.tx, claims.sub, restaurantId, ["owner"]);
    const repo = partnerRepository(t);
    const [k] = await repo.keys(access.tenantId, restaurantId, id);
    if (!k) throw notFound("No such key for this restaurant", "key_not_found");
    if (k.revokedAt) return k;
    await repo.revokeKey(id, access.tenantId, claims.sub);
    await repo.audit("PARTNER_KEY_REVOKED", access.tenantId, claims.sub, id, { name: k.name, restaurantIds: k.restaurantIds });
    return (await repo.keys(access.tenantId, restaurantId, id))[0];
  });
}
