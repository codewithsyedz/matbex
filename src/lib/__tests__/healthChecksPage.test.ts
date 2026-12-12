import { describe, expect, it } from "vitest";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";
import { NAV_GROUPS, HIDDEN_FINANCE_ROUTES } from "@/lib/navigation";
import { CHECK_PAGES } from "@/lib/api/health";

// COD-28: one Health checks page; the check pages leave the sidebar and open from its cards.
describe("Health checks page", () => {
  it("the sidebar has one Health checks item and no check sub-sections", () => {
    const group = NAV_GROUPS.find((g) => g.label === "Health checks")!;
    expect(group.items.map((i) => i.url)).toEqual(["/reports/health-checks"]);
    const sections = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.section ?? "")).filter((s) => /checks/i.test(s));
    expect(sections).toEqual([]);
  });
  it("every check card opens a page that is still routable and named in both languages", () => {
    for (const [key, url] of Object.entries(CHECK_PAGES)) {
      const inNav = NAV_GROUPS.some((g) => g.items.some((i) => i.url === url));
      expect(inNav || url in HIDDEN_FINANCE_ROUTES, url).toBe(true);
      const items = (en.healthChecks.items as Record<string, { name: string }>);
      expect(items[key]?.name, `en ${key}`).toBeTruthy();
      expect((ar.healthChecks.items as Record<string, { name: string }>)[key]?.name, `ar ${key}`).toBeTruthy();
    }
    expect(Object.keys(CHECK_PAGES)).toHaveLength(15);
  });
});
