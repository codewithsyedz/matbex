import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";
import { formatPeriodLabel } from "@/lib/vatReturn";

// Components shown inside the translated month-end pages.
const EMBEDDED = [
  "components/expenses/PendingVatSplitPanel.tsx", "components/expenses/VatSplitAuditTrail.tsx",
  "components/accounting/OverheadAccrualCard.tsx", "components/accounting/OverheadDayBreakdown.tsx",
  "components/accounting/VatRecoverableReconciliationPanel.tsx", "components/accounting/VatRemittancePanel.tsx",
  "components/accounting/ExportCoATemplateButton.tsx",
];

// VAT Return is translated through vatReturn.* keys (COD-32). Every key it uses must exist in both
// languages, including the ones built at run time (box names, statuses, steps, checks, guide).
const source = readFileSync(resolve(__dirname, "../../pages/VatReturn.tsx"), "utf8");
const has = (dict: unknown, key: string) => {
  const parts = key.split(".");
  const leaf = parts.pop()!;
  const node = parts.reduce<Record<string, unknown> | undefined>((n, p) => n?.[p] as Record<string, unknown> | undefined, dict as Record<string, unknown>);
  // The key must end at text: a key that lands on a group of keys shows i18next's "returned an object" message.
  return !!node && (typeof node[leaf] === "string" || typeof node[`${leaf}_other`] === "string");
};
const literalKeys = [...source.matchAll(/t\("(vatReturn\.[\w.]+)"/g)].map((m) => m[1]);
const builtKeys = [
  ...["box1", "box1_1", "box2", "box3", "box4", "box5", "box7", "box7_1", "box8", "box8_1", "box9", "box9_1", "box10", "box11"].map((b) => `vatReturn.boxes.${b}`),
  ...["draft", "ready", "submitted", "paid"].map((s) => `vatReturn.status.${s}`),
  ...["1", "2", "3", "4"].map((n) => `vatReturn.steps.${n}`),
  ...["sales", "purchases", "vat", "adjReviewed", "period"].map((c) => `vatReturn.check.${c}`),
  ...Array.from({ length: 16 }, (_, i) => [`vatReturn.guide.items.${i + 1}.name`, `vatReturn.guide.items.${i + 1}.meaning`]).flat(),
];

describe("VAT Return translations", () => {
  it("uses no private Arabic switch or hard-coded Arabic", () => {
    expect(source).not.toMatch(/arabicLabels|العربية/);
    expect(source).not.toMatch(/[؀-ۿ]/);
  });
  it("has every key it uses in English and Arabic", () => {
    expect(literalKeys.length).toBeGreaterThan(60);
    for (const k of [...literalKeys, ...builtKeys]) {
      expect(has(en, k), `en ${k}`).toBe(true);
      expect(has(ar, k), `ar ${k}`).toBe(true);
    }
  });
  it("keeps the ZATCA box names in Arabic as the portal shows them", () => {
    expect(ar.vatReturn.boxes.box1).toBe("المبيعات المحلية الخاضعة للنسبة الأساسية (15%)");
    expect(en.vatReturn.boxes.box1).toBe("Standard rated domestic sales (15%)");
  });
});

describe("Chart of Accounts translations", () => {
  const coa = readFileSync(resolve(__dirname, "../../components/accounting/ChartOfAccountsManager.tsx"), "utf8");
  const types = ["asset", "liability", "equity", "revenue", "cogs", "expense"];
  it("has every key it uses in English and Arabic", () => {
    const keys = [
      ...[...coa.matchAll(/t\("(coa\.[\w.]+)"/g)].map((m) => m[1]),
      ...types.flatMap((x) => [`coa.types.${x}`, `coa.groups.${x}`]),
    ];
    expect(keys.length).toBeGreaterThan(40);
    for (const k of keys) {
      expect(has(en, k), `en ${k}`).toBe(true);
      expect(has(ar, k), `ar ${k}`).toBe(true);
    }
  });
  it("no longer shows the English-only type labels", () => {
    expect(coa).not.toMatch(/ACCOUNT_TYPE_LABELS|\.label\}/);
  });
});

describe("Fixed Assets translations", () => {
  const fa = readFileSync(resolve(__dirname, "../../pages/FixedAssets.tsx"), "utf8");
  it("has every key it uses in English and Arabic", () => {
    const keys = [
      ...[...fa.matchAll(/t\(\s*"(fixedAssets\.[\w.]+)"/g)].map((m) => m[1]),
      "fixedAssets.previewDrLoss", "fixedAssets.previewDrWriteOff",
      ...["cash", "bank", "receivable", "none"].map((m) => `fixedAssets.settlementMethod.${m}`),
    ];
    expect(keys.length).toBeGreaterThan(180);
    for (const k of keys) {
      expect(has(en, k), `en ${k}`).toBe(true);
      expect(has(ar, k), `ar ${k}`).toBe(true);
    }
  });
});

describe("Installments translations", () => {
  const inst = readFileSync(resolve(__dirname, "../../pages/Installments.tsx"), "utf8");
  it("has every key it uses in English and Arabic", () => {
    const keys = [
      ...[...inst.matchAll(/t\(\s*"(installments\.[\w.]+)"/g)].map((m) => m[1]),
      ...["active", "completed", "cancelled"].map((s) => `installments.planStatus.${s}`),
      ...["tabby", "tamara", "bank", "supplier", "other"].map((s) => `installments.providers.${s}`),
      ...["monthly", "biweekly", "weekly"].map((s) => `installments.frequencies.${s}`),
    ];
    expect(keys.length).toBeGreaterThan(120);
    for (const k of keys) {
      expect(has(en, k), `en ${k}`).toBe(true);
      expect(has(ar, k), `ar ${k}`).toBe(true);
    }
  });
});

describe("translated month-end screens", () => {
  const files = ["pages/VatReturn.tsx", "components/accounting/ChartOfAccountsManager.tsx", "pages/FixedAssets.tsx", "pages/Installments.tsx",
    "pages/PendingVatSplit.tsx", "pages/DayEndStatusMatrix.tsx", "pages/BranchLedger.tsx", "pages/DailyOverheadClosing.tsx",
    ...EMBEDDED]
    .map((f) => readFileSync(resolve(__dirname, "../..", f), "utf8")).join("\n");
  const value = (dict: unknown, key: string) => {
    const node = key.split(".").reduce<unknown>((n, p) => (n as Record<string, unknown> | undefined)?.[p], dict);
    if (typeof node === "string") return node;
    const leaf = key.split(".").reduce<unknown>((n, p, i, a) => (i === a.length - 1 ? (n as Record<string, unknown>)?.[`${p}_other`] : (n as Record<string, unknown>)?.[p]), dict);
    return typeof leaf === "string" ? leaf : "";
  };
  it("never uses a key with a {{placeholder}} without giving it values", () => {
    const bare = [...files.matchAll(/t\(\s*"((?:vatReturn|coa|fixedAssets|installments|pendingVatSplit|dayEndMatrix|branchLedger|overheadClosing|vatSplitPanel|vatSplitAudit|overheadAccrual|overheadBreakdown|vatRecon|vatRemit|coaTemplate)\.[\w.]+)"\s*\)/g)].map((m) => m[1]);
    for (const k of bare) {
      expect(value(en, k), `en ${k}`).not.toMatch(/\{\{/);
      expect(value(ar, k), `ar ${k}`).not.toMatch(/\{\{/);
    }
  });
  it("writes on-screen dates in the interface language, not fixed English month or day names", () => {
    // date-fns patterns with month/day names (MMM, EEE, PP) print English; Intl.DateTimeFormat follows i18n.language.
    expect(files).not.toMatch(/format\([^\n]*"[^"]*(MMM|EEE|PP)[^"]*"/);
  });
  it("has no HTML entities left over from JSX text", () => {
    const nss = ["vatReturn", "coa", "fixedAssets", "installments", "pendingVatSplit", "dayEndMatrix", "branchLedger", "overheadClosing",
      "vatSplitPanel", "vatSplitAudit", "overheadAccrual", "overheadBreakdown", "vatRecon", "vatRemit", "coaTemplate"] as const;
    const all = JSON.stringify(nss.flatMap((n) => [en[n], ar[n]]));
    expect(all).not.toMatch(/&(amp|apos|quot);/);
  });
});

describe("smaller month-end pages", () => {
  it("have every key they use in English and Arabic", () => {
    const pages = ["PendingVatSplit", "DayEndStatusMatrix", "BranchLedger", "DailyOverheadClosing"]
      .map((f) => readFileSync(resolve(__dirname, "../../pages", `${f}.tsx`), "utf8")).join("\n");
    const keys = [
      ...[...pages.matchAll(/t\(\s*"((?:pendingVatSplit|dayEndMatrix|branchLedger|overheadClosing)\.[\w.]+)"/g)].map((m) => m[1]),
      ...["open", "draft", "closed", "partially_reversed", "reversed", "reopened"].map((s) => `dayEndMatrix.status.${s}`),
      ...["draft", "closed", "partially_reversed", "reversed", "reopened"].map((s) => `dayEndMatrix.short.${s}`),
      ...["unopened", "draft", "reopened", "finalized", "posting_failed", "posted", "adjusted"].map((s) => `overheadClosing.status.${s}`),
      ...["open", "review", "finalize", "lock", "post", "posted"].map((s) => `overheadClosing.workflow.${s}`),
      ...["cardGross", "adjustments", "payouts", "fees", "unsettled"].map((s) => `branchLedger.kpi.${s}`),
    ];
    expect(keys.length).toBeGreaterThan(100);
    for (const k of keys) {
      expect(has(en, k), `en ${k}`).toBe(true);
      expect(has(ar, k), `ar ${k}`).toBe(true);
    }
  });
});

describe("VAT period label", () => {
  const start = new Date(2026, 9, 1), end = new Date(2026, 11, 31);
  it("keeps the English label without a language (CSV/PDF callers)", () => {
    expect(formatPeriodLabel(start, end)).toBe("01 Oct 2026 – 31 Dec 2026");
  });
  it("writes Arabic month names in Arabic", () => {
    expect(formatPeriodLabel(start, end, "ar")).toMatch(/أكتوبر/);
  });
});

describe("components inside the month-end pages", () => {
  it("have every key they use in English and Arabic", () => {
    const src = EMBEDDED.map((f) => readFileSync(resolve(__dirname, "../..", f), "utf8")).join("\n");
    const keys = [
      ...[...src.matchAll(/t\(\s*"((?:vatSplitPanel|vatSplitAudit|overheadAccrual|overheadBreakdown|vatRecon|vatRemit|coaTemplate)\.[\w.]+)"/g)].map((m) => m[1]),
      ...["expense", "purchase", "installment", "manual", "adjustment", "automatic", "sale"].map((s) => `vatRecon.journalType.${s}`),
    ];
    expect(keys.length).toBeGreaterThan(150);
    for (const k of keys) {
      expect(has(en, k), `en ${k}`).toBe(true);
      expect(has(ar, k), `ar ${k}`).toBe(true);
    }
  });
});

