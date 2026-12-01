/**
 * Bank reconciliation phase 1 against a real database (npm run test:db). Each test runs the
 * service inside one rolled-back transaction (withTestTransaction turns the service's
 * transactions into savepoints). Skips without a restaurant whose tenant has an owner, a
 * cash-or-bank asset account and another asset account.
 */
import { after, before, test } from "node:test";
import { ok, rejects, strictEqual } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { HttpError } from "../../lib/errors.js";
import { closeModuleDb, moduleSql, withTestTransaction } from "../shared/db.js";
import { reverseJournalEntry, voidJournalEntry } from "../ledger/ledger.service.js";
import {
  cardPayoutSuggestion, recordCardPayout,
  confirmExact, createAccount, createMatch, importStatement, ledgerLines, postFromLine, reconcile, reconciliation, setIgnored,
  statementLines, suggestions, undoMatch,
} from "./bank.service.js";

type Fixture = { restaurantId: string; tenantId: string; ownerId: string; bank: string; other: string; revenue: string | null; nonBank: string | null };
let fx: Fixture | null = null;
const as = (sub: string) => ({ sub, role: "authenticated" as const });
const code = (c: string) => (e: unknown) => e instanceof HttpError && e.code === c;
const OPEN = "2026-01-01";

before(async () => {
  const [row] = await moduleSql<{ restaurant_id: string; tenant_id: string; user_id: string; bank: string | null; other: string | null; revenue: string | null; non_bank: string | null }[]>`
    select r.id as restaurant_id, r.tenant_id, utr.user_id,
           (select c.id from public.chart_of_accounts c where c.tenant_id = r.tenant_id and c.account_type = 'asset'
              and coalesce(c.is_active, true) and public.is_cash_or_bank_account(c.id)
              and not exists (select 1 from public.bank_accounts b where b.account_id = c.id)
            order by c.account_code desc limit 1) as bank,
           (select c.id from public.chart_of_accounts c where c.tenant_id = r.tenant_id and c.account_type = 'expense'
              and coalesce(c.is_active, true) order by c.account_code limit 1) as other,
           (select c.id from public.chart_of_accounts c where c.tenant_id = r.tenant_id and c.account_type = 'revenue'
              and coalesce(c.is_active, true) order by c.account_code limit 1) as revenue,
           (select c.id from public.chart_of_accounts c where c.tenant_id = r.tenant_id and c.account_type = 'expense'
              and coalesce(c.is_active, true) order by c.account_code limit 1) as non_bank
      from public.user_tenant_roles utr join public.restaurants r on r.tenant_id = utr.tenant_id
     where utr.role = 'owner' limit 1`;
  if (row?.bank && row.other) {
    fx = { restaurantId: row.restaurant_id, tenantId: row.tenant_id, ownerId: row.user_id, bank: row.bank, other: row.other, revenue: row.revenue, nonBank: row.non_bank };
  }
});
after(() => closeModuleDb());

const ROLLBACK = new Error("rollback");
async function rolledBack(fn: (tx: postgres.TransactionSql) => Promise<void>) {
  await moduleSql
    .begin((tx) => withTestTransaction(tx, async () => { await fn(tx); throw ROLLBACK; }))
    .catch((e) => { if (e !== ROLLBACK) throw e; });
}

/** Ledger balance of the bank's chart account before the opening date (what the statement opens at). */
const ledgerBefore = async (tx: postgres.TransactionSql, accountId: string, day: string) =>
  Number((await tx<{ b: string }[]>`
    select coalesce(sum(coalesce(debit,0) - coalesce(credit,0)), 0)::text as b from public.account_transactions
     where account_id = ${accountId} and not coalesce(is_voided,false) and transaction_date < ${day}::date`)[0].b);

