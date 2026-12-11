/**
 * App navigation: the sidebar and the breadcrumbs are both built from this file.
 * Every /reports/* and /accounting/* route must be listed here, or in HIDDEN_FINANCE_ROUTES
 * (checked by src/lib/__tests__/navigation.test.ts).
 */
import {
  Inbox,
  Activity,
  ArrowRightLeft,
  BarChart3,
  BookOpen,
  BookOpenCheck,
  Building2,
  CalendarCheck,
  CalendarClock,
  ChefHat,
  CircleDollarSign,
  ClipboardList,
  Clock,
  CloudOff,
  CreditCard,
  FileText,
  Globe,
  History as HistoryIcon,
  Landmark,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  Link2,
  Lock,
  MessageCircle,
  Monitor,
  Package,
  Percent,
  PieChart,
  QrCode,
  Receipt,
  Rocket,
  Scale,
  Settings,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  Soup,
  Tags,
  UserCog,
  Users,
  UsersRound,
  UtensilsCrossed,
  Wallet,
  Webhook,
} from "lucide-react";
import type { ComponentType } from "react";

export interface NavItemDef {
  /** English title, and the productNav translation key unless titleKey or i18nKey is set. */
  title: string;
  /** Full translation key, for titles shared with other screens. */
  titleKey?: string;
  /** productNav key when the title itself can't be one (i18next treats ":" and "." as separators). */
  i18nKey?: string;
  url: string;
  icon: ComponentType<{ className?: string }>;
  /** Default false. */
  cashierAllowed?: boolean;
  /** Default true. */
  accountantAllowed?: boolean;
  /** Default false. */
  ownerOnly?: boolean;
  featureKey?: string;
  flagKey?: string;
  /** Sub-menu inside the module (collapsible); items without one sit at the top of the module. */
  section?: string;
  /** Shows a live count next to the item. */
  badge?: "approvals";
}

export interface NavGroupDef {
  label: string;
  items: NavItemDef[];
}

type Translate = (key: string, options?: { defaultValue?: string }) => string;

export function productNavKey(item: Pick<NavItemDef, "title" | "titleKey" | "i18nKey">): string {
  return item.titleKey ?? `productNav.${item.i18nKey ?? item.title}`;
}

/** Groups with their labels, titles and sub-menus translated. */
export function translateNavGroups(groups: NavGroupDef[], t: Translate): NavGroupDef[] {
  const label = (text: string) => t(`productNav.${text}`, { defaultValue: text });
  return groups.map((group) => ({
    label: label(group.label),
    items: group.items.map((item) => ({
      ...item,
      title: t(productNavKey(item), { defaultValue: item.title }),
      section: item.section ? label(item.section) : undefined,
    })),
  }));
}

export const STARTER_NAV_GROUPS: NavGroupDef[] = [
  {
    label: "Operations",
    items: [
      { title: "Dashboard", titleKey: "nav.dashboard", url: "/dashboard", icon: LayoutDashboard },
      { title: "Record Sale", titleKey: "dashboard.recordSale", url: "/record-sale", icon: ShoppingCart, cashierAllowed: true, accountantAllowed: false },
      { title: "Daily report", url: "/daily-report", icon: Receipt },
      { title: "Shifts", titleKey: "nav.shifts", url: "/shifts", icon: Clock, cashierAllowed: true, accountantAllowed: false },
      { title: "Sales", titleKey: "nav.sales", url: "/sales", icon: Receipt },
      { title: "Menu", titleKey: "nav.menu", url: "/menu", icon: UtensilsCrossed, accountantAllowed: false },
      { title: "Settings", titleKey: "nav.settings", url: "/settings", icon: Settings },
    ],
  },
];

