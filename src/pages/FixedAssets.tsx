import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { format, startOfMonth, subMonths } from "date-fns";
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  Download,
  Landmark,
  Plus,
  Settings2,
  TrendingDown,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { BranchScopeSelector } from "@/components/branches/BranchScopeSelector";
import { useBranch } from "@/contexts/BranchContext";
import { useCurrency } from "@/hooks/useCurrency";
import { useChartOfAccounts } from "@/hooks/useChartOfAccounts";
import { useOwnerCapital } from "@/hooks/useOwnerCapital";
import { useFixedAssets } from "@/hooks/useFixedAssets";
import type { DisposalType, SettlementMethod } from "@/hooks/useFixedAssets";
import { useProjects } from "@/hooks/useProjects";
import { exportToCSV } from "@/lib/exportUtils";
import { toast } from "sonner";
import { usePermissions } from "@/contexts/PermissionsContext";
import { AssetClassTemplates } from "@/components/accounting/AssetClassTemplates";
import { InvoiceActions } from "@/components/accounting/InvoiceActions";
import {
  clearCapexHandoff,
  readCapexHandoff,
  resolveCapexHandoff,
  type CapexHandoff,
} from "@/lib/capexHandoff";
import { db } from "@/integrations/db/client";

export default function FixedAssets() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { branches, activeBranchId, pinnedBranchId } = useBranch();
  const scopedBranchId = pinnedBranchId ?? activeBranchId ?? null;
  const { isOwner, isManager, isAccountant } = usePermissions();
  const canManageClasses = isOwner || isManager || isAccountant;
  const { format: money } = useCurrency();
  const { accounts: coa } = useChartOfAccounts();
  const { summaries: capitalAccounts } = useOwnerCapital({ branchId: scopedBranchId });

  /** Invoices attached to installment purchases, keyed by the asset they created. */
  const { data: assetInvoices = {} } = useQuery({
    queryKey: ["installment-asset-invoices"],
    queryFn: async () => {
      const { data, error } = await (db as any)
        .from("installment_plans")
        .select("asset_id, invoice_url, description")
        .not("asset_id", "is", null)
        .not("invoice_url", "is", null);
      if (error) throw error;
      const map: Record<string, { url: string; description: string }> = {};
      (data ?? []).forEach((r: any) => {
        map[r.asset_id] = { url: r.invoice_url, description: r.description };
      });
      return map;
    },
    staleTime: 120_000,
  });

  const {
    settings,
    threshold,
    classes,
    allClasses,
    summaries,
    depreciation,
    runs,
    disposals,
    totals,
    isLoading,
    needsSetup,
    bootstrap,
    saveSettings,
    saveClass,
    copyClassesToBranch,
    deleteBranchClass,
    recordPurchase,
    postDepreciation,
    disposeAsset,
    settleDisposal,
  } = useFixedAssets({ branchId: scopedBranchId });

  const [tab, setTab] = useState("register");

  const branchName = (id: string | null | undefined) =>
    id ? branches.find((b) => b.id === id)?.name ?? t("fixedAssets.unknownBranch") : t("fixedAssets.allBranches");

  const cashAccounts = useMemo(
    () =>
      (coa ?? []).filter(
        (a: any) => a.account_type === "asset" && a.is_active && String(a.account_code) < "1100",
      ),
    [coa],
  );
  const expenseAccounts = useMemo(
    () => (coa ?? []).filter((a: any) => a.account_type === "expense" && a.is_active),
    [coa],
  );

  // ---- Settings -------------------------------------------------------
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [thresholdInput, setThresholdInput] = useState("");
  const [autoExpense, setAutoExpense] = useState(true);
  const [defaultLife, setDefaultLife] = useState("60");
  const [defaultExpenseAccount, setDefaultExpenseAccount] = useState("");
  const [autoPost, setAutoPost] = useState(true);
  const [autoPostDay, setAutoPostDay] = useState("1");

  const openSettings = () => {
    setThresholdInput(String(settings?.capitalization_threshold ?? 1500));
    setAutoExpense(settings?.auto_expense_below_threshold ?? true);
    setDefaultLife(String(settings?.default_useful_life_months ?? 60));
    setDefaultExpenseAccount(settings?.default_expense_account_id ?? "");
    setAutoPost(settings?.auto_post_enabled ?? true);
    setAutoPostDay(String(settings?.auto_post_day ?? 1));
    setSettingsOpen(true);
  };

  const submitSettings = async () => {
    const value = Number(thresholdInput);
    if (!(value >= 0)) {
      toast.error(t("fixedAssets.toast.thresholdInvalid"));
      return;
    }
    try {
      const day = Math.min(Math.max(Number(autoPostDay) || 1, 1), 28);
      await saveSettings.mutateAsync({
        capitalizationThreshold: value,
        autoExpenseBelowThreshold: autoExpense,
        defaultUsefulLifeMonths: Number(defaultLife) || 60,
        defaultExpenseAccountId: defaultExpenseAccount || null,
        autoPostEnabled: autoPost,
        autoPostDay: day,
      });
      toast.success(t("fixedAssets.toast.policySaved"));
      setSettingsOpen(false);
    } catch (e: any) {
      toast.error(e.message || t("fixedAssets.toast.policyFailed"));
    }
  };

  // ---- Record purchase -------------------------------------------------
  const [purchaseOpen, setPurchaseOpen] = useState(false);
  const [name, setName] = useState("");
  const [cost, setCost] = useState("");
  const [classId, setClassId] = useState("");
  const [purchaseDate, setPurchaseDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [supplier, setSupplier] = useState("");
  const [funding, setFunding] = useState<"company" | "partner" | "credit">("company");
  const [paymentAccount, setPaymentAccount] = useState("");
  const [capitalAccount, setCapitalAccount] = useState("");
  const [expenseAccount, setExpenseAccount] = useState("");
  const [life, setLife] = useState("");
  const [salvage, setSalvage] = useState("0");
  const [vatRate, setVatRate] = useState("15");
  const [vatIncluded, setVatIncluded] = useState(true);
  const [assetTag, setAssetTag] = useState("");
  const [purchaseNotes, setPurchaseNotes] = useState("");
  const [override, setOverride] = useState<"auto" | "capitalize" | "expense">("auto");
  const [projectId, setProjectId] = useState("none");
  const { projects: projectList } = useProjects();

  // ---- Hand-off from a blocked expense ---------------------------------
  const [capexHandoff, setCapexHandoff] = useState<CapexHandoff | null>(null);

  useEffect(() => {
    const handoff = readCapexHandoff();
    if (!handoff) return;
    setCapexHandoff(handoff);
    if (handoff.status !== "pending") return;
    const d = handoff.draft ?? {};
    if (d.description) setName(d.description);
    if (d.amount) setCost(d.amount);
    if (d.expenseDate) setPurchaseDate(d.expenseDate);
    if (d.supplierName) setSupplier(d.supplierName);
    if (d.vatRatePercent) {
      setVatRate(d.vatRatePercent);
      setVatIncluded(d.vatInclusive ?? true);
    }
    if (handoff.link?.projectId) setProjectId(handoff.link.projectId);
    setPurchaseOpen(true);
  }, []);

  const returnToExpense = () => {
    const path = capexHandoff?.returnPath || "/expenses";
    navigate(path);
  };

  const grossCost = Number(cost) || 0;
  const rate = (Number(vatRate) || 0) / 100;
  const netCost = useMemo(() => {
    if (!grossCost) return 0;
    if (rate > 0 && vatIncluded) return Math.round((grossCost / (1 + rate)) * 100) / 100;
    return Math.round(grossCost * 100) / 100;
  }, [grossCost, rate, vatIncluded]);
  const vatAmount = useMemo(() => {
    if (!grossCost || rate <= 0) return 0;
    return vatIncluded
      ? Math.round((grossCost - netCost) * 100) / 100
      : Math.round(grossCost * rate * 100) / 100;
  }, [grossCost, rate, vatIncluded, netCost]);

  const willCapitalize = useMemo(() => {
    if (override === "capitalize") return true;
    if (override === "expense") return false;
    if (settings && !settings.auto_expense_below_threshold) return true;
    return netCost >= threshold;
  }, [override, settings, netCost, threshold]);

  const selectedClass = classes.find((c) => c.id === classId) ?? classes[0];
  const effectiveLife =
    Number(life) || selectedClass?.useful_life_months || settings?.default_useful_life_months || 60;

  const resetPurchase = () => {
    setName("");
    setCost("");
    setSupplier("");
    setAssetTag("");
    setPurchaseNotes("");
    setLife("");
    setSalvage("0");
    setOverride("auto");
  };

  const submitPurchase = async () => {
    if (!name.trim() || !(grossCost > 0)) {
      toast.error(t("fixedAssets.toast.itemRequired"));
      return;
    }
    if (funding === "partner" && !capitalAccount) {
      toast.error(t("fixedAssets.toast.partnerRequired"));
      return;
    }
    try {
      const result = await recordPurchase.mutateAsync({
        name: name.trim(),
        cost: grossCost,
        classId: classId || null,
        branchId: scopedBranchId,
        purchaseDate,
        supplierName: supplier.trim() || null,
        fundingSource: funding,
        paymentAccountId: funding === "company" ? paymentAccount || null : null,
        capitalAccountId: funding === "partner" ? capitalAccount : null,
        expenseAccountId: expenseAccount || null,
        usefulLifeMonths: Number(life) || null,
        salvageValue: Number(salvage) || 0,
        vatRate: Number(vatRate) || 0,
        priceIncludesVat: vatIncluded,
        assetTag: assetTag.trim() || null,
        notes: purchaseNotes.trim() || null,
        forceCapitalize: override === "capitalize",
        forceExpense: override === "expense",
        projectId: projectId !== "none" ? projectId : null,
      });
      toast.success(
        result.decision === "capitalized"
          ? t("fixedAssets.toast.capitalized", { amount: money(Number(result.net_amount)) })
          : t("fixedAssets.toast.expensed", { amount: money(Number(result.net_amount)) }),
      );
      if (capexHandoff?.status === "pending") {
        const resolved = resolveCapexHandoff({
          kind: result.decision === "capitalized" ? "capitalized" : "expensed",
          assetId: result.asset_id,
          assetName: name.trim(),
          amount: Number(result.net_amount),
        });
        setCapexHandoff(resolved);
      }
      setPurchaseOpen(false);
      resetPurchase();
    } catch (e: any) {
      toast.error(e.message || t("fixedAssets.toast.purchaseFailed"));
    }
  };

  // ---- Depreciation ----------------------------------------------------
  const [depMonth, setDepMonth] = useState(format(startOfMonth(subMonths(new Date(), 1)), "yyyy-MM"));

  const runDepreciation = async () => {
    try {
      const result = await postDepreciation.mutateAsync({
        periodMonth: `${depMonth}-01`,
        branchId: scopedBranchId,
      });
      if (!result.assets) {
        toast.info(t("fixedAssets.toast.nothingToDepreciate"));
      } else {
        toast.success(t("fixedAssets.toast.depreciationPosted", { count: Number(result.assets), amount: money(Number(result.amount)) }));
      }
    } catch (e: any) {
      toast.error(e.message || t("fixedAssets.toast.depreciationFailed"));
    }
  };

  // ---- Disposal --------------------------------------------------------
  const [disposeId, setDisposeId] = useState<string | null>(null);
  const [disposalDate, setDisposalDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [disposalType, setDisposalType] = useState<DisposalType>("sale");
  const [proceeds, setProceeds] = useState("0");
  const [disposalVat, setDisposalVat] = useState("0");
  const [settlementMethod, setSettlementMethod] = useState<SettlementMethod>("cash");
  const [proceedsAccount, setProceedsAccount] = useState("");
  const [counterparty, setCounterparty] = useState("");
  const [disposalRef, setDisposalRef] = useState("");
  const [disposalNotes, setDisposalNotes] = useState("");
  const disposingAsset = summaries.find((s) => s.id === disposeId) ?? null;
  const isSaleDisposal = disposalType === "sale" || disposalType === "trade_in";
  const disposalProceeds = isSaleDisposal ? Number(proceeds) || 0 : 0;

  const openDisposal = (assetId: string) => {
    setDisposeId(assetId);
    setDisposalType("sale");
    setProceeds("0");
    setDisposalVat("0");
    setSettlementMethod("cash");
    setProceedsAccount("");
    setCounterparty("");
    setDisposalRef("");
    setDisposalNotes("");
    setDisposalDate(format(new Date(), "yyyy-MM-dd"));
  };

  const submitDisposal = async () => {
    if (!disposeId) return;
    if (isSaleDisposal && disposalProceeds > 0 && settlementMethod === "none") {
      toast.error(t("fixedAssets.toast.settlementRequired"));
      return;
    }
    try {
      const result = await disposeAsset.mutateAsync({
        assetId: disposeId,
        disposalDate,
        disposalType,
        proceeds: disposalProceeds,
        vatAmount: isSaleDisposal ? Number(disposalVat) || 0 : 0,
        settlementMethod: disposalProceeds > 0 ? settlementMethod : "none",
        settlementAccountId:
          disposalProceeds > 0 && settlementMethod !== "receivable" ? proceedsAccount || null : null,
        counterparty: counterparty.trim() || null,
        reference: disposalRef.trim() || null,
        notes: disposalNotes.trim() || null,
      });
      const gain = Number(result.gain_loss);
      const outcome = gain >= 0
        ? t("fixedAssets.toast.gainOf", { amount: money(gain) })
        : t("fixedAssets.toast.lossOf", { amount: money(Math.abs(gain)) });
      toast.success(
        result.settlement_status === "pending"
          ? t("fixedAssets.toast.disposalPostedPending", { outcome })
          : t("fixedAssets.toast.disposalPosted", { outcome }),
      );
      setDisposeId(null);
    } catch (e: any) {
      toast.error(e.message || t("fixedAssets.toast.disposalFailed"));
    }
  };

  // ---- Disposal settlement --------------------------------------------
  const [settleId, setSettleId] = useState<string | null>(null);
  const [settleDate, setSettleDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [settleAccount, setSettleAccount] = useState("");
  const settlingDisposal = disposals.find((d) => d.id === settleId) ?? null;

  const submitSettlement = async () => {
    if (!settleId) return;
    try {
      const res = await settleDisposal.mutateAsync({
        disposalId: settleId,
        settledOn: settleDate,
        accountId: settleAccount || null,
      });
      toast.success(t("fixedAssets.toast.settlementPosted", { amount: money(Number(res.amount)) }));
      setSettleId(null);
    } catch (e: any) {
      toast.error(e.message || t("fixedAssets.toast.settlementFailed"));
    }
  };

  // ---- Export ----------------------------------------------------------
  const exportRegister = () => {
    exportToCSV({
      headers: [
        "Asset tag",
        "Name",
        "Class",
        "Branch",
        "Acquired",
        "Cost",
        "Life (months)",
        "Monthly depreciation",
        "Accumulated",
        "Net book value",
        "Status",
      ],
      rows: summaries.map((s) => [
        s.asset_tag ?? "-",
        s.name,
        s.className,
        branchName(s.branch_id),
        s.acquisition_date,
        Number(s.cost).toFixed(2),
        String(s.useful_life_months),
        s.monthlyDepreciation.toFixed(2),
        Number(s.accumulated_depreciation).toFixed(2),
        s.netBookValue.toFixed(2),
        s.status,
      ]),
      filename: `Fixed_Assets_${branchName(scopedBranchId).replace(/[^a-zA-Z0-9]+/g, "-")}`,
    });
  };

  return (
    <div className="container mx-auto max-w-7xl py-5 md:py-7 space-y-5 md:space-y-6">
      <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-4 min-h-[56px]">
          <div className="min-w-[240px] flex-1"><h1 className="font-display text-2xl md:text-3xl font-semibold tracking-tight">{t("fixedAssets.fixedAssetRegister")}</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {t("fixedAssets.equipmentAboveTheCapitalizationThreshold")}</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <BranchScopeSelector hint={t("fixedAssets.branchHint")} />
          <Button variant="outline" onClick={openSettings}>
            <Settings2 className="h-4 w-4 me-2" />
            {t("fixedAssets.policy")}</Button>
          <Button variant="outline" onClick={exportRegister} disabled={!summaries.length}>
            <Download className="h-4 w-4 me-2" />
            {t("fixedAssets.export")}</Button>
          <Button onClick={() => setPurchaseOpen(true)}>
            <Plus className="h-4 w-4 me-2" />
            {t("fixedAssets.recordEquipmentPurchase")}</Button>
        </div>
      </div>

      {capexHandoff && (
        <Card className="border-primary/40">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-medium flex items-center gap-2">
              <Landmark className="h-4 w-4 text-primary" />
              {capexHandoff.status === "pending"
                ? t("fixedAssets.continueTheBlockedExpenseHere")
                : t("fixedAssets.purchaseRecordedBackToThe")}
            </CardTitle>
            <CardDescription>
              {capexHandoff.status === "pending"
                ? t("fixedAssets.capexBlocked", { description: capexHandoff.draft?.description || t("fixedAssets.yourExpense") })
                : capexHandoff.resolution?.kind === "capitalized"
                  ? t("fixedAssets.theAssetAndItsLedger")
                  : t("fixedAssets.itFellBelowTheCapitalization")}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {capexHandoff.status === "pending" && (
              <Button onClick={() => setPurchaseOpen(true)}>
                <Plus className="h-4 w-4 me-2" />
                {t("fixedAssets.openPrefilledPurchase")}</Button>
            )}
            <Button variant="outline" onClick={returnToExpense}>
              {t("fixedAssets.returnToTheExpense")}</Button>
            <Button
              variant="ghost"
              onClick={() => {
                clearCapexHandoff();
                setCapexHandoff(null);
              }}
            >
              {t("fixedAssets.dismiss")}</Button>
          </CardContent>
        </Card>
      )}

      {needsSetup && (
        <Card className="border-amber-500/40">
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-medium flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-500" />
              {t("fixedAssets.setUpTheRegister")}</CardTitle>
            <CardDescription>
              {t("fixedAssets.provisionTheAssetAccumulatedDepreciation")}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button onClick={() => bootstrap.mutate()} disabled={bootstrap.isPending}>
              {t("fixedAssets.provisionAccountsAndClasses")}</Button>
          </CardContent>
        </Card>
      )}

      <div className="grid gap-4 grid-cols-2 lg:grid-cols-5">
        <Card>
          <CardHeader className="pb-3">
            <CardDescription className="flex items-center gap-2">
              <Landmark className="h-3.5 w-3.5" /> {t("fixedAssets.capitalizationThreshold")}</CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-xl font-light">{money(threshold)}</p>
            <p className="text-xs text-muted-foreground mt-1">
              {settings?.auto_expense_below_threshold === false
                ? t("fixedAssets.autoExpenseOffEverythingCapitalizes")
                : t("fixedAssets.belowThisGoesToExpense")}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardDescription className="flex items-center gap-2">
              <Building2 className="h-3.5 w-3.5" /> {t("fixedAssets.assetsOnRegister")}</CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-xl font-light">{totals.count}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardDescription>{t("fixedAssets.grossCost")}</CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-xl font-light">{money(totals.cost)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardDescription>{t("fixedAssets.accumulatedDepreciation")}</CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-xl font-light">{money(totals.accumulated)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardDescription className="flex items-center gap-2">
              <TrendingDown className="h-3.5 w-3.5" /> {t("fixedAssets.netBookValue")}</CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-xl font-light">{money(totals.netBookValue)}</p>
            <p className="text-xs text-muted-foreground mt-1">
              {t("fixedAssets.perMonthCharge", { amount: money(totals.monthlyCharge) })}
            </p>
          </CardContent>
        </Card>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="register">{t("fixedAssets.register")}</TabsTrigger>
          <TabsTrigger value="depreciation">{t("fixedAssets.depreciation")}</TabsTrigger>
          <TabsTrigger value="disposals">{t("fixedAssets.disposals")}</TabsTrigger>
          <TabsTrigger value="classes">{t("fixedAssets.classes")}</TabsTrigger>
        </TabsList>

        <TabsContent value="register" className="mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-medium">{t("fixedAssets.assets")}</CardTitle>
              <CardDescription>{branchName(scopedBranchId)}</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("fixedAssets.asset")}</TableHead>
                      <TableHead>{t("fixedAssets.class")}</TableHead>
                      <TableHead>{t("fixedAssets.branch")}</TableHead>
                      <TableHead>{t("fixedAssets.acquired")}</TableHead>
                      <TableHead className="text-end">{t("fixedAssets.cost")}</TableHead>
                      <TableHead className="text-end">{t("fixedAssets.monthly")}</TableHead>
                      <TableHead className="text-end">{t("fixedAssets.accumulated")}</TableHead>
                      <TableHead className="text-end">{t("fixedAssets.netBookValue")}</TableHead>
                      <TableHead>{t("fixedAssets.status")}</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {isLoading && (
                      <TableRow>
                        <TableCell colSpan={10} className="text-center text-sm text-muted-foreground py-8">
                          {t("fixedAssets.loadingAssets")}</TableCell>
                      </TableRow>
                    )}
                    {!isLoading && !summaries.length && (
                      <TableRow>
                        <TableCell colSpan={10} className="text-center text-sm text-muted-foreground py-8">
                          {t("fixedAssets.noCapitalizedAssetsYetBelow")}</TableCell>
                      </TableRow>
                    )}
                    {summaries.map((s) => (
                      <TableRow key={s.id}>
                        <TableCell>
                          <div className="font-medium">{s.name}</div>
                          <div className="text-xs text-muted-foreground">
                            {s.asset_tag ? `${s.asset_tag} · ` : ""}
                            {s.supplier_name ?? t("fixedAssets.noSupplier")}
                          </div>
                        </TableCell>
                        <TableCell className="text-sm">{s.className}</TableCell>
                        <TableCell className="text-sm">{branchName(s.branch_id)}</TableCell>
                        <TableCell className="text-sm">{s.acquisition_date}</TableCell>
                        <TableCell className="text-end">{money(Number(s.cost))}</TableCell>
                        <TableCell className="text-end">{money(s.monthlyDepreciation)}</TableCell>
                        <TableCell className="text-end">
                          {money(Number(s.accumulated_depreciation))}
                        </TableCell>
                        <TableCell className="text-end">{money(s.netBookValue)}</TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              s.status === "active"
                                ? "default"
                                : s.status === "disposed"
                                  ? "outline"
                                  : "secondary"
                            }
                          >
                            {s.status === "fully_depreciated" ? t("fixedAssets.fullyDepreciated") : s.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-end">
                          <div className="flex items-center justify-end gap-1">
                            {assetInvoices[s.id] && (
                              <InvoiceActions
                                path={assetInvoices[s.id].url}
                                fileName={`invoice-${s.asset_tag || s.name}`}
                              />
                            )}
                            {s.status !== "disposed" && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openDisposal(s.id)}
                            >
                              {t("fixedAssets.disposeWriteOff")}</Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="depreciation" className="mt-4 space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-medium flex items-center gap-2">
                <CalendarClock className="h-4 w-4" />
                {t("fixedAssets.automaticMonthlyJob")}</CardTitle>
              <CardDescription>
                {settings?.auto_post_enabled === false
                  ? t("fixedAssets.automaticPostingIsOffDepreciation")
                  : t("fixedAssets.runsDaily", { day: settings?.auto_post_day ?? 1 })}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-6 text-sm">
              <div>
                <p className="text-xs text-muted-foreground">{t("fixedAssets.status")}</p>
                <Badge variant={settings?.auto_post_enabled === false ? "outline" : "secondary"}>
                  {settings?.auto_post_enabled === false ? t("fixedAssets.disabled") : t("fixedAssets.enabled")}
                </Badge>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">{t("fixedAssets.lastMonthAutoPosted")}</p>
                <p>
                  {settings?.last_auto_posted_month
                    ? new Intl.DateTimeFormat(i18n.language, { month: "short", year: "numeric" }).format(new Date(settings.last_auto_posted_month))
                    : t("fixedAssets.notYetRun")}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">{t("fixedAssets.monthlyChargeAtCurrentRegister")}</p>
                <p>{money(totals.monthlyCharge)}</p>
              </div>
              <Button variant="outline" size="sm" onClick={openSettings}>
                {t("fixedAssets.changeSchedule")}</Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-medium flex items-center gap-2">
                <CalendarClock className="h-4 w-4" />
                {t("fixedAssets.postMonthlyDepreciation")}</CardTitle>
              <CardDescription>
                {t("fixedAssets.postsDrDepreciationExpenseCr")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label>{t("fixedAssets.month")}</Label>
                <Input
                  type="month"
                  value={depMonth}
                  onChange={(e) => setDepMonth(e.target.value)}
                  className="w-44"
                />
              </div>
              <Button onClick={runDepreciation} disabled={postDepreciation.isPending}>
                {t("fixedAssets.postDepreciation")}</Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-medium">{t("fixedAssets.runLog")}</CardTitle>
              <CardDescription>{t("fixedAssets.automaticAndManualDepreciationRuns")}</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("fixedAssets.runAt")}</TableHead>
                      <TableHead>{t("fixedAssets.period")}</TableHead>
                      <TableHead>{t("fixedAssets.type")}</TableHead>
                      <TableHead>{t("fixedAssets.status")}</TableHead>
                      <TableHead className="text-end">{t("fixedAssets.assets")}</TableHead>
                      <TableHead className="text-end">{t("fixedAssets.amount")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!runs.length && (
                      <TableRow>
                        <TableCell colSpan={6} className="text-center text-sm text-muted-foreground py-8">
                          {t("fixedAssets.noDepreciationRunsRecordedYet")}</TableCell>
                      </TableRow>
                    )}
                    {runs.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell className="text-sm text-muted-foreground">
                          {format(new Date(r.created_at), "yyyy-MM-dd HH:mm")}
                        </TableCell>
                        <TableCell>{new Intl.DateTimeFormat(i18n.language, { month: "short", year: "numeric" }).format(new Date(r.period_month))}</TableCell>
                        <TableCell className="capitalize">{r.run_type}</TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              r.status === "failed"
                                ? "destructive"
                                : r.status === "skipped"
                                  ? "outline"
                                  : "secondary"
                            }
                          >
                            {r.status}
                          </Badge>
                          {r.error_message && (
                            <p className="text-xs text-destructive mt-1 max-w-xs truncate" title={r.error_message}>
                              {r.error_message}
                            </p>
                          )}
                        </TableCell>
                        <TableCell className="text-end">{r.assets_count}</TableCell>
                        <TableCell className="text-end">{money(Number(r.total_amount))}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-medium">{t("fixedAssets.depreciationHistory")}</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("fixedAssets.period")}</TableHead>
                      <TableHead>{t("fixedAssets.asset")}</TableHead>
                      <TableHead>{t("fixedAssets.branch")}</TableHead>
                      <TableHead className="text-end">{t("fixedAssets.amount")}</TableHead>
                      <TableHead>{t("fixedAssets.posted")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!depreciation.length && (
                      <TableRow>
                        <TableCell colSpan={5} className="text-center text-sm text-muted-foreground py-8">
                          {t("fixedAssets.noDepreciationPostedYet")}</TableCell>
                      </TableRow>
                    )}
                    {depreciation.map((d) => (
                      <TableRow key={d.id}>
                        <TableCell>{new Intl.DateTimeFormat(i18n.language, { month: "short", year: "numeric" }).format(new Date(d.period_month))}</TableCell>
                        <TableCell>
                          {summaries.find((s) => s.id === d.asset_id)?.name ?? t("fixedAssets.asset")}
                        </TableCell>
                        <TableCell>{branchName(d.branch_id)}</TableCell>
                        <TableCell className="text-end">{money(Number(d.amount))}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {format(new Date(d.posted_at), "yyyy-MM-dd")}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="disposals" className="mt-4 space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Card>
              <CardHeader className="pb-3">
                <CardDescription>{t("fixedAssets.assetsDisposed")}</CardDescription>
                <CardTitle className="text-base font-medium">{disposals.length}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-3">
                <CardDescription>{t("fixedAssets.netGainLoss")}</CardDescription>
                <CardTitle className="text-base font-medium">
                  {money(disposals.reduce((t, d) => t + Number(d.gain_loss || 0), 0))}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader className="pb-3">
                <CardDescription>{t("fixedAssets.awaitingSettlement")}</CardDescription>
                <CardTitle className="text-base font-medium">
                  {money(
                    disposals
                      .filter((d) => d.settlement_status === "pending")
                      .reduce((t, d) => t + Number(d.proceeds || 0) + Number(d.vat_amount || 0), 0),
                  )}
                </CardTitle>
              </CardHeader>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-medium">{t("fixedAssets.disposalWriteOffRegister")}</CardTitle>
              <CardDescription>
                {t("fixedAssets.everyRemovalFromTheRegister")}</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("fixedAssets.date")}</TableHead>
                      <TableHead>{t("fixedAssets.asset")}</TableHead>
                      <TableHead>{t("fixedAssets.reason")}</TableHead>
                      <TableHead>{t("fixedAssets.counterparty")}</TableHead>
                      <TableHead className="text-end">{t("fixedAssets.proceeds")}</TableHead>
                      <TableHead className="text-end">{t("fixedAssets.vat")}</TableHead>
                      <TableHead className="text-end">{t("fixedAssets.netBookValue")}</TableHead>
                      <TableHead className="text-end">{t("fixedAssets.gainLoss")}</TableHead>
                      <TableHead>{t("fixedAssets.settlement")}</TableHead>
                      <TableHead className="text-end">{t("fixedAssets.action")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!disposals.length && (
                      <TableRow>
                        <TableCell colSpan={10} className="text-center text-sm text-muted-foreground py-8">
                          {t("fixedAssets.noDisposalsOrWriteOffs")}</TableCell>
                      </TableRow>
                    )}
                    {disposals.map((d) => {
                      const asset = summaries.find((s) => s.id === d.asset_id);
                      const gain = Number(d.gain_loss || 0);
                      return (
                        <TableRow key={d.id}>
                          <TableCell className="text-sm">{d.disposal_date}</TableCell>
                          <TableCell>
                            <div className="font-medium">{asset?.name ?? t("fixedAssets.asset")}</div>
                            <div className="text-xs text-muted-foreground">
                              {branchName(d.branch_id)}
                              {d.reference_number ? ` · ${d.reference_number}` : ""}
                            </div>
                          </TableCell>
                          <TableCell className="text-sm capitalize">
                            {d.disposal_type.replace("_", " ")}
                          </TableCell>
                          <TableCell className="text-sm">{d.counterparty_name ?? "—"}</TableCell>
                          <TableCell className="text-end">{money(Number(d.proceeds))}</TableCell>
                          <TableCell className="text-end">{money(Number(d.vat_amount))}</TableCell>
                          <TableCell className="text-end">{money(Number(d.net_book_value))}</TableCell>
                          <TableCell
                            className={`text-end ${gain < 0 ? "text-destructive" : "text-primary"}`}
                          >
                            {money(gain)}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                d.settlement_method === "none"
                                  ? "outline"
                                  : d.settlement_status === "pending"
                                    ? "destructive"
                                    : "secondary"
                              }
                            >
                              {d.settlement_method === "none"
                                ? t("fixedAssets.noProceeds")
                                : d.settlement_status === "pending"
                                  ? t("fixedAssets.outstanding")
                                  : t("fixedAssets.settledWith", { method: t(`fixedAssets.settlementMethod.${d.settlement_method}`, { defaultValue: d.settlement_method }) })}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-end">
                            {d.settlement_status === "pending" && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setSettleId(d.id);
                                  setSettleAccount("");
                                  setSettleDate(format(new Date(), "yyyy-MM-dd"));
                                }}
                              >
                                {t("fixedAssets.recordPayment")}</Button>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="classes" className="mt-4">
          <AssetClassTemplates
            allClasses={allClasses}
            branches={branches}
            scopeBranchId={scopedBranchId}
            canEdit={canManageClasses}
            saveClass={saveClass}
            copyClassesToBranch={copyClassesToBranch}
            deleteBranchClass={deleteBranchClass}
          />
        </TabsContent>
      </Tabs>

      {/* Policy dialog */}
      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("fixedAssets.capitalizationPolicy")}</DialogTitle>
            <DialogDescription>
              {t("fixedAssets.purchasesAtOrAboveThe")}</DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[70vh] pe-3">
            <div className="space-y-4">
              <div className="space-y-1">
                <Label>{t("fixedAssets.capitalizationThresholdPerItemExcluding")}</Label>
                <Input
                  type="number"
                  value={thresholdInput}
                  onChange={(e) => setThresholdInput(e.target.value)}
                />
              </div>
              <div className="flex items-center justify-between rounded-md border p-3">
                <div>
                  <p className="text-sm font-medium">{t("fixedAssets.autoExpenseBelowThreshold")}</p>
                  <p className="text-xs text-muted-foreground">
                    {t("fixedAssets.turnOffToCapitalizeEvery")}</p>
                </div>
                <Switch checked={autoExpense} onCheckedChange={setAutoExpense} />
              </div>
              <div className="space-y-1">
                <Label>{t("fixedAssets.defaultUsefulLifeMonths")}</Label>
                <Input type="number" value={defaultLife} onChange={(e) => setDefaultLife(e.target.value)} />
              </div>
              <div className="rounded-md border p-3 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium">{t("fixedAssets.automaticMonthlyDepreciation")}</p>
                    <p className="text-xs text-muted-foreground">
                      {t("fixedAssets.postsThePreviousMonthAutomatically")}</p>
                  </div>
                  <Switch checked={autoPost} onCheckedChange={setAutoPost} />
                </div>
                {autoPost && (
                  <div className="space-y-1">
                    <Label>{t("fixedAssets.runOnDayOfMonth")}</Label>
                    <Input
                      type="number"
                      min={1}
                      max={28}
                      value={autoPostDay}
                      onChange={(e) => setAutoPostDay(e.target.value)}
                      className="w-28"
                    />
                    <p className="text-xs text-muted-foreground">
                      {t("fixedAssets.n128TheJobChecks")}</p>
                  </div>
                )}
              </div>
              <div className="space-y-1">
                <Label>{t("fixedAssets.expenseAccountForBelowThreshold")}</Label>
                <Select value={defaultExpenseAccount} onValueChange={setDefaultExpenseAccount}>
                  <SelectTrigger>
                    <SelectValue placeholder={t("fixedAssets.selectExpenseAccount")} />
                  </SelectTrigger>
                  <SelectContent className="z-50 bg-popover">
                    {expenseAccounts.map((a: any) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.account_code} — {a.account_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </ScrollArea>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSettingsOpen(false)}>
              {t("fixedAssets.cancel")}</Button>
            <Button onClick={submitSettings} disabled={saveSettings.isPending}>
              {t("fixedAssets.savePolicy")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Record purchase dialog */}
      <Dialog open={purchaseOpen} onOpenChange={setPurchaseOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("fixedAssets.recordEquipmentPurchase")}</DialogTitle>
            <DialogDescription>
              {t("fixedAssets.theThresholdDecidesWhetherThis")}</DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[70vh] pe-3">
            <div className="space-y-4">
              <div className="grid md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>{t("fixedAssets.itemName")}</Label>
                  <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("fixedAssets.deckOven")} />
                </div>
                <div className="space-y-1">
                  <Label>{t("fixedAssets.purchaseCost")}</Label>
                  <Input type="number" value={cost} onChange={(e) => setCost(e.target.value)} />
                </div>
              </div>

              <div className="grid md:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <Label>{t("fixedAssets.vatRate")}</Label>
                  <Input type="number" value={vatRate} onChange={(e) => setVatRate(e.target.value)} />
                </div>
                <div className="space-y-1 md:col-span-2">
                  <Label>{t("fixedAssets.priceEntered")}</Label>
                  <Select
                    value={vatIncluded ? "inclusive" : "exclusive"}
                    onValueChange={(v) => setVatIncluded(v === "inclusive")}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="z-50 bg-popover">
                      <SelectItem value="inclusive">{t("fixedAssets.vatInclusive")}</SelectItem>
                      <SelectItem value="exclusive">{t("fixedAssets.vatExclusive")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>{t("fixedAssets.assetClass")}</Label>
                  <Select value={classId} onValueChange={setClassId}>
                    <SelectTrigger>
                      <SelectValue placeholder={t("fixedAssets.kitchenEquipment")} />
                    </SelectTrigger>
                    <SelectContent className="z-50 bg-popover">
                      {classes.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {t("fixedAssets.classLife", { name: c.name, months: c.useful_life_months })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>{t("fixedAssets.purchaseDate")}</Label>
                  <Input
                    type="date"
                    value={purchaseDate}
                    onChange={(e) => setPurchaseDate(e.target.value)}
                  />
                </div>
              </div>

              <div className="grid md:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <Label>{t("fixedAssets.supplier")}</Label>
                  <Input value={supplier} onChange={(e) => setSupplier(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label>{t("fixedAssets.assetTag")}</Label>
                  <Input value={assetTag} onChange={(e) => setAssetTag(e.target.value)} placeholder={t("fixedAssets.ke014")} />
                </div>
                <div className="space-y-1">
                  <Label>{t("fixedAssets.usefulLifeMonths")}</Label>
                  <Input
                    type="number"
                    value={life}
                    onChange={(e) => setLife(e.target.value)}
                    placeholder={String(selectedClass?.useful_life_months ?? 60)}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label>{t("fixedAssets.projectCostCenter")}</Label>
                <Select value={projectId} onValueChange={setProjectId}>
                  <SelectTrigger>
                    <SelectValue placeholder={t("fixedAssets.noProject")} />
                  </SelectTrigger>
                  <SelectContent className="z-50 bg-popover">
                    <SelectItem value="none">{t("fixedAssets.noProjectOperations")}</SelectItem>
                    {projectList.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.code} — {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {t("fixedAssets.taggingAProjectAttributesThe")}</p>
              </div>

              <div className="grid md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>{t("fixedAssets.paidWith")}</Label>
                  <Select value={funding} onValueChange={(v) => setFunding(v as any)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="z-50 bg-popover">
                      <SelectItem value="company">{t("fixedAssets.companyCashBank")}</SelectItem>
                      <SelectItem value="partner">{t("fixedAssets.partnerCapitalAccount")}</SelectItem>
                      <SelectItem value="credit">{t("fixedAssets.onCreditAccountsPayable")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {funding === "company" && (
                  <div className="space-y-1">
                    <Label>{t("fixedAssets.cashBankAccount")}</Label>
                    <Select value={paymentAccount} onValueChange={setPaymentAccount}>
                      <SelectTrigger>
                        <SelectValue placeholder={t("fixedAssets.cashOnHand")} />
                      </SelectTrigger>
                      <SelectContent className="z-50 bg-popover">
                        {cashAccounts.map((a: any) => (
                          <SelectItem key={a.id} value={a.id}>
                            {a.account_code} — {a.account_name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                {funding === "partner" && (
                  <div className="space-y-1">
                    <Label>{t("fixedAssets.partnerAccount")}</Label>
                    <Select value={capitalAccount} onValueChange={setCapitalAccount}>
                      <SelectTrigger>
                        <SelectValue placeholder={t("fixedAssets.selectPartner")} />
                      </SelectTrigger>
                      <SelectContent className="z-50 bg-popover">
                        {capitalAccounts.map((c: any) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.partner_name} — {c.bank_name} ••{c.account_last4}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>

              <div className="grid md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>{t("fixedAssets.salvageValue")}</Label>
                  <Input type="number" value={salvage} onChange={(e) => setSalvage(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label>{t("fixedAssets.treatment")}</Label>
                  <Select value={override} onValueChange={(v) => setOverride(v as any)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="z-50 bg-popover">
                      <SelectItem value="auto">{t("fixedAssets.automaticUseThreshold")}</SelectItem>
                      <SelectItem value="capitalize">{t("fixedAssets.forceCapitalize")}</SelectItem>
                      <SelectItem value="expense">{t("fixedAssets.forceExpense")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {!willCapitalize && override === "auto" && (
                <div className="space-y-1">
                  <Label>{t("fixedAssets.expenseAccountOptionalOverride")}</Label>
                  <Select value={expenseAccount} onValueChange={setExpenseAccount}>
                    <SelectTrigger>
                      <SelectValue placeholder={t("fixedAssets.defaultBelowThresholdAccount")} />
                    </SelectTrigger>
                    <SelectContent className="z-50 bg-popover">
                      {expenseAccounts.map((a: any) => (
                        <SelectItem key={a.id} value={a.id}>
                          {a.account_code} — {a.account_name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="space-y-1">
                <Label>{t("fixedAssets.notes")}</Label>
                <Textarea
                  value={purchaseNotes}
                  onChange={(e) => setPurchaseNotes(e.target.value)}
                  rows={2}
                />
              </div>

              <div className="rounded-md border p-3 space-y-1 text-sm">
                <div className="flex items-center justify-between">
                  <span className="font-medium">
                    {willCapitalize ? t("fixedAssets.willBeCapitalized") : t("fixedAssets.willBeExpensed")}
                  </span>
                  <Badge variant={willCapitalize ? "default" : "secondary"}>
                    {t("fixedAssets.thresholdBadge", { amount: money(threshold) })}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("fixedAssets.netAndVat", { net: money(netCost), vat: money(vatAmount) })}
                  {willCapitalize
                    ? t("fixedAssets.depreciatedOver", {
                        months: effectiveLife,
                        perMonth: money(Math.round(((netCost - (Number(salvage) || 0)) / Math.max(effectiveLife, 1)) * 100) / 100),
                      })
                    : t("fixedAssets.noDepreciationFullChargeTo")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("fixedAssets.postingDr", { account: willCapitalize ? selectedClass?.name ?? t("fixedAssets.asset2") : t("fixedAssets.expense"), amount: money(netCost) })}
                  {vatAmount > 0 ? t("fixedAssets.postingDrVat", { amount: money(vatAmount) }) : ""}
                  {t("fixedAssets.postingCr", {
                    account: funding === "credit"
                      ? t("fixedAssets.accountsPayable")
                      : funding === "partner"
                        ? t("fixedAssets.partnerCapital")
                        : t("fixedAssets.cashBank"),
                    amount: money(netCost + vatAmount),
                  })}
                </p>
              </div>
            </div>
          </ScrollArea>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPurchaseOpen(false)}>
              {t("fixedAssets.cancel")}</Button>
            <Button onClick={submitPurchase} disabled={recordPurchase.isPending}>
              {t("fixedAssets.recordPurchase")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Disposal dialog */}
      <Dialog open={!!disposeId} onOpenChange={(o) => !o && setDisposeId(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("fixedAssets.disposeOrWriteOffAsset")}</DialogTitle>
            <DialogDescription>
              {t("fixedAssets.removesCostAndAccumulatedDepreciation")}</DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[70vh] pe-3">
          <div className="space-y-4">
            {disposingAsset && (
              <div className="rounded-md border p-3 text-sm">
                <p className="font-medium">{disposingAsset.name}</p>
                <p className="text-xs text-muted-foreground">
                  {t("fixedAssets.disposalSummary", {
                    cost: money(Number(disposingAsset.cost)),
                    accumulated: money(Number(disposingAsset.accumulated_depreciation)),
                    nbv: money(disposingAsset.netBookValue),
                  })}
                </p>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>{t("fixedAssets.reason")}</Label>
                <Select value={disposalType} onValueChange={(v) => setDisposalType(v as DisposalType)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="z-50 bg-popover">
                    <SelectItem value="sale">{t("fixedAssets.sold")}</SelectItem>
                    <SelectItem value="trade_in">{t("fixedAssets.tradedIn")}</SelectItem>
                    <SelectItem value="scrap">{t("fixedAssets.scrapped")}</SelectItem>
                    <SelectItem value="write_off">{t("fixedAssets.writtenOffDamagedObsolete")}</SelectItem>
                    <SelectItem value="theft">{t("fixedAssets.lostOrStolen")}</SelectItem>
                    <SelectItem value="donation">{t("fixedAssets.donated")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>{t("fixedAssets.disposalDate")}</Label>
                <Input
                  type="date"
                  value={disposalDate}
                  onChange={(e) => setDisposalDate(e.target.value)}
                />
              </div>
            </div>

            {isSaleDisposal ? (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label>{t("fixedAssets.saleAmountExclVat")}</Label>
                    <Input type="number" value={proceeds} onChange={(e) => setProceeds(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <Label>{t("fixedAssets.outputVat")}</Label>
                    <Input
                      type="number"
                      value={disposalVat}
                      onChange={(e) => setDisposalVat(e.target.value)}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label>{t("fixedAssets.buyerCounterparty")}</Label>
                    <Input
                      value={counterparty}
                      onChange={(e) => setCounterparty(e.target.value)}
                      placeholder={t("fixedAssets.whoBoughtIt")}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>{t("fixedAssets.invoiceReference")}</Label>
                    <Input value={disposalRef} onChange={(e) => setDisposalRef(e.target.value)} />
                  </div>
                </div>
              </>
            ) : (
              <div className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
                {t("fixedAssets.noProceedsAreRecordedFor")}</div>
            )}

            {disposalProceeds > 0 && (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>{t("fixedAssets.settledBy")}</Label>
                  <Select
                    value={settlementMethod}
                    onValueChange={(v) => setSettlementMethod(v as SettlementMethod)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="z-50 bg-popover">
                      <SelectItem value="cash">{t("fixedAssets.cashReceived")}</SelectItem>
                      <SelectItem value="bank">{t("fixedAssets.bankTransferReceived")}</SelectItem>
                      <SelectItem value="receivable">{t("fixedAssets.onAccountUnpaid")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {settlementMethod !== "receivable" && (
                  <div className="space-y-1">
                    <Label>{t("fixedAssets.receivedInto")}</Label>
                    <Select value={proceedsAccount} onValueChange={setProceedsAccount}>
                      <SelectTrigger>
                        <SelectValue placeholder={settlementMethod === "bank" ? t("fixedAssets.bankAccount") : t("fixedAssets.cashOnHand")} />
                      </SelectTrigger>
                      <SelectContent className="z-50 bg-popover">
                        {cashAccounts.map((a: any) => (
                          <SelectItem key={a.id} value={a.id}>
                            {a.account_code} — {a.account_name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-1">
              <Label>{t("fixedAssets.notes")}</Label>
              <Textarea
                value={disposalNotes}
                onChange={(e) => setDisposalNotes(e.target.value)}
                rows={2}
              />
            </div>

            {disposingAsset && (
              <div className="rounded-md bg-muted/50 p-3 text-xs space-y-1">
                <p className="font-medium">{t("fixedAssets.ledgerPreview")}</p>
                <p>
                  {t("fixedAssets.previewDrAccumulated", { amount: money(Number(disposingAsset.accumulated_depreciation)) })}
                </p>
                {disposalProceeds + (Number(disposalVat) || 0) > 0 && (
                  <p>
                    {t("fixedAssets.previewDr", {
                      account: settlementMethod === "receivable"
                        ? t("fixedAssets.assetDisposalReceivable")
                        : settlementMethod === "bank"
                          ? t("fixedAssets.bank")
                          : t("fixedAssets.cash"),
                      amount: money(disposalProceeds + (isSaleDisposal ? Number(disposalVat) || 0 : 0)),
                    })}
                  </p>
                )}
                {isSaleDisposal && Number(disposalVat) > 0 && (
                  <p>{t("fixedAssets.previewCrVat", { amount: money(Number(disposalVat)) })}</p>
                )}
                <p>{t("fixedAssets.previewCrCost", { amount: money(Number(disposingAsset.cost)) })}</p>
                <p className={disposalProceeds - disposingAsset.netBookValue < 0 ? "text-destructive" : "text-primary"}>
                  {disposalProceeds - disposingAsset.netBookValue >= 0
                    ? t("fixedAssets.previewCrGain", { amount: money(disposalProceeds - disposingAsset.netBookValue) })
                    : t(isSaleDisposal ? "fixedAssets.previewDrLoss" : "fixedAssets.previewDrWriteOff", { amount: money(disposingAsset.netBookValue - disposalProceeds) })}
                </p>
              </div>
            )}
          </div>
          </ScrollArea>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDisposeId(null)}>
              {t("fixedAssets.cancel")}</Button>
            <Button onClick={submitDisposal} disabled={disposeAsset.isPending}>
              {t("fixedAssets.postDisposal")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Disposal settlement dialog */}
      <Dialog open={!!settleId} onOpenChange={(o) => !o && setSettleId(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("fixedAssets.recordDisposalPayment")}</DialogTitle>
            <DialogDescription>
              {t("fixedAssets.clearsTheAssetDisposalReceivable")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {settlingDisposal && (
              <div className="rounded-md border p-3 text-sm">
                <p className="font-medium">
                  {summaries.find((s) => s.id === settlingDisposal.asset_id)?.name ?? t("fixedAssets.asset")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("fixedAssets.settleSummary", {
                    buyer: settlingDisposal.counterparty_name ?? t("fixedAssets.buyer"),
                    amount: money(Number(settlingDisposal.proceeds) + Number(settlingDisposal.vat_amount)),
                  })}
                </p>
              </div>
            )}
            <div className="space-y-1">
              <Label>{t("fixedAssets.paymentDate")}</Label>
              <Input type="date" value={settleDate} onChange={(e) => setSettleDate(e.target.value)} />
            </div>
              <div className="space-y-1">
              <Label>{t("fixedAssets.receivedInto")}</Label>
              <Select value={settleAccount} onValueChange={setSettleAccount}>
                  <SelectTrigger>
                    <SelectValue placeholder={t("fixedAssets.cashOnHand")} />
                  </SelectTrigger>
                  <SelectContent className="z-50 bg-popover">
                    {cashAccounts.map((a: any) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.account_code} — {a.account_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSettleId(null)}>
              {t("fixedAssets.cancel")}</Button>
            <Button onClick={submitSettlement} disabled={settleDisposal.isPending}>
              {t("fixedAssets.postSettlement")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
