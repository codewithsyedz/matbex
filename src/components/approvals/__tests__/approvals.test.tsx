import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";
import { NAV_GROUPS, HIDDEN_FINANCE_ROUTES } from "@/lib/navigation";
import { buildCrumbs } from "@/lib/routeLabels";

let count: { journals: number; expenses: number; total: number } | null = null;
vi.mock("@/hooks/useApprovalCount", () => ({ useApprovalCount: () => ({ canApprove: count !== null, count, refetch: vi.fn() }) }));
import { ApprovalsWaitingBanner } from "../ApprovalsWaitingBanner";

beforeAll(async () => {
  i18n.addResourceBundle("en", "translation", en, true, true);
  await i18n.changeLanguage("en");
});
afterEach(cleanup);
const banner = () => render(<MemoryRouter><ApprovalsWaitingBanner /></MemoryRouter>);

describe("approvals banner on the owner and manager dashboard", () => {
  it("shows the count and links to the inbox", () => {
    count = { journals: 2, expenses: 1, total: 3 };
    banner();
    expect(screen.getByText("3 approvals waiting")).toBeInTheDocument();
    expect(screen.getByText("2 journal entries · 1 expense waiting for approval")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Review approvals" }).getAttribute("href")).toBe("/accounting/approvals");
  });

  it("shows nothing when nothing waits, or for people who can't approve", () => {
    count = { journals: 0, expenses: 0, total: 0 };
    expect(banner().container).toBeEmptyDOMElement();
    cleanup();
    count = null;
    expect(banner().container).toBeEmptyDOMElement();
  });
});

describe("approvals in the sidebar", () => {
  const item = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.url === "/accounting/approvals");

  it("is a sidebar item with the approvals badge, hidden from accountants", () => {
    expect(item).toMatchObject({ title: "Approvals", badge: "approvals", accountantAllowed: false });
    expect("/accounting/approvals" in HIDDEN_FINANCE_ROUTES).toBe(false);
    expect(buildCrumbs("/accounting/approvals").map((c) => c.label)).toEqual(["Dashboard", "Approvals"]);
  });

  it("uses singular and plural forms for each count", async () => {
    const { approvalBreakdown } = await import("../approvalBreakdown");
    const t = i18n.getFixedT("en");
    expect(approvalBreakdown(t, { journals: 1, expenses: 0 })).toBe("1 journal entry · 0 expenses waiting for approval");
    expect(approvalBreakdown(t, { journals: 3, expenses: 1 })).toBe("3 journal entries · 1 expense waiting for approval");
    i18n.addResourceBundle("ar", "translation", ar, true, true);
    for (const n of [0, 1, 2, 5, 11, 100]) {
      expect(approvalBreakdown(i18n.getFixedT("ar"), { journals: n, expenses: n })).toBe(`القيود: ${n} · المصروفات: ${n} بانتظار الموافقة`);
    }
  });

  it("has Arabic for every label", () => {
    const base = (keys: string[]) => [...new Set(keys.map((k) => k.replace(/_(zero|one|two|few|many|other)$/, "")))].sort();
    expect(base(Object.keys(ar.app.approvals))).toEqual(base(Object.keys(en.app.approvals)));
    expect(typeof ar.productNav.Approvals).toBe("string");
  });
});
