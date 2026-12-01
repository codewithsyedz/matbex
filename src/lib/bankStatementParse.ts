/**
 * Turns a bank's CSV or Excel export into statement rows for /api/v1/bank/accounts/:id/statements.
 *
 * Saudi bank exports differ: dates as dd/mm/yyyy, yyyy-mm-dd or Excel serials; amounts as one
 * signed column or separate debit and credit columns; thousands separators; Arabic-Indic digits;
 * header rows that aren't on the first line. The user maps columns once per bank account (saved
 * as the account's column_mapping) and this module applies the mapping.
 */
import * as XLSX from "xlsx";

export interface ColumnMapping {
  date: string;
  description?: string;
  reference?: string;
  /** Either one signed amount column... */
  amount?: string;
  /** ...or a money-out (debit) and a money-in (credit) column. */
  debit?: string;
  credit?: string;
  balance?: string;
  valueDate?: string;
  /** How to read ambiguous dates like 03/04/2026. */
  dateOrder?: "dmy" | "mdy";
}

export interface ParsedSheet {
  headers: string[];
  rows: Record<string, unknown>[];
}

export interface StatementRow {
  date: string;
  valueDate?: string | null;
  description?: string | null;
  reference?: string | null;
  amount: number;
  balance?: number | null;
}

export interface MappedResult {
  rows: StatementRow[];
  errors: { row: number; message: string }[];
}

const ARABIC_DIGITS = /[٠-٩۰-۹]/g;
const toLatinDigits = (s: string) =>
  s.replace(ARABIC_DIGITS, (d) => String((d.charCodeAt(0) - (d.charCodeAt(0) >= 0x06f0 ? 0x06f0 : 0x0660)))).replace(/٫/g, ".").replace(/٬/g, ",");

/** Reads the first sheet; the header row is the first row with at least two non-empty cells. */
export function readStatementFile(buffer: ArrayBuffer): ParsedSheet {
  const wb = XLSX.read(buffer, { cellDates: false, raw: false });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) return { headers: [], rows: [] };
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "", raw: true, blankrows: false });
  const headerIdx = grid.findIndex((r) => r.filter((c) => String(c ?? "").trim() !== "").length >= 2);
  if (headerIdx < 0) return { headers: [], rows: [] };
  const seen = new Map<string, number>();
  const headers = grid[headerIdx].map((h, i) => {
    const base = String(h ?? "").trim() || `Column ${i + 1}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base} (${n})`;
  });
  const rows = grid.slice(headerIdx + 1)
    .filter((r) => r.some((c) => String(c ?? "").trim() !== ""))
    .map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""])));
  return { headers, rows };
}

/** "1,234.50", "(1,234.50)", "-1234.5 SAR", "١٢٣٤٫٥٠" -> number; "" -> null. */
export function parseAmount(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  let s = toLatinDigits(String(raw ?? "")).trim();
  if (!s) return null;
  const negative = /^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s) || /\bdr\b/i.test(s);
  s = s.replace(/[^0-9.,]/g, "");
  if (!s) return null;
  // "1.234,50" (comma decimal) vs "1,234.50"
  if (/,\d{1,2}$/.test(s) && !/\.\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -Math.abs(n) : n;
}

const pad = (n: number) => String(n).padStart(2, "0");
const validYmd = (y: number, m: number, d: number) => {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
};

/** Excel serial, yyyy-mm-dd, dd/mm/yyyy (or mm/dd with dateOrder "mdy"), dd-mm-yyyy, dd.mm.yyyy -> "yyyy-mm-dd". */
export function parseDate(raw: unknown, order: "dmy" | "mdy" = "dmy"): string | null {
  if (typeof raw === "number" && raw > 20000 && raw < 80000) {
    const p = XLSX.SSF.parse_date_code(raw);
    return p && validYmd(p.y, p.m, p.d) ? `${p.y}-${pad(p.m)}-${pad(p.d)}` : null;
  }
  const s = toLatinDigits(String(raw ?? "")).trim().split(/[ T]/)[0];
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) {
    const [y, mo, d] = [+m[1], +m[2], +m[3]];
    return validYmd(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null;
  }
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    const [d, mo] = order === "mdy" ? [+m[2], +m[1]] : [+m[1], +m[2]];
    return validYmd(y, mo, d) ? `${y}-${pad(mo)}-${pad(d)}` : null;
  }
  return null;
}

const text = (raw: unknown) => {
  const s = String(raw ?? "").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, 500) : null;
};

/** Applies a column mapping. Rows with no amount (e.g. opening-balance lines) are skipped silently. */
export function mapStatementRows(sheet: ParsedSheet, mapping: ColumnMapping): MappedResult {
  const rows: StatementRow[] = [];
  const errors: { row: number; message: string }[] = [];
  const order = mapping.dateOrder ?? "dmy";
  sheet.rows.forEach((r, i) => {
    const rowNo = i + 1;
    let amount: number | null;
    if (mapping.amount) {
      amount = parseAmount(r[mapping.amount]);
    } else {
      const out = mapping.debit ? parseAmount(r[mapping.debit]) : null;
      const inn = mapping.credit ? parseAmount(r[mapping.credit]) : null;
      amount = out == null && inn == null ? null : (inn ? Math.abs(inn) : 0) - (out ? Math.abs(out) : 0);
    }
    if (amount == null || Math.round(amount * 100) === 0) return;
    const date = parseDate(r[mapping.date], order);
    if (!date) {
      errors.push({ row: rowNo, message: `Unreadable date "${String(r[mapping.date] ?? "")}"` });
      return;
    }
    rows.push({
      date,
      valueDate: mapping.valueDate ? parseDate(r[mapping.valueDate], order) : null,
      description: mapping.description ? text(r[mapping.description]) : null,
      reference: mapping.reference ? text(r[mapping.reference])?.slice(0, 200) ?? null : null,
      amount: Math.round(amount * 100) / 100,
      balance: mapping.balance ? parseAmount(r[mapping.balance]) : null,
    });
  });
  return { rows, errors };
}

/** Best guess at a mapping from header names (English and Arabic), for the first import. */
export function guessMapping(headers: string[]): Partial<ColumnMapping> {
  const find = (...patterns: RegExp[]) => headers.find((h) => patterns.some((p) => p.test(h)));
  const debit = find(/debit|withdraw|money out|مدين|سحب/i);
  const credit = find(/credit|deposit|money in|دائن|إيداع|ايداع/i);
  const amount = debit && credit ? undefined : find(/^amount$|amount|المبلغ/i);
  return {
    date: find(/^(transaction |posting |txn )?date$|date|التاريخ/i),
    valueDate: find(/value date|تاريخ القيمة/i),
    description: find(/description|details|narrative|البيان|التفاصيل|الوصف/i),
    reference: find(/reference|ref|المرجع|رقم العملية/i),
    amount,
    debit: amount ? undefined : debit,
    credit: amount ? undefined : credit,
    balance: find(/balance|الرصيد/i),
  };
}