/** A balanced posting: money into (+) or out of (−) the bank account, against an expense account. */
async function bookEntry(tx: postgres.TransactionSql, day: string, amount: number, type = "adjustment", description = "bank test") {
  const ref = randomUUID();
  const counter = type === "sale" ? fx!.revenue! : fx!.other;
  const [bankLine] = await tx<{ id: string }[]>`
    insert into public.account_transactions (tenant_id, account_id, transaction_date, debit, credit, description, reference_type, reference_id, created_by)
    values (${fx!.tenantId}, ${fx!.bank}, ${day}, ${amount > 0 ? amount : null}, ${amount < 0 ? -amount : null}, ${description}, ${type}, ${ref}, ${fx!.ownerId})
    returning id`;
  await tx`
    insert into public.account_transactions (tenant_id, account_id, transaction_date, debit, credit, description, reference_type, reference_id, created_by)
    values (${fx!.tenantId}, ${counter}, ${day}, ${amount < 0 ? -amount : null}, ${amount > 0 ? amount : null}, ${description}, ${type}, ${ref}, ${fx!.ownerId})`;
  return bankLine.id;
}

/** A throwaway accountant in this business (rolled back with the test), allowed to submit journals. */
async function accountant(tx: postgres.TransactionSql) {
  const [u] = await tx<{ id: string }[]>`insert into auth.users (email) values (${`bank-test-${randomUUID()}@matbex.test`}) returning id`;
  await tx`insert into public.profiles (id, tenant_id) values (${u.id}, ${fx!.tenantId}) on conflict (id) do update set tenant_id = excluded.tenant_id`;
  await tx`insert into public.user_roles (user_id, restaurant_id, role) values (${u.id}, ${fx!.restaurantId}, 'accountant')`;
  await tx`insert into public.user_tenant_roles (user_id, tenant_id, role) values (${u.id}, ${fx!.tenantId}, 'accountant')`;
  await tx`update public.tenants set accountant_can_post_journals = true where id = ${fx!.tenantId}`;
  return u.id;
}

const bankBalance = async (tx: postgres.TransactionSql, day: string) =>
  Number((await tx<{ b: string }[]>`
    select coalesce(sum(coalesce(debit,0) - coalesce(credit,0)), 0)::text as b from public.account_transactions
     where account_id = ${fx!.bank} and not coalesce(is_voided,false) and transaction_date = ${day}::date`)[0].b);

async function newBankAccount(tx: postgres.TransactionSql) {
  const openingBalance = await ledgerBefore(tx, fx!.bank, OPEN);
  const { account } = await createAccount({
    restaurantId: fx!.restaurantId, accountId: fx!.bank, name: "Test current account", bankName: "Test Bank",
    iban: "sa03 8000 0000 6080 1016 7519", openingBalance, openingDate: OPEN,
  }, as(fx!.ownerId));
  return { id: account!.id, openingBalance };
}

test("link a bank account: only cash/bank chart accounts, once each", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    if (fx!.nonBank) {
      await rejects(createAccount({ restaurantId: fx!.restaurantId, accountId: fx!.nonBank, name: "x", openingDate: OPEN }, as(fx!.ownerId)), code("not_a_bank_account"));
    }
    const { id } = await newBankAccount(tx);
    ok(id);
    const [{ iban }] = await tx<{ iban: string }[]>`select iban from public.bank_accounts where id = ${id}`;
    strictEqual(iban, "SA0380000000608010167519");
    await rejects(createAccount({ restaurantId: fx!.restaurantId, accountId: fx!.bank, name: "again", openingDate: OPEN }, as(fx!.ownerId)), code("account_already_linked"));
  });
});

test("import: re-importing adds nothing; bad rows are rejected with reasons", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const { id } = await newBankAccount(tx);
    const rows = [
      { date: "2026-01-05", amount: 500, description: "MADA SETTLEMENT" },
      { date: "2026-01-06", amount: -120.5, description: "STC BILL", reference: "INV-9" },
      { date: "2026-01-06", amount: -120.5, description: "STC BILL", reference: "INV-9" },
      { date: "2025-12-31", amount: 10, description: "before opening" },
      { date: "2026-01-07", amount: 0, description: "zero" },
    ];
    const first = await importStatement(id, { restaurantId: fx!.restaurantId, fileName: "jan.csv", rows }, as(fx!.ownerId));
    strictEqual(first.added, 3);
    strictEqual(first.rejectedCount, 2);
    const second = await importStatement(id, { restaurantId: fx!.restaurantId, fileName: "jan.csv", rows }, as(fx!.ownerId));
    strictEqual(second.added, 0);
    strictEqual(second.duplicates, 3);
    const { lines } = await statementLines(id, { restaurantId: fx!.restaurantId, status: "all" }, as(fx!.ownerId));
    strictEqual(lines.length, 3);
  });
});

