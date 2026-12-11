/**
 * Manual journal entries against a real database (npm run test:db). Each test runs the service
 * inside one transaction that is rolled back (withTestTransaction turns the service's
 * transactions into savepoints). Skips without a restaurant whose tenant has an owner and two
 * active asset accounts.
 */
import { after, before, test } from "node:test";
import { ok, rejects, strictEqual } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { HttpError } from "../../lib/errors.js";
import { closeModuleDb, moduleSql, withTestTransaction } from "../shared/db.js";
import { createJournalEntry, reverseJournalEntry, voidJournalEntry } from "./ledger.service.js";

type Fixture = { restaurantId: string; tenantId: string; ownerId: string; a: string; b: string };
let fx: Fixture | null = null;
const as = (sub: string) => ({ sub, role: "authenticated" as const });
const code = (c: string) => (e: unknown) => e instanceof HttpError && e.code === c;

before(async () => {
  const [row] = await moduleSql<{ restaurant_id: string; tenant_id: string; user_id: string; accounts: string[] }[]>`
    select r.id as restaurant_id, r.tenant_id, utr.user_id,
           (select array_agg(c.id order by c.account_code)
              from (select id, account_code from public.chart_of_accounts c
                     where c.tenant_id = r.tenant_id and coalesce(c.is_active, true) and c.account_type = 'asset'
                     order by c.account_code limit 2) c) as accounts
      from public.user_tenant_roles utr
      join public.restaurants r on r.tenant_id = utr.tenant_id
     where utr.role = 'owner'
     limit 1`;
  if (row?.accounts?.length === 2) {
    fx = { restaurantId: row.restaurant_id, tenantId: row.tenant_id, ownerId: row.user_id, a: row.accounts[0], b: row.accounts[1] };
  }
});
after(() => closeModuleDb());

const ROLLBACK = new Error("rollback");
async function rolledBack(fn: (tx: postgres.TransactionSql) => Promise<void>) {
  await moduleSql
    .begin((tx) => withTestTransaction(tx, async () => { await fn(tx); throw ROLLBACK; }))
    .catch((e) => { if (e !== ROLLBACK) throw e; });
}

const balance = async (tx: postgres.TransactionSql, id: string) =>
  Number((await tx<{ balance: string }[]>`select balance from public.chart_of_accounts where id = ${id}`)[0].balance);
const today = async (tx: postgres.TransactionSql) =>
  (await tx<{ d: string }[]>`select ((now() at time zone 'Asia/Riyadh')::date)::text as d`)[0].d;

/** A throwaway user in this business with one role (rolled back with the test). */
async function userWithRole(tx: postgres.TransactionSql, role: "accountant" | "cashier") {
  await tx`select set_config('request.jwt.claims', '{}', true)`;
  const [u] = await tx<{ id: string }[]>`insert into auth.users (email) values (${`ledger-test-${randomUUID()}@matbex.test`}) returning id`;
  await tx`insert into public.profiles (id, tenant_id) values (${u.id}, ${fx!.tenantId})
           on conflict (id) do update set tenant_id = excluded.tenant_id`;
  // Accountants hold the role on the restaurant and on the tenant (as on staging); cashiers on the restaurant only.
  await tx`insert into public.user_roles (user_id, restaurant_id, role) values (${u.id}, ${fx!.restaurantId}, ${role})`;
  if (role === "accountant") {
    await tx`insert into public.user_tenant_roles (user_id, tenant_id, role) values (${u.id}, ${fx!.tenantId}, 'accountant')`;
  }
  return u.id;
}

const entry = (date: string, amount = 120) => ({
  restaurantId: fx!.restaurantId,
  date,
  description: "Ledger test: move cash",
  lines: [{ accountId: fx!.a, debit: amount }, { accountId: fx!.b, credit: amount }],
});

test("owner posts a balanced entry; balances move", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const [a0, b0] = [await balance(tx, fx!.a), await balance(tx, fx!.b)];
    const r = await createJournalEntry(entry(await today(tx)), as(fx!.ownerId));
    strictEqual(r.status, "posted");
    strictEqual(r.lineCount, 2);
    strictEqual(await balance(tx, fx!.a), a0 + 120);
    strictEqual(await balance(tx, fx!.b), b0 - 120);
    const [batch] = await tx<{ approval_status: string; is_posted: boolean }[]>`
      select approval_status, is_posted from public.journal_entry_batches where id = ${r.id}`;
    strictEqual(batch.approval_status, "approved");
    ok(batch.is_posted);
  });
});