// Grouped by job: each module lists its everyday pages first, then collapsible sub-menus.
export const NAV_GROUPS: NavGroupDef[] = [
  {
    label: "Home",
    items: [
      { title: "Dashboard", titleKey: "nav.dashboard", url: "/dashboard", icon: LayoutDashboard },
      { title: "Approvals", url: "/accounting/approvals", icon: Inbox, accountantAllowed: false, badge: "approvals" },
      { title: "Finance Dashboard", url: "/finance-dashboard", icon: CircleDollarSign, featureKey: "accounting" },
    ],
  },
  {
    label: "Point of Sale",
    items: [
      { title: "Record Sale", titleKey: "dashboard.recordSale", url: "/record-sale", icon: ShoppingCart, cashierAllowed: true, accountantAllowed: false },
      { title: "Shifts", titleKey: "nav.shifts", url: "/shifts", icon: Clock, cashierAllowed: true, accountantAllowed: false, featureKey: "shifts" },
      { title: "Online Orders", url: "/online-orders", icon: ShoppingBag, cashierAllowed: true },
      { title: "Order Manager", url: "/order-manager", icon: ChefHat, cashierAllowed: true, accountantAllowed: false },
      { title: "Kitchen Display", url: "/kds", icon: ChefHat, cashierAllowed: true, accountantAllowed: false },
      { title: "Waiter", url: "/waiter", icon: Soup, cashierAllowed: true, accountantAllowed: false, flagKey: "waiter_app_enabled" },
      { title: "Kiosk", url: "/kiosk", icon: Webhook, cashierAllowed: true, accountantAllowed: false },
      { title: "Offline Sync", url: "/offline-sync", icon: CloudOff, cashierAllowed: true, accountantAllowed: false },
      { title: "Floor Plan", url: "/floor-plan", icon: LayoutGrid, cashierAllowed: true, accountantAllowed: false, section: "Dine-in" },
      { title: "QR Tables", url: "/pos-tables", icon: QrCode, accountantAllowed: false, section: "Dine-in" },
      { title: "Table Bookings", url: "/reservations", icon: CalendarCheck, cashierAllowed: true, accountantAllowed: false, section: "Dine-in" },
      { title: "Table Timeline", url: "/table-timeline", icon: Activity, section: "Dine-in" },
      { title: "Floor Audit Log", url: "/floor-audit-log", icon: HistoryIcon, section: "Dine-in" },
      { title: "Delivery Apps", url: "/aggregators", icon: Webhook, accountantAllowed: false, ownerOnly: true, flagKey: "aggregators_enabled", section: "Delivery" },
      { title: "Riders", url: "/riders", icon: Users, accountantAllowed: false, section: "Delivery" },
      { title: "POS Terminals", url: "/pos-terminals", icon: Monitor, accountantAllowed: false, section: "Devices" },
      { title: "Terminal Branches", url: "/terminal-branch-settings", icon: Monitor, accountantAllowed: false, section: "Devices" },
      { title: "Licensed Devices", url: "/devices", icon: Monitor, accountantAllowed: false, section: "Devices" },
      { title: "Terminal Sync Health", url: "/terminal-sync-health", icon: Activity, section: "Devices" },
      { title: "Terminal Pricing Report", url: "/terminal-pricing-report", icon: Monitor, accountantAllowed: false, section: "Devices" },
      { title: "POS Ack Diagnostics", url: "/reports/pos-ack-diagnostics", icon: Activity, section: "Devices" },
    ],
  },
  {
    label: "Sales & Customers",
    items: [
      { title: "Sales", titleKey: "nav.sales", url: "/sales", icon: Receipt },
      { title: "Sales Analytics", url: "/sales/analytics", icon: BarChart3 },
      { title: "Customers", titleKey: "nav.customers", url: "/customers", icon: UsersRound },
      { title: "Customer Aging", url: "/reports/customer-aging", icon: UsersRound },
      { title: "Settlements", url: "/settlements", icon: FileText },
      { title: "Loyalty", url: "/loyalty", icon: PieChart, accountantAllowed: false },
      { title: "Sales Breakdown by Item", titleKey: "app.salesItemBreakdown.title", url: "/reports/sales-item-breakdown", icon: BarChart3, section: "Sales reports" },
      { title: "Sales Journal", titleKey: "app.salesJournal.title", url: "/reports/sales-journal", icon: BarChart3, section: "Sales reports" },
      { title: "Cash & Card Analysis", titleKey: "app.cashCard.title", url: "/reports/cash-card", icon: BarChart3, section: "Sales reports" },
      { title: "Card Sales by Branch", url: "/reports/card-sales-by-branch", icon: CreditCard, section: "Sales reports" },
      { title: "Kitchen Report", url: "/kds-report", icon: BarChart3, section: "Sales reports" },
      { title: "Channel P&L", url: "/channel-pnl", icon: PieChart, flagKey: "channel_pnl_enabled", section: "Sales reports" },
    ],
  },
  {
    label: "Menu & Inventory",
    items: [
      { title: "Menu", titleKey: "nav.menu", url: "/menu", icon: UtensilsCrossed, accountantAllowed: false, featureKey: "menu" },
      { title: "Recipes", url: "/recipes", icon: ChefHat, accountantAllowed: false, featureKey: "menu" },
      { title: "Inventory", titleKey: "nav.inventory", url: "/inventory", icon: Package, featureKey: "inventory" },
      { title: "COGS", titleKey: "nav.cogs", url: "/cogs", icon: PieChart, featureKey: "cogs" },
      { title: "Inventory Audit", url: "/inventory-audit", icon: Activity, featureKey: "inventory", section: "Controls" },
      { title: "COGS True-up", url: "/cogs-trueup", icon: Scale, featureKey: "cogs", section: "Controls" },
      { title: "Account Mappings", url: "/ingredient-mappings", icon: Tags, ownerOnly: true, featureKey: "accounting", section: "Controls" },
    ],
  },
  {
    label: "Money out",
    items: [
      { title: "Expenses", titleKey: "nav.expenses", url: "/expenses", icon: Wallet },
      { title: "Pending VAT Split", url: "/expenses/pending-vat-split", icon: Percent },
      { title: "Supplier Ledger", url: "/reports/supplier-ledger", icon: BookOpen, featureKey: "accounting" },
      { title: "AP Aging", url: "/reports/ap-aging", icon: Layers, featureKey: "accounting" },
    ],
  },
  {
    label: "Close the month",
    items: [
      { title: "Day-End Status", url: "/reports/day-end-status", icon: CalendarCheck, featureKey: "accounting" },
      { title: "Bank Reconciliation", url: "/accounting/bank-reconciliation", icon: Landmark, featureKey: "accounting" },
      { title: "Card Settlement Clearing", url: "/accounting/card-settlement-clearing", icon: CreditCard, featureKey: "accounting" },
      { title: "Daily Overhead Closing", url: "/accounting/daily-overhead", icon: Lock, featureKey: "accounting" },
      { title: "VAT Return", url: "/reports/vat-return", icon: Percent },
    ],
  },
  {
    label: "Reports",
    items: [
      { title: "Reports", titleKey: "nav.reports", url: "/reports", icon: BarChart3 },
      { title: "Profit & Loss Statement", titleKey: "app.profitLoss.title", url: "/reports/profit-loss", icon: PieChart, featureKey: "accounting" },
      { title: "Balance Sheet", url: "/reports/balance-sheet", icon: BookOpenCheck, featureKey: "accounting" },
      { title: "Cash Flow", url: "/reports/cash-flow", icon: Scale, featureKey: "accounting" },
      { title: "Trial Balance", url: "/reports/trial-balance", icon: Scale, featureKey: "accounting" },
      { title: "Financial Statements", titleKey: "app.financialStatements.title", url: "/reports/financial-statements", icon: LayoutGrid, featureKey: "accounting" },
      { title: "Branch Ledger", url: "/reports/branch-ledger", icon: Scale },
      { title: "VAT Audit", url: "/reports/vat-audit", icon: Percent },
      { title: "Asset Depreciation", url: "/reports/depreciation", icon: Building2, featureKey: "accounting" },
    ],
  },
  {
    label: "Books",
    items: [
      { title: "Accounting", titleKey: "nav.accounting", url: "/accounting", icon: CircleDollarSign, featureKey: "accounting" },
      { title: "Fixed Assets", url: "/accounting/fixed-assets", icon: Building2, featureKey: "accounting" },
      { title: "Owner Capital", url: "/accounting/owner-capital", icon: Wallet, featureKey: "accounting" },
      { title: "Owner capital: statement match", i18nKey: "Owner capital statement match", url: "/accounting/capital-statement-match", icon: Link2, featureKey: "accounting" },
      { title: "Projects", url: "/accounting/projects", icon: Building2, featureKey: "accounting" },
      { title: "Installments (BNPL)", url: "/accounting/installments", icon: CalendarClock, featureKey: "accounting", section: "Installments" },
      { title: "BNPL Reporting", url: "/accounting/bnpl-report", icon: CalendarClock, featureKey: "accounting", section: "Installments" },
      { title: "Ledger Mapping", url: "/reports/ledger-mapping", icon: ArrowRightLeft, featureKey: "accounting", section: "Setup" },
      { title: "CoA Migration", url: "/accounting/coa-migration", icon: ArrowRightLeft, featureKey: "accounting", section: "Setup" },
    ],
  },
  {
    label: "Health checks",
    items: [
      { title: "Sale Posting Monitor", url: "/reports/sale-posting-monitor", icon: Activity, section: "Sales checks" },
      { title: "Daily Reconciliation", url: "/reports/daily-reconciliation", icon: Activity, section: "Sales checks" },
      { title: "Price Reconciliation", url: "/reports/price-reconciliation", icon: Scale, section: "Sales checks" },
      { title: "Supplier AP Reconciliation", url: "/reports/supplier-ap-reconciliation", icon: Scale, featureKey: "accounting", section: "Supplier checks" },
      { title: "Supplier AP Head Audit", url: "/reports/supplier-ap-head-audit", icon: HistoryIcon, featureKey: "accounting", section: "Supplier checks" },
      { title: "AP Audit Trail", url: "/reports/ap-audit-trail", icon: HistoryIcon, featureKey: "accounting", section: "Supplier checks" },
      { title: "Expense Ledger Reconciliation", url: "/reports/expense-ledger-reconciliation", icon: Scale, featureKey: "accounting", section: "Supplier checks" },
      { title: "Invoice Ledger Reconciliation", url: "/reports/invoice-ledger-reconciliation", icon: Scale, featureKey: "accounting", section: "Supplier checks" },
      { title: "Reversal Audit", url: "/reports/reversal-audit", icon: HistoryIcon, featureKey: "accounting", section: "Ledger checks" },
      { title: "Posting Rule Audit", url: "/accounting/posting-rule-audit", icon: ShieldAlert, featureKey: "accounting", section: "Ledger checks" },
      { title: "Overhead Audit", url: "/reports/overhead-audit", icon: Scale, section: "Ledger checks" },
      { title: "Overhead Reconciliation", url: "/reports/overhead-reconciliation", icon: Scale, featureKey: "accounting", section: "Ledger checks" },
      { title: "Installment Reconciliation", url: "/accounting/installment-reconciliation", icon: Scale, featureKey: "accounting", section: "Ledger checks" },
    ],
  },
  {
    label: "Compliance",
    items: [
      { title: "ZATCA Invoices", url: "/accounting/zatca-invoices", icon: BarChart3 },
      { title: "ZATCA Compliance", url: "/zatca-compliance", icon: ShieldCheck },
      { title: "ZATCA Provider Application", url: "/accounting/zatca-provider", icon: BarChart3, accountantAllowed: false, ownerOnly: true },
      { title: "Balady & Compliance", url: "/compliance", icon: ShieldCheck },
    ],
  },
  {
    label: "Team & Payroll",
    items: [
      { title: "Team", url: "/team", icon: Users, accountantAllowed: false },
      { title: "Staff & Payroll", titleKey: "nav.staff", url: "/staff", icon: UserCog, accountantAllowed: false, featureKey: "payroll" },
      { title: "Salary Calendar", url: "/staff/salary-calendar", icon: CalendarClock, featureKey: "payroll" },
      { title: "Payroll Journal", url: "/staff/payroll-journal", icon: BookOpenCheck, featureKey: "payroll" },
      { title: "Fines & Deductions History", url: "/staff/fines-history", icon: Scale, featureKey: "payroll" },
      { title: "Chat", titleKey: "nav.chat", url: "/chat", icon: MessageCircle, cashierAllowed: true, featureKey: "chat" },
    ],
  },
  {
    label: "Online Presence",
    items: [
      { title: "Web Builder", titleKey: "nav.webBuilder", url: "/web-builder", icon: Globe, accountantAllowed: false, featureKey: "web_builder" },
      { title: "SEO Diagnostics", url: "/reports/seo-diagnostics", icon: Globe, accountantAllowed: false, ownerOnly: true },
    ],
  },
  {
    label: "Settings",
    items: [
      { title: "Settings", titleKey: "nav.settings", url: "/settings", icon: Settings },
      { title: "Billing", titleKey: "nav.billing", url: "/billing", icon: CreditCard },
      { title: "Audit Logs", titleKey: "nav.auditLogs", url: "/audit-logs", icon: ClipboardList, ownerOnly: true },
      { title: "Migration", url: "/migration", icon: Rocket, accountantAllowed: false },
    ],
  },
];

/** Finance routes that are deliberately not in the sidebar, with the reason. */
export const HIDDEN_FINANCE_ROUTES: Record<string, string> = {
  "/accounting/close": "Redirects to Period Close until the Close page lands (COD-17)",
};
