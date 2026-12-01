import { NAV_GROUPS, productNavKey } from "@/lib/navigation";

/**
 * Human labels for breadcrumb segments of pages that are not in the sidebar.
 * Sidebar pages take their label and section from NAV_GROUPS (see buildCrumbs).
 *
 * Keys are full pathnames (preferred) or single path segments (fallback).
 * Anything not listed falls back to a title-cased version of the segment,
 * so new routes still render a sensible crumb without an entry here.
 */
export const ROUTE_LABELS: Record<string, string> = {
  // sections (first segment)
  reports: "Reports",
  accounting: "Accounting",
  expenses: "Expenses",
  inventory: "Inventory",
  admin: "Administration",
  settings: "Settings",
  debug: "Diagnostics",

  // leaf routes
  "/vat-return": "VAT Return",
  "/coa": "Chart of Accounts",
};

const ACRONYMS = new Set(["vat", "pos", "ap", "ar", "coa", "cogs", "kpi", "seo", "pnl", "dlq", "bnpl"]);

export function labelForSegment(segment: string): string {
  const lower = segment.toLowerCase();
  if (ROUTE_LABELS[lower]) return ROUTE_LABELS[lower];
  return segment
    .split("-")
    .map((w) => (ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

export interface Crumb {
  label: string;
  /** Translation key; `label` is the English fallback. */
  labelKey: string;
  /** null for a sidebar group, which has no page of its own. */
  href: string | null;
  isLast: boolean;
}

/** The sidebar page a pathname belongs to: itself, or the closest parent page. */
function findNavPage(pathname: string) {
  let best: { group: string; item: (typeof NAV_GROUPS)[number]["items"][number] } | null = null;
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      const matches = pathname === item.url || pathname.startsWith(`${item.url}/`);
      if (matches && (!best || item.url.length > best.item.url.length)) best = { group: group.label, item };
    }
  }
  return best;
}

/**
 * Breadcrumb trail for a pathname, always rooted at Dashboard. Sidebar pages follow the sidebar:
 * Dashboard > group > page > detail segments. Other pages follow their path.
 */
export function buildCrumbs(pathname: string): Crumb[] {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 0) return [];

  const crumbs: Crumb[] = [];
  if (segments[0] !== "dashboard") {
    crumbs.push({ label: "Dashboard", labelKey: "routes./dashboard", href: "/dashboard", isLast: false });
  }

  const page = findNavPage(path);
  let href = "";
  if (page) {
    // "Home" adds nothing to a trail that starts at Dashboard, nor does a group named like its page.
    if (page.group !== "Home" && page.group !== page.item.title) {
      crumbs.push({ label: page.group, labelKey: `productNav.${page.group}`, href: null, isLast: false });
    }
    crumbs.push({ label: page.item.title, labelKey: productNavKey(page.item), href: page.item.url, isLast: false });
    href = page.item.url;
  }

  for (const seg of path.slice(href.length).split("/").filter(Boolean)) {
    href += `/${seg}`;
    // Skip opaque ids (uuid / numeric) — they add noise, not navigation.
    const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(seg) || /^\d+$/.test(seg);
    crumbs.push({
      label: isId ? "Details" : (ROUTE_LABELS[href] ?? labelForSegment(seg)),
      labelKey: `routes.${href}`,
      href,
      isLast: false,
    });
  }

  crumbs[crumbs.length - 1].isLast = true;
  return crumbs;
}