test("invalid entries are refused before anything is written", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const d = await today(tx);
    await rejects(createJournalEntry({ ...entry(d), lines: [{ accountId: fx!.a, debit: 100 }, { accountId: fx!.b, credit: 99.99 }] }, as(fx!.ownerId)), code("unbalanced"));
    await rejects(createJournalEntry({ ...entry(d), lines: [{ accountId: fx!.a, debit: 5, credit: 5 }, { accountId: fx!.b, credit: 0 }] }, as(fx!.ownerId)), code("line_both_sides"));
    await rejects(createJournalEntry({ ...entry(d), lines: [{ accountId: fx!.a, debit: 5 }, { accountId: randomUUID(), credit: 5 }] }, as(fx!.ownerId)), code("account_invalid"));
  });
});

test("void flags every line; a second void or a reverse is refused", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const a0 = await balance(tx, fx!.a);
    const r = await createJournalEntry(entry(await today(tx)), as(fx!.ownerId));
    const v = await voidJournalEntry(r.id, { restaurantId: fx!.restaurantId, reason: "entered twice" }, as(fx!.ownerId));
    strictEqual(v.status, "voided");
    strictEqual(await balance(tx, fx!.a), a0);
    const lines = await tx<{ is_voided: boolean; void_reason: string }[]>`
      select is_voided, void_reason from public.account_transactions where batch_id = ${r.id}`;
    strictEqual(lines.length, 2);
    ok(lines.every((l) => l.is_voided && l.void_reason === "entered twice"));
    await rejects(voidJournalEntry(r.id, { restaurantId: fx!.restaurantId, reason: "again" }, as(fx!.ownerId)), code("already_voided"));
    await rejects(reverseJournalEntry(r.id, { restaurantId: fx!.restaurantId, reason: "again" }, as(fx!.ownerId)), code("already_voided"));
  });
});

test("reverse posts a linked mirror entry; it cannot be reversed or voided twice", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const [a0, b0] = [await balance(tx, fx!.a), await balance(tx, fx!.b)];
    const r = await createJournalEntry(entry(await today(tx)), as(fx!.ownerId));
    const rev = await reverseJournalEntry(r.id, { restaurantId: fx!.restaurantId, reason: "wrong account" }, as(fx!.ownerId));
    strictEqual(rev.reversalOf, r.id);
    strictEqual(await balance(tx, fx!.a), a0);
    strictEqual(await balance(tx, fx!.b), b0);
    const rows = await tx<{ reference_type: string; reference_id: string; original_transaction_id: string | null }[]>`
      select reference_type, reference_id, original_transaction_id from public.account_transactions where batch_id = ${rev.id}`;
    strictEqual(rows.length, 2);
    ok(rows.every((l) => l.reference_type === "journal_entry_reversal" && l.reference_id === r.id && l.original_transaction_id));
    await rejects(reverseJournalEntry(r.id, { restaurantId: fx!.restaurantId, reason: "again" }, as(fx!.ownerId)), code("already_reversed"));
    await rejects(voidJournalEntry(r.id, { restaurantId: fx!.restaurantId, reason: "again" }, as(fx!.ownerId)), code("already_reversed"));
  });
});

test("locked period: no posting or void there, but a reversal in an open period works", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const r = await createJournalEntry(entry("2020-01-15"), as(fx!.ownerId));
    await tx`insert into public.fiscal_period_locks (tenant_id, restaurant_id, period_start, period_end, locked_by, is_locked)
             values (${fx!.tenantId}, ${fx!.restaurantId}, '2020-01-01', '2020-01-31', ${fx!.ownerId}, true)`;
    await rejects(createJournalEntry(entry("2020-01-20"), as(fx!.ownerId)), code("period_locked"));
    await rejects(voidJournalEntry(r.id, { restaurantId: fx!.restaurantId, reason: "too late" }, as(fx!.ownerId)), code("period_locked"));
    await rejects(reverseJournalEntry(r.id, { restaurantId: fx!.restaurantId, reason: "wrong month", date: "2020-01-25" }, as(fx!.ownerId)), code("period_locked"));
    const rev = await reverseJournalEntry(r.id, { restaurantId: fx!.restaurantId, reason: "fix in current month" }, as(fx!.ownerId));
    strictEqual(rev.date, await today(tx));
  });
});

