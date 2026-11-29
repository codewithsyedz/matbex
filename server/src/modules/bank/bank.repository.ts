/**
 * Data access for bank reconciliation. Modules run as the table owner: every query here is
 * scoped by tenant_id (and by bank account where it applies).
 */
import type postgres from "postgres";
import type { ServiceTx } from "../shared/db.js";

export interface BankAccount {
  id: string;
  tenant_id: string;
  branch_id: string | null;
  account_id: string;
  account_code: string;
  account_name: string;
  name: string;
  bank_name: string | null;
  iban: string | null;
  currency: string;
  opening_balance: number;
  opening_date: string;
  reconciled_through: string | null;
  column_mapping: Record<string, string>;
  is_active: boolean;
}

export interface StatementLine {
  id: string;
  txn_date: string;
  value_date: string | null;
  description: string | null;
  reference: string | null;
  amount: number;
  running_balance: number | null;
  status: "unmatched" | "matched" | "ignored";
  match_id: string | null;
  ignore_reason: string | null;
}

export interface LedgerLine {
  id: string;
  transaction_date: string;
  description: string | null;
  reference_type: string | null;
  batch_reference: string | null;
  debit: number | null;
  credit: number | null;
  amount: number;
  entry_number: number | null;
  match_id: string | null;
}

const ACCOUNT = `ba.id, ba.tenant_id, ba.branch_id, ba.account_id, c.account_code, c.account_name, ba.name, ba.bank_name,
  ba.iban, ba.currency, ba.opening_balance::float8 as opening_balance, ba.opening_date::text as opening_date,
  ba.reconciled_through::text as reconciled_through, ba.column_mapping, ba.is_active`;

