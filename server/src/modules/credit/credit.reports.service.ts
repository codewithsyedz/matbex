/**
 * Customer aging (GET /api/v1/credit/aging) and statement of account
 * (GET /api/v1/credit/customers/:id/statement). Read-only; rules in credit.reports.ts.
 */
import { badRequest, HttpError, notFound } from "../../lib/errors.js";
import type { DbClaims } from "../../db.js";
import { inServiceTx } from "../shared/db.js";
import { requireRestaurantRole, type RestaurantRole } from "../shared/access.js";
import { creditReportsRepository } from "./credit.reports.repository.js";
import { ageCustomers, buildStatement, BUCKETS, type BucketKey } from "./credit.reports.js";

type Claims = DbClaims & { sub: string };
const ROLES: RestaurantRole[] = ["owner", "manager", "accountant"];
const round2 = (n: number) => Math.round(n * 100) / 100;

export async function customerAging(restaurantId: string, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    await requireRestaurantRole(t.tx, claims.sub, restaurantId, ROLES);
    const repo = creditReportsRepository(t);
    const asOf = await repo.today(restaurantId);
    const rows = ageCustomers(await repo.openItems(restaurantId, null), asOf);
    const ids = rows.map((r) => r.customerId);
    type Customers = Awaited<ReturnType<typeof repo.customers>>;
    type Payments = Awaited<ReturnType<typeof repo.lastPayments>>;
    const customers: Customers = ids.length ? await repo.customers(restaurantId, ids) : ([] as unknown as Customers);
    const payments: Payments = ids.length ? await repo.lastPayments(restaurantId) : ([] as unknown as Payments);
    const byId = new Map(customers.map((c) => [c.id, c]));
    const lastPay = new Map(payments.map((p) => [p.customer_id, p.d]));
    const list = rows.map((r) => {
      const c = byId.get(r.customerId);
      return {
        ...r,
        name: c?.name ?? "—",
        phone: c?.phone ?? null,
        creditLimit: c?.credit_limit ?? null,
        recordedBalance: c?.current_balance ?? 0,
        overLimit: c?.credit_limit != null && c.credit_limit > 0 && r.total > c.credit_limit,
        lastPaymentDate: lastPay.get(r.customerId) ?? null,
      };
    });
    const totals = Object.fromEntries(BUCKETS.map((b) => [b.key, round2(list.reduce((s, r) => s + r.buckets[b.key], 0))])) as Record<BucketKey, number>;
    return { asOf, buckets: BUCKETS, totals, total: round2(list.reduce((s, r) => s + r.total, 0)), customers: list };
  });
}

export async function customerStatement(customerId: string, q: { restaurantId: string; from?: string; to?: string }, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    await requireRestaurantRole(t.tx, claims.sub, q.restaurantId, ROLES);
    const repo = creditReportsRepository(t);
    const [customer] = await repo.customers(q.restaurantId, [customerId]);
    if (!customer) throw notFound("Customer not found", "customer_not_found");
    const today = await repo.today(q.restaurantId);
    const to = q.to ?? today;
    const from = q.from ?? `${to.slice(0, 7)}-01`;
    if (from > to) throw badRequest("The period ends before it starts", "period_invalid");

    const events = await repo.statementEvents(q.restaurantId, customerId);
    const statement = buildStatement(events, from, to);
    const allTime = buildStatement(events, "0001-01-01", "9999-12-31").closingBalance;
    const [aging] = ageCustomers(await repo.openItems(q.restaurantId, customerId), to <= today ? to : today);
    return {
      customer: { id: customer.id, name: customer.name, phone: customer.phone, email: customer.email, creditLimit: customer.credit_limit },
      from, to, asOf: today,
      ...statement,
      aging: aging ?? null,
      recordedBalance: customer.current_balance,
      /** The transactions and the stored balance disagree (data to review); shown on the statement, not hidden. */
      balanceMismatch: round2(Math.max(allTime, 0) - customer.current_balance) !== 0 ? { transactions: round2(allTime), recorded: customer.current_balance } : null,
    };
  });
}

/**
 * Customers whose transactions and stored balance disagree (legacy double-credited invoices; see
 * docs/plans/customer-aging-and-statements.md). Read-only.
 */
export async function balanceCheck(restaurantId: string, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    await requireRestaurantRole(t.tx, claims.sub, restaurantId, ROLES);
    const repo = creditReportsRepository(t);
    const [totals, customers] = await Promise.all([repo.eventTotals(restaurantId, null), repo.customers(restaurantId, null)]);
    const byId = new Map(totals.map((x) => [x.customer_id, x.total]));
    const mismatches = customers
      .map((c) => {
        const transactions = round2(byId.get(c.id) ?? 0);
        return { customerId: c.id, name: c.name, recorded: round2(c.current_balance), transactions, difference: round2(Math.max(transactions, 0) - c.current_balance) };
      })
      .filter((m) => m.difference !== 0)
      .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference));
    return { checked: customers.length, mismatches };
  });
}

/**
 * Owner-approved repair: sets the customer's balance_repair so the stored balance equals what their
 * transactions add up to. `transactions` must be the figure the owner reviewed (refused if it has
 * changed since). Records the repair; posts nothing to the ledger.
 */
export async function repairBalance(customerId: string, input: { restaurantId: string; reason: string; transactions: number }, claims: Claims) {
  return inServiceTx(claims, async (t) => {
    const access = await requireRestaurantRole(t.tx, claims.sub, input.restaurantId, ["owner"]);
    const repo = creditReportsRepository(t);
    const c = await repo.lockCustomer(input.restaurantId, customerId);
    if (!c) throw notFound("Customer not found", "customer_not_found");
    const [ev] = await repo.eventTotals(input.restaurantId, customerId);
    const transactions = round2(ev?.total ?? 0);
    if (transactions !== round2(input.transactions)) {
      throw new HttpError(409, "The customer's transactions changed since you reviewed them. Review again.", "stale_review", { transactions });
    }
    const target = Math.max(transactions, 0);
    if (round2(target - c.current_balance) === 0) throw new HttpError(409, "This balance already matches the transactions", "nothing_to_repair");
    // GREATEST(0, formula + repair) = target  =>  repair = target - formula (target > 0), or any repair <= -formula (target = 0).
    const repairAfter = target > 0 ? round2(target - c.formula) : round2(Math.min(0, -c.formula));
    const recordedAfter = await repo.applyRepair({
      tenantId: access.tenantId, restaurantId: input.restaurantId, customerId, recordedBefore: c.current_balance, transactions,
      repairBefore: c.balance_repair, repairAfter, reason: input.reason.trim(), userId: claims.sub,
    });
    return { customerId, recordedBefore: c.current_balance, recordedAfter, transactions, repair: repairAfter };
  });
}
