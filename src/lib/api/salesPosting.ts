/**
 * Posting closed sales days to the ledger: /api/v1/ledger/sales-days and /ledger/sales-posting
 * (server/src/modules/ledger/sales-posting.ts). The server posts closed days by itself within
 * minutes; these calls post one now, show what is stuck, and set each branch's revenue account.
 */
import { apiRequest } from "./http";

export type PostSalesDayResult =
  | { posted: true; batchId: string | null; account: { code: string; name: string } | null }
  | { posted: false; reason: "auto_post_off" };

export async function postSalesDay(salesDayId: string, input: { revenueAccountId?: string | null; onClose?: boolean } = {}) {
  const { data } = await apiRequest<PostSalesDayResult>(`/ledger/sales-days/${salesDayId}/post`, { body: input });
  return data;
}

export interface SalesPostingDay {
  salesDayId: string;
  date: string;
  branchId: string | null;
  total: number;
  status: "waiting" | "auto_off" | "failed" | "needs_person" | "posted";
  code: string | null;
  message: string | null;
  nextAttemptAt: string | null;
}
export interface SalesPosting {
  branches: { branchId: string; name: string; autoPost: boolean; revenueAccountId: string | null }[];
  accounts: { id: string; code: string; name: string; branchIds: string[] | null }[];
  /** Closed, not posted, closed since automatic posting exists. */
  days: SalesPostingDay[];
  /** Closed before that: posted only by a person. */
  older: { count: number; total: number };
}

export async function getSalesPosting(restaurantId: string) {
  const { data } = await apiRequest<SalesPosting>(`/ledger/sales-posting?restaurantId=${restaurantId}`);
  return data;
}

export async function saveSalesPosting(input: { restaurantId: string; branchId: string; autoPost: boolean; revenueAccountId: string | null }) {
  await apiRequest("/ledger/sales-posting", { method: "PUT", body: input });
}
