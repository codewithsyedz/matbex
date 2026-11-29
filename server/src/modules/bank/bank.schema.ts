/**
 * Bank reconciliation contracts, phase 1 (validated by Fastify's AJV). Every request names the
 * restaurant it acts in (restaurantId); bank accounts belong to that restaurant's business.
 *
 *   GET   /api/v1/bank/accounts?restaurantId=                       bank accounts with progress
 *   POST  /api/v1/bank/accounts                                     link a chart account
 *   PATCH /api/v1/bank/accounts/:id                                 name, bank, IBAN, mapping, active
 *   POST  /api/v1/bank/accounts/:id/statements                      import parsed statement rows
 *   GET   /api/v1/bank/accounts/:id/statement-lines?restaurantId=&status=&from=&to=
 *   GET   /api/v1/bank/accounts/:id/ledger-lines?restaurantId=&status=&from=&to=
 *   POST  /api/v1/bank/matches                                      match statement and ledger lines
 *   POST  /api/v1/bank/matches/:id/undo
 *   POST  /api/v1/bank/statement-lines/:id/ignore | /unignore
 *   GET   /api/v1/bank/accounts/:id/suggestions?restaurantId=          suggested matches (phase 2)
 *   POST  /api/v1/bank/accounts/:id/confirm-exact                    confirm every exact suggestion
 *   POST  /api/v1/bank/statement-lines/:id/post                      post the missing entry, then match it
 *   GET   /api/v1/bank/accounts/:id/reconciliation?restaurantId=&asOf=
 *   POST  /api/v1/bank/accounts/:id/reconcile                       sign off through a date
 *
 * Amounts are SAR, two decimals, signed from the bank's point of view: + money in, − money out.
 * A ledger line's amount on the bank account is debit − credit (same sign).
 */
const uuid = { type: "string", format: "uuid" } as const;
const date = { type: "string", format: "date" } as const;
const money = { type: "number", minimum: -1_000_000_000, maximum: 1_000_000_000 } as const;
const text = (max: number) => ({ type: "string", maxLength: max, nullable: true }) as const;

export const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
export const restaurantQuery = { type: "object", required: ["restaurantId"], properties: { restaurantId: uuid } } as const;

export const linesQuery = {
  type: "object",
  required: ["restaurantId"],
  properties: {
    restaurantId: uuid,
    status: { type: "string", enum: ["unmatched", "matched", "ignored", "all"] },
    from: date,
    to: date,
  },
} as const;
export interface LinesQuery {
  restaurantId: string;
  status?: "unmatched" | "matched" | "ignored" | "all";
  from?: string;
  to?: string;
}

export const reconciliationQuery = {
  type: "object",
  required: ["restaurantId"],
  properties: { restaurantId: uuid, asOf: date },
} as const;

export const createAccountBody = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId", "accountId", "name", "openingDate"],
  properties: {
    restaurantId: uuid,
    accountId: uuid,
    name: { type: "string", minLength: 1, maxLength: 120 },
    bankName: text(120),
    iban: text(34),
    branchId: { ...uuid, nullable: true },
    /** Statement balance at the start of openingDate (before that day's lines). */
    openingBalance: money,
    openingDate: date,
  },
} as const;
export interface CreateAccountInput {
  restaurantId: string;
  accountId: string;
  name: string;
  bankName?: string | null;
  iban?: string | null;
  branchId?: string | null;
  openingBalance?: number;
  openingDate: string;
}

export const updateAccountBody = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId"],
  properties: {
    restaurantId: uuid,
    name: { type: "string", minLength: 1, maxLength: 120 },
    bankName: text(120),
    iban: text(34),
    isActive: { type: "boolean" },
    /** The browser's column mapping for this bank's files, saved for the next import. */
    columnMapping: { type: "object", additionalProperties: { type: "string", maxLength: 200 }, maxProperties: 20 },
  },
} as const;
export interface UpdateAccountInput {
  restaurantId: string;
  name?: string;
  bankName?: string | null;
  iban?: string | null;
  isActive?: boolean;
  columnMapping?: Record<string, string>;
}

export const importBody = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId", "rows"],
  properties: {
    restaurantId: uuid,
    fileName: text(255),
    rows: {
      type: "array",
      minItems: 1,
      maxItems: 5000,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["date", "amount"],
        properties: {
          date,
          valueDate: { ...date, nullable: true },
          description: text(500),
          reference: text(200),
          amount: money,
          balance: { ...money, nullable: true },
        },
      },
    },
  },
} as const;
export interface StatementRowInput {
  date: string;
  valueDate?: string | null;
  description?: string | null;
  reference?: string | null;
  amount: number;
  balance?: number | null;
}
export interface ImportInput {
  restaurantId: string;
  fileName?: string | null;
  rows: StatementRowInput[];
}

export const matchBody = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId", "bankAccountId", "statementLineIds"],
  properties: {
    restaurantId: uuid,
    bankAccountId: uuid,
    statementLineIds: { type: "array", minItems: 1, maxItems: 100, uniqueItems: true, items: uuid },
    ledgerLineIds: { type: "array", maxItems: 200, uniqueItems: true, items: uuid },
    note: text(500),
    rule: { type: "string", enum: ["manual", "reference", "same_day", "window", "card_payout", "name"] },
    /** Post the difference (statement − books) to this account and include it in the match, e.g. card fees. */
    adjustment: {
      type: "object",
      additionalProperties: false,
      required: ["accountId"],
      properties: { accountId: uuid, description: text(300) },
    },
  },
} as const;
export interface MatchInput {
  restaurantId: string;
  bankAccountId: string;
  statementLineIds: string[];
  ledgerLineIds?: string[];
  note?: string | null;
  rule?: "manual" | "reference" | "same_day" | "window" | "card_payout" | "name";
  adjustment?: { accountId: string; description?: string | null };
}

export const postFromLineBody = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId", "accountId"],
  properties: {
    restaurantId: uuid,
    /** The other side of the entry: an expense, income, transfer or liability account. */
    accountId: uuid,
    description: text(300),
    /** Money out only: the amount includes 15% VAT, posted to input VAT (1180). */
    vatIncluded: { type: "boolean" },
  },
} as const;
export interface PostFromLineInput {
  restaurantId: string;
  accountId: string;
  description?: string | null;
  vatIncluded?: boolean;
}

export const restaurantBody = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId"],
  properties: { restaurantId: uuid },
} as const;

export const ignoreBody = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId", "reason"],
  properties: { restaurantId: uuid, reason: { type: "string", minLength: 3, maxLength: 500 } },
} as const;
export interface IgnoreInput {
  restaurantId: string;
  reason: string;
}

export const reconcileBody = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId", "throughDate", "statementBalance"],
  properties: { restaurantId: uuid, throughDate: date, statementBalance: money },
} as const;
export interface ReconcileInput {
  restaurantId: string;
  throughDate: string;
  statementBalance: number;
}

export const cardPayoutBody = {
  type: "object",
  additionalProperties: false,
  required: ["restaurantId", "gross", "periodFrom", "periodTo"],
  properties: {
    restaurantId: uuid,
    /** Card takings the payout covers; the fee is gross − the statement amount. */
    gross: { type: "number", exclusiveMinimum: 0, maximum: 1_000_000_000 },
    periodFrom: date,
    periodTo: date,
    branchId: { ...uuid, nullable: true },
  },
} as const;
export interface CardPayoutInput {
  restaurantId: string;
  gross: number;
  periodFrom: string;
  periodTo: string;
  branchId?: string | null;
}
