import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";
import { NAV_GROUPS } from "@/lib/navigation";
import { referenceTypeLabel } from "@/lib/referenceTypes";
import { accountDisplayName } from "@/hooks/useShowAccountCodes";

// COD-29: readable page names, reference types and account names for owners.
const read = (p: string) => readFileSync(resolve(__dirname, "../..", p), "utf8");
const value = (dict: unknown, key: string) => {
  const parts = key.split(".");
  const leaf = parts.pop()!;
  const node = parts.reduce<Record<string, unknown> | undefined>((n, p) => n?.[p] as Record<string, unknown> | undefined, dict as Record<string, unknown>);
  const v = node?.[leaf] ?? node?.[`${leaf}_other`];
  return typeof v === "string" ? v : undefined;
};

describe("terminology", () => {
  it("renames pages to what they do", () => {
    const titles = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.title));
    expect(titles).toContain("Card payouts");
    // Supplier AP Head Audit opens from its Health checks card (COD-28), under its new name.
    expect(en.healthChecks.items.supplier_ap_head_audit.name).toBe("Supplier balance checks");
    expect(titles).not.toContain("Card Settlement Clearing");
    expect(titles).not.toContain("Supplier AP Head Audit");
    expect(en.app.accounting.tabs.postingCenter).toBe("Unposted transactions");
    expect(en.app.accounting.tabs.mappingAudit).toBe("Accounts not set up");
    for (const t of ["Card payouts", "Supplier balance checks"]) {
      expect(value(en, `productNav.${t}`)).toBeTruthy();
      expect(value(ar, `productNav.${t}`)).toBeTruthy();
    }
  });

  it("labels reference types in words", () => {
    expect(referenceTypeLabel("sale")).toBe("Sales day");
    expect(referenceTypeLabel("invoice_payment")).toBe("Supplier invoice payment");
    expect(referenceTypeLabel("purchase_invoice")).toBe("Supplier invoice");
    expect(referenceTypeLabel("something_new")).toBe("Something new");
    expect(referenceTypeLabel(null)).toBe("");
  });

  it("shows account names, with codes only when asked", () => {
    expect(accountDisplayName("1030", "Petty Cash", false)).toBe("Petty Cash");
    expect(accountDisplayName("1030", "Petty Cash", true)).toBe("1030 — Petty Cash");
  });

  it("explains the card payout page without account codes, in both languages", () => {
    const files = read("pages/CardSettlementClearing.tsx") + read("components/accounting/CardSettlementSetupGuide.tsx");
    const keys = [...files.matchAll(/t\(\s*"((?:cardPayouts|cardSetup)\.[\w.]+)"/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(50);
    for (const k of keys) {
      expect(value(en, k), `en ${k}`).toBeTruthy();
      expect(value(ar, k), `ar ${k}`).toBeTruthy();
    }
    const steps = JSON.stringify([en.cardSetup.steps, ar.cardSetup.steps, en.cardPayouts.intro, en.cardPayouts.accountMissing]);
    expect(steps).not.toMatch(/\b(1010|1015|6620)\b/);
  });

  it("adds one-line help under Balance sheet, Trial balance and the VAT basis", () => {
    for (const k of ["app.balanceSheet.help", "app.trialBalance.help", "vatReturn.basisHelp"]) {
      expect(value(en, k)).toBeTruthy();
      expect(value(ar, k)).toBeTruthy();
    }
  });
});
