import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Download } from "lucide-react";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";
import { NAV_GROUPS } from "@/lib/navigation";
import { buildCrumbs } from "@/lib/routeLabels";
import { ResponsiveActions } from "../ResponsiveActions";

afterEach(cleanup);
const read = (p: string) => readFileSync(resolve(__dirname, "../../..", p), "utf8");

describe("page titles (COD-30)", () => {
  it("every finance page in the sidebar gets its own name in the tab", () => {
    const urls = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.url)).filter((u) => /^\/(reports|accounting|expenses|finance-dashboard)/.test(u));
    expect(urls.length).toBeGreaterThan(15);
    for (const url of urls) {
      const crumbs = buildCrumbs(url);
      expect(crumbs[crumbs.length - 1]?.label, url).toBeTruthy();
    }
    expect(read("components/layout/AppLayout.tsx")).toContain("<DefaultRouteTitle />");
  });
});

describe("phone actions menu (COD-30)", () => {
  it("shows the actions as buttons and keeps them in the menu for phones", () => {
    const onClick = vi.fn();
    render(<ResponsiveActions moreLabel="More actions" actions={[{ key: "csv", label: "Export CSV", icon: Download, onClick }]} />);
    expect(screen.getByRole("button", { name: "More actions" })).toHaveClass("sm:hidden");
    fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
  it("Trial Balance uses it for close period and the exports", () => {
    expect(read("pages/TrialBalance.tsx")).toContain("<ResponsiveActions");
  });
});

describe("device badge and empty states (COD-30)", () => {
  it("the POS device badge is for owners, managers and cashiers", () => {
    expect(read("components/license/LicenseStatusBadge.tsx")).toMatch(/isOwner \|\| isManager \|\| hasRole\("cashier"\)/);
  });
  it("whole-page empty states name the next action, in English and Arabic", () => {
    for (const d of [en, ar]) {
      for (const s of [d.app.trialBalance.noActivity, d.app.balanceSheet.noBalances, d.app.profitLoss.noActivity, d.app.cashFlow.noMovements, d.app.salesJournal.noActivity]) {
        expect(s.split(/[.。]\s|\.\s|،/).length, s).toBeGreaterThan(1);
      }
    }
    expect(en.app.profitLoss.noActivity).toMatch(/Day-End/);
  });
  it("balance tiles keep their labels while loading", () => {
    expect(read("pages/FinanceDashboard.tsx")).toMatch(/aria-busy="true">[\s\S]{0,500}ACCOUNT_TYPE_LABEL\[type\]/);
  });
});
