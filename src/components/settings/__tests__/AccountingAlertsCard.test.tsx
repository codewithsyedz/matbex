import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";

let settings = { enabled: false, recipientEmail: null as string | null };
let auth = { isOwner: true, isManager: false };
const save = vi.fn(async (input: { enabled: boolean; recipientEmail: string | null }) => input);
const toastError = vi.fn();
vi.mock("@/lib/api/accountingAlerts", () => ({
  getAccountingAlertSettings: async () => settings,
  saveAccountingAlertSettings: (input: { enabled: boolean; recipientEmail: string | null }) => save(input),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ restaurant: { id: "r1" }, ...auth }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: (m: string) => toastError(m) } }));
import { AccountingAlertsCard } from "../AccountingAlertsCard";

const renderCard = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AccountingAlertsCard /></QueryClientProvider>,
);
beforeAll(async () => {
  i18n.addResourceBundle("en", "translation", en, true, true);
  await i18n.changeLanguage("en");
});
beforeEach(() => { settings = { enabled: false, recipientEmail: null }; auth = { isOwner: true, isManager: false }; save.mockClear(); toastError.mockClear(); });
afterEach(cleanup);

describe("AccountingAlertsCard", () => {
  it("is off by default and saves the switch with a trimmed recipient", async () => {
    renderCard();
    const toggle = await screen.findByRole("switch", { name: "Send daily accounting work emails" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    fireEvent.change(screen.getByLabelText("Send to"), { target: { value: "  books@example.test " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ restaurantId: "r1", enabled: true, recipientEmail: "books@example.test" }));
  });

  it("won't switch on without a recipient", async () => {
    renderCard();
    fireEvent.click(await screen.findByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(toastError).toHaveBeenCalledWith("Enter the email address to send alerts to");
    expect(save).not.toHaveBeenCalled();
  });

  it("is read-only for accountants", async () => {
    auth = { isOwner: false, isManager: false };
    settings = { enabled: true, recipientEmail: "books@example.test" };
    renderCard();
    expect(await screen.findByRole("switch")).toBeDisabled();
    expect(screen.getByLabelText("Send to")).toHaveValue("books@example.test");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByText("Only an owner or manager can change this.")).toBeInTheDocument();
  });
});

describe("accountant dashboard text", () => {
  const source = readFileSync(resolve(__dirname, "../../../pages/AccountantDashboard.tsx"), "utf8");
  it("has no inline English/Arabic pairs, hard-coded restaurant or address", () => {
    expect(source).not.toMatch(/\bL\(/);
    expect(source).not.toContain("fe1a4d9e");
    expect(source).not.toContain("dev@matbex.com");
  });
  it("uses only keys that exist in English and Arabic", () => {
    const has = (dict: unknown, key: string) => {
      const parts = key.split(".");
      const leaf = parts.pop()!;
      const node = parts.reduce<Record<string, unknown> | undefined>((n, p) => n?.[p] as Record<string, unknown> | undefined, dict as Record<string, unknown>);
      return !!node && (leaf in node || `${leaf}_other` in node);
    };
    const keys = [...source.matchAll(/t\("(accountantDashboard\.[\w.]+)"/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(40);
    for (const k of keys) {
      expect(has(en, k), `en ${k}`).toBe(true);
      expect(has(ar, k), `ar ${k}`).toBe(true);
    }
  });
});