test("roles: a cashier cannot post; an accountant can't void; an accountant's entry waits for approval when allowed", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const d = await today(tx);
    const cashier = await userWithRole(tx, "cashier");
    await rejects(createJournalEntry(entry(d), as(cashier)), code("role_forbidden"));

    const accountant = await userWithRole(tx, "accountant");
    // Off by default for the business: the database refuses the submission.
    await rejects(createJournalEntry(entry(d), as(accountant)), code("role_forbidden"));

    await tx`update public.tenants set accountant_can_post_journals = true where id = ${fx!.tenantId}`;
    const a0 = await balance(tx, fx!.a);
    const pending = await createJournalEntry(entry(d), as(accountant));
    strictEqual(pending.status, "pending");
    strictEqual(await balance(tx, fx!.a), a0);

    const posted = await createJournalEntry(entry(d), as(fx!.ownerId));
    await rejects(voidJournalEntry(posted.id, { restaurantId: fx!.restaurantId, reason: "not mine" }, as(accountant)), code("role_forbidden"));
  });
});

/** An entry whose lines are written directly, the way the posting functions do it. */
async function directEntry(tx: postgres.TransactionSql, sub: string, pendingLines: boolean) {
  await tx`select set_config('request.jwt.claims', ${JSON.stringify(as(sub))}, true)`;
  const day = await today(tx);
  const [b] = await tx<{ id: string; approval_status: string; is_posted: boolean; approved_by: string | null }[]>`
    insert into public.journal_entry_batches (tenant_id, batch_date, description, entry_type, created_by, is_posted, posted_at, posted_by,
                                              approval_status, approved_by, approved_at, pending_lines)
    values (${fx!.tenantId}, ${day}, 'direct entry test', 'adjustment', ${sub}, true, now(), ${sub}, 'approved', ${sub}, now(),
            case when ${pendingLines}::boolean then '[]'::jsonb end)
    returning id, approval_status, is_posted, approved_by`;
  return b;
}
async function addLines(tx: postgres.TransactionSql, batchId: string) {
  const day = await today(tx);
  for (const [account, debit, credit] of [[fx!.a, 50, null], [fx!.b, null, 50]] as const) {
    await tx`insert into public.account_transactions (tenant_id, account_id, transaction_date, debit, credit, description, reference_type, reference_id, batch_id, created_by)
             values (${fx!.tenantId}, ${account}, ${day}, ${debit}, ${credit}, 'direct entry test', 'correction', ${batchId}, ${batchId}, ${fx!.ownerId})`;
  }
}
const notified = async (tx: postgres.TransactionSql, id: string) =>
  (await tx<{ n: number }[]>`select count(*)::int as n from public.in_app_notifications where entity_id = ${id} and action_type = 'journal_entry_pending'`)[0].n;
const statusOf = async (tx: postgres.TransactionSql, id: string) =>
  (await tx<{ approval_status: string; is_posted: boolean }[]>`select approval_status, is_posted from public.journal_entry_batches where id = ${id}`)[0];

test("an entry whose lines are written directly is not pending; one with waiting lines is", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    for (const role of ["accountant", "cashier"] as const) {
      const sub = await userWithRole(tx, role);
      const direct = await directEntry(tx, sub, false);
      ok(direct.approval_status === "approved" && direct.is_posted && direct.approved_by === null);
      strictEqual(await notified(tx, direct.id), 0);
      // Claiming to be approved does not help an entry whose lines are waiting.
      const waiting = await directEntry(tx, sub, true);
      ok(waiting.approval_status === "pending" && !waiting.is_posted && waiting.approved_by === null);
      ok((await notified(tx, waiting.id)) >= 1);
    }
    strictEqual((await directEntry(tx, fx!.ownerId, false)).approved_by, fx!.ownerId);
  });
});

