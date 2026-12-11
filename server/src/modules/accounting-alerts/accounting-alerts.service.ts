/** Read and save a restaurant's accountant pending-work email setting (rules in accounting-alerts.schema.ts). */
import type { DbClaims } from "../../db.js";
import { badRequest } from "../../lib/errors.js";
import { requireRestaurantRole } from "../shared/access.js";
import { inServiceTx } from "../shared/db.js";
import type { AlertSettings, SaveAlertSettings } from "./accounting-alerts.schema.js";

type Claims = DbClaims & { sub: string };
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export async function getAlertSettings(restaurantId: string, claims: Claims): Promise<AlertSettings> {
  return inServiceTx(claims, async (t) => {
    await requireRestaurantRole(t.tx, claims.sub, restaurantId, ["owner", "manager", "accountant"]);
    const [s] = await t.tx<{ enabled: boolean; recipient_email: string | null }[]>`
      select enabled, recipient_email from public.accountant_alert_settings where restaurant_id = ${restaurantId}`;
    return { enabled: s?.enabled ?? false, recipientEmail: s?.recipient_email ?? null };
  });
}

export async function saveAlertSettings(input: SaveAlertSettings, claims: Claims): Promise<AlertSettings> {
  const recipientEmail = input.recipientEmail?.trim() || null;
  if (recipientEmail && !EMAIL.test(recipientEmail)) throw badRequest("Enter a valid email address", "recipient_invalid");
  if (input.enabled && !recipientEmail) throw badRequest("Enter the email address to send alerts to", "recipient_required");
  return inServiceTx(claims, async (t) => {
    const access = await requireRestaurantRole(t.tx, claims.sub, input.restaurantId, ["owner", "manager"]);
    await t.tx`
      insert into public.accountant_alert_settings (restaurant_id, tenant_id, enabled, recipient_email, updated_by, updated_at)
      values (${input.restaurantId}, ${access.tenantId}, ${input.enabled}, ${recipientEmail}, ${claims.sub}, now())
      on conflict (restaurant_id) do update
        set enabled = excluded.enabled, recipient_email = excluded.recipient_email,
            updated_by = excluded.updated_by, updated_at = now()`;
    return { enabled: input.enabled, recipientEmail };
  });
}
