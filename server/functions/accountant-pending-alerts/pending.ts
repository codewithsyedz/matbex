export type PendingRecord = Record<string, unknown>;
export function pendingExpenseReasons(row: PendingRecord): string[] {
  if (row.deleted_at || row.approval_status === 'rejected') return [];
  const reasons: string[] = [];
  if (!row.account_id) reasons.push('Account missing');
  if (row.approval_status === 'pending') reasons.push('Awaiting approval');
  if (!row.ledger_posted) reasons.push('Awaiting posting / correction');
  if (row.vat_split_status === 'pending') reasons.push('VAT review / reversal check');
  return reasons;
}
export function inventoryNeedsAttention(row: PendingRecord): boolean {
  return row.is_active === true && row.reorder_level != null && Number(row.current_stock) <= Number(row.reorder_level);
}
export function pendingSignature(expenses: PendingRecord[], inventory: PendingRecord[]): string {
  return JSON.stringify({
    expenses: expenses.filter(r => pendingExpenseReasons(r).length).map(r => [r.id, pendingExpenseReasons(r), r.amount, r.vat_amount]).sort((a,b) => String(a[0]).localeCompare(String(b[0]))),
    inventory: inventory.filter(inventoryNeedsAttention).map(r => [r.id, r.current_stock, r.reorder_level]).sort((a,b) => String(a[0]).localeCompare(String(b[0]))),
  });
}
/** The close checklist rows the email lists, as server/src/modules/close/close.schema.ts returns them. */
export interface MonthEndRow { key: string; status: 'ok' | 'todo' | 'blocked'; count: number; amount: number | null; detail?: string }
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
// Where each item is fixed, and its line (English, like the email). Sales days are left out: the
// email's "Sales missing from the ledger" section already lists them for all dates.
const MONTH_END: Record<string, { where: string; line: (r: MonthEndRow) => string }> = {
  days_end_of_day_open: { where: 'Sales → Day-End', line: r => `${plural(r.count, 'End of Day', 'End of Days')} started but not closed` },
  journals_pending_approval: { where: 'Approvals', line: r => `${plural(r.count, 'journal entry', 'journal entries')} waiting for approval` },
  expenses_pending: { where: 'Expenses', line: r => `${plural(r.count, 'expense', 'expenses')} not approved or not posted` },
  vat_splits_pending: { where: 'Expenses → Pending VAT splits', line: r => `${plural(r.count, 'expense', 'expenses')} waiting for a VAT split` },
  card_clearing_outstanding: { where: 'Accounting → Card Settlement Clearing', line: () => 'Card sales waiting for the payout to be recorded' },
  stock_count_posted: { where: 'COGS True-up → Month-end stock count', line: () => 'No stock count posted: food cost not booked' },
  overhead_accrual_posted: { where: 'Accounting → Daily Overhead', line: () => 'Rent and overheads not accrued' },
  payroll_not_posted: { where: 'Staff → Payroll Journal', line: r => `${plural(r.count, 'salary record', 'salary records')} not in the ledger` },
  vat_return: { where: 'Reports → VAT Return', line: r => `VAT return not filed${r.detail && r.detail !== 'missing' ? ` (${r.detail.replace(/_/g, ' ')})` : ''}` },
  trial_balance: { where: 'Reports → Trial Balance', line: () => 'Trial balance does not balance' },
  period_locked: { where: 'Accounting → Period Close', line: () => 'Month not locked' },
};

/** One line per open checklist row, in checklist order with the lock last; amounts via `money`. */
export function monthEndLines(rows: MonthEndRow[], money: (n: number) => string): string[] {
  const open = rows.filter(r => r.status !== 'ok' && MONTH_END[r.key]);
  open.sort((a, b) => Number(a.key === 'period_locked') - Number(b.key === 'period_locked'));
  return open.map(r => {
    const m = MONTH_END[r.key];
    const amount = r.amount != null && Math.abs(r.amount) > 0.005 ? ` · ${money(r.amount)}` : '';
    return `${m.line(r)}${amount} (${m.where})`;
  });
}