test("match: totals must agree; a book entry matches once; undo puts both back", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const { id } = await newBankAccount(tx);
    const l1 = await bookEntry(tx, "2026-01-05", 300);
    const l2 = await bookEntry(tx, "2026-01-06", 200);
    await importStatement(id, { restaurantId: fx!.restaurantId, rows: [{ date: "2026-01-07", amount: 500, description: "MADA 2 DAYS" }, { date: "2026-01-08", amount: 300 }] }, as(fx!.ownerId));
    const { lines: stmt } = await statementLines(id, { restaurantId: fx!.restaurantId }, as(fx!.ownerId));
    const five = stmt.find((l) => l.amount === 500)!;
    const three = stmt.find((l) => l.amount === 300)!;

    await rejects(createMatch({ restaurantId: fx!.restaurantId, bankAccountId: id, statementLineIds: [five.id], ledgerLineIds: [l1] }, as(fx!.ownerId)), code("totals_differ"));
    const m = await createMatch({ restaurantId: fx!.restaurantId, bankAccountId: id, statementLineIds: [five.id], ledgerLineIds: [l1, l2] }, as(fx!.ownerId));
    strictEqual(m.ledgerLines, 2);
    await rejects(createMatch({ restaurantId: fx!.restaurantId, bankAccountId: id, statementLineIds: [three.id], ledgerLineIds: [l1] }, as(fx!.ownerId)), code("ledger_line_taken"));
    await rejects(createMatch({ restaurantId: fx!.restaurantId, bankAccountId: id, statementLineIds: [five.id], ledgerLineIds: [] }, as(fx!.ownerId)), code("statement_line_taken"));

    const unmatchedLedger = (await ledgerLines(id, { restaurantId: fx!.restaurantId }, as(fx!.ownerId))).lines.map((l) => l.id);
    ok(!unmatchedLedger.includes(l1) && !unmatchedLedger.includes(l2));

    await undoMatch(m.matchId, fx!.restaurantId, as(fx!.ownerId));
    const after = (await ledgerLines(id, { restaurantId: fx!.restaurantId }, as(fx!.ownerId))).lines.map((l) => l.id);
    ok(after.includes(l1) && after.includes(l2));
    await rejects(undoMatch(m.matchId, fx!.restaurantId, as(fx!.ownerId)), code("match_undone"));
  });
});

test("sign-off: refused with open statement lines or a wrong balance; then the period is closed", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const { id, openingBalance } = await newBankAccount(tx);
    const book = await bookEntry(tx, "2026-01-10", 250);
    await importStatement(id, { restaurantId: fx!.restaurantId, rows: [
      { date: "2026-01-10", amount: 250, description: "TRANSFER IN" },
      { date: "2026-01-11", amount: -15, description: "BANK CHARGE" },
    ] }, as(fx!.ownerId));
    const { lines } = await statementLines(id, { restaurantId: fx!.restaurantId }, as(fx!.ownerId));
    const transfer = lines.find((l) => l.amount === 250)!;
    const charge = lines.find((l) => l.amount === -15)!;
    const statementBalance = Math.round((openingBalance + 235) * 100) / 100;

    await rejects(reconcile(id, { restaurantId: fx!.restaurantId, throughDate: "2026-01-31", statementBalance }, as(fx!.ownerId)), code("unmatched_lines"));
    await createMatch({ restaurantId: fx!.restaurantId, bankAccountId: id, statementLineIds: [transfer.id], ledgerLineIds: [book] }, as(fx!.ownerId));
    await setIgnored(charge.id, { restaurantId: fx!.restaurantId, reason: "posted next month" }, true, as(fx!.ownerId));
    await rejects(reconcile(id, { restaurantId: fx!.restaurantId, throughDate: "2026-01-31", statementBalance: statementBalance + 1 }, as(fx!.ownerId)), code("statement_mismatch"));

    const view = await reconciliation(id, { restaurantId: fx!.restaurantId, asOf: "2026-01-31" }, as(fx!.ownerId));
    strictEqual(view.difference, 0);
    const done = await reconcile(id, { restaurantId: fx!.restaurantId, throughDate: "2026-01-31", statementBalance }, as(fx!.ownerId));
    strictEqual(done.throughDate, "2026-01-31");

    // Closed: no changes on or before the date, and imports into it are rejected.
    await rejects(setIgnored(charge.id, { restaurantId: fx!.restaurantId }, false, as(fx!.ownerId)), code("period_reconciled"));
    const late = await importStatement(id, { restaurantId: fx!.restaurantId, rows: [{ date: "2026-01-20", amount: 5 }] }, as(fx!.ownerId));
    strictEqual(late.rejected[0]?.reason, "in_reconciled_period");
    await rejects(reconcile(id, { restaurantId: fx!.restaurantId, throughDate: "2026-01-31", statementBalance }, as(fx!.ownerId)), code("already_reconciled"));
  });
});

