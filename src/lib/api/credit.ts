/**
 * Customer credit: /api/v1/credit/* (server/src/modules/credit). The server recomputes the
 * customer's balance after every change and returns it as `balance`.
 */
import { apiRequest } from "./http";

export type CreditPayMethod = "cash" | "card" | "bank_transfer" | "cheque" | "other";

export interface SettlementInvoiceRow {
  id: string;
  invoice_number: string;
  total_amount: number;
  amount_paid?: number;
  status: string;
}

export async function createSettlementInvoice(input: {
  restaurantId: string;
  customerId: string;
  mode: "full" | "period" | "custom";
  periodStart?: string;
  periodEnd?: string;
  amount?: number;
  dueDate?: string;
  notes?: string | null;
}) {
  const { data } = await apiRequest<{ invoice: SettlementInvoiceRow & { transaction_count: number }; balance: number }>(
    "/credit/settlement-invoices",
    { body: input },
  );
  return data;
}

export async function paySettlementInvoice(invoiceId: string, input: { restaurantId: string; amount: number; paymentMethod: CreditPayMethod; notes?: string | null }) {
  const { data } = await apiRequest<{ invoice: SettlementInvoiceRow; fullyPaid: boolean; balance: number }>(
    `/credit/settlement-invoices/${invoiceId}/payments`,
    { body: input },
  );
  return data;
}

/** Dates, notes and the overdue flag; paid/partial/settled follow the payments. */
export async function editSettlementInvoice(
  invoiceId: string,
  input: { restaurantId: string; periodStart?: string; periodEnd?: string; dueDate?: string | null; notes?: string | null; overdue?: boolean },
) {
  const { data } = await apiRequest<{ invoice: SettlementInvoiceRow }>(`/credit/settlement-invoices/${invoiceId}`, { method: "PATCH", body: input });
  return data;
}

/** Only while nothing has been paid on it; its sales go back on the customer's tab. */
export async function deleteSettlementInvoice(invoiceId: string, restaurantId: string) {
  const { data } = await apiRequest<{ deleted: string; balance: number }>(
    `/credit/settlement-invoices/${invoiceId}?restaurantId=${encodeURIComponent(restaurantId)}`,
    { method: "DELETE" },
  );
  return data;
}

/** Instalment on one credit sale (not one that is on a settlement invoice). */
export async function payCreditSale(saleId: string, input: { restaurantId: string; amount: number; paymentMethod: CreditPayMethod; notes?: string | null }) {
  const { data } = await apiRequest<{ fullyPaid: boolean; paidAmount: number; balance: number }>(`/credit/sales/${saleId}/payments`, { body: input });
  return data;
}

/** Write off what a credit sale still owes. */
export async function writeOffCreditSale(saleId: string, input: { restaurantId: string; notes?: string | null }) {
  const { data } = await apiRequest<{ adjustmentId: string; amount: number; balance: number }>(`/credit/sales/${saleId}/write-off`, { body: input });
  return data;
}

/** Undo a write-off (once); a write-off of a sale puts the sale back on the tab. */
export async function revertWriteOff(adjustmentId: string, restaurantId: string) {
  const { data } = await apiRequest<{ balance: number }>(`/credit/adjustments/${adjustmentId}/revert`, { body: { restaurantId } });
  return data;
}

/** Manual balance adjustment not tied to a sale. */
export async function addBalanceAdjustment(input: {
  restaurantId: string;
  customerId: string;
  type: "credit" | "debit" | "correction" | "write_off";
  amount: number;
  reason: string;
  notes?: string | null;
  createdAt?: string | null;
}) {
  const { data } = await apiRequest<{ adjustment: { id: string }; balance: number }>("/credit/adjustments", { body: input });
  return data;
}

export type AgingBucketKey = "current" | "d31_60" | "d61_90" | "d90_plus";

export interface CustomerAgingRow {
  customerId: string;
  name: string;
  phone: string | null;
  creditLimit: number | null;
  overLimit: boolean;
  buckets: Record<AgingBucketKey, number>;
  total: number;
  oldestOpenDate: string | null;
  unappliedCredit: number;
  recordedBalance: number;
  lastPaymentDate: string | null;
}

export async function getCustomerAging(restaurantId: string) {
  const { data } = await apiRequest<{ asOf: string; totals: Record<AgingBucketKey, number>; total: number; customers: CustomerAgingRow[] }>(
    `/credit/aging?restaurantId=${encodeURIComponent(restaurantId)}`,
  );
  return data;
}

export interface CustomerStatementLine {
  date: string;
  kind: "sale" | "invoice_payment" | "sale_payment" | "write_off" | "write_off_reversal" | "debit" | "credit";
  reference: string | null;
  description: string | null;
  debit: number;
  credit: number;
  balance: number;
}

export interface CustomerStatementData {
  customer: { id: string; name: string; phone: string | null; email: string | null; creditLimit: number | null };
  from: string;
  to: string;
  asOf: string;
  openingBalance: number;
  charges: number;
  payments: number;
  closingBalance: number;
  lines: CustomerStatementLine[];
  aging: { buckets: Record<AgingBucketKey, number>; total: number; unappliedCredit: number } | null;
  recordedBalance: number;
  balanceMismatch: { transactions: number; recorded: number } | null;
}

export async function getCustomerStatement(customerId: string, restaurantId: string, from?: string, to?: string) {
  const q = new URLSearchParams({ restaurantId, ...(from ? { from } : {}), ...(to ? { to } : {}) });
  const { data } = await apiRequest<CustomerStatementData>(`/credit/customers/${customerId}/statement?${q.toString()}`);
  return data;
}

export interface BalanceMismatch {
  customerId: string;
  name: string;
  recorded: number;
  transactions: number;
  difference: number;
}

export async function getBalanceCheck(restaurantId: string) {
  const { data } = await apiRequest<{ checked: number; mismatches: BalanceMismatch[] }>(`/credit/balance-check?restaurantId=${encodeURIComponent(restaurantId)}`);
  return data;
}

export async function repairCustomerBalance(customerId: string, input: { restaurantId: string; reason: string; transactions: number }) {
  const { data } = await apiRequest<{ recordedBefore: number; recordedAfter: number; transactions: number; repair: number }>(
    `/credit/customers/${customerId}/repair-balance`, { body: input });
  return data;
}

export interface ReminderSettings {
  enabled: boolean;
  minDaysOverdue: 30 | 60 | 90;
  replyTo: string | null;
}

export async function getReminderSettings(restaurantId: string) {
  const { data } = await apiRequest<ReminderSettings & { wouldReceive: number; lastRunAt: string | null; sentLast7Days: number; notDelivered: { customer: string; to: string; week: string; at: string; reason: "failed" | "unknown" | "not_configured" | "sending" | "not_sent" }[] }>(
    `/credit/reminder-settings?restaurantId=${encodeURIComponent(restaurantId)}`);
  return data;
}

export async function saveReminderSettings(input: { restaurantId: string } & ReminderSettings) {
  const { data } = await apiRequest<ReminderSettings>("/credit/reminder-settings", { method: "PUT", body: input });
  return data;
}