export function bankRepository({ tx }: ServiceTx) {
  return {
    async chartAccount(tenantId: string, accountId: string) {
      const [r] = await tx<{ id: string; account_type: string; is_active: boolean; cash_or_bank: boolean }[]>`
        select c.id, c.account_type::text as account_type, coalesce(c.is_active, true) as is_active,
               public.is_cash_or_bank_account(c.id) as cash_or_bank
          from public.chart_of_accounts c where c.id = ${accountId} and c.tenant_id = ${tenantId}`;
      return r ?? null;
    },

    async branchInTenant(tenantId: string, branchId: string) {
      const [r] = await tx<{ ok: boolean }[]>`
        select exists (select 1 from public.branches b join public.restaurants r on r.id = b.restaurant_id
                        where b.id = ${branchId} and r.tenant_id = ${tenantId}) as ok`;
      return r.ok;
    },

    async listAccounts(tenantId: string) {
      return tx.unsafe<(BankAccount & { unmatched_count: number; last_line_date: string | null; ledger_balance: number })[]>(
        `select ${ACCOUNT},
                (select count(*)::int from public.bank_statement_lines l where l.bank_account_id = ba.id and l.status = 'unmatched') as unmatched_count,
                (select max(l.txn_date)::text from public.bank_statement_lines l where l.bank_account_id = ba.id) as last_line_date,
                coalesce((select sum(coalesce(t.debit, 0) - coalesce(t.credit, 0)) from public.account_transactions t
                           where t.account_id = ba.account_id and not coalesce(t.is_voided, false)), 0)::float8 as ledger_balance
           from public.bank_accounts ba join public.chart_of_accounts c on c.id = ba.account_id
          where ba.tenant_id = $1
          order by ba.is_active desc, ba.name`,
        [tenantId],
      );
    },

    async account(tenantId: string, id: string, lock = false) {
      const rows = await tx.unsafe<BankAccount[]>(
        `select ${ACCOUNT} from public.bank_accounts ba join public.chart_of_accounts c on c.id = ba.account_id
          where ba.id = $1 and ba.tenant_id = $2 ${lock ? "for update of ba" : ""}`,
        [id, tenantId],
      );
      return rows[0] ?? null;
    },

    async insertAccount(a: {
      tenantId: string; accountId: string; name: string; bankName: string | null; iban: string | null;
      branchId: string | null; openingBalance: number; openingDate: string; userId: string;
    }) {
      const [r] = await tx<{ id: string }[]>`
        insert into public.bank_accounts (tenant_id, account_id, name, bank_name, iban, branch_id, opening_balance, opening_date, created_by)
        values (${a.tenantId}, ${a.accountId}, ${a.name}, ${a.bankName}, ${a.iban}, ${a.branchId}, ${a.openingBalance}, ${a.openingDate}, ${a.userId})
        on conflict (tenant_id, account_id) do nothing
        returning id`;
      return r?.id ?? null;
    },

    async updateAccount(tenantId: string, id: string, p: {
      name?: string; bankName?: string | null; iban?: string | null; isActive?: boolean; columnMapping?: Record<string, string>;
    }) {
      await tx`
        update public.bank_accounts set
          name = coalesce(${p.name ?? null}::text, name),
          bank_name = case when ${p.bankName !== undefined}::boolean then ${p.bankName ?? null}::text else bank_name end,
          iban = case when ${p.iban !== undefined}::boolean then ${p.iban ?? null}::text else iban end,
          is_active = coalesce(${p.isActive ?? null}::boolean, is_active),
          column_mapping = coalesce(${p.columnMapping ? JSON.stringify(p.columnMapping) : null}::jsonb, column_mapping),
          updated_at = now()
        where id = ${id} and tenant_id = ${tenantId}`;
    },

    async insertImport(i: { tenantId: string; bankAccountId: string; fileName: string | null; userId: string }) {
      const [r] = await tx<{ id: string }[]>`
        insert into public.bank_statement_imports (tenant_id, bank_account_id, file_name, imported_by)
        values (${i.tenantId}, ${i.bankAccountId}, ${i.fileName}, ${i.userId}) returning id`;
      return r.id;
    },

    async finishImport(id: string, c: { periodFrom: string | null; periodTo: string | null; rows: number; added: number; duplicates: number; rejected: number }) {
      await tx`
        update public.bank_statement_imports
           set period_from = ${c.periodFrom}, period_to = ${c.periodTo}, row_count = ${c.rows},
               new_count = ${c.added}, duplicate_count = ${c.duplicates}, rejected_count = ${c.rejected}
         where id = ${id}`;
    },

    /** Inserts rows, skipping fingerprints the account already has. Returns how many were new. */
    async insertLines(tenantId: string, bankAccountId: string, importId: string, rows: {
      date: string; valueDate: string | null; description: string | null; reference: string | null;
      amount: number; balance: number | null; fingerprint: string;
    }[]) {
      if (!rows.length) return 0;
      const values = rows.map((r) => ({
        tenant_id: tenantId, bank_account_id: bankAccountId, import_id: importId, txn_date: r.date, value_date: r.valueDate,
        description: r.description, reference: r.reference, amount: r.amount, running_balance: r.balance, fingerprint: r.fingerprint,
      }));
      let added = 0;
      // postgres.js bulk insert, in chunks to stay well under the parameter limit (10 columns per row).
      for (let i = 0; i < values.length; i += 1000) {
        const sql = tx as unknown as postgres.TransactionSql;
        const inserted = await sql<{ id: string }[]>`
          insert into public.bank_statement_lines ${sql(values.slice(i, i + 1000) as never, "tenant_id", "bank_account_id", "import_id", "txn_date",
            "value_date", "description", "reference", "amount", "running_balance", "fingerprint")}
          on conflict (bank_account_id, fingerprint) do nothing
          returning id`;
        added += inserted.length;
      }
      return added;
    },

    async statementLines(bankAccountId: string, f: { status?: string; from?: string; to?: string; ids?: string[]; lock?: boolean }) {
      const status = f.status && f.status !== "all" ? f.status : null;
      const ids = f.ids ?? null;
      const rows = await tx<StatementLine[]>`
        select id, txn_date::text as txn_date, value_date::text as value_date, description, reference,
               amount::float8 as amount, running_balance::float8 as running_balance, status, match_id, ignore_reason
          from public.bank_statement_lines
         where bank_account_id = ${bankAccountId}
           and (${status}::text is null or status = ${status})
           and (${f.from ?? null}::date is null or txn_date >= ${f.from ?? null}::date)
           and (${f.to ?? null}::date is null or txn_date <= ${f.to ?? null}::date)
           and (${ids}::uuid[] is null or id = any(${ids}::uuid[]))
         order by txn_date, created_at, id
         ${f.lock ? tx`for update` : tx``}`;
      return rows;
    },

    /** Live ledger lines on the bank's chart account, from the opening date on. */
    async ledgerLines(tenantId: string, accountId: string, openingDate: string, f: { status?: string; from?: string; to?: string; ids?: string[] }) {
      const ids = f.ids ?? null;
      const status = f.status && f.status !== "all" ? f.status : null;
      return tx<LedgerLine[]>`
        select t.id, t.transaction_date::text as transaction_date, t.description, t.reference_type,
               t.debit::float8 as debit, t.credit::float8 as credit,
               (coalesce(t.debit, 0) - coalesce(t.credit, 0))::float8 as amount,
               e.entry_number::int as entry_number, m.match_id, b.reference_number as batch_reference
          from public.account_transactions t
          left join public.journal_entries e on e.id = t.entry_id
          left join public.journal_entry_batches b on b.id = t.batch_id
          left join public.bank_match_ledger_lines m on m.ledger_line_id = t.id
         where t.tenant_id = ${tenantId} and t.account_id = ${accountId}
           and not coalesce(t.is_voided, false)
           and t.transaction_date >= ${openingDate}::date
           and (${f.from ?? null}::date is null or t.transaction_date >= ${f.from ?? null}::date)
           and (${f.to ?? null}::date is null or t.transaction_date <= ${f.to ?? null}::date)
           and (${ids}::uuid[] is null or t.id = any(${ids}::uuid[]))
           and (${status}::text is null or (${status}::text = 'matched') = (m.match_id is not null))
         order by t.transaction_date, t.created_at, t.id`;
    },

    async insertMatch(m: {
      tenantId: string; bankAccountId: string; statementTotal: number; ledgerTotal: number; note: string | null;
      snapshot: unknown; userId: string; rule?: string;
    }) {
      const [r] = await tx<{ id: string }[]>`
        insert into public.bank_matches (tenant_id, bank_account_id, statement_total, ledger_total, note, snapshot, created_by, rule)
        values (${m.tenantId}, ${m.bankAccountId}, ${m.statementTotal}, ${m.ledgerTotal}, ${m.note}, ${JSON.stringify(m.snapshot)}::jsonb, ${m.userId}, ${m.rule ?? "manual"})
        returning id`;
      return r.id;
    },

    async attachLedgerLines(tenantId: string, matchId: string, ledgerLineIds: string[]) {
      if (!ledgerLineIds.length) return;
      await tx`
        insert into public.bank_match_ledger_lines (match_id, ledger_line_id, tenant_id)
        select ${matchId}, l, ${tenantId} from unnest(${ledgerLineIds}::uuid[]) as l`;
    },

    async setStatementStatus(ids: string[], status: "unmatched" | "matched" | "ignored", p: { matchId?: string | null; reason?: string | null; userId: string }) {
      await tx`
        update public.bank_statement_lines
           set status = ${status}, match_id = ${p.matchId ?? null}::uuid, ignore_reason = ${p.reason ?? null}::text,
               status_by = ${p.userId}, status_at = now()
         where id = any(${ids}::uuid[])`;
    },

    async match(tenantId: string, id: string) {
      const [r] = await tx<{ id: string; bank_account_id: string; undone_at: string | null }[]>`
        select id, bank_account_id, undone_at::text as undone_at from public.bank_matches
         where id = ${id} and tenant_id = ${tenantId} for update`;
      return r ?? null;
    },

    async matchMembers(matchId: string) {
      const statement = await tx<{ id: string; txn_date: string }[]>`
        select id, txn_date::text as txn_date from public.bank_statement_lines where match_id = ${matchId} for update`;
      const ledger = await tx<{ id: string; transaction_date: string }[]>`
        select t.id, t.transaction_date::text as transaction_date
          from public.bank_match_ledger_lines m join public.account_transactions t on t.id = m.ledger_line_id
         where m.match_id = ${matchId}`;
      return { statement, ledger };
    },

    async undoMatch(matchId: string, userId: string) {
      await tx`delete from public.bank_match_ledger_lines where match_id = ${matchId}`;
      await tx`
        update public.bank_statement_lines
           set status = 'unmatched', match_id = null, status_by = ${userId}, status_at = now()
         where match_id = ${matchId}`;
      await tx`update public.bank_matches set undone_at = now(), undone_by = ${userId} where id = ${matchId}`;
    },

    /**
     * Card takings still in Card Settlements Receivable (1015), per day and branch, from `from` to
     * `to`: card sale lines less days already covered by a recorded card settlement deposit.
     */
    async unclearedCardDays(tenantId: string, from: string, to: string) {
      return tx<{ date: string; branch_id: string | null; gross: number }[]>`
        select t.transaction_date::text as date, t.branch_id, round(sum(coalesce(t.debit, 0) - coalesce(t.credit, 0)), 2)::float8 as gross
          from public.account_transactions t join public.chart_of_accounts c on c.id = t.account_id
         where t.tenant_id = ${tenantId} and c.account_code = '1015' and not coalesce(t.is_voided, false)
           and t.reference_type in ('sale', 'sale_reversal')
           and t.transaction_date between ${from}::date and ${to}::date
           and not exists (
             select 1 from public.card_settlement_deposits d
              where d.tenant_id = ${tenantId} and d.period_from is not null
                and t.transaction_date between d.period_from and coalesce(d.period_to, d.period_from)
                and (d.branch_id is null or d.branch_id is not distinct from t.branch_id))
         group by 1, 2
         having sum(coalesce(t.debit, 0) - coalesce(t.credit, 0)) > 0
         order by 1`;
    },

    async profileTenant(userId: string) {
      const [r] = await tx<{ tenant_id: string | null }[]>`select tenant_id from public.profiles where id = ${userId}`;
      return r?.tenant_id ?? null;
    },

    /** Records the deposit with the existing card settlement flow; returns its bank (net) line. */
    async postCardSettlement(p: {
      date: string; gross: number; fee: number; branchId: string | null; bankAccountId: string; reference: string | null;
      notes: string; periodFrom: string; periodTo: string;
    }) {
      const [{ id }] = await tx<{ id: string }[]>`
        select public.post_card_settlement_deposit(${p.date}::date, ${p.gross}, ${p.fee}, ${p.branchId}::uuid, ${p.bankAccountId}::uuid,
                                                  ${p.reference}, ${p.notes}, ${p.periodFrom}::date, ${p.periodTo}::date) as id`;
      const [line] = await tx<{ id: string }[]>`
        select t.id from public.card_settlement_deposits d join public.account_transactions t on t.batch_id = d.journal_batch_id
         where d.id = ${id} and t.account_id = ${p.bankAccountId} and t.debit > 0`;
      return { depositId: id, bankLineId: line?.id ?? null };
    },

    async inputVatAccount(tenantId: string) {
      const [r] = await tx<{ id: string | null }[]>`select public.resolve_vat_account(${tenantId}::uuid, 'input') as id`;
      return r.id;
    },

    async statementLine(tenantId: string, id: string) {
      const [r] = await tx<{ id: string; bank_account_id: string; txn_date: string; status: string }[]>`
        select id, bank_account_id, txn_date::text as txn_date, status from public.bank_statement_lines
         where id = ${id} and tenant_id = ${tenantId} for update`;
      return r ?? null;
    },

    /** Figures for a reconciliation of `account` through `asOf`. */
    async reconciliationFigures(account: BankAccount, asOf: string) {
      const [r] = await tx<{
        statement_sum: number; unmatched_count: number; unmatched_total: number; ignored_count: number; ignored_total: number;
        last_balance: number | null; last_balance_date: string | null; ledger_balance: number;
        outstanding_count: number; outstanding_total: number;
      }[]>`
        with s as (
          select * from public.bank_statement_lines
           where bank_account_id = ${account.id} and txn_date >= ${account.opening_date}::date and txn_date <= ${asOf}::date
        ), last_bal as (
          select running_balance, txn_date from s where running_balance is not null
           order by txn_date desc, created_at desc, id desc limit 1
        ), o as (
          select coalesce(t.debit, 0) - coalesce(t.credit, 0) as amount
            from public.account_transactions t
            left join public.bank_match_ledger_lines m on m.ledger_line_id = t.id
           where t.tenant_id = ${account.tenant_id} and t.account_id = ${account.account_id}
             and not coalesce(t.is_voided, false) and m.match_id is null
             and t.transaction_date >= ${account.opening_date}::date and t.transaction_date <= ${asOf}::date
        )
        select coalesce((select sum(amount) from s), 0)::float8 as statement_sum,
               (select count(*) from s where status = 'unmatched')::int as unmatched_count,
               coalesce((select sum(amount) from s where status = 'unmatched'), 0)::float8 as unmatched_total,
               (select count(*) from s where status = 'ignored')::int as ignored_count,
               coalesce((select sum(amount) from s where status = 'ignored'), 0)::float8 as ignored_total,
               (select running_balance::float8 from last_bal) as last_balance,
               (select txn_date::text from last_bal) as last_balance_date,
               coalesce((select sum(coalesce(t.debit, 0) - coalesce(t.credit, 0)) from public.account_transactions t
                          where t.tenant_id = ${account.tenant_id} and t.account_id = ${account.account_id}
                            and not coalesce(t.is_voided, false) and t.transaction_date <= ${asOf}::date), 0)::float8 as ledger_balance,
               (select count(*) from o)::int as outstanding_count,
               coalesce((select sum(amount) from o), 0)::float8 as outstanding_total`;
      return r;
    },

    async insertReconciliation(r: {
      tenantId: string; bankAccountId: string; throughDate: string; statementBalance: number; ledgerBalance: number;
      outstandingTotal: number; outstandingCount: number; ignoredTotal: number; userId: string;
    }) {
      const [row] = await tx<{ id: string }[]>`
        insert into public.bank_reconciliations
          (tenant_id, bank_account_id, through_date, statement_balance, ledger_balance, outstanding_ledger_total,
           outstanding_ledger_count, ignored_statement_total, signed_off_by)
        values (${r.tenantId}, ${r.bankAccountId}, ${r.throughDate}, ${r.statementBalance}, ${r.ledgerBalance},
                ${r.outstandingTotal}, ${r.outstandingCount}, ${r.ignoredTotal}, ${r.userId})
        returning id`;
      await tx`update public.bank_accounts set reconciled_through = ${r.throughDate}, updated_at = now() where id = ${r.bankAccountId}`;
      return row.id;
    },

    async lastReconciliation(bankAccountId: string) {
      const [r] = await tx<{ id: string; through_date: string; statement_balance: number; signed_off_at: string; signed_off_by: string | null }[]>`
        select id, through_date::text as through_date, statement_balance::float8 as statement_balance,
               signed_off_at::text as signed_off_at, signed_off_by
          from public.bank_reconciliations where bank_account_id = ${bankAccountId}
         order by through_date desc, signed_off_at desc limit 1`;
      return r ?? null;
    },
  };
}