test("suggestions: an exact same-day pair is suggested and confirmed in bulk", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const { id } = await newBankAccount(tx);
    const book = await bookEntry(tx, "2026-03-04", -200);
    await importStatement(id, { restaurantId: fx!.restaurantId, rows: [{ date: "2026-03-04", amount: -200, description: "RENT MARCH" }] }, as(fx!.ownerId));
    const { suggestions: sug } = await suggestions(id, fx!.restaurantId, as(fx!.ownerId));
    const pair = sug.find((x) => x.ledgerLineIds.includes(book));
    ok(pair);
    strictEqual(pair!.rule, "same_day");
    ok(pair!.exact);
    const r = await confirmExact(id, fx!.restaurantId, as(fx!.ownerId));
    ok(r.matched >= 1);
    const { lines } = await statementLines(id, { restaurantId: fx!.restaurantId, status: "matched" }, as(fx!.ownerId));
    strictEqual(lines.length, 1);
  });
});

test("card payout: suggested with its fee, matched with the fee posted to an expense account", async (t) => {
  if (!fx?.revenue) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const { id } = await newBankAccount(tx);
    const a = await bookEntry(tx, "2026-03-10", 1000, "sale", "card sales");
    const b = await bookEntry(tx, "2026-03-11", 1000, "sale", "card sales");
    await importStatement(id, { restaurantId: fx!.restaurantId, rows: [{ date: "2026-03-12", amount: 1940, description: "MADA POS SETTLEMENT" }] }, as(fx!.ownerId));
    const { suggestions: sug } = await suggestions(id, fx!.restaurantId, as(fx!.ownerId));
    const payout = sug.find((x) => x.rule === "card_payout");
    ok(payout);
    strictEqual(payout!.difference, -60);
    strictEqual(payout!.exact, false);
    await rejects(createMatch({ restaurantId: fx!.restaurantId, bankAccountId: id, statementLineIds: payout!.statementLineIds, ledgerLineIds: [a, b] }, as(fx!.ownerId)), code("totals_differ"));

    const before = await bankBalance(tx, "2026-03-12");
    const m = await createMatch({
      restaurantId: fx!.restaurantId, bankAccountId: id, statementLineIds: payout!.statementLineIds, ledgerLineIds: [a, b],
      rule: "card_payout", adjustment: { accountId: fx!.other, description: "Card fees" },
    }, as(fx!.ownerId));
    ok(m.adjustmentEntryId);
    strictEqual(m.ledgerLines, 3);
    strictEqual(await bankBalance(tx, "2026-03-12"), before - 60);
  });
});

