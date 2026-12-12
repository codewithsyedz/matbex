import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import en from "@/i18n/locales/en.json";

let features: string[] = [];
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ restaurant: { id: "r1" }, hasFeature: (f: string) => features.includes(f) }),
}));
vi.mock("@/contexts/BranchContext", () => ({
  useBranch: () => ({ hasMultipleBranches: false, activeBranchId: "b1", pinnedBranchId: null }),
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: undefined }), useQueryClient: () => ({}) }));
vi.mock("@/integrations/db/client", () => ({ db: {} }));
vi.mock("@/lib/reconciledSales", () => ({ useReconciledSales: () => ({ data: undefined }), reconcileDaySales: () => 0 }));
vi.mock("@/hooks/useFunnelTracker", () => ({ useFunnelTracker: () => ({ track: () => {} }) }));
vi.mock("@/hooks/useCurrency", () => ({ useCurrency: () => ({ format: (n: number) => `SAR ${n}`, displayCurrency: "SAR" }) }));
vi.mock("@/components/branches/BranchScopeSelector", () => ({ BranchScopeSelector: () => null }));
vi.mock("@/components/reports/DateRangePicker", () => ({ DateRangePicker: () => null }));
vi.mock("@/components/reports/AutoPostExpensesButton", () => ({ AutoPostExpensesButton: () => <button>Auto-post</button> }));
vi.mock("@/components/reports/CategoryMarginReport", () => ({ CategoryMarginReport: () => null }));
vi.mock("@/components/reports/BranchShiftSummaryReport", () => ({ BranchShiftSummaryReport: () => null }));
import Reports from "@/pages/Reports";

const Search = () => <output data-testid="search">{useLocation().search}</output>;
const open = (url: string) =>
  render(<MemoryRouter initialEntries={[url]}><Reports /><Search /></MemoryRouter>);
const selected = () => screen.getByRole("tab", { selected: true }).textContent;

beforeAll(async () => {
  // recharts needs it; jsdom has none.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  i18n.addResourceBundle("en", "translation", en, true, true);
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

describe("Reports hub", () => {
  it("opens the tab from ?tab=, and the P&L tab links to the ledger report for the same period and branch", () => {
    features = ["advanced_reports", "accounting"];
    open("/reports?tab=pl&branch=b1");
    expect(selected()).toBe("P&L");
    const link = screen.getAllByRole("link", { name: /Open Profit & Loss/ })[0];
    expect(link.getAttribute("href")).toMatch(/^\/reports\/profit-loss\?from=\d{4}-\d\d-\d\d&to=\d{4}-\d\d-\d\d&branch=b1$/);
    expect(screen.getByText("Auto-post")).toBeInTheDocument();
  });

  it("shows Overview when the tab needs a plan feature the business doesn't have", () => {
    features = [];
    open("/reports?tab=pl");
    expect(selected()).toBe("Overview");
    expect(screen.queryByRole("link", { name: /Open Profit & Loss/ })).toBeNull();
  });

  it("labels the tiles as operational and shows no Net Profit", () => {
    features = ["advanced_reports"];
    open("/reports");
    expect(screen.getByText("Recorded at POS (operational)")).toBeInTheDocument();
    expect(screen.getByText("Sales minus expenses")).toBeInTheDocument();
    expect(screen.queryByText(/net profit/i)).toBeNull();
  });

  it("keeps other parameters when the tab changes", () => {
    features = [];
    open("/reports?branch=b1");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Sales" }), { button: 0 });
    expect(selected()).toBe("Sales");
    expect(screen.getByTestId("search").textContent).toBe("?branch=b1&tab=sales");
  });
});
