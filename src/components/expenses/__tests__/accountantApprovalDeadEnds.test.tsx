import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import i18n from "@/i18n";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";

let canApprove = false;
vi.mock("@/hooks/useExpenseApproval", () => ({
  useExpenseApproval: () => ({
    pendingExpenses: [], isPendingLoading: false, canApprove,
    approveExpense: { mutate: vi.fn() }, rejectExpense: { mutate: vi.fn() }, bulkApprove: { mutate: vi.fn() },
  }),
}));
vi.mock("@/hooks/useChartOfAccounts", () => ({ useChartOfAccounts: () => ({ accounts: [] }) }));
vi.mock("@/hooks/useCurrency", () => ({ useCurrency: () => ({ format: (n: number) => `SAR ${n.toFixed(2)}` }) }));
const expense = {
  id: "e1", expense_date: "2026-12-01", description: "Vegetables", amount: 115, vat_amount: 15, status: "paid",
  payment_method: "cash", expense_categories: { name: "Food" }, branches: { name: "Wadi" },
};
vi.mock("@/integrations/db/client", () => ({
  db: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: expense, error: null }) }) }) }) },
}));
import { ExpenseApprovalQueue } from "../ExpenseApprovalQueue";
import { ExpenseWaitingApprovalDialog } from "../ExpenseWaitingApprovalDialog";

const withQuery = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeAll(async () => {
  i18n.addResourceBundle("en", "translation", en, true, true);
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

describe("accountants never land on an approval permission message", () => {
  it("the approval queue renders nothing for someone who can't approve", () => {
    canApprove = false;
    const { container } = withQuery(<ExpenseApprovalQueue />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText(/permission/i)).toBeNull();
  });

  it("the waiting-for-approval view is read-only and says who approves", async () => {
    withQuery(<ExpenseWaitingApprovalDialog expenseId="e1" onOpenChange={() => {}} />);
    expect(await screen.findByText("Vegetables")).toBeInTheDocument();
    expect(screen.getByText("Waiting for owner or manager approval")).toBeInTheDocument();
    expect(screen.getByText("SAR 115.00")).toBeInTheDocument();
    expect(screen.getByText("Wadi")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    // The only actions are closing it (the footer button and the dialog's own close button).
    expect(new Set(screen.getAllByRole("button").map((b) => b.textContent?.trim()))).toEqual(new Set(["Close"]));
  });

  it("the accountant's review list opens that view for approval rows, not the expenses page", () => {
    const source = readFileSync(resolve(process.cwd(), "src/pages/AccountantDashboard.tsx"), "utf8");
    expect(source).toContain('reason === "approval" ? <Button variant="ghost" size="sm" onClick={() => setWaitingExpenseId(e.id)}>');
    expect(source).toContain('approval: t("accountantDashboard.reasons.approval")');
  });

  it("has Arabic for every new label", () => {
    expect(Object.keys(ar.app.expenses.waitingApproval)).toEqual(Object.keys(en.app.expenses.waitingApproval));
  });
});
