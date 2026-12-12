import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";
import { CHECK_KEYS, type CheckRow } from "@/lib/api/close";
import { monthEndItems } from "../monthEndItems";

const row = (key: CheckRow["key"], status: CheckRow["status"], count = 1, amount: number | null = null, detail?: string): CheckRow =>
  ({ key, status, count, amount, fixUrl: `/fix/${key}`, ...(detail ? { detail } : {}) });
let checks: CheckRow[] = [];
const getCloseChecklist = vi.fn(async (_: unknown) => ({ month: "2026-11", checks }));
vi.mock("@/lib/api/close", async (orig) => ({ ...(await orig<typeof import("@/lib/api/close")>()), getCloseChecklist: (a: unknown) => getCloseChecklist(a) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ restaurant: { id: "r1" } }) }));
vi.mock("@/hooks/useCurrency", () => ({ useCurrency: () => ({ format: (n: number) => `SAR ${n.toFixed(2)}` }) }));
import { MonthEndBox } from "../MonthEndBox";

const renderBox = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><MonthEndBox branchId={null} /></MemoryRouter>
  </QueryClientProvider>,
);
beforeAll(async () => {
  i18n.addResourceBundle("en", "translation", en, true, true);
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

describe("monthEndItems", () => {
  it("keeps open rows in checklist order, with the lock last", () => {
    const items = monthEndItems([row("period_locked", "blocked"), row("days_without_end_of_day", "ok", 0), row("journals_pending_approval", "todo", 3), row("vat_return", "todo")]);
    expect(items.map((r) => r.key)).toEqual(["journals_pending_approval", "vat_return", "period_locked"]);
  });
});

describe("MonthEndBox", () => {
  it("shows pending journals, VAT status and the month from the checklist, with fix links", async () => {
    checks = [row("journals_pending_approval", "todo", 3, 120), row("vat_return", "todo", 1, null, "draft"), row("period_locked", "blocked")];
    renderBox();
    expect(await screen.findByText("Month-end · 2026-11")).toBeInTheDocument();
    expect(screen.getByText("3 journal entries waiting for approval")).toBeInTheDocument();
    expect(screen.getByText("· SAR 120.00")).toBeInTheDocument();
    expect(screen.getByText("· draft")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Fix" }).map((a) => a.getAttribute("href"))).toEqual(["/fix/journals_pending_approval", "/fix/vat_return", "/fix/period_locked"]);
    expect(screen.getByRole("link", { name: "Open the Close page" }).getAttribute("href")).toBe("/accounting/close?month=2026-11");
    // No month is sent: the server picks the last fiscal month that has ended, in the restaurant's timezone.
    expect(getCloseChecklist).toHaveBeenCalledWith({ restaurantId: "r1", branch: null });
  });

  it("renders nothing when every row is done", async () => {
    checks = CHECK_KEYS.map((k) => row(k, "ok", 0));
    const { container } = renderBox();
    await new Promise((r) => setTimeout(r, 20));
    expect(container).toBeEmptyDOMElement();
  });

  it("has a label for every checklist row, in English and Arabic", () => {
    for (const key of CHECK_KEYS) {
      const enRows = en.monthEnd.rows as Record<string, string>;
      expect(typeof (enRows[key] ?? enRows[`${key}_other`])).toBe("string");
      expect(typeof ar.monthEnd.rows[key]).toBe("string");
    }
  });
});

describe("dashboards", () => {
  it("the accountant dashboard and the owner/manager dashboard use the box, and no hand-made month-end queries remain", () => {
    const acct = readFileSync(resolve(process.cwd(), "src/pages/AccountantDashboard.tsx"), "utf8");
    expect(acct).toContain("<MonthEndBox");
    expect(acct).not.toMatch(/new Date\(\)\.getMonth\(\)/);
    expect(readFileSync(resolve(process.cwd(), "src/pages/Index.tsx"), "utf8")).toContain("LazyMonthEndBox");
  });
});