test("an old pending entry already in the ledger can be acknowledged, not rejected or approved", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const entryAsBefore = async (live: boolean) => {
      const b = await directEntry(tx, fx!.ownerId, false);
      await tx`update public.journal_entry_batches set approval_status = 'pending', is_posted = false, approved_by = null where id = ${b.id}`;
      if (live) await addLines(tx, b.id);
      return b.id;
    };
    const call = (q: (sp: postgres.TransactionSql) => Promise<unknown>) => tx.savepoint(async (sp) => {
      await sp`select set_config('request.jwt.claims', ${JSON.stringify(as(fx!.ownerId))}, true)`;
      await q(sp as unknown as postgres.TransactionSql);
    });
    const id = await entryAsBefore(true);
    await rejects(call((sp) => sp`select public.reject_journal_entry(${id}::uuid, 'not ours')`), /already in the ledger/);
    await rejects(call((sp) => sp`select public.approve_journal_entry(${id}::uuid)`), /no lines to post/);
    strictEqual((await statusOf(tx, id)).approval_status, "pending");
    const cashier = await userWithRole(tx, "cashier");
    await rejects(tx.savepoint(async (sp) => {
      await sp`select set_config('request.jwt.claims', ${JSON.stringify(as(cashier))}, true)`;
      await sp`select public.acknowledge_posted_journal_entry(${id}::uuid)`;
    }), /Only owners or managers/);
    await call((sp) => sp`select public.acknowledge_posted_journal_entry(${id}::uuid)`);
    const after = await statusOf(tx, id);
    ok(after.approval_status === "approved" && after.is_posted);
    const [audit] = await tx<{ n: number }[]>`select count(*)::int as n from public.audit_logs where entity_id::text = ${id} and action = 'JOURNAL_ENTRY_ACKNOWLEDGED'`;
    strictEqual(audit.n, 1);
    // A supplier payment entry (EXPPAY-…, protected against other changes) can be acknowledged too.
    const pay = await entryAsBefore(true);
    await tx`select set_config('app.settlement_maintenance', 'on', true)`;
    await tx`update public.journal_entry_batches set reference_number = 'EXPPAY-TEST' where id = ${pay}`;
    await tx`select set_config('app.settlement_maintenance', '', true)`;
    await rejects(tx.savepoint((sp) => sp`update public.journal_entry_batches set description = 'x' where id = ${pay}`), /immutable/);
    await call((sp) => sp`select public.acknowledge_posted_journal_entry(${pay}::uuid)`);
    strictEqual((await statusOf(tx, pay)).approval_status, "approved");
    await rejects(tx.savepoint((sp) => sp`update public.journal_entry_batches set description = 'x' where id = ${pay}`), /immutable/);
    // Nothing in the ledger: rejecting is right, acknowledging is not.
    const empty = await entryAsBefore(false);
    await rejects(call((sp) => sp`select public.acknowledge_posted_journal_entry(${empty}::uuid)`), /Nothing to acknowledge/);
    await call((sp) => sp`select public.reject_journal_entry(${empty}::uuid, 'empty')`);
    strictEqual((await statusOf(tx, empty)).approval_status, "rejected");
  });
});

// COD-40: a void or reverse reason of only spaces is refused (the schema's minLength counts spaces).
test("void and reverse refuse a reason that is only spaces", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    const r = await createJournalEntry(entry(await today(tx)), as(fx!.ownerId));
    const refused = (e: unknown) => e instanceof HttpError && e.status === 400 && e.code === "reason_required";
    await rejects(voidJournalEntry(r.id, { restaurantId: fx!.restaurantId, reason: "   " }, as(fx!.ownerId)), refused);
    await rejects(reverseJournalEntry(r.id, { restaurantId: fx!.restaurantId, reason: " \t  " }, as(fx!.ownerId)), refused);
    await rejects(voidJournalEntry(r.id, { restaurantId: fx!.restaurantId, reason: "  a " }, as(fx!.ownerId)), refused);
    // Nothing was voided or reversed: a real reason still works.
    strictEqual((await voidJournalEntry(r.id, { restaurantId: fx!.restaurantId, reason: "  entered twice " }, as(fx!.ownerId))).status, "voided");
  });
});

