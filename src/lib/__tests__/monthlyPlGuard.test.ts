import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import en from "@/i18n/locales/en.json";

// COD-16 (P1): profit shown on finance pages comes from the ledger P&L. useMonthlyPL builds an
// operational month from POS sales and recorded costs; only Daily Profit may use it, labelled operational.
const SRC = resolve(__dirname, "../..");
const ALLOWED = new Set(["hooks/useProfitLoss.ts", "pages/DailyProfit.tsx"]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("useMonthlyPL guard", () => {
  it("is used only by Daily Profit", () => {
    const users = files(SRC)
      .filter((f) => /\buseMonthlyPL\b/.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f).split("\\").join("/"))
      .filter((f) => !ALLOWED.has(f));
    expect(users).toEqual([]);
  });
  it("Daily Profit says its figures are operational", () => {
    expect(en.app.dailyProfit.subtitle).toMatch(/operational/i);
  });
});
