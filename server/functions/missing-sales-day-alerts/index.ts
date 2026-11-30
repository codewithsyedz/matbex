import { serve } from "../_runtime/serve.ts";
import { buildCorsHeaders } from "../_shared/cors.ts";
import { guardCronCaller } from "../_shared/cronGuard.ts";
import { alertMissingSalesDays } from "../../src/modules/ledger/sales-posting.ts";

/**
 * Daily: tells finance users about days with POS sales and no day record (server/src/modules/ledger/sales-posting.ts).
 * Body (optional): { restaurant_id?: string }.
 */
serve(async (req) => {
  const cors = buildCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const unauthorized = await guardCronCaller(req, cors);
  if (unauthorized) return unauthorized;
  let restaurantId: string | undefined;
  try {
    const body = await req.json();
    if (typeof body?.restaurant_id === "string") restaurantId = body.restaurant_id;
  } catch (_e) {
    // no body: every restaurant
  }
  try {
    const summary = await alertMissingSalesDays({ restaurantId });
    return new Response(JSON.stringify({ ok: true, ...summary }), { headers: { ...cors, "Content-Type": "application/json" } });
  } catch (e) {
    console.error("missing-sales-day-alerts failed", e);
    return new Response(JSON.stringify({ ok: false, error: (e as Error).message }), { status: 500, headers: { ...cors, "Content-Type": "application/json" } });
  }
});