// COD-40: browsers cannot void a single ledger line (that would leave the other side live).
test("browsers cannot run void_transaction; the service role can", async (t) => {
  if (!fx) return t.skip("no local fixture");
  const [p] = await moduleSql<{ authenticated: boolean; anon: boolean; service: boolean }[]>`
    select has_function_privilege('authenticated', 'public.void_transaction(uuid, text)', 'execute') as authenticated,
           has_function_privilege('anon', 'public.void_transaction(uuid, text)', 'execute') as anon,
           has_function_privilege('service_role', 'public.void_transaction(uuid, text)', 'execute') as service`;
  strictEqual(p.authenticated, false);
  strictEqual(p.anon, false);
  strictEqual(p.service, true);
  await rolledBack(async (tx) => {
    const r = await createJournalEntry(entry(await today(tx)), as(fx!.ownerId));
    const [l] = await tx<{ id: string }[]>`select id from public.account_transactions where batch_id = ${r.id} limit 1`;
    await rejects(
      tx.savepoint(async (sp) => {
        await sp`select set_config('request.jwt.claims', ${JSON.stringify(as(fx!.ownerId))}, true)`;
        await sp`set local role authenticated`;
        await sp`select public.void_transaction(${l.id}, 'one side only')`;
      }),
      /permission denied/,
    );
  });
});

// COD-40: delete_staff_advance_repayment runs as the function owner, so it still voids both legs.
test("deleting a staff advance repayment still voids both legs", async (t) => {
  if (!fx) return t.skip("no local fixture");
  await rolledBack(async (tx) => {
    await tx`select set_config('request.jwt.claims', '{}', true)`;
    const [s] = await tx<{ id: string }[]>`
      insert into public.staff (restaurant_id, name, role) values (${fx!.restaurantId}, 'Ledger test staff', 'cashier') returning id`;
    const [adv] = await tx<{ id: string }[]>`
      insert into public.staff_advances (tenant_id, restaurant_id, staff_id, amount, created_by, repaid_amount)
      values (${fx!.tenantId}, ${fx!.restaurantId}, ${s.id}, 200, ${fx!.ownerId}, 80) returning id`;
    const day = await today(tx);
    const [debit] = await tx<{ id: string }[]>`
      insert into public.account_transactions (tenant_id, account_id, transaction_date, debit, credit, description, reference_type, reference_id, created_by)
      values (${fx!.tenantId}, ${fx!.a}, ${day}, 80, null, 'Advance repayment', 'staff_advance_repayment', ${adv.id}, ${fx!.ownerId}) returning id`;
    const [credit] = await tx<{ id: string }[]>`
      insert into public.account_transactions (tenant_id, account_id, transaction_date, debit, credit, description, reference_type, reference_id, created_by)
      values (${fx!.tenantId}, ${fx!.b}, ${day}, null, 80, 'Advance repayment', 'staff_advance_repayment', ${adv.id}, ${fx!.ownerId}) returning id`;
    const [rep] = await tx<{ id: string }[]>`
      insert into public.staff_advance_repayments (tenant_id, restaurant_id, advance_id, amount, repayment_date, ledger_transaction_id)
      values (${fx!.tenantId}, ${fx!.restaurantId}, ${adv.id}, 80, ${day}, ${debit.id}) returning id`;

    // As the owner in a browser session (authenticated role), the way the staff screen calls it.
    await tx.savepoint(async (sp) => {
      await sp`select set_config('request.jwt.claims', ${JSON.stringify(as(fx!.ownerId))}, true)`;
      await sp`set local role authenticated`;
      await sp`select public.delete_staff_advance_repayment(${rep.id})`;
      await sp`reset role`;
    });
    const legs = await tx<{ id: string; is_voided: boolean }[]>`
      select id, coalesce(is_voided, false) as is_voided from public.account_transactions where id in (${debit.id}, ${credit.id})`;
    strictEqual(legs.length, 2);
    ok(legs.every((l) => l.is_voided), JSON.stringify(legs));
    const [left] = await tx<{ n: number }[]>`select count(*)::int as n from public.staff_advance_repayments where id = ${rep.id}`;
    strictEqual(left.n, 0);
  });
});
