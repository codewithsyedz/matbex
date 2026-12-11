import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";

// VAT Return is translated through vatReturn.* keys (COD-32). Every key it uses must exist in both
// languages, including the ones built at run time (box names, statuses, steps, checks, guide).
const source = readFileSync(resolve(__dirname, "../../pages/VatReturn.tsx"), "utf8");
const has = (dict: unknown, key: string) => {
  const parts = key.split(".");
  const leaf = parts.pop()!;
  const node = parts.reduce<Record<string, unknown> | undefined>((n, p) => n?.[p] as Record<string, unknown> | undefined, dict as Record<string, unknown>);
  return !!node && (leaf in node || `${leaf}_other` in node);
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

