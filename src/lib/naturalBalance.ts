/** Account types whose balance normally sits on the debit side. The rest are credit-normal. */
const DEBIT_NORMAL_TYPES = new Set(["asset", "expense", "cogs"]);

/**
 * Turns a debit-minus-credit amount (how chart_of_accounts.balance is stored for every account)
 * into the account type's natural sign: revenue, liabilities and equity are positive credits,
 * assets and expenses positive debits.
 */
export function naturalBalance(accountType: string, debitMinusCredit: number): number {
  // `0 - x` rather than `-x`, so a zero balance never becomes -0.
  return DEBIT_NORMAL_TYPES.has(accountType) ? debitMinusCredit : 0 - debitMinusCredit;
}

interface AccountBalance {
  id: string;
  account_type: string;
  balance: number | null;
}

interface LedgerLine {
  account_id: string;
  debit: number | null;
  credit: number | null;
}

/**
 * Natural-sign total per account type. Uses the stored balances, or only the given ledger lines
 * when they are passed (stored balances are tenant-wide, so a single branch needs its own lines).
 */
export function accountTypeTotals(
  accounts: AccountBalance[],
  lines?: LedgerLine[],
): Record<string, number> {
  const totals: Record<string, number> = {};
  const add = (type: string, debitMinusCredit: number) => {
    totals[type] = (totals[type] ?? 0) + naturalBalance(type, debitMinusCredit);
  };

  if (lines) {
    const typeById = new Map(accounts.map((a) => [a.id, a.account_type]));
    for (const line of lines) {
      const type = typeById.get(line.account_id);
      if (type) add(type, Number(line.debit ?? 0) - Number(line.credit ?? 0));
    }
  } else {
    for (const a of accounts) add(a.account_type, Number(a.balance ?? 0));
  }
  return totals;
}