test("post from a statement line: a bank charge with VAT is posted net + input VAT and matched", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const { id } = await newBankAccount(tx);
    await importStatement(id, { restaurantId: fx!.restaurantId, rows: [{ date: "2026-03-15", amount: -115, description: "ACCOUNT FEE", reference: "FEE-03" }] }, as(fx!.ownerId));
    const [line] = (await statementLines(id, { restaurantId: fx!.restaurantId }, as(fx!.ownerId))).lines;
    const [{ vat }] = await tx<{ vat: string | null }[]>`select public.resolve_vat_account(${fx!.tenantId}::uuid, 'input')::text as vat`;
    const r = await postFromLine(line.id, { restaurantId: fx!.restaurantId, accountId: fx!.other, vatIncluded: !!vat }, as(fx!.ownerId));
    strictEqual(r.status, "posted");
    ok(r.matchId);
    const legs = await tx<{ account_id: string; debit: string | null; credit: string | null }[]>`
      select account_id, debit::text, credit::text from public.account_transactions where batch_id = ${r.entryId} order by credit nulls last, debit`;
    strictEqual(Number(legs[0].credit), 115);
    if (vat) {
      strictEqual(legs.find((l) => l.account_id === vat)?.debit, "15.00");
      strictEqual(legs.find((l) => l.account_id === fx!.other)?.debit, "100.00");
    }
    await rejects(postFromLine(line.id, { restaurantId: fx!.restaurantId, accountId: fx!.other }, as(fx!.ownerId)), code("statement_line_taken"));
  });
});

test("accountant: a posted line waits for approval; posting the difference needs an owner or manager", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const acc = await accountant(tx); // before any service call sets the JWT claims in this transaction
    const { id } = await newBankAccount(tx);
    await importStatement(id, { restaurantId: fx!.restaurantId, rows: [
      { date: "2026-03-20", amount: -40, description: "SMS FEE" },
      { date: "2026-03-21", amount: 95, description: "TRANSFER" },
    ] }, as(acc));
    const { lines } = await statementLines(id, { restaurantId: fx!.restaurantId }, as(acc));
    const fee = lines.find((l) => l.amount === -40)!;
    const r = await postFromLine(fee.id, { restaurantId: fx!.restaurantId, accountId: fx!.other }, as(acc));
    strictEqual(r.status, "pending");
    strictEqual(r.matchId, null);
    const still = (await statementLines(id, { restaurantId: fx!.restaurantId }, as(acc))).lines.map((l) => l.id);
    ok(still.includes(fee.id));

    const book = await bookEntry(tx, "2026-03-21", 100);
    const transfer = lines.find((l) => l.amount === 95)!;
    await rejects(createMatch({
      restaurantId: fx!.restaurantId, bankAccountId: id, statementLineIds: [transfer.id], ledgerLineIds: [book],
      adjustment: { accountId: fx!.other },
    }, as(acc)), code("adjustment_needs_owner"));
  });
});

test("a matched book entry can't be voided until the match is undone; reversing still works", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const { id } = await newBankAccount(tx);
    await importStatement(id, { restaurantId: fx!.restaurantId, rows: [{ date: "2026-03-25", amount: -60, description: "COURIER" }] }, as(fx!.ownerId));
    const [line] = (await statementLines(id, { restaurantId: fx!.restaurantId }, as(fx!.ownerId))).lines;
    const posted = await postFromLine(line.id, { restaurantId: fx!.restaurantId, accountId: fx!.other }, as(fx!.ownerId));
    strictEqual(posted.status, "posted");

    await rejects(voidJournalEntry(posted.entryId, { restaurantId: fx!.restaurantId, reason: "wrong account" }, as(fx!.ownerId)), code("bank_matched"));
    // The database refuses it too, whatever path tries.
    await tx`savepoint s`;
    await rejects(tx`update public.account_transactions set is_voided = true where batch_id = ${posted.entryId}`, /BANK_MATCHED/);
    await tx`rollback to savepoint s`;

    const rev = await reverseJournalEntry(posted.entryId, { restaurantId: fx!.restaurantId, reason: "wrong account" }, as(fx!.ownerId));
    strictEqual(rev.status, "posted");

    await undoMatch(posted.matchId!, fx!.restaurantId, as(fx!.ownerId));
    const other = await postFromLine(line.id, { restaurantId: fx!.restaurantId, accountId: fx!.other }, as(fx!.ownerId));
    await undoMatch(other.matchId!, fx!.restaurantId, as(fx!.ownerId));
    const v = await voidJournalEntry(other.entryId, { restaurantId: fx!.restaurantId, reason: "undo" }, as(fx!.ownerId));
    strictEqual(v.status, "voided");
  });
});

