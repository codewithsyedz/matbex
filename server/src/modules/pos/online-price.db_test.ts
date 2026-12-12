/** Online order prices against a real database (npm run test:db), in rolled-back transactions. */
import { after, test } from "node:test";
import { rejects, strictEqual } from "node:assert/strict";
import { closeModuleDb, moduleSql } from "../shared/db.js";

after(() => closeModuleDb());
const ROLLBACK = new Error("rollback");

test("a logged-out visitor can't order a portion that isn't sold for free", async (t) => {
  const [r] = await moduleSql<{ id: string }[]>`select id from public.restaurants limit 1`;
  if (!r) return t.skip("no local fixture");
  await moduleSql.begin(async (tx) => {
    await tx`insert into public.online_ordering_settings (restaurant_id, accepting_orders, accept_pickup) values (${r.id}, true, true)
             on conflict (restaurant_id) do update set accepting_orders = true, accept_pickup = true`;
    const item = async (selling: number, half: number) =>
      (await tx<{ id: string }[]>`insert into public.menu_items (restaurant_id, name, selling_price, half_price) values (${r.id}, 'Price test', ${selling}, ${half}) returning id`)[0].id;
    const order = async (id: string, variant: string | null) => {
      const payload = JSON.stringify({ restaurant_id: r.id, order_type: "pickup", customer_name: "Price test", customer_phone: "0500000000", payment_method: "cash" });
      const items = JSON.stringify([{ menu_item_id: id, variant, qty: 2, unit_price: 0 }]);
      const oid = await tx.savepoint(async (sp) => {
        await sp`set local role anon`;
        const [o] = await sp<{ id: string }[]>`select public.public_create_online_order(${payload}::text::jsonb, ${items}::text::jsonb) as id`;
        await sp`reset role`;
        return o.id;
      });
      return (await tx<{ total: number }[]>`select total::float8 as total from public.online_orders where id = ${oid as string}`)[0].total;
    };
    const wholeOnly = await item(46, 0), both = await item(46, 24.5), unpriced = await item(0, 0);
    for (const v of ["half", "quarter", "full", null]) strictEqual(await order(wholeOnly, v), 92, String(v));
    strictEqual(await order(both, "half"), 49);
    await rejects(order(unpriced, "half"), /unavailable/);
    throw ROLLBACK;
  }).catch((e) => { if (e !== ROLLBACK) throw e; });
});
