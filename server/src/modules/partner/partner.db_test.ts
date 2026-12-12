/**
 * Partner API keys and catalogue against a real database (npm run test:db), in rolled-back
 * transactions. Skips without a restaurant that has an owner.
 */
import { after, before, test } from "node:test";
import { deepStrictEqual, ok, rejects, strictEqual } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { HttpError } from "../../lib/errors.js";
import { closeModuleDb, moduleSql, withTestTransaction } from "../shared/db.js";
import { newKey } from "./partner.auth.js";
import { createKey, getMenu, listBranches, listKeys, quote, revokeKey } from "./partner.service.js";

type Fixture = { restaurantId: string; tenantId: string; ownerId: string };
let fx: Fixture | null = null;
const as = (sub: string) => ({ sub, role: "authenticated" as const });
const fails = (status: number, code: string) => (e: unknown) => e instanceof HttpError && e.status === status && e.code === code;

before(async () => {
  const [row] = await moduleSql<{ restaurant_id: string; tenant_id: string; user_id: string }[]>`
    select r.id as restaurant_id, r.tenant_id, utr.user_id
      from public.user_tenant_roles utr join public.restaurants r on r.tenant_id = utr.tenant_id
     where utr.role = 'owner' and r.suspended_at is null limit 1`;
  if (row) fx = { restaurantId: row.restaurant_id, tenantId: row.tenant_id, ownerId: row.user_id };
});
after(() => closeModuleDb());

const ROLLBACK = new Error("rollback");
type T = postgres.TransactionSql;
async function rolledBack(fn: (tx: T) => Promise<void>) {
  await moduleSql
    .begin((tx) => withTestTransaction(tx, async () => { await fn(tx); throw ROLLBACK; }))
    .catch((e) => { if (e !== ROLLBACK) throw e; });
}
async function user(tx: T, role: string) {
  await tx`select set_config('request.jwt.claims', '{}', true)`;
  const [u] = await tx<{ id: string }[]>`insert into auth.users (email) values (${`partner-test-${randomUUID()}@matbex.test`}) returning id`;
  await tx`insert into public.profiles (id, tenant_id) values (${u.id}, ${fx!.tenantId}) on conflict (id) do update set tenant_id = excluded.tenant_id`;
  await tx`insert into public.user_roles (user_id, restaurant_id, role) values (${u.id}, ${fx!.restaurantId}, ${role})`;
  return u.id;
}
const make = () => createKey({ name: " Website ", restaurantIds: [fx!.restaurantId] }, as(fx!.ownerId));

test("an owner creates a key; it is shown once, stored hashed, and lists without the key", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const k = await make();
    ok(/^mbx_[A-Za-z0-9_-]{43}$/.test(k.key));
    strictEqual(k.name, "Website");
    ok(k.key.startsWith(k.keyPrefix) && k.keyPrefix.length < 12);
    const [row] = await tx<{ r: string }[]>`select row_to_json(p)::text as r from public.partner_api_keys p where id = ${k.id}`;
    ok(!row.r.includes(k.key));
    const [a] = await tx<{ r: string }[]>`select new_data::text as r from public.audit_logs where entity_id = ${k.id} and action = 'PARTNER_KEY_CREATED'`;
    ok(a && !a.r.includes(k.key));
    const listed = (await listKeys(fx!.restaurantId, as(fx!.ownerId))).find((x) => x.id === k.id)!;
    ok(listed && !JSON.stringify(listed).includes(k.key));
  });
});

test("only owners manage keys, and only for their own restaurants", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const k = await make();
    for (const role of ["manager", "accountant", "cashier"]) {
      const u = as(await user(tx, role));
      await rejects(createKey({ name: "x", restaurantIds: [fx!.restaurantId] }, u), fails(403, "role_forbidden"));
      await rejects(listKeys(fx!.restaurantId, u), fails(403, "role_forbidden"));
      await rejects(revokeKey(k.id, fx!.restaurantId, u), fails(403, "role_forbidden"));
    }
    await rejects(createKey({ name: "x", restaurantIds: [fx!.restaurantId, randomUUID()] }, as(fx!.ownerId)), fails(403, "restaurant_forbidden"));
    await rejects(createKey({ name: "  ", restaurantIds: [fx!.restaurantId] }, as(fx!.ownerId)), fails(400, "name_required"));
  });
});

test("missing, malformed, unknown and revoked keys all get the same 401", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async () => {
    const k = await make();
    strictEqual((await listBranches(k.key)).branches.length, 1);
    for (const bad of [undefined, "", "mbx_short", [k.key], newKey().key, k.key.slice(0, -1) + (k.key.endsWith("A") ? "B" : "A")]) {
      await rejects(listBranches(bad), fails(401, "invalid_api_key"));
    }
    ok((await revokeKey(k.id, fx!.restaurantId, as(fx!.ownerId))).revokedAt);
    await rejects(listBranches(k.key), fails(401, "invalid_api_key"));
    await rejects(getMenu(k.key, fx!.restaurantId), fails(401, "invalid_api_key"));
    ok((await revokeKey(k.id, fx!.restaurantId, as(fx!.ownerId))).revokedAt);
    await rejects(revokeKey(randomUUID(), fx!.restaurantId, as(fx!.ownerId)), fails(404, "key_not_found"));
  });
});

