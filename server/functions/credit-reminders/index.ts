import { serve } from "../_runtime/serve.ts";
import { buildCorsHeaders } from "../_shared/cors.ts";
import { guardCronCaller } from "../_shared/cronGuard.ts";
import { sendEmail } from "../../src/email/send.ts";
import { runCreditReminders } from "../../src/modules/credit/credit.reminders.ts";

/**
 * Weekly overdue statement emails to restaurants' credit customers (opt-in per restaurant; see
 * server/src/modules/credit/credit.reminders.ts). Body (optional): { restaurant_id?: string }.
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
    // no body: every restaurant that switched reminders on
  }
  try {
    const summary = await runCreditReminders(sendEmail, { restaurantId });
    return new Response(JSON.stringify({ ok: true, ...summary }), { headers: { ...cors, "Content-Type": "application/json" } });
  } catch (e) {
    console.error("credit-reminders failed", e);
    return new Response(JSON.stringify({ ok: false, error: (e as Error).message }), { status: 500, headers: { ...cors, "Content-Type": "application/json" } });
  }
});
