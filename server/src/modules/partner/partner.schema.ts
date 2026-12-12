/**
 * Partner ordering API: a restaurant's own website calls Matbex server to server (COD-68).
 *
 * Website (header X-Matbex-Key):
 *   GET /api/v1/public/branches                     the locations this key covers
 *   GET /api/v1/public/menu?restaurant_id=          categories and items of one location
 *   POST /api/v1/public/quote                       prices a cart; records nothing
 * Owner (signed in):
 *   GET  /api/v1/partner-keys?restaurantId=         keys that cover the restaurant, never the key itself
 *   POST /api/v1/partner-keys                       create; the key is returned once
 *   POST /api/v1/partner-keys/:id/revoke            stops working at once
 *
 * A location is a Matbex restaurant: online orders, ordering settings and the menu belong to the
 * restaurant, not to a branch. Public responses use snake_case, like the contract in docs/integrations.
 */
const uuid = { type: "string", format: "uuid" } as const;

export const menuQuery = {
  type: "object", additionalProperties: false, required: ["restaurant_id"], properties: { restaurant_id: uuid },
} as const;

/**
 * Other fields are dropped before the handler runs (Fastify removes undeclared ones), so a website
 * may send its whole order: prices it sends are ignored and customer details are never read.
 */
export const quoteBody = {
  type: "object",
  additionalProperties: false,
  required: ["restaurant_id", "order_type", "items"],
  properties: {
    restaurant_id: uuid,
    order_type: { type: "string", enum: ["delivery", "pickup"] },
    items: {
      type: "array",
      minItems: 1,
      maxItems: 100,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["menu_item_id", "qty"],
        properties: {
          menu_item_id: uuid,
          variant: { type: "string", enum: ["regular", "quarter", "half", "full"] },
          qty: { type: "integer", minimum: 1, maximum: 99 },
        },
      },
    },
  },
} as const;
export interface QuoteInput {
  restaurant_id: string;
  order_type: "delivery" | "pickup";
  items: { menu_item_id: string; variant?: Variant; qty: number }[];
}

export type BlockingReason = "not_accepting_orders" | "order_type_not_accepted" | "below_min_order";
export interface Quote {
  restaurant_id: string;
  order_type: "delivery" | "pickup";
  currency: string;
  /** Every line is priced and nothing blocks the order. */
  can_order: boolean;
  blocking_reasons: BlockingReason[];
  lines: { index: number; menu_item_id: string; name: string; variant: Variant; qty: number; unit_price: number; line_total: number }[];
  /** `index` is the line's place in the request, from 0. These lines are not in the totals. */
  rejected_lines: { index: number; menu_item_id: string; reason: "item_unavailable" | "variant_unavailable" }[];
  /** items_total, delivery_fee and total include VAT; subtotal is total without VAT. */
  items_total: number;
  delivery_fee: number;
  subtotal: number;
  tax: number;
  total: number;
  vat_rate: number;
  min_order_amount: number;
}

export const keysQuery = {
  type: "object", additionalProperties: false, required: ["restaurantId"], properties: { restaurantId: uuid },
} as const;

export const createKeyBody = {
  type: "object",
  additionalProperties: false,
  required: ["name", "restaurantIds"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 100 },
    restaurantIds: { type: "array", minItems: 1, maxItems: 50, uniqueItems: true, items: uuid },
  },
} as const;
export interface CreateKeyInput { name: string; restaurantIds: string[] }

export const keyParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
export const revokeBody = {
  type: "object", additionalProperties: false, required: ["restaurantId"], properties: { restaurantId: uuid },
} as const;

export interface PartnerKey {
  id: string;
  name: string;
  keyPrefix: string;
  restaurantIds: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface PublicBranch {
  restaurant_id: string;
  name: string;
  address: string | null;
  city: string | null;
  phone: string | null;
  timezone: string;
  currency: string;
  accepting_orders: boolean;
  storefront_message: string | null;
  accept_pickup: boolean;
  accept_delivery: boolean;
  prep_time_minutes: number | null;
  min_order_amount: number;
  delivery_fee_flat: number;
  delivery_fee_tiers: unknown[];
  delivery_radius_km: number | null;
}

export type Variant = "regular" | "quarter" | "half" | "full";
export interface PublicMenu {
  restaurant_id: string;
  currency: string;
  prices_include_vat: true;
  categories: { key: string; name_en: string; name_ar: string | null; display_order: number }[];
  items: {
    id: string;
    name: string;
    description: string | null;
    category: string | null;
    image_url: string | null;
    allergens: string[];
    dietary_tags: string[];
    display_order: number;
    available: boolean;
    variants: { variant: Variant; price: number }[];
  }[];
}