test("card payout: suggests the uncleared card days and fee, records the deposit and matches the line", async (t) => {
  if (!fx?.revenue) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const [acc] = await tx<{ clearing: string | null; fees: string | null }[]>`
      select (select id from public.chart_of_accounts where tenant_id = ${fx!.tenantId} and account_code = '1015' and coalesce(is_active, true)) as clearing,
             (select id from public.chart_of_accounts where tenant_id = ${fx!.tenantId} and account_code = '6620' and coalesce(is_active, true)) as fees`;
    if (!acc.clearing || !acc.fees) return t.skip("fixture has no 1015/6620");
    const { id } = await newBankAccount(tx);
    // Two days of card takings in Card Settlements Receivable, as day-end posts them.
    for (const [day, gross] of [["2026-05-10", 600], ["2026-05-11", 400]] as const) {
      const ref = randomUUID();
      await tx`insert into public.account_transactions (tenant_id, account_id, transaction_date, debit, description, reference_type, reference_id, created_by)
               values (${fx!.tenantId}, ${acc.clearing}, ${day}, ${gross}, 'Card Sales (awaiting settlement)', 'sale', ${ref}, ${fx!.ownerId})`;
      await tx`insert into public.account_transactions (tenant_id, account_id, transaction_date, credit, description, reference_type, reference_id, created_by)
               values (${fx!.tenantId}, ${fx!.revenue}, ${day}, ${gross}, 'Card Sales', 'sale', ${ref}, ${fx!.ownerId})`;
    }
    await importStatement(id, { restaurantId: fx!.restaurantId, rows: [{ date: "2026-05-12", amount: 970, description: "MADA SETTLEMENT", reference: "STL-0512" }] }, as(fx!.ownerId));
    const [line] = (await statementLines(id, { restaurantId: fx!.restaurantId }, as(fx!.ownerId))).lines;

    const sug = await cardPayoutSuggestion(line.id, fx!.restaurantId, as(fx!.ownerId));
    ok(sug.suggestion);
    strictEqual(sug.suggestion!.gross, 1000);
    strictEqual(sug.suggestion!.fee, 30);
    strictEqual(sug.suggestion!.periodFrom, "2026-05-10");
    strictEqual(sug.suggestion!.periodTo, "2026-05-11");

    const clearingBefore = Number((await tx<{ b: string }[]>`select balance::text as b from public.chart_of_accounts where id = ${acc.clearing}`)[0].b);
    const r = await recordCardPayout(line.id, {
      restaurantId: fx!.restaurantId, gross: 1000, periodFrom: "2026-05-10", periodTo: "2026-05-11", branchId: sug.suggestion!.branchId,
    }, as(fx!.ownerId));
    strictEqual(r.fee, 30);
    ok(r.matchId);
    const clearingAfter = Number((await tx<{ b: string }[]>`select balance::text as b from public.chart_of_accounts where id = ${acc.clearing}`)[0].b);
    strictEqual(clearingAfter, clearingBefore - 1000);
    const [dep] = await tx<{ net: string; fee: string }[]>`select net_amount::text as net, fee_amount::text as fee from public.card_settlement_deposits where id = ${r.depositId}`;
    strictEqual([Number(dep.net), Number(dep.fee)].join("/"), "970/30");
    strictEqual((await statementLines(id, { restaurantId: fx!.restaurantId, status: "matched" }, as(fx!.ownerId))).lines.length, 1);

    // Those days are now settled; the line can't be recorded twice.
    await importStatement(id, { restaurantId: fx!.restaurantId, rows: [{ date: "2026-05-13", amount: 970, description: "MADA SETTLEMENT", reference: "STL-0513" }] }, as(fx!.ownerId));
    const [next] = (await statementLines(id, { restaurantId: fx!.restaurantId }, as(fx!.ownerId))).lines;
    strictEqual((await cardPayoutSuggestion(next.id, fx!.restaurantId, as(fx!.ownerId))).suggestion, null);
    await rejects(recordCardPayout(line.id, { restaurantId: fx!.restaurantId, gross: 1000, periodFrom: "2026-05-10", periodTo: "2026-05-11" }, as(fx!.ownerId)), code("statement_line_taken"));
    await rejects(recordCardPayout(next.id, { restaurantId: fx!.restaurantId, gross: 900, periodFrom: "2026-05-10", periodTo: "2026-05-11" }, as(fx!.ownerId)), code("gross_below_payout"));
  });
});
