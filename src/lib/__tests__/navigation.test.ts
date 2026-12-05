import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  HIDDEN_FINANCE_ROUTES,
  NAV_GROUPS,
  STARTER_NAV_GROUPS,
  productNavKey,
  translateNavGroups,
} from "@/lib/navigation";
import { buildCrumbs } from "@/lib/routeLabels";
import en from "@/i18n/locales/en.json";
import ar from "@/i18n/locales/ar.json";

const routesSource = readFileSync(resolve(process.cwd(), "src/components/AnimatedRoutes.tsx"), "utf8");
const routes = new Set([...routesSource.matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]));
const navUrls = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.url));

describe("sidebar coverage", () => {
  const financeRoutes = [...routes].filter((r) => /^\/(reports|accounting)(\/|$)/.test(r));

  it("finds the finance routes", () => {
    expect(financeRoutes.length).toBeGreaterThan(40);
  });

  it.each(financeRoutes)("%s is in the nav or explicitly hidden, not both", (route) => {
    expect(Number(navUrls.includes(route)) + Number(route in HIDDEN_FINANCE_ROUTES)).toBe(1);
  });

  it("lists only real routes, once each", () => {
    expect(navUrls.filter((url) => !routes.has(url))).toEqual([]);
    expect(new Set(navUrls).size).toBe(navUrls.length);
    expect(Object.keys(HIDDEN_FINANCE_ROUTES).filter((r) => !routes.has(r))).toEqual([]);
  });
});

describe("nav translations", () => {
  const groups = [...STARTER_NAV_GROUPS, ...NAV_GROUPS];
  const keys = [
    ...new Set(
      groups.flatMap((g) => [
        `productNav.${g.label}`,
        ...g.items.flatMap((i) => [productNavKey(i), ...(i.section ? [`productNav.${i.section}`] : [])]),
      ]),
    ),
  ];
  const lookup = (locale: unknown, key: string) =>
    key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], locale);

  it.each(keys)("%s exists in English and Arabic and is a valid i18next key", (key) => {
    expect(key).not.toContain(":");
    expect(typeof lookup(en, key)).toBe("string");
    expect(typeof lookup(ar, key)).toBe("string");
  });

  it("translates group labels, titles and sub-menus", () => {
    const [group] = translateNavGroups(
      [{ label: "Books", items: [{ ...NAV_GROUPS[0].items[0], title: "X", titleKey: undefined, section: "Setup" }] }],
      (key) => `t:${key}`,
    );
    expect(group.label).toBe("t:productNav.Books");
    expect(group.items[0].title).toBe("t:productNav.X");
    expect(group.items[0].section).toBe("t:productNav.Setup");
  });
});

describe("buildCrumbs", () => {
  const trail = (path: string) => buildCrumbs(path).map((c) => c.label);

  it("puts a page under its sidebar group", () => {
    expect(trail("/reports/trial-balance")).toEqual(["Dashboard", "Reports", "Trial Balance"]);
    expect(trail("/accounting/card-settlement-clearing")).toEqual([
      "Dashboard",
      "Close the month",
      "Card Settlement Clearing",
    ]);
  });

  it("does not link the group, and marks only the last crumb", () => {
    const crumbs = buildCrumbs("/reports/ap-aging");
    expect(crumbs.map((c) => c.href)).toEqual(["/dashboard", null, "/reports/ap-aging"]);
    expect(crumbs.map((c) => c.isLast)).toEqual([false, false, true]);
  });

  it("skips a group named like its page, and Home", () => {
    expect(trail("/reports")).toEqual(["Dashboard", "Reports"]);
    expect(trail("/finance-dashboard")).toEqual(["Dashboard", "Finance Dashboard"]);
    expect(trail("/dashboard")).toEqual(["Dashboard"]);
  });

  it("keeps detail segments under their sidebar page", () => {
    expect(trail("/customers/42/statement")).toEqual([
      "Dashboard",
      "Sales & Customers",
      "Customers",
      "Details",
      "Statement",
    ]);
  });

  it("follows the path for pages outside the sidebar", () => {
    expect(trail("/some-page/vat")).toEqual(["Dashboard", "Some Page", "VAT"]);
  });
});
