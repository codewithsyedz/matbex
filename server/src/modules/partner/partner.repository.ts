/** Reads for the partner API. Every query takes the restaurant ids the key covers. */
import type { ServiceTx } from "../shared/db.js";
import type { PartnerKey, PublicBranch, Variant } from "./partner.schema.js";

export interface MenuRow {
  id: string; name: string; description: string | null; category: string | null; image_url: string | null;
  allergens: string[] | null; dietary_tags: string[] | null; display_order: number | null; available_online: boolean | null;
  selling_price: number | null; quarter_price: number | null; half_price: number | null; full_price: number | null;
}

export function partnerRepository({ tx }: ServiceTx) {
  return {
    /** Address and phone come from the restaurant's main branch; no ordering settings means it takes no online orders. */
    branches: (restaurantIds: string[]) => tx<PublicBranch[]>`
      select r.id as restaurant_id, r.name, b.address, b.city, b.phone,
             coalesce(r.timezone, 'Asia/Riyadh') as timezone, coalesce(r.currency, 'SAR') as currency,
             (coalesce(s.accepting_orders, false) and r.status = 'active' and (r.paused_until is null or r.paused_until <= now())) as accepting_orders,
             s.storefront_message, coalesce(s.accept_pickup, false) as accept_pickup, coalesce(s.accept_delivery, false) as accept_delivery,
             s.prep_time_minutes, coalesce(s.min_order_amount, 0)::float8 as min_order_amount,
             coalesce(s.delivery_fee_flat, 0)::float8 as delivery_fee_flat, coalesce(s.delivery_fee_tiers, '[]'::jsonb) as delivery_fee_tiers,
             s.delivery_radius_km::float8 as delivery_radius_km
        from public.restaurants r
        left join public.online_ordering_settings s on s.restaurant_id = r.id
        left join lateral (
          select address, city, phone from public.branches
           where restaurant_id = r.id and deleted_at is null and coalesce(is_active, true)
           order by coalesce(is_primary, false) desc, created_at limit 1) b on true
       where r.id = any(${restaurantIds}::uuid[]) order by r.name, r.id`,

    async currency(restaurantId: string) {
      const [r] = await tx<{ c: string }[]>`select coalesce(currency, 'SAR') as c from public.restaurants where id = ${restaurantId}`;
      return r?.c ?? "SAR";
    },

    categories: (restaurantId: string) => tx<{ key: string; name_en: string; name_ar: string | null; display_order: number }[]>`
      select key, name_en, name_ar, coalesce(display_order, 0) as display_order from public.menu_categories
       where restaurant_id = ${restaurantId} and branch_id is null and coalesce(is_active, true) order by 4, 2`,

    /** Active items only; an item switched off for online ordering is listed as not available. */
    items: (restaurantId: string) => tx<MenuRow[]>`
      select id, name, description, category, image_url, allergens, dietary_tags, display_order, available_online,
             selling_price::float8, quarter_price::float8, half_price::float8, full_price::float8
        from public.menu_items where restaurant_id = ${restaurantId} and is_active order by display_order nulls last, name, id`,

    /** Unit prices from the function the order itself is priced with; one row per request line, in order. */
    prices: (restaurantId: string, lines: { menu_item_id: string; variant: Variant }[]) => tx<{ price: number | null }[]>`
      select public.resolve_menu_item_price(${restaurantId}, l.id, l.variant)::float8 as price
        from unnest(${lines.map((l) => l.menu_item_id)}::uuid[], ${lines.map((l) => l.variant)}::text[]) with ordinality as l(id, variant, n)
       order by l.n`,

    /** Same fee, VAT rate and rounding as public_create_online_order. No items, no delivery fee. */
    async totals(restaurantId: string, orderType: "delivery" | "pickup", itemsTotal: number) {
      const [r] = await tx<{ delivery_fee: number; subtotal: number; tax: number; total: number; vat_rate: number }[]>`
        with fee as (
          select case when ${orderType}::text = 'delivery' and ${itemsTotal}::numeric > 0 then coalesce((
            select public.compute_delivery_fee(${itemsTotal}::numeric, s.delivery_fee_tiers, coalesce(s.delivery_fee_flat, 0))
              from public.online_ordering_settings s where s.restaurant_id = ${restaurantId}), 0) else 0 end as fee
        ), rate as (
          select coalesce((select b.vat_rate from public.branches b where b.restaurant_id = ${restaurantId} and b.deleted_at is null
                            order by b.is_primary desc nulls last, b.created_at limit 1), 0.15) as raw
        ), gross as (
          select fee, case when raw > 1 then raw / 100.0 else raw end as rate, round(${itemsTotal}::numeric + fee, 2) as total from fee, rate
        )
        select fee::float8 as delivery_fee, round(total / (1 + rate), 2)::float8 as subtotal,
               (total - round(total / (1 + rate), 2))::float8 as tax, total::float8 as total, rate::float8 as vat_rate
          from gross`;
      return r;
    },

    async insertKey(k: { tenantId: string; name: string; prefix: string; hash: string; restaurantIds: string[]; userId: string }) {
      const [r] = await tx<{ id: string }[]>`
        insert into public.partner_api_keys (tenant_id, name, key_prefix, key_hash, restaurant_ids, created_by)
        values (${k.tenantId}, ${k.name}, ${k.prefix}, ${k.hash}, ${k.restaurantIds}::uuid[], ${k.userId}) returning id`;
      return r.id;
    },

    keys: (tenantId: string, restaurantId: string, id?: string) => tx<PartnerKey[]>`
      select id, name, key_prefix as "keyPrefix", restaurant_ids as "restaurantIds", created_at as "createdAt",
             last_used_at as "lastUsedAt", revoked_at as "revokedAt"
        from public.partner_api_keys
       where tenant_id = ${tenantId} and ${restaurantId}::uuid = any(restaurant_ids) ${id ? tx`and id = ${id}` : tx``}
       order by created_at desc`,

    async revokeKey(id: string, tenantId: string, userId: string) {
      await tx`update public.partner_api_keys set revoked_at = now(), revoked_by = ${userId}
                where id = ${id} and tenant_id = ${tenantId} and revoked_at is null`;
    },

    async audit(action: string, tenantId: string, userId: string, id: string, data: { name: string; restaurantIds: string[] }) {
      await tx`insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
               values (${tenantId}, ${userId}, ${action}, 'partner_api_keys', ${id}, ${JSON.stringify(data)}::text::jsonb)`;
    },
  };
}