test("a key reads only its own locations, even another restaurant of the same business", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const k = await make();
    await tx`select set_config('request.jwt.claims', '{}', true)`;
    const [other] = await tx<{ id: string }[]>`insert into public.restaurants (name, tenant_id) values ('Partner test: not covered', ${fx!.tenantId}) returning id`;
    deepStrictEqual((await listBranches(k.key)).branches.map((b) => b.restaurant_id), [fx!.restaurantId]);
    await rejects(getMenu(k.key, other.id), fails(404, "location_not_found"));
    await rejects(getMenu(k.key, randomUUID()), fails(404, "location_not_found"));
    // A suspended restaurant drops out of the key.
    await tx`update public.restaurants set suspended_at = now() where id = ${fx!.restaurantId}`;
    strictEqual((await listBranches(k.key)).branches.length, 0);
    await rejects(getMenu(k.key, fx!.restaurantId), fails(404, "location_not_found"));
  });
});

test("the menu lists active items at the prices the order function charges", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const k = await make();
    const item = async (name: string, over: { active?: boolean; online?: boolean; price?: number; half?: number }) =>
      (await tx<{ id: string }[]>`
        insert into public.menu_items (restaurant_id, name, selling_price, half_price, is_active, available_online)
        values (${fx!.restaurantId}, ${name}, ${over.price ?? 46}, ${over.half ?? 0}, ${over.active ?? true}, ${over.online ?? true}) returning id`)[0].id;
    const karahi = await item("Test karahi", { half: 24.5 });
    const inactive = await item("Test inactive", { active: false });
    const offline = await item("Test offline", { online: false });
    const unpriced = await item("Test unpriced", { price: 0 });
    const menu = await getMenu(k.key, fx!.restaurantId);
    const get = (id: string) => menu.items.find((i) => i.id === id);
    deepStrictEqual(get(karahi)!.variants, [{ variant: "regular", price: 46 }, { variant: "half", price: 24.5 }]);
    strictEqual(get(karahi)!.available, true);
    strictEqual(get(inactive), undefined);
    strictEqual(get(offline)!.available, false);
    // Portions default to 0 in the database: not sold that way, and no price at all means not orderable.
    deepStrictEqual(get(unpriced)!.variants, []);
    strictEqual(get(unpriced)!.available, false);
    for (const v of get(karahi)!.variants) {
      const [p] = await tx<{ p: number }[]>`select public.resolve_menu_item_price(${fx!.restaurantId}, ${karahi}, ${v.variant})::float8 as p`;
      strictEqual(p.p, v.price);
    }
  });
});

test("a quote charges exactly what the order function records", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const k = await make();
    await tx`select set_config('request.jwt.claims', '{}', true)`;
    const tiers = JSON.stringify([{ min_subtotal: 0, max_subtotal: 100, fee: 12.5 }, { min_subtotal: 100, max_subtotal: null, fee: 5 }]);
    await tx`insert into public.online_ordering_settings (restaurant_id, accepting_orders, accept_pickup, accept_delivery, min_order_amount, delivery_fee_flat, delivery_fee_tiers)
             values (${fx!.restaurantId}, true, true, true, 30, 9, ${tiers}::text::jsonb)
             on conflict (restaurant_id) do update set accepting_orders = true, accept_pickup = true, accept_delivery = true, min_order_amount = 30,
               delivery_fee_flat = 9, delivery_fee_tiers = excluded.delivery_fee_tiers`;
    const item = async (name: string, selling: number, half: number) =>
      (await tx<{ id: string }[]>`insert into public.menu_items (restaurant_id, name, selling_price, half_price) values (${fx!.restaurantId}, ${name}, ${selling}, ${half}) returning id`)[0].id;
    const karahi = await item("Quote karahi", 46.35, 24.15);
    const naan = await item("Quote naan", 3.33, 0);
    const carts = [
      [{ menu_item_id: karahi, variant: "half" as const, qty: 1 }, { menu_item_id: naan, qty: 7 }],
      [{ menu_item_id: karahi, qty: 3 }, { menu_item_id: naan, variant: "regular" as const, qty: 1 }],
    ];
    const count = async () => (await tx<{ n: number }[]>`select count(*)::int as n from public.online_orders where restaurant_id = ${fx!.restaurantId}`)[0].n;
    for (const order_type of ["pickup", "delivery"] as const) {
      for (const items of carts) {
        const had = await count();
        const q = await quote(k.key, { restaurant_id: fx!.restaurantId, order_type, items });
        strictEqual(await count(), had);
        strictEqual(q.can_order, true);
        const payload = JSON.stringify({ restaurant_id: fx!.restaurantId, order_type, customer_name: "Quote test", customer_phone: "0500000000", payment_method: "cash" });
        const [o] = await tx<{ id: string }[]>`select public.public_create_online_order(${payload}::text::jsonb, ${JSON.stringify(items)}::text::jsonb) as id`;
        const [saved] = await tx<{ subtotal: number; tax: number; delivery_fee: number; total: number }[]>`
          select subtotal::float8, tax::float8, delivery_fee::float8, total::float8 from public.online_orders where id = ${o.id}`;
        deepStrictEqual({ subtotal: q.subtotal, tax: q.tax, delivery_fee: q.delivery_fee, total: q.total }, { ...saved });
      }
    }
  });
});

