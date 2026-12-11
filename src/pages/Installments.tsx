import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { format } from "date-fns";
import {
  AlertTriangle,
  Banknote,
  CalendarClock,
  Download,
  Landmark,
  History,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Wallet,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";

import { BranchScopeSelector } from "@/components/branches/BranchScopeSelector";
import { useBranch } from "@/contexts/BranchContext";
import { useAuth } from "@/contexts/AuthContext";
import { db } from "@/integrations/db/client";
import { InvoiceImageUploader } from "@/components/inventory/InvoiceImageUploader";
import { useFixedAssets } from "@/hooks/useFixedAssets";
import { useCurrency } from "@/hooks/useCurrency";
import { DepreciationSchedulePreview } from "@/components/accounting/DepreciationSchedulePreview";
import { FinanceChargeComparison } from "@/components/accounting/FinanceChargeComparison";
import { InvoiceActions } from "@/components/accounting/InvoiceActions";
import { InstallmentAuditTrailDialog } from "@/components/accounting/InstallmentAuditTrail";
import { useChartOfAccounts } from "@/hooks/useChartOfAccounts";
import { useOwnerCapital } from "@/hooks/useOwnerCapital";
import {
  useInstallmentPlans,
  type InstallmentFrequency,
  type InstallmentProvider,
  type PlanSummary,
} from "@/hooks/useInstallmentPlans";
import { exportToCSV } from "@/lib/exportUtils";
import { useBranchVatRate } from "@/hooks/useBranchVatRate";
import { splitInstallmentPurchase } from "@/lib/installmentVatSplit";
import { checkInstallmentIntegrity } from "@/lib/installmentIntegrity";
import { InstallmentIntegrityChecklist } from "@/components/accounting/InstallmentIntegrityChecklist";
import { useInstallmentLedgerTotals } from "@/hooks/useInstallmentLedgerTotals";
import { toast } from "sonner";

const PROVIDERS: { value: InstallmentProvider; label: string }[] = [
  { value: "tabby", label: "Tabby" },
  { value: "tamara", label: "Tamara" },
  { value: "bank", label: "Bank installment plan" },
  { value: "supplier", label: "Supplier credit plan" },
  { value: "other", label: "Other" },
];

const FREQUENCIES: { value: InstallmentFrequency; label: string }[] = [
  { value: "monthly", label: "Monthly" },
  { value: "biweekly", label: "Every 2 weeks" },
  { value: "weekly", label: "Weekly" },
];

const today = () => format(new Date(), "yyyy-MM-dd");

export default function Installments() {
  const { t } = useTranslation();
  const { branches, activeBranchId, pinnedBranchId } = useBranch();
  const scopedBranchId = pinnedBranchId ?? activeBranchId ?? null;
  const { restaurant } = useAuth();
  const { format: money } = useCurrency();
  const { accounts: coa } = useChartOfAccounts();
  const { summaries: capitalAccounts } = useOwnerCapital({ branchId: scopedBranchId });

  const [tab, setTab] = useState("plans");
  const { summaries, totals, isLoading, createPlan, payInstallment, voidPayment, reschedulePlan, updatePlanDetails } =
    useInstallmentPlans({ branchId: scopedBranchId });

  const branchName = (id: string | null | undefined) =>
    id ? branches.find((b) => b.id === id)?.name ?? t("installments.unknownBranch") : t("installments.allBranches");

  /** Fixed assets + expense accounts are valid purchase targets. */
  const targetAccounts = useMemo(
    () =>
      (coa ?? []).filter(
        (a: any) =>
          a.is_active &&
          ((a.account_type === "asset" && String(a.account_code) >= "1500" && String(a.account_code) < "1600") ||
            a.account_type === "expense"),
      ),
    [coa],
  );

  const cashAccounts = useMemo(
    () =>
      (coa ?? []).filter(
        (a: any) => a.account_type === "asset" && a.is_active && String(a.account_code) < "1200",
      ),
    [coa],
  );

  const accountLabel = (id: string | null | undefined) => {
    const a = (coa ?? []).find((x: any) => x.id === id);
    return a ? `${a.account_code} - ${a.account_name}` : "-";
  };

  // ---- Dialog: new plan ----------------------------------------------
  const [planOpen, setPlanOpen] = useState(false);
  const [provider, setProvider] = useState<InstallmentProvider>("tabby");
  const [description, setDescription] = useState("");
  const [supplierName, setSupplierName] = useState("");
  const [targetAccount, setTargetAccount] = useState("");
  const [cashPrice, setCashPrice] = useState("");
  const [financeCharge, setFinanceCharge] = useState("0");
  const [count, setCount] = useState("4");
  const [frequency, setFrequency] = useState<InstallmentFrequency>("monthly");
  const [purchaseDate, setPurchaseDate] = useState(today());
  const [firstDue, setFirstDue] = useState(today());
  const [planBranch, setPlanBranch] = useState<string>("scoped");
  const [notes, setNotes] = useState("");
  const [invoiceUrl, setInvoiceUrl] = useState<string | null>(null);
  const [assetClassId, setAssetClassId] = useState<string>("none");
  const [assetTag, setAssetTag] = useState("");

  const planBranchId = planBranch === "scoped" ? scopedBranchId : planBranch;
  const { classes: assetClasses } = useFixedAssets({ branchId: planBranchId });
  const branchVat = useBranchVatRate(planBranchId);
  const [vatPercent, setVatPercent] = useState<string>("");
  const [priceIncludesVat, setPriceIncludesVat] = useState<boolean | null>(null);
  const [vatOnFinance, setVatOnFinance] = useState(false);

  // Default to the branch VAT settings until the user overrides them.
  const effectiveVatPercent =
    vatPercent === "" ? branchVat.vatPercent : Number(vatPercent) || 0;
  const effectiveIncludesVat =
    priceIncludesVat === null ? branchVat.pricesInclusive : priceIncludesVat;

  const split = splitInstallmentPurchase({
    price: Number(cashPrice) || 0,
    financeCharge: Number(financeCharge) || 0,
    vatPercent: effectiveVatPercent,
    priceIncludesVat: effectiveIncludesVat,
    vatOnFinanceCharge: vatOnFinance,
  });
  const previewTotal = split.totalPayable;
  const previewPer = Number(count) > 0 ? previewTotal / Number(count) : 0;

  const submitPlan = async () => {
    if (!description.trim() || !targetAccount || !(Number(cashPrice) > 0) || !(Number(count) > 0)) {
      toast.error(t("installments.toast.required"));
      return;
    }
    try {
      await createPlan.mutateAsync({
        description: description.trim(),
        targetAccountId: targetAccount,
        cashPrice: Number(cashPrice),
        financeCharge: Number(financeCharge) || 0,
        installmentCount: Number(count),
        firstDueDate: firstDue,
        purchaseDate,
        provider,
        frequency,
        supplierName: supplierName.trim() || null,
        branchId: planBranchId,
        notes: notes.trim() || null,
        vatRate: effectiveVatPercent,
        priceIncludesVat: effectiveIncludesVat,
        vatOnFinanceCharge: vatOnFinance,
        invoiceUrl,
        assetClassId: assetClassId === "none" ? null : assetClassId,
        assetTag: assetTag.trim() || null,
      });
      toast.success(
        assetClassId === "none"
          ? t("installments.toast.recorded")
          : t("installments.toast.recordedAsset"),
      );
      setPlanOpen(false);
      setDescription("");
      setSupplierName("");
      setCashPrice("");
      setFinanceCharge("0");
      setNotes("");
      setInvoiceUrl(null);
      setAssetClassId("none");
      setAssetTag("");
    } catch (e: any) {
      toast.error(e.message || t("installments.toast.recordFailed"));
    }
  };

  // ---- Dialog: pay installment ---------------------------------------
  const [payOpen, setPayOpen] = useState(false);
  const [payTarget, setPayTarget] = useState<{ id: string; label: string; amount: number } | null>(null);
  const [payDate, setPayDate] = useState(today());
  const [funding, setFunding] = useState<"company" | "partner">("company");
  const [payAccount, setPayAccount] = useState("");
  const [capitalAccount, setCapitalAccount] = useState("");
  const [payRef, setPayRef] = useState("");

  const openPay = (plan: PlanSummary, installmentId: string) => {
    const row = plan.schedule.find((s) => s.id === installmentId);
    if (!row) return;
    setPayTarget({
      id: row.id,
      label: t("installments.payTarget", { description: plan.description, no: row.installment_no, count: plan.installment_count }),
      amount: Number(row.amount),
    });
    setPayDate(today());
    setFunding("company");
    setPayAccount(cashAccounts[0]?.id ?? "");
    setCapitalAccount("");
    setPayRef("");
    setPayOpen(true);
  };

  const submitPay = async () => {
    if (!payTarget) return;
    if (funding === "company" && !payAccount) {
      toast.error(t("installments.toast.accountRequired"));
      return;
    }
    if (funding === "partner" && !capitalAccount) {
      toast.error(t("installments.toast.partnerRequired"));
      return;
    }
    try {
      await payInstallment.mutateAsync({
        installmentId: payTarget.id,
        paidDate: payDate,
        fundingSource: funding,
        paymentAccountId: funding === "company" ? payAccount : null,
        capitalAccountId: funding === "partner" ? capitalAccount : null,
        referenceNumber: payRef.trim() || null,
      });
      toast.success(t("installments.toast.settled"));
      setPayOpen(false);
    } catch (e: any) {
      toast.error(e.message || t("installments.toast.settleFailed"));
    }
  };

  const handleVoid = async (installmentId: string) => {
    const reason = window.prompt("Reason for reversing this installment payment?");
    if (reason === null) return;
    try {
      await voidPayment.mutateAsync({ installmentId, reason: reason.trim() || null });
      toast.success(t("installments.toast.reversed"));
    } catch (e: any) {
      toast.error(e.message || t("installments.toast.reverseFailed"));
    }
  };

  // ---- Dialog: edit schedule (fix a mistyped installment count) -------
  const [editPlan, setEditPlan] = useState<PlanSummary | null>(null);
  const [editCount, setEditCount] = useState("");
  const [editFinanceCharge, setEditFinanceCharge] = useState("0");
  const [editFirstDue, setEditFirstDue] = useState(today());
  const [editFrequency, setEditFrequency] = useState<InstallmentFrequency>("monthly");

  const openEdit = (p: PlanSummary) => {
    setEditPlan(p);
    setEditCount(String(p.installment_count));
    setEditFinanceCharge(String(Number(p.finance_charge || 0)));
    setEditFirstDue(p.first_due_date);
    setEditFrequency(p.frequency);
  };

  const { summaries: editAssets } = useFixedAssets({ branchId: editPlan?.branch_id ?? null });
  const editLinkedAsset = editPlan?.asset_id
    ? editAssets.find((a) => a.id === editPlan.asset_id) ?? null
    : null;

  const { totals: editLedgerTotals } = useInstallmentLedgerTotals(editPlan);
  const editIntegrity = editPlan
    ? checkInstallmentIntegrity({
        cashPrice: Number(editPlan.cash_price || 0),
        currentFinanceCharge: Number(editPlan.finance_charge || 0),
        currentTotalPayable: Number(editPlan.total_payable || 0),
        vatAmount:
          Number(editPlan.total_payable || 0) -
          Number(editPlan.cash_price || 0) -
          Number(editPlan.finance_charge || 0),
        paidAmount: Number(editPlan.paidAmount || 0),
        paidCount: editPlan.paidCount,
        nextFinanceCharge: Number(editFinanceCharge),
        nextInstallmentCount: Number(editCount),
        ledger: editLedgerTotals,
        assetCost: editLinkedAsset ? Number(editLinkedAsset.cost ?? 0) : null,
        assetName: editLinkedAsset?.name ?? null,
      })
    : null;

  const submitEdit = async () => {
    if (!editPlan) return;
    const n = Number(editCount);
    const revisedFinanceCharge = Number(editFinanceCharge);
    const failed = editIntegrity?.checks.find((c) => c.status === "error");
    if (failed) {
      toast.error(`${failed.label}: ${failed.detail}`);
      return;
    }
    try {
      await reschedulePlan.mutateAsync({
        planId: editPlan.id,
        installmentCount: n,
        firstDueDate: editFirstDue,
        frequency: editFrequency,
        financeCharge: revisedFinanceCharge,
      });
      toast.success(t("installments.toast.scheduleUpdated"));
      setEditPlan(null);
    } catch (e: any) {
      toast.error(e.message || t("installments.toast.scheduleFailed"));
    }
  };

  // ---- Dialog: edit attachment + asset class --------------------------
  const [detailsPlan, setDetailsPlan] = useState<PlanSummary | null>(null);
  const [auditPlan, setAuditPlan] = useState<PlanSummary | null>(null);
  const [detailsInvoice, setDetailsInvoice] = useState<string | null>(null);
  const [detailsClass, setDetailsClass] = useState<string>("none");
  const [detailsTag, setDetailsTag] = useState("");
  const { classes: detailsClasses, assets: detailsAssets } = useFixedAssets({
    branchId: detailsPlan?.branch_id ?? null,
  });

  const openDetails = (p: PlanSummary) => {
    setDetailsPlan(p);
    setDetailsInvoice(p.invoice_url ?? null);
    setDetailsClass(p.asset_class_id ?? "none");
    setDetailsTag("");
  };

  const submitDetails = async () => {
    if (!detailsPlan) return;
    try {
      await updatePlanDetails.mutateAsync({
        planId: detailsPlan.id,
        invoiceUrl: detailsInvoice,
        clearInvoice: !detailsInvoice && !!detailsPlan.invoice_url,
        assetClassId: detailsClass === "none" ? null : detailsClass,
        assetTag: detailsTag.trim() || null,
      });
      toast.success(t("installments.toast.updated"));
      setDetailsPlan(null);
    } catch (e: any) {
      toast.error(e.message || t("installments.toast.updateFailed"));
    }
  };

  // ---- Upcoming schedule (flat) --------------------------------------
  const upcoming = useMemo(() => {
    const rows = summaries.flatMap((p) =>
      p.schedule
        .filter((s) => s.status !== "paid")
        .map((s) => ({ plan: p, row: s })),
    );
    return rows.sort((a, b) => a.row.due_date.localeCompare(b.row.due_date));
  }, [summaries]);

  const exportSchedule = () => {
    exportToCSV({
      headers: [
        "Plan", "Provider", "Branch", "Installment", "Due date", "Amount",
        "Status", "Paid date", "Funded by", "Reference",
      ],
      rows: summaries.flatMap((p) =>
        p.schedule.map((s) => [
          p.description,
          p.provider,
          branchName(p.branch_id),
          `${s.installment_no}/${p.installment_count}`,
          s.due_date,
          Number(s.amount).toFixed(2),
          s.status,
          s.paid_date ?? "",
          s.funding_source === "partner" ? "Partner capital" : accountLabel(s.payment_account_id),
          s.reference_number ?? "",
        ]),
      ),
      filename: `installments-${today()}.csv`,
    });
  };

  return (
    <div className="container mx-auto max-w-7xl py-5 md:py-7 space-y-5 md:space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3 min-h-[56px]">
          <div className="min-w-[240px] flex-1"><h1 className="font-display text-2xl md:text-3xl font-semibold tracking-tight">{t("installments.installmentPurchasesBnpl")}</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {t("installments.equipmentBoughtOnTabbyTamara")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BranchScopeSelector hint={t("installments.branchHint")} />
          <Button variant="outline" onClick={exportSchedule} disabled={summaries.length === 0}>
            <Download className="h-4 w-4 me-2" />
            {t("installments.export")}</Button>
          <Button onClick={() => setPlanOpen(true)}>
            <Plus className="h-4 w-4 me-2" />
            {t("installments.newInstallmentPurchase")}</Button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-3">
            <CardDescription>{t("installments.totalFinanced")}</CardDescription>
            <CardTitle className="text-base font-medium">{money(totals.financed)}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardDescription>{t("installments.paidToDate")}</CardDescription>
            <CardTitle className="text-base font-medium">{money(totals.paid)}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-3">
            <CardDescription>{t("installments.outstanding2450")}</CardDescription>
            <CardTitle className="text-base font-medium">{money(totals.outstanding)}</CardTitle>
          </CardHeader>
        </Card>
        <Card className={totals.overdue > 0 ? "border-destructive/50" : undefined}>
          <CardHeader className="pb-3">
            <CardDescription className="flex items-center gap-1">
              {totals.overdue > 0 && <AlertTriangle className="h-3.5 w-3.5 text-destructive" />}
              {t("installments.overdueTotal")}
            </CardDescription>
            <CardTitle className="text-base font-medium">{money(totals.overdue)}</CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="plans">{t("installments.plans")}</TabsTrigger>
          <TabsTrigger value="upcoming">{t("installments.upcomingInstallments")}</TabsTrigger>
          <TabsTrigger value="how">{t("installments.howItPosts")}</TabsTrigger>
        </TabsList>

        <TabsContent value="plans" className="space-y-4">
          {isLoading && <p className="text-sm text-muted-foreground">{t("installments.loadingPlans")}</p>}
          {!isLoading && summaries.length === 0 && (
            <Card>
              <CardContent className="pt-6 text-center text-sm text-muted-foreground">
                {t("installments.noInstallmentPurchasesRecordedYet")}</CardContent>
            </Card>
          )}
          {summaries.map((p) => (
            <Card key={p.id}>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-base font-medium flex items-center gap-2">
                      {p.description}
                      <Badge variant="outline">{t(`installments.providers.${p.provider}`, { defaultValue: p.provider })}</Badge>
                      <Badge variant={p.status === "completed" ? "secondary" : "default"} className="capitalize">
                        {t(`installments.planStatus.${p.status}`, { defaultValue: p.status })}
                      </Badge>
                      {p.overdueCount > 0 && (
                        <Badge variant="destructive">{t("installments.overdueCount", { count: p.overdueCount })}</Badge>
                      )}
                    </CardTitle>
                    <CardDescription>
                      {t("installments.planLine", { branch: branchName(p.branch_id), date: p.purchase_date, account: accountLabel(p.target_account_id) })}
                      {p.supplier_name ? ` · ${p.supplier_name}` : ""}
                    </CardDescription>
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      {p.asset_id && (
                        <Badge variant="secondary" className="gap-1">
                          <Landmark className="h-3 w-3" />
                          {t("installments.inFixedAssetRegister")}</Badge>
                      )}
                      {p.invoice_url && (
                        <InvoiceActions path={p.invoice_url} fileName={`invoice-${p.description}`} />
                      )}
                    </div>
                  </div>
                  <div className="text-end text-sm">
                    <div className="text-muted-foreground">{t("installments.outstanding")}</div>
                    <div className="text-lg font-light">{money(p.outstanding)}</div>
                    <div className="text-xs text-muted-foreground">
                      {t("installments.paidOfTotal", { paid: p.paidCount, count: p.installment_count, total: money(p.total_payable) })}
                      {Number(p.finance_charge) > 0 && t("installments.financeChargeSuffix", { amount: money(p.finance_charge) })}
                    </div>
                    <Button size="sm" variant="ghost" className="mt-1" onClick={() => openEdit(p)}>
                      <Pencil className="h-3.5 w-3.5 me-1" />
                      {t("installments.editSchedule")}</Button>
                    <Button size="sm" variant="ghost" className="mt-1" onClick={() => openDetails(p)}>
                      <Paperclip className="h-3.5 w-3.5 me-1" />
                      {t("installments.invoiceAmpAsset")}</Button>
                    <Button size="sm" variant="ghost" className="mt-1" onClick={() => setAuditPlan(p)}>
                      <History className="h-3.5 w-3.5 me-1" />
                      {t("installments.auditTrail")}</Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <ScrollArea className="max-h-[520px]">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>#</TableHead>
                        <TableHead>{t("installments.due")}</TableHead>
                        <TableHead className="text-end">{t("installments.amount")}</TableHead>
                        <TableHead>{t("installments.status")}</TableHead>
                        <TableHead>{t("installments.fundedBy")}</TableHead>
                        <TableHead className="text-end">{t("installments.action")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {p.schedule.map((s) => {
                        const overdue = s.status !== "paid" && s.due_date < today();
                        return (
                          <TableRow key={s.id}>
                            <TableCell>{s.installment_no}</TableCell>
                            <TableCell className={overdue ? "text-destructive" : undefined}>
                              {s.due_date}
                            </TableCell>
                            <TableCell className="text-end">{money(Number(s.amount))}</TableCell>
                            <TableCell>
                              <Badge variant={s.status === "paid" ? "secondary" : overdue ? "destructive" : "outline"}>
                                {s.status === "paid" ? t("installments.paidOn", { date: s.paid_date }) : overdue ? t("installments.overdue") : t("installments.pending")}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {s.status === "paid"
                                ? s.funding_source === "partner"
                                  ? t("installments.partnerCapital")
                                  : accountLabel(s.payment_account_id)
                                : "-"}
                            </TableCell>
                            <TableCell className="text-end">
                              {s.status === "paid" ? (
                                <Button size="sm" variant="ghost" onClick={() => handleVoid(s.id)}>
                                  <RotateCcw className="h-3.5 w-3.5 me-1" />
                                  {t("installments.reverse")}</Button>
                              ) : (
                                <Button size="sm" variant="outline" onClick={() => openPay(p, s.id)}>
                                  <Banknote className="h-3.5 w-3.5 me-1" />
                                  {t("installments.pay")}</Button>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </ScrollArea>
              </CardContent>
            </Card>
          ))}
        </TabsContent>

        <TabsContent value="upcoming">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-medium flex items-center gap-2">
                <CalendarClock className="h-4 w-4" />
                {t("installments.upcomingAndOverdueInstallments")}</CardTitle>
              <CardDescription>{t("installments.orderedByDueDateAcross")}</CardDescription>
            </CardHeader>
            <CardContent>
              <ScrollArea className="max-h-[520px]">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("installments.due")}</TableHead>
                      <TableHead>{t("installments.plan")}</TableHead>
                      <TableHead>{t("installments.branch")}</TableHead>
                      <TableHead>#</TableHead>
                      <TableHead className="text-end">{t("installments.amount")}</TableHead>
                      <TableHead className="text-end">{t("installments.action")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {upcoming.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={6} className="text-center text-sm text-muted-foreground py-8">
                          {t("installments.nothingOutstanding")}</TableCell>
                      </TableRow>
                    )}
                    {upcoming.map(({ plan, row }) => (
                      <TableRow key={row.id}>
                        <TableCell className={row.due_date < today() ? "text-destructive" : undefined}>
                          {row.due_date}
                        </TableCell>
                        <TableCell>{plan.description}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {branchName(plan.branch_id)}
                        </TableCell>
                        <TableCell>
                          {row.installment_no}/{plan.installment_count}
                        </TableCell>
                        <TableCell className="text-end">{money(Number(row.amount))}</TableCell>
                        <TableCell className="text-end">
                          <Button size="sm" variant="outline" onClick={() => openPay(plan, row.id)}>
                            {t("installments.pay")}</Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="how">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-medium">{t("installments.howTheseEntriesHitThe")}</CardTitle>
              <CardDescription>{t("installments.accountingTreatmentAppliedAutomatically")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 text-sm">
              <div>
                <div className="font-medium">{t("installments.n1AtPurchaseNoCash")}</div>
                <p className="text-muted-foreground">
                  {t("installments.drTheFixedAssetOr")}</p>
              </div>
              <div>
                <div className="font-medium">{t("installments.n2OnEachInstallment")}</div>
                <p className="text-muted-foreground">
                  {t("installments.dr2450BnplInstallmentPayable")}</p>
              </div>
              <div>
                <div className="font-medium">{t("installments.n3IfAPartnerPays")}</div>
                <p className="text-muted-foreground">
                  {t("installments.dr2450CrThePartner")}</p>
              </div>
              <div>
                <div className="font-medium">{t("installments.n4Depreciation")}</div>
                <p className="text-muted-foreground">
                  {t("installments.equipmentBookedHereDepreciatesOver")}</p>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* New plan dialog */}
      <Dialog open={planOpen} onOpenChange={setPlanOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("installments.newInstallmentPurchase")}</DialogTitle>
            <DialogDescription>
              {t("installments.booksTheAssetAndOpens")}</DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[65vh] pe-3">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2 space-y-2">
                <Label>{t("installments.whatWasPurchased")}</Label>
                <Input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t("installments.eGCombiOvenAnd")}
                />
              </div>
              <div className="space-y-2">
                <Label>{t("installments.provider")}</Label>
                <Select value={provider} onValueChange={(v) => setProvider(v as InstallmentProvider)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PROVIDERS.map((p) => (
                      <SelectItem key={p.value} value={p.value}>{t(`installments.providers.${p.value}`)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {(() => {
                  const acc = (coa ?? []).find((a: any) => a.id === payAccount);
                  const code = String(acc?.account_code ?? "");
                  const isDrawer = code >= "1000" && code < "1010";
                  if (!acc) return null;
                  return (
                    <p className="text-xs text-muted-foreground">
                      {isDrawer
                        ? t("installments.paidFromTheTillThis")
                        : t("installments.paidFromTheBankThe")}
                    </p>
                  );
                })()}
              </div>
              <div className="space-y-2">
                <Label>{t("installments.supplierMerchantOptional")}</Label>
                <Input value={supplierName} onChange={(e) => setSupplierName(e.target.value)} />
              </div>
              <div className="sm:col-span-2 space-y-2">
                <Label>{t("installments.bookToAccount")}</Label>
                <Select value={targetAccount} onValueChange={setTargetAccount}>
                  <SelectTrigger><SelectValue placeholder={t("installments.selectAFixedAssetOr")} /></SelectTrigger>
                  <SelectContent>
                    {targetAccounts.map((a: any) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.account_code} - {a.account_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {t("installments.equipmentBelongsIn15001599")}</p>
              </div>
              <div className="space-y-2">
                <Label>{t("installments.cashPrice", { vat: effectiveIncludesVat ? t("installments.vatInclusive") : t("installments.exclVat") })}</Label>
                <Input type="number" value={cashPrice} onChange={(e) => setCashPrice(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>{t("installments.financeChargeMarkup")}</Label>
                <Input type="number" value={financeCharge} onChange={(e) => setFinanceCharge(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>{t("installments.vatRate")}</Label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step="0.01"
                  value={vatPercent === "" ? String(branchVat.vatPercent) : vatPercent}
                  onChange={(e) => setVatPercent(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  {t("installments.defaultsToThisBranchApos")}</p>
              </div>
              <div className="space-y-3 rounded-md border p-3">
                <div className="flex items-center justify-between gap-3">
                  <Label className="text-sm font-normal">{t("installments.priceAlreadyIncludesVat")}</Label>
                  <Switch
                    checked={effectiveIncludesVat}
                    onCheckedChange={(v) => setPriceIncludesVat(v)}
                  />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <Label className="text-sm font-normal">{t("installments.vatOnFinanceCharge")}</Label>
                  <Switch checked={vatOnFinance} onCheckedChange={setVatOnFinance} />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("installments.bnplFinanceChargesAreNormally")}</p>
              </div>
              <div className="space-y-2">
                <Label>{t("installments.numberOfInstallments")}</Label>
                <Input type="number" min={1} value={count} onChange={(e) => setCount(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>{t("installments.frequency")}</Label>
                <Select value={frequency} onValueChange={(v) => setFrequency(v as InstallmentFrequency)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {FREQUENCIES.map((f) => (
                      <SelectItem key={f.value} value={f.value}>{t(`installments.frequencies.${f.value}`)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>{t("installments.purchaseDate")}</Label>
                <Input type="date" value={purchaseDate} onChange={(e) => setPurchaseDate(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>{t("installments.firstInstallmentDue")}</Label>
                <Input type="date" value={firstDue} onChange={(e) => setFirstDue(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>{t("installments.branch")}</Label>
                <Select value={planBranch} onValueChange={setPlanBranch}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="scoped">{branchName(scopedBranchId)}</SelectItem>
                    {branches.map((b) => (
                      <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="sm:col-span-2 space-y-2">
                <Label>{t("installments.notes")}</Label>
                <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
              </div>
              <div className="space-y-2">
                <Label>{t("installments.fixedAssetClass")}</Label>
                <Select value={assetClassId} onValueChange={setAssetClassId}>
                  <SelectTrigger><SelectValue placeholder={t("installments.doNotCapitalise")} /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{t("installments.doNotAddToAsset")}</SelectItem>
                    {assetClasses.map((c: any) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                        {c.useful_life_months ? t("installments.lifeYears", { years: Math.round(c.useful_life_months / 12) }) : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {t("installments.registersTheEquipmentInThe")}</p>
              </div>
              <div className="space-y-2">
                <Label>{t("installments.assetTagOptional")}</Label>
                <Input
                  value={assetTag}
                  onChange={(e) => setAssetTag(e.target.value)}
                  placeholder={t("installments.eGKitOven01")}
                  disabled={assetClassId === "none"}
                />
              </div>
              {assetClassId !== "none" && (
                <div className="sm:col-span-2 space-y-2">
                  <Label>{t("installments.depreciationSchedulePreview")}</Label>
                  {(() => {
                    const cls: any = assetClasses.find((c: any) => c.id === assetClassId);
                    if (!cls) return null;
                    return (
                      <DepreciationSchedulePreview
                        cost={Number(cashPrice) || 0}
                        startDate={purchaseDate}
                        usefulLifeMonths={cls.useful_life_months}
                        depreciationMethod={cls.depreciation_method}
                        salvageRatePct={cls.salvage_rate_pct}
                      />
                    );
                  })()}
                </div>
              )}
              {restaurant?.id && (
                <div className="sm:col-span-2 space-y-2">
                  <Label>{t("installments.invoiceReceipt")}</Label>
                  <InvoiceImageUploader
                    imageUrl={invoiceUrl}
                    onImageChange={setInvoiceUrl}
                    restaurantId={restaurant.id}
                  />
                </div>
              )}
              <div className="sm:col-span-2 rounded-md border p-3 text-sm">
                <div className="mb-2 text-xs uppercase tracking-wide text-muted-foreground">
                  {t("installments.ledgerSplitOnPosting")}</div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">{t("installments.drAssetExpenseNet")}</span>
                  <span>{money(split.netAsset)}</span>
                </div>
                {split.recoverableVat > 0 && (
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">
                      {t("installments.drInputVat", { percent: effectiveVatPercent })}
                    </span>
                    <span>{money(split.recoverableVat)}</span>
                  </div>
                )}
                {split.financeNet > 0 && (
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{t("installments.dr6850FinanceCharges")}</span>
                    <span>{money(split.financeNet)}</span>
                  </div>
                )}
                <div className="flex items-center justify-between border-t mt-2 pt-2">
                  <span className="text-muted-foreground">{t("installments.cr2450BnplPayable")}</span>
                  <span>{money(split.totalPayable)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">{t("installments.totalPayable")}</span>
                  <span>{money(previewTotal)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">{t("installments.perInstallmentApprox")}</span>
                  <span>{money(previewPer)}</span>
                </div>
              </div>
            </div>
          </ScrollArea>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPlanOpen(false)}>{t("installments.cancel")}</Button>
            <Button onClick={submitPlan} disabled={createPlan.isPending}>
              {createPlan.isPending ? t("installments.recording") : t("installments.recordPurchase")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Pay installment dialog */}
      <Dialog open={payOpen} onOpenChange={setPayOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("installments.settleInstallment")}</DialogTitle>
            <DialogDescription>{payTarget?.label}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="rounded-md border p-3 flex items-center justify-between text-sm">
              <span className="text-muted-foreground">{t("installments.amount")}</span>
              <span className="text-lg font-light">{money(payTarget?.amount ?? 0)}</span>
            </div>
            <div className="space-y-2">
              <Label>{t("installments.paymentDate")}</Label>
              <Input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>{t("installments.fundedBy")}</Label>
              <Select value={funding} onValueChange={(v) => setFunding(v as "company" | "partner")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="company">{t("installments.companyCashBank")}</SelectItem>
                  <SelectItem value="partner">{t("installments.partnerCapitalAccount")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {funding === "company" ? (
              <div className="space-y-2">
                <Label>{t("installments.cashBankAccount")}</Label>
                <Select value={payAccount} onValueChange={setPayAccount}>
                  <SelectTrigger><SelectValue placeholder={t("installments.selectAccount")} /></SelectTrigger>
                  <SelectContent>
                    {cashAccounts.map((a: any) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.account_code} - {a.account_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div className="space-y-2">
                <Label className="flex items-center gap-1">
                  <Wallet className="h-3.5 w-3.5" /> {t("installments.partnerCapitalAccount")}</Label>
                <Select value={capitalAccount} onValueChange={setCapitalAccount}>
                  <SelectTrigger><SelectValue placeholder={t("installments.selectPartner")} /></SelectTrigger>
                  <SelectContent>
                    {capitalAccounts.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.partner_name} - {a.bank_name} ..{a.account_last4}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-2">
              <Label>{t("installments.referenceOptional")}</Label>
              <Input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder={t("installments.bankTransferReference")} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPayOpen(false)}>{t("installments.cancel")}</Button>
            <Button onClick={submitPay} disabled={payInstallment.isPending}>
              {payInstallment.isPending ? t("installments.posting") : t("installments.postSettlement")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit schedule dialog */}
      <Dialog open={!!editPlan} onOpenChange={(o) => !o && setEditPlan(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("installments.editInstallmentSchedule")}</DialogTitle>
            <DialogDescription>
              {t("installments.editDescription", { description: editPlan?.description ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>{t("installments.numberOfInstallments")}</Label>
              <Input
                type="number"
                min={(editPlan?.paidCount ?? 0) + 1}
                value={editCount}
                onChange={(e) => setEditCount(e.target.value)}
              />
              {editPlan && Number(editCount) > editPlan.paidCount && (
                <p className="text-xs text-muted-foreground">
                  {t("installments.remainingPayments", {
                    count: Number(editCount) - editPlan.paidCount,
                    amount: money(editPlan.outstanding / Math.max(1, Number(editCount) - editPlan.paidCount)),
                  })}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label>{t("installments.financeCharge")}</Label>
              <Input
                type="number"
                min="0"
                step="0.01"
                value={editFinanceCharge}
                onChange={(e) => setEditFinanceCharge(e.target.value)}
              />
            </div>
            {editPlan && (
              <FinanceChargeComparison
                currentFinanceCharge={Number(editPlan.finance_charge || 0)}
                currentTotalPayable={Number(editPlan.total_payable || 0)}
                currentInstallmentCount={Number(editPlan.installment_count || 0)}
                nextFinanceCharge={Number(editFinanceCharge)}
                nextInstallmentCount={Number(editCount)}
                cashPrice={Number(editPlan.cash_price || 0)}
                paidAmount={Number(editPlan.paidAmount || 0)}
                paidCount={editPlan.paidCount}
                money={money}
                asset={
                  editLinkedAsset
                    ? {
                        name: editLinkedAsset.name,
                        netBookValue: editLinkedAsset.netBookValue,
                        monthlyDepreciation: editLinkedAsset.monthlyDepreciation,
                        monthsRemaining: editLinkedAsset.monthsRemaining,
                      }
                    : null
                }
              />
            )}
            {editIntegrity && <InstallmentIntegrityChecklist result={editIntegrity} />}
            <div className="space-y-2">
              <Label>{t("installments.firstDueDate")}</Label>
              <Input type="date" value={editFirstDue} onChange={(e) => setEditFirstDue(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>{t("installments.frequency")}</Label>
              <Select value={editFrequency} onValueChange={(v) => setEditFrequency(v as InstallmentFrequency)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {FREQUENCIES.map((f) => (
                    <SelectItem key={f.value} value={f.value}>{t(`installments.frequencies.${f.value}`)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditPlan(null)}>{t("installments.cancel")}</Button>
            <Button
              onClick={submitEdit}
              disabled={reschedulePlan.isPending || !!editIntegrity?.hasErrors}
            >
              {reschedulePlan.isPending ? t("installments.updating") : t("installments.updateSchedule")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Invoice & fixed asset dialog */}
      <Dialog open={!!detailsPlan} onOpenChange={(o) => !o && setDetailsPlan(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("installments.invoiceAmpFixedAsset")}</DialogTitle>
            <DialogDescription>
              {t("installments.detailsDescription", { description: detailsPlan?.description ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[70vh]">
            <div className="space-y-4 pe-2">
              <div className="space-y-2">
                <Label>{t("installments.fixedAssetClass")}</Label>
                <Select value={detailsClass} onValueChange={setDetailsClass}>
                  <SelectTrigger><SelectValue placeholder={t("installments.doNotCapitalise")} /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{t("installments.doNotAddToAsset")}</SelectItem>
                    {detailsClasses.map((c: any) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                        {c.useful_life_months ? t("installments.lifeYears", { years: Math.round(c.useful_life_months / 12) }) : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {t("installments.selectingAClassRegistersOr")}</p>
              </div>
              <div className="space-y-2">
                <Label>{t("installments.assetTagOptional")}</Label>
                <Input
                  value={detailsTag}
                  onChange={(e) => setDetailsTag(e.target.value)}
                  placeholder={t("installments.eGKitOven01")}
                  disabled={detailsClass === "none"}
                />
              </div>
              {detailsClass !== "none" && detailsPlan && (
                <div className="space-y-2">
                  <Label>{t("installments.depreciationSchedulePreview")}</Label>
                  {(() => {
                    const cls: any = detailsClasses.find((c: any) => c.id === detailsClass);
                    if (!cls) return null;
                    const asset: any = (detailsAssets as any[]).find((a) => a.id === detailsPlan.asset_id);
                    return (
                      <DepreciationSchedulePreview
                        cost={Number(asset?.cost ?? detailsPlan.cash_price) || 0}
                        startDate={asset?.in_service_date ?? detailsPlan.purchase_date}
                        usefulLifeMonths={asset?.useful_life_months ?? cls.useful_life_months}
                        depreciationMethod={cls.depreciation_method}
                        salvageRatePct={cls.salvage_rate_pct}
                        accumulatedPosted={Number(asset?.accumulated_depreciation ?? 0)}
                      />
                    );
                  })()}
                </div>
              )}
              {restaurant?.id && (
                <div className="space-y-2">
                  <Label>{t("installments.invoiceReceipt")}</Label>
                  <InvoiceImageUploader
                    imageUrl={detailsInvoice}
                    onImageChange={setDetailsInvoice}
                    restaurantId={restaurant.id}
                  />
                </div>
              )}
            </div>
          </ScrollArea>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDetailsPlan(null)}>{t("installments.cancel")}</Button>
            <Button onClick={submitDetails} disabled={updatePlanDetails.isPending}>
              {updatePlanDetails.isPending ? t("installments.saving") : t("installments.saveChanges")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <InstallmentAuditTrailDialog
        planId={auditPlan?.id ?? null}
        title={auditPlan?.description}
        open={!!auditPlan}
        onOpenChange={(o) => !o && setAuditPlan(null)}
      />
    </div>
  );
}