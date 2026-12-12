/**
 * Accountant pending-work emails, a per-restaurant setting (off by default):
 * GET/PUT /api/v1/accounting-alerts/settings (server/src/modules/accounting-alerts).
 */
import { apiRequest } from "./http";

export interface AccountingAlertSettings {
  enabled: boolean;
  recipientEmail: string | null;
}

export async function getAccountingAlertSettings(restaurantId: string) {
  const { data } = await apiRequest<AccountingAlertSettings>(`/accounting-alerts/settings?${new URLSearchParams({ restaurantId })}`);
  return data;
}

export async function saveAccountingAlertSettings(input: { restaurantId: string } & AccountingAlertSettings) {
  const { data } = await apiRequest<AccountingAlertSettings>("/accounting-alerts/settings", { method: "PUT", body: input });
  return data;
}
