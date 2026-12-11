import { describe, it, expect } from 'vitest';
import { inventoryNeedsAttention, monthEndLines, pendingExpenseReasons, pendingSignature, type MonthEndRow } from '../../server/functions/accountant-pending-alerts/pending';
describe('accountant pending email rules', () => {
  it('includes pending VAT even when another correction is pending', () => {
    expect(pendingExpenseReasons({account_id: null, ledger_posted: false, vat_split_status: 'pending'})).toContain('VAT review / reversal check');
  });
  it('alerts when active stock equals the reorder level', () => {
    expect(inventoryNeedsAttention({is_active: true, current_stock: 5, reorder_level: 5})).toBe(true);
    expect(inventoryNeedsAttention({is_active: true, current_stock: 6, reorder_level: 5})).toBe(false);
  });
  it('excludes inactive stock and unset reorder levels', () => {
    expect(inventoryNeedsAttention({is_active: false, current_stock: 0, reorder_level: 5})).toBe(false);
    expect(inventoryNeedsAttention({is_active: true, current_stock: 0, reorder_level: null})).toBe(false);
  });
  it('excludes archived and rejected expenses', () => {
    expect(pendingExpenseReasons({deleted_at: '2026-11-07'})).toEqual([]);
    expect(pendingExpenseReasons({approval_status: 'rejected'})).toEqual([]);
  });
  it('deduplicates identical pending work regardless of query order', () => {
    const a = {id: 'a', ledger_posted: false}, b = {id: 'b', ledger_posted: false};
    expect(pendingSignature([a,b], [])).toEqual(pendingSignature([b,a], []));
    expect(pendingSignature([a,b], [])).not.toEqual(pendingSignature([a], []));
  });
});

describe('accountant pending email month-end lines (close checklist)', () => {
  const row = (key: string, status: MonthEndRow['status'], count = 1, amount: number | null = null, detail?: string): MonthEndRow => ({ key, status, count, amount, detail });
  const money = (n: number) => `${n.toFixed(2)} SAR`;
  it('lists open rows with real plurals and amounts, lock last, sales days left to the sales section', () => {
    expect(monthEndLines([
      row('period_locked', 'blocked'),
      row('days_without_end_of_day', 'todo', 4, 576.6),
      row('journals_pending_approval', 'todo', 3, 1200),
      row('vat_splits_pending', 'todo', 1, 115),
      row('vat_return', 'todo', 1, null, 'draft'),
      row('expenses_pending', 'ok', 0, 0),
    ], money)).toEqual([
      '3 journal entries waiting for approval · 1200.00 SAR (Approvals)',
      '1 expense waiting for a VAT split · 115.00 SAR (Expenses → Pending VAT splits)',
      'VAT return not filed (draft) (Reports → VAT Return)',
      'Month not locked (Accounting → Period Close)',
    ]);
  });
  it('says nothing extra for a return that is simply missing', () => {
    expect(monthEndLines([row('vat_return', 'todo', 1, null, 'missing')], money)).toEqual(['VAT return not filed (Reports → VAT Return)']);
  });
  it('is empty when every row is ok', () => {
    expect(monthEndLines([row('period_locked', 'ok', 0), row('journals_pending_approval', 'ok', 0, 0)], money)).toEqual([]);
  });
});
