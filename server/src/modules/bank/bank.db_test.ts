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
import {
  createAccount, createMatch, importStatement, ledgerLines, reconcile, reconciliation, setIgnored, statementLines, undoMatch,
} from "./bank.service.js";

type Fixture = { restaurantId: string; tenantId: string; ownerId: string; bank: string; other: string; nonBank: string | null };
let fx: Fixture | null = null;
const as = (sub: string) => ({ sub, role: "authenticated" as const });
const code = (c: string) => (e: unknown) => e instanceof HttpError && e.code === c;
const OPEN = "2026-01-01";

before(async () => {
  const [row] = await moduleSql<{ restaurant_id: string; tenant_id: string; user_id: string; bank: string | null; other: string | null; non_bank: string | null }[]>`
    select r.id as restaurant_id, r.tenant_id, utr.user_id,
           (select c.id from public.chart_of_accounts c where c.tenant_id = r.tenant_id and c.account_type = 'asset'
              and coalesce(c.is_active, true) and public.is_cash_or_bank_account(c.id)
              and not exists (select 1 from public.bank_accounts b where b.account_id = c.id)
            order by c.account_code desc limit 1) as bank,
           (select c.id from public.chart_of_accounts c where c.tenant_id = r.tenant_id and c.account_type = 'expense'
              and coalesce(c.is_active, true) order by c.account_code limit 1) as other,
           (select c.id from public.chart_of_accounts c where c.tenant_id = r.tenant_id and c.account_type = 'expense'
              and coalesce(c.is_active, true) order by c.account_code limit 1) as non_bank
      from public.user_tenant_roles utr join public.restaurants r on r.tenant_id = utr.tenant_id
     where utr.role = 'owner' limit 1`;
  if (row?.bank && row.other) {
    fx = { restaurantId: row.restaurant_id, tenantId: row.tenant_id, ownerId: row.user_id, bank: row.bank, other: row.other, nonBank: row.non_bank };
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
async function bookEntry(tx: postgres.TransactionSql, day: string, amount: number) {
  const ref = randomUUID();
  const [bankLine] = await tx<{ id: string }[]>`
    insert into public.account_transactions (tenant_id, account_id, transaction_date, debit, credit, description, reference_type, reference_id, created_by)
    values (${fx!.tenantId}, ${fx!.bank}, ${day}, ${amount > 0 ? amount : null}, ${amount < 0 ? -amount : null}, 'bank test', 'adjustment', ${ref}, ${fx!.ownerId})
    returning id`;
  await tx`
    insert into public.account_transactions (tenant_id, account_id, transaction_date, debit, credit, description, reference_type, reference_id, created_by)
    values (${fx!.tenantId}, ${fx!.other}, ${day}, ${amount < 0 ? -amount : null}, ${amount > 0 ? amount : null}, 'bank test', 'adjustment', ${ref}, ${fx!.ownerId})`;
  return bankLine.id;
}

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
