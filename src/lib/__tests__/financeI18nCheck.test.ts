import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";

interface Finding {
  kind: "text" | "class";
  line: number;
  text: string;
}
const check = createRequire(import.meta.url)(resolve(process.cwd(), "scripts/check-finance-i18n.cjs")) as {
  checkSource: (source: string) => Finding[];
  financeFiles: () => string[];
  physicalClasses: (text: string) => string[];
};
const texts = (jsx: string) => check.checkSource(`const X = () => ${jsx};`).filter((f) => f.kind === "text").map((f) => f.text);

describe("finance i18n check: text", () => {
  it("flags JSX text, rendered strings and user-visible attributes", () => {
    expect(texts("<p>Net sales</p>")).toEqual(["Net sales"]);
    expect(texts('<p>{ok ? "Paid" : "Due"}</p>')).toEqual(["Paid", "Due"]);
    expect(texts('<p>{ok && "Locked"}</p>')).toEqual(["Locked"]);
    expect(texts("<p>{`Total ${n}`}</p>")).toEqual(["Total"]);
    expect(texts('<input placeholder="Search" aria-label={"Find"} />')).toEqual(["Search", "Find"]);
  });

  it("ignores translated text, symbols, numbers and technical attributes", () => {
    expect(texts('<p title={t("a.b")}>{t("a.c")}</p>')).toEqual([]);
    expect(texts("<p>· 100% &nbsp; —</p>")).toEqual([]);
    expect(texts('<a href="/reports" id="x" className="flex">{n}</a>')).toEqual([]);
  });

  it("reports the line of the text itself", () => {
    expect(check.checkSource("const X = () => (\n  <p>\n    Hello\n  </p>\n);")[0].line).toBe(3);
  });
});

describe("finance i18n check: classes", () => {
  it.each(["ml-2", "mr-auto", "pl-[3px]", "pr-px", "-ml-1", "!mr-2", "md:text-right", "text-left"])("flags %s", (cls) => {
    expect(check.physicalClasses(`flex ${cls}`)).toEqual([cls]);
  });

  it.each(["ms-2", "pe-4", "text-end", "rtl:mr-2", "ltr:text-left", "mt-2", "text-left-panel", "html-5", "placeholder"])(
    "allows %s",
    (cls) => {
      expect(check.physicalClasses(cls)).toEqual([]);
    },
  );

  it("finds classes in className strings, cn() calls and templates", () => {
    const source = 'const X = () => <p className={cn("ml-2", a && "text-right", `pl-3 ${b} mr-1`)} />;';
    expect(check.checkSource(source).map((f) => f.text)).toEqual(["ml-2", "text-right", "pl-3", "mr-1"]);
  });
});

describe("finance i18n check: scope", () => {
  const files = check.financeFiles();

  it.each([
    "VatReturn", "FixedAssets", "Installments", "CardSettlementClearing", "DayEndStatusMatrix", "BranchLedger",
    "CapitalStatementMatch", "DailyOverheadClosing", "PostingRuleAudit", "LedgerMapping", "ReversalAudit",
    "ApAuditTrail", "PendingVatSplit",
  ])("covers the page %s from the review", (page) => {
    expect(files).toContain(`src/pages/${page}.tsx`);
  });

  it("covers the accounting components", () => {
    expect(files).toContain("src/components/accounting/TransactionLedger.tsx");
    expect(files).toContain("src/components/accounting/MonthlyCloseManager.tsx");
    expect(files).toContain("src/components/accounting/ChartOfAccountsManager.tsx");
  });
});

describe("reports.schedule", () => {
  it("is a group of keys, so the button uses its own key", () => {
    expect(typeof en.reports.schedule.button).toBe("string");
    expect(typeof ar.reports.schedule.button).toBe("string");
    expect(readFileSync(resolve(process.cwd(), "src/pages/Reports.tsx"), "utf8")).not.toContain('t("reports.schedule")');
  });
});
