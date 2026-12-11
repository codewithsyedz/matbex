import { act, render, screen, waitFor } from "@testing-library/react";
import { useTranslation } from "react-i18next";
import { describe, expect, it } from "vitest";
import i18n from "@/i18n";

// Locale files load lazily (src/i18n/config.ts). Switching language must redraw the page once the
// new language's file arrives, not only after a reload.
function Title() {
  const { t } = useTranslation();
  return <h1>{t("accountantDashboard.title")}</h1>;
}

describe("switching language", () => {
  it("shows the new language's text once its file loads, and switches back", async () => {
    await act(() => i18n.changeLanguage("en"));
    render(<Title />);
    await waitFor(() => expect(screen.getByRole("heading")).toHaveTextContent("Accountant dashboard"));

    await act(() => i18n.changeLanguage("ar"));
    await waitFor(() => expect(screen.getByRole("heading")).toHaveTextContent("لوحة المحاسب"));
    expect(document.documentElement.dir).toBe("rtl");

    await act(() => i18n.changeLanguage("en"));
    await waitFor(() => expect(screen.getByRole("heading")).toHaveTextContent("Accountant dashboard"));
  });
});
