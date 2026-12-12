import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// COD-15: one trial balance, at /reports/trial-balance. The Accounting tab's own version aggregated
// tenant-wide in the browser with no branch filter.
const src = (p: string) => resolve(__dirname, "../..", p);

describe("one trial balance", () => {
  it("the Accounting tab implementation is gone", () => {
    expect(existsSync(src("components/accounting/TrialBalance.tsx"))).toBe(false);
    const accounting = readFileSync(src("pages/Accounting.tsx"), "utf8");
    expect(accounting).not.toMatch(/value="trial-balance"/);
  });
  it("/accounting?tab=trial-balance goes to /reports/trial-balance", () => {
    const accounting = readFileSync(src("pages/Accounting.tsx"), "utf8");
    expect(accounting).toMatch(/activeTab === "trial-balance"[\s\S]{0,200}Navigate to=\{`\/reports\/trial-balance/);
  });
  it("the onboarding tour opens the real page", () => {
    expect(readFileSync(src("components/onboarding/tourSteps.ts"), "utf8")).not.toMatch(/route: "\/trial-balance"/);
  });
});
