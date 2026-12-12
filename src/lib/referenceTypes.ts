/**
 * Readable names for ledger reference_type and journal entry_type values (COD-29), so screens say
 * "Sales day" instead of "sale" and "Supplier invoice payment" instead of "invoice_payment".
 * Unknown values fall back to the code with underscores turned into spaces.
 */
const LABELS: Record<string, string> = {
  sale: "Sales day",
  sale_reversal: "Sales day reversal",
  sale_item_cogs: "Cost of sales",
  auto_cogs: "Cost of sales",
  expense: "Expense",
  payment: "Payment",
  invoice_payment: "Supplier invoice payment",
  purchase_invoice: "Supplier invoice",
  adjustment: "Adjustment",
  reversal: "Reversal",
  journal_entry: "Journal entry",
  journal_entry_reversal: "Journal entry reversal",
  day_end_adjustment: "Day-end adjustment",
  daily_overhead: "Daily overhead",
  overhead_accrual: "Overhead accrual",
  aggregator_settlement: "Delivery app payout",
  card_settlement: "Card payout",
  customer_receipt: "Customer payment",
  customer_write_off: "Customer write-off",
  customer_write_off_reversal: "Customer write-off reversal",
  staff_advance: "Staff advance",
  staff_advance_repayment: "Staff advance repayment",
  staff_advance_reversal: "Staff advance reversal",
  advance_deduction: "Advance deducted from salary",
  payroll: "Payroll",
  installment_payment: "Installment payment",
  inventory_purchase: "Inventory purchase",
  waste: "Waste",
  vat_remittance: "VAT payment",
};

export function referenceTypeLabel(value: string | null | undefined): string {
  if (!value) return "";
  const known = LABELS[value];
  if (known) return known;
  const words = value.replace(/_/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