test("a quote rejects lines it can't sell and says what blocks the order", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const k = await make();
    await tx`select set_config('request.jwt.claims', '{}', true)`;
    const settings = async (accepting: boolean, delivery: boolean, min: number) => {
      await tx`insert into public.online_ordering_settings (restaurant_id, accepting_orders, accept_pickup, accept_delivery, min_order_amount)
               values (${fx!.restaurantId}, ${accepting}, true, ${delivery}, ${min})
               on conflict (restaurant_id) do update set accepting_orders = excluded.accepting_orders, accept_pickup = true,
                 accept_delivery = excluded.accept_delivery, min_order_amount = excluded.min_order_amount`;
      await tx`update public.restaurants set paused_until = null where id = ${fx!.restaurantId}`;
    };
    const item = async (restaurantId: string, online = true) =>
      (await tx<{ id: string }[]>`insert into public.menu_items (restaurant_id, name, selling_price, available_online) values (${restaurantId}, 'Quote item', 40, ${online}) returning id`)[0].id;
    const [other] = await tx<{ id: string }[]>`insert into public.restaurants (name, tenant_id) values ('Quote test: not covered', ${fx!.tenantId}) returning id`;
    const good = await item(fx!.restaurantId), offline = await item(fx!.restaurantId, false), foreign = await item(other.id);
    const ask = (order_type: "pickup" | "delivery", items: { menu_item_id: string; variant?: "half"; qty: number }[]) =>
      quote(k.key, { restaurant_id: fx!.restaurantId, order_type, items });

    await settings(true, false, 50);
    const mixed = await ask("pickup", [{ menu_item_id: offline, qty: 1 }, { menu_item_id: good, qty: 2 }, { menu_item_id: good, variant: "half", qty: 1 }, { menu_item_id: foreign, qty: 1 }, { menu_item_id: randomUUID(), qty: 1 }]);
    deepStrictEqual(mixed.rejected_lines.map((r) => [r.index, r.reason]), [[0, "item_unavailable"], [2, "variant_unavailable"], [3, "item_unavailable"], [4, "item_unavailable"]]);
    deepStrictEqual([mixed.lines.length, mixed.lines[0].index, mixed.total, mixed.can_order, mixed.blocking_reasons.length], [1, 1, 80, false, 0]);

    deepStrictEqual((await ask("delivery", [{ menu_item_id: good, qty: 1 }])).blocking_reasons, ["order_type_not_accepted", "below_min_order"]);
    await settings(false, true, 0);
    deepStrictEqual((await ask("pickup", [{ menu_item_id: good, qty: 1 }])).blocking_reasons, ["not_accepting_orders"]);
    await settings(true, true, 0);
    strictEqual((await ask("delivery", [{ menu_item_id: offline, qty: 1 }])).total, 0);
    await tx`update public.restaurants set paused_until = now() + interval '1 hour' where id = ${fx!.restaurantId}`;
    deepStrictEqual((await ask("pickup", [{ menu_item_id: good, qty: 1 }])).blocking_reasons, ["not_accepting_orders"]);

    await rejects(quote(k.key, { restaurant_id: other.id, order_type: "pickup", items: [{ menu_item_id: foreign, qty: 1 }] }), fails(404, "location_not_found"));
    await rejects(quote(newKey().key, { restaurant_id: fx!.restaurantId, order_type: "pickup", items: [{ menu_item_id: good, qty: 1 }] }), fails(401, "invalid_api_key"));
  });
});

test("browsers cannot read or write the key table", async () => {
  for (const role of ["anon", "authenticated"]) {
    for (const priv of ["select", "insert", "update", "delete"]) {
      const [{ allowed }] = await moduleSql<{ allowed: boolean }[]>`select has_table_privilege(${role}, 'public.partner_api_keys', ${priv}) as allowed`;
      strictEqual(allowed, false, `${role} ${priv}`);
    }
  }
});
