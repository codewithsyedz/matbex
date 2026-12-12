import { useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger, SheetDescription } from "@/components/ui/sheet";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Download, FileText, Save, RotateCcw, ExternalLink, ShieldCheck, Info,
  CheckCircle2, Circle, AlertTriangle, ChevronDown, History, BookOpen,
  ArrowRight, ArrowLeft,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { db } from "@/integrations/db/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { format } from "date-fns";
import {
  computeVatReturn,
  EMPTY_ADJUSTMENTS,
  formatPeriodLabel,
  monthBounds,
  quarterBounds,
  type PeriodMode,
  type VatAdjustments,
  type BoxRow,
  buildVatReturnCsv,
  downloadCsv,
} from "@/lib/vatReturn";
import { exportVatReturnPdf } from "@/lib/vatReturnPdf";
import { VatRecoverableReconciliationPanel } from "@/components/accounting/VatRecoverableReconciliationPanel";
import { VatRemittancePanel } from "@/components/accounting/VatRemittancePanel";
import { cn } from "@/lib/utils";
import { useTranslation } from "react-i18next";

/** Month name in the interface language (0 = January). */
const monthName = (lang: string, m: number, style: "long" | "short" = "long") =>
  new Date(2000, m, 1).toLocaleString(lang, { month: style });

const fmt = (n: number) =>
  n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type FilingStatus = "draft" | "ready" | "submitted" | "paid";

const STATUS_TONE: Record<FilingStatus, string> = {
  draft: "bg-muted text-foreground",
  ready: "bg-blue-500/10 text-blue-700 dark:text-blue-400",
  submitted: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
  paid: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
};

const STEPS = [1, 2, 3, 4] as const;
const GUIDE_BOXES = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16"] as const;

interface LedgerVatFigures {
  output_vat: number; output_net: number; input_vat: number; input_net: number;
  unposted_days: number; unposted_vat: number;
  days_without_eod: number; days_without_eod_vat: number;
  pending_vat_split: number; pending_vat_split_vat: number;
}

export default function VatReturn() {
  const { restaurant, user } = useAuth() as any;
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const isAr = lang.startsWith("ar");
  const queryClient = useQueryClient();
  const now = new Date();

  // ---- Period state ----
  const [mode, setMode] = useState<PeriodMode>("quarter");
  const [year, setYear] = useState(now.getFullYear());
  const [quarter, setQuarter] = useState<1 | 2 | 3 | 4>(
    (Math.floor(now.getMonth() / 3) + 1) as 1 | 2 | 3 | 4,
  );
  const [month, setMonth] = useState(now.getMonth());

  const { start, end } = useMemo(
    () => (mode === "quarter" ? quarterBounds(year, quarter) : monthBounds(year, month)),
    [mode, year, quarter, month],
  );
  const startISO = format(start, "yyyy-MM-dd");
  const endISO = format(end, "yyyy-MM-dd");
  const endExclusive = new Date(end);
  endExclusive.setDate(endExclusive.getDate() + 1);

  // ---- Stepper state ----
  const [step, setStep] = useState(1);

  // ---- Figures from the books (whole business: every restaurant and branch) ----
  // Output VAT = 2200 VAT Payable credited by posted sales; input VAT = 1180 Input VAT
  // Recoverable. The return agrees with the ledger; what is not in the books yet is listed.
  const tenantId: string | undefined = restaurant?.tenant_id;
  const ledgerQ = useQuery({
    queryKey: ["vat-ledger-figures", tenantId, startISO, endISO],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await db.rpc("vat_return_ledger_figures" as never, {
        p_tenant_id: tenantId, p_start: startISO, p_end: endISO,
      } as never);
      if (error) throw error;
      return data as unknown as LedgerVatFigures;
    },
  });
  const lf = ledgerQ.data;
  const salesRows = lf ? [{ subtotal: lf.output_net, tax: lf.output_vat, total: lf.output_net + lf.output_vat }] : [];
  const purchaseRows = lf ? [{ subtotal: lf.input_net, tax_amount: lf.input_vat, total_amount: lf.input_net + lf.input_vat }] : [];

  // ---- Previous period (for delta warning) ----
  const prevPeriod = useMemo(() => {
    const d = new Date(start);
    d.setMonth(d.getMonth() - (mode === "quarter" ? 3 : 1));
    return mode === "quarter"
      ? quarterBounds(d.getFullYear(), (Math.floor(d.getMonth() / 3) + 1) as 1 | 2 | 3 | 4)
      : monthBounds(d.getFullYear(), d.getMonth());
  }, [start, mode]);

  const prevLedgerQ = useQuery({
    queryKey: ["vat-ledger-figures", tenantId, format(prevPeriod.start, "yyyy-MM-dd"), format(prevPeriod.end, "yyyy-MM-dd")],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await db.rpc("vat_return_ledger_figures" as never, {
        p_tenant_id: tenantId, p_start: format(prevPeriod.start, "yyyy-MM-dd"), p_end: format(prevPeriod.end, "yyyy-MM-dd"),
      } as never);
      if (error) throw error;
      return data as unknown as LedgerVatFigures;
    },
  });
  const plf = prevLedgerQ.data;

  // ---- Saved filing record ----
  const savedQ = useQuery({
    queryKey: ["vat-return-saved", restaurant?.id, startISO, endISO],
    enabled: !!restaurant?.id,
    queryFn: async () => {
      const { data, error } = await db
        .from("vat_returns")
        .select("*")
        .eq("restaurant_id", restaurant!.id)
        .eq("period_start", startISO)
        .eq("period_end", endISO)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const auditQ = useQuery({
    queryKey: ["vat-adj-log", restaurant?.id, startISO, endISO],
    enabled: !!restaurant?.id,
    queryFn: async () => {
      const { data, error } = await db
        .from("vat_return_adjustments_log")
        .select("*")
        .eq("restaurant_id", restaurant!.id)
        .eq("period_start", startISO)
        .eq("period_end", endISO)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
  });

  // ---- Adjustments + form state ----
  const [adjustments, setAdjustments] = useState<VatAdjustments>(EMPTY_ADJUSTMENTS);
  const [notes, setNotes] = useState("");
  const [zatcaMode, setZatcaMode] = useState(false);
  const [adjReason, setAdjReason] = useState("");
  const [status, setStatus] = useState<FilingStatus>("draft");
  const [sadadNumber, setSadadNumber] = useState("");
  const [submittedAt, setSubmittedAt] = useState<string>("");
  const lastSavedAdjRef = useRef<VatAdjustments>(EMPTY_ADJUSTMENTS);

  useEffect(() => {
    if (!savedQ.data) {
      setAdjustments(EMPTY_ADJUSTMENTS);
      lastSavedAdjRef.current = EMPTY_ADJUSTMENTS;
      setNotes("");
      setStatus("draft");
      setSadadNumber("");
      setSubmittedAt("");
      setZatcaMode(false);
      return;
    }
    const d = savedQ.data as any;
    const next: VatAdjustments = {
      box1_adjustment: Number(d.box1_adjustment) || 0,
      box1_1_amount: Number(d.box1_1_amount) || 0, box1_1_adjustment: Number(d.box1_1_adjustment) || 0,
      box2_amount: Number(d.box2_amount) || 0, box2_adjustment: Number(d.box2_adjustment) || 0,
      box3_amount: Number(d.box3_amount) || 0, box3_adjustment: Number(d.box3_adjustment) || 0,
      box4_amount: Number(d.box4_amount) || 0, box4_adjustment: Number(d.box4_adjustment) || 0,
      box5_amount: Number(d.box5_amount) || 0, box5_adjustment: Number(d.box5_adjustment) || 0,
      box7_adjustment: Number(d.box7_adjustment) || 0,
      box7_1_amount: Number(d.box7_1_amount) || 0, box7_1_adjustment: Number(d.box7_1_adjustment) || 0,
      box8_amount: Number(d.box8_amount) || 0, box8_adjustment: Number(d.box8_adjustment) || 0,
      box8_1_amount: Number(d.box8_1_amount) || 0, box8_1_adjustment: Number(d.box8_1_adjustment) || 0,
      box9_amount: Number(d.box9_amount) || 0, box9_adjustment: Number(d.box9_adjustment) || 0,
      box9_1_amount: Number(d.box9_1_amount) || 0, box9_1_adjustment: Number(d.box9_1_adjustment) || 0,
      box10_amount: Number(d.box10_amount) || 0, box10_adjustment: Number(d.box10_adjustment) || 0,
      box11_amount: Number(d.box11_amount) || 0, box11_adjustment: Number(d.box11_adjustment) || 0,
      box14_corrections: Number(d.box14_corrections) || 0,
      box15_credit_carried: Number(d.box15_credit_carried) || 0,
    };
    setAdjustments(next);
    lastSavedAdjRef.current = next;
    setNotes(d.notes ?? "");
    setStatus((d.status as FilingStatus) ?? "draft");
    setSadadNumber(d.sadad_number ?? "");
    setSubmittedAt(d.submitted_at ? format(new Date(d.submitted_at), "yyyy-MM-dd") : "");
    setZatcaMode(!!d.zatca_mode);
  }, [savedQ.data, startISO, endISO]);

  const result = useMemo(
    () => computeVatReturn(salesRows, purchaseRows, [], adjustments),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lf, adjustments],
  );

  const prevResult = useMemo(
    () => computeVatReturn(plf ? [{ subtotal: plf.output_net, tax: plf.output_vat, total: plf.output_net + plf.output_vat }] : [], [], [], EMPTY_ADJUSTMENTS),
    [plf],
  );

  // ---- Smart warnings ----
  const warnings = useMemo(() => {
    const list: { id: string; level: "warn" | "info"; title: string; msg: string }[] = [];
    if (lf) {
      if (lf.unposted_days > 0) {
        list.push({ id: "unposted", level: "warn", title: t("vatReturn.warn.unpostedTitle", { count: lf.unposted_days }), msg: t("vatReturn.warn.unpostedMsg", { amount: fmt(lf.unposted_vat) }) });
      }
      if (lf.days_without_eod > 0) {
        list.push({ id: "noEod", level: "warn", title: t("vatReturn.warn.noEodTitle", { count: lf.days_without_eod }), msg: t("vatReturn.warn.noEodMsg", { amount: fmt(lf.days_without_eod_vat) }) });
      }
      if (lf.pending_vat_split > 0) {
        list.push({ id: "vatSplit", level: "info", title: t("vatReturn.warn.vatSplitTitle", { count: lf.pending_vat_split }), msg: t("vatReturn.warn.vatSplitMsg", { amount: fmt(lf.pending_vat_split_vat) }) });
      }
      if (lf.output_vat === 0 && lf.unposted_days === 0) {
        list.push({ id: "noOutput", level: "warn", title: t("vatReturn.warn.noOutputTitle"), msg: t("vatReturn.warn.noOutputMsg") });
      }
    }
    const prevSalesVat = prevResult.totals.salesVat;
    if (prevSalesVat > 0) {
      const delta = Math.abs(result.totals.salesVat - prevSalesVat) / prevSalesVat;
      if (delta > 0.3) {
        list.push({
          id: "bigChange",
          level: "info",
          title: t("vatReturn.warn.bigChangeTitle", { pct: (delta * 100).toFixed(0) }),
          msg: t("vatReturn.warn.bigChangeMsg", { from: fmt(prevSalesVat), to: fmt(result.totals.salesVat) }),
        });
      }
    }
    const hasAnyAdj =
      adjustments.box14_corrections !== 0 ||
      adjustments.box15_credit_carried !== 0 ||
      Object.entries(adjustments).some(([k, v]) => k.endsWith("_adjustment") && Number(v) !== 0);
    if (hasAnyAdj && !notes.trim()) {
      list.push({ id: "noReason", level: "warn", title: t("vatReturn.warn.noReasonTitle"), msg: t("vatReturn.warn.noReasonMsg") });
    }
    return list;
  }, [lf, result, prevResult, adjustments, notes, t]);

  // ---- Checklist ----
  const checklist = useMemo(() => {
    const items = [
      { key: "sales", ok: !!lf && lf.unposted_days === 0 && lf.days_without_eod === 0 },
      { key: "purchases", ok: !!lf && lf.pending_vat_split === 0 },
      { key: "vat", ok: !!lf && lf.output_vat > 0 },
      { key: "adjReviewed", ok: notes.trim().length > 0 || !warnings.some((w) => w.id === "noReason") },
      { key: "period", ok: end.getTime() < Date.now() },
    ];
    return items;
  }, [lf, notes, warnings, end]);

  const allChecksOk = checklist.every((c) => c.ok);

  // ---- Mutations ----
  const saveMut = useMutation({
    mutationFn: async (overrideStatus?: FilingStatus) => {
      if (!restaurant?.id) throw new Error(t("vatReturn.noRestaurant"));
      const newStatus = overrideStatus ?? status;
      const payload: any = {
        restaurant_id: restaurant.id,
        tenant_id: (restaurant as any).tenant_id ?? null,
        period_start: startISO,
        period_end: endISO,
        box1_amount: result.sales.find((r) => r.key === "box1")!.amount,
        box7_amount: result.purchases.find((r) => r.key === "box7")!.amount,
        notes,
        zatca_mode: zatcaMode,
        status: newStatus,
        sadad_number: sadadNumber || null,
        submitted_at: submittedAt ? new Date(submittedAt).toISOString() : null,
        ...adjustments,
      };
      const { data: saved, error } = await db
        .from("vat_returns")
        .upsert(payload, { onConflict: "restaurant_id,period_start,period_end" })
        .select()
        .single();
      if (error) throw error;

      // Diff adjustments for audit log
      const prev = lastSavedAdjRef.current;
      const changed: { field_key: string; old_value: number; new_value: number }[] = [];
      for (const k of Object.keys(adjustments) as (keyof VatAdjustments)[]) {
        const a = Number(prev[k] ?? 0);
        const b = Number(adjustments[k] ?? 0);
        if (a !== b) changed.push({ field_key: k, old_value: a, new_value: b });
      }
      if (changed.length > 0) {
        const rows = changed.map((c) => ({
          ...c,
          vat_return_id: saved.id,
          restaurant_id: restaurant!.id,
          tenant_id: (restaurant as any).tenant_id ?? null,
          period_start: startISO,
          period_end: endISO,
          reason: adjReason || notes || null,
          changed_by: user?.id ?? null,
        }));
        await db.from("vat_return_adjustments_log").insert(rows);
      }
      lastSavedAdjRef.current = { ...adjustments };
      if (overrideStatus) setStatus(overrideStatus);
      return saved;
    },
    onSuccess: () => {
      toast.success(t("vatReturn.saved"));
      setAdjReason("");
      queryClient.invalidateQueries({ queryKey: ["vat-return-saved"] });
      queryClient.invalidateQueries({ queryKey: ["vat-adj-log"] });
    },
    onError: (e: any) => toast.error(e.message || t("vatReturn.saveFailed")),
  });

  const periodLabel = formatPeriodLabel(start, end, lang);
  const periodCode = mode === "quarter" ? t("vatReturn.quarterCode", { q: quarter, year }) : `${monthName(lang, month)} ${year}`;
  const isLoading = ledgerQ.isLoading;
  const labelOf = (r: BoxRow) => t(`vatReturn.boxes.${r.key}`, { defaultValue: r.description });

  const setAdj = (k: keyof VatAdjustments) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setAdjustments((a) => ({ ...a, [k]: Number(e.target.value) || 0 }));

  const handleExportPdf = () =>
    exportVatReturnPdf(result, {
      restaurantName: restaurant?.name ?? "Restaurant",
      periodStart: start,
      periodEnd: end,
      currency: (restaurant as any)?.currency ?? "SAR",
      arabic: isAr,
      periodCode,
    });

  const handleExportCsv = () =>
    downloadCsv(`vat-return-${startISO}_to_${endISO}.csv`, buildVatReturnCsv(result));

  return (
    <>
      <div className="container max-w-6xl py-6 space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4 min-h-[56px]">
          <div className="min-w-[240px] flex-1"><div className="flex items-center gap-3">
              <h1 className="font-display text-2xl md:text-3xl font-semibold tracking-tight">
                {t("vatReturn.title")}
              </h1>
              <Badge className={cn("text-xs px-2 py-0.5", STATUS_TONE[status])}>
                {t(`vatReturn.status.${status}`)}
              </Badge>
              {zatcaMode && (
                <Badge variant="outline" className="text-xs gap-1">
                  <ShieldCheck className="h-3 w-3" /> {t("vatReturn.zatca")}
                </Badge>
              )}
            </div>
            <p className="text-sm text-muted-foreground mt-1">
              {periodCode} · {periodLabel} · {t("vatReturn.basis")}
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">{t("vatReturn.basisHelp")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 me-2">
              <Switch id="zatca-mode" checked={zatcaMode} onCheckedChange={setZatcaMode} />
              <Label htmlFor="zatca-mode" className="text-xs cursor-pointer">{t("vatReturn.zatcaMode")}</Label>
            </div>
            <ZatcaMappingSheet />
            <Button variant="outline" size="sm" onClick={handleExportCsv} disabled={isLoading}>
              <Download className="h-4 w-4 me-2" /> {t("vatReturn.csv")}
            </Button>
            <Button variant="outline" size="sm" onClick={handleExportPdf} disabled={isLoading}>
              <FileText className="h-4 w-4 me-2" /> {t("vatReturn.pdf")}
            </Button>
            <Button size="sm" onClick={() => saveMut.mutate(undefined)} disabled={saveMut.isPending || isLoading}>
              <Save className="h-4 w-4 me-2" /> {saveMut.isPending ? t("vatReturn.saving") : t("vatReturn.save")}
            </Button>
          </div>
        </div>

        {/* Period selector */}
        <Card>
          <CardContent className="pt-6">
            <div className="flex flex-wrap items-end gap-4">
              <Tabs value={mode} onValueChange={(v) => setMode(v as PeriodMode)}>
                <TabsList>
                  <TabsTrigger value="quarter">{t("vatReturn.quarterly")}</TabsTrigger>
                  <TabsTrigger value="month">{t("vatReturn.monthly")}</TabsTrigger>
                </TabsList>
              </Tabs>
              {mode === "quarter" ? (
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">{t("vatReturn.quarter")}</Label>
                  <Select value={String(quarter)} onValueChange={(v) => setQuarter(Number(v) as 1 | 2 | 3 | 4)}>
                    <SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {[1, 2, 3, 4].map((q) => (
                        <SelectItem key={q} value={String(q)}>
                          {t("vatReturn.quarterOption", { q, from: monthName(lang, (q - 1) * 3, "short"), to: monthName(lang, q * 3 - 1, "short") })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">{t("vatReturn.month")}</Label>
                  <Select value={String(month)} onValueChange={(v) => setMonth(Number(v))}>
                    <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 12 }, (_, i) => (
                        <SelectItem key={i} value={String(i)}>{monthName(lang, i)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">{t("vatReturn.year")}</Label>
                <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
                  <SelectTrigger className="w-[120px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: 5 }, (_, i) => now.getFullYear() - i).map((y) => (
                      <SelectItem key={y} value={String(y)}>{y}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Stepper */}
        <Stepper current={step} onSelect={setStep} />

        {/* Input VAT ledger reconciliation */}
        <VatRecoverableReconciliationPanel
          restaurantId={restaurant?.id}
          dateFrom={startISO}
          dateTo={endISO}
        />

        {/* VAT remittance / payment to the tax authority */}
        <VatRemittancePanel
          restaurantId={restaurant?.id}
          periodStart={startISO}
          periodEnd={endISO}
          vatReturnId={(savedQ.data as any)?.id ?? null}
        />

        {/* Smart warnings */}
        {warnings.length > 0 && (
          <div className="space-y-2">
            {warnings.map((w, i) => (
              <Alert key={i} variant={w.level === "warn" ? "destructive" : "default"}>
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle>{w.title}</AlertTitle>
                <AlertDescription>{w.msg}</AlertDescription>
              </Alert>
            ))}
          </div>
        )}

        {/* Step content */}
        {step === 1 && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-medium">{t("vatReturn.stepTitle", { n: 1, label: t("vatReturn.steps.1") })}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Stat label={t("vatReturn.stat.outputBooks")} value={fmt(lf?.output_vat ?? 0)} />
                <Stat label={t("vatReturn.stat.inputBooks")} value={fmt(lf?.input_vat ?? 0)} />
                <Stat label={t("vatReturn.stat.notInBooks")} value={fmt((lf?.unposted_vat ?? 0) + (lf?.days_without_eod_vat ?? 0) + (lf?.pending_vat_split_vat ?? 0))} />
              </div>
              <ul className="space-y-2 mt-4">
                {checklist.map((c) => (
                  <li key={c.key} className="flex items-center gap-2 text-sm">
                    {c.ok ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    ) : (
                      <Circle className="h-4 w-4 text-muted-foreground" />
                    )}
                    <span className={c.ok ? "" : "text-muted-foreground"}>{t(`vatReturn.check.${c.key}`)}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}

        {step === 2 && (
          <>
            <SectionCard
              title={t("vatReturn.salesTitle")}
              loading={isLoading}
              rows={result.sales}
              labelOf={labelOf}
              totals={{
                number: "6",
                description: t("vatReturn.totalSales"),
                amount: result.totals.salesAmount,
                adjustment: result.totals.salesAdjustment,
                vat: result.totals.salesVat,
              }}
              adjustments={adjustments}
              setAdj={setAdj}
              readOnly
            />
            <SectionCard
              title={t("vatReturn.purchasesTitle")}
              loading={isLoading}
              rows={result.purchases}
              labelOf={labelOf}
              totals={{
                number: "12",
                description: t("vatReturn.totalPurchases"),
                amount: result.totals.purchasesAmount,
                adjustment: result.totals.purchasesAdjustment,
                vat: result.totals.purchasesVat,
              }}
              adjustments={adjustments}
              setAdj={setAdj}
              readOnly
            />
          </>
        )}

        {step === 3 && (
          <>
            <SectionCard
              title={t("vatReturn.salesTitle")}
              loading={isLoading}
              rows={result.sales}
              labelOf={labelOf}
              totals={{
                number: "6",
                description: t("vatReturn.totalSales"),
                amount: result.totals.salesAmount,
                adjustment: result.totals.salesAdjustment,
                vat: result.totals.salesVat,
              }}
              adjustments={adjustments}
              setAdj={setAdj}
            />
            <SectionCard
              title={t("vatReturn.purchasesTitle")}
              loading={isLoading}
              rows={result.purchases}
              labelOf={labelOf}
              totals={{
                number: "12",
                description: t("vatReturn.totalPurchases"),
                amount: result.totals.purchasesAmount,
                adjustment: result.totals.purchasesAdjustment,
                vat: result.totals.purchasesVat,
              }}
              adjustments={adjustments}
              setAdj={setAdj}
            />

            {/* Net VAT block (Boxes 13–16) */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base font-medium">{t("vatReturn.net.title")}</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-muted-foreground text-xs uppercase tracking-wide">
                        <th className="text-start py-2 pe-4 w-16">{t("vatReturn.col.box")}</th>
                        <th className="text-start py-2 pe-4">{t("vatReturn.col.description")}</th>
                        <th className="text-end py-2 ps-4 w-48">{t("vatReturn.col.vatAmount")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="border-b">
                        <td className="py-2 pe-4">13</td>
                        <td className="py-2 pe-4">{t("vatReturn.net.box13")}</td>
                        <td className="py-2 ps-4 text-end tabular-nums">{fmt(result.totals.netVatBeforeCorrections)}</td>
                      </tr>
                      <tr className="border-b">
                        <td className="py-2 pe-4">14</td>
                        <td className="py-2 pe-4">{t("vatReturn.net.box14")}</td>
                        <td className="py-2 ps-4 text-end">
                          <Input type="number" step="0.01" value={adjustments.box14_corrections} onChange={setAdj("box14_corrections")} className="h-8 text-end tabular-nums w-40 ms-auto" />
                        </td>
                      </tr>
                      <tr className="border-b">
                        <td className="py-2 pe-4">15</td>
                        <td className="py-2 pe-4">{t("vatReturn.net.box15")}</td>
                        <td className="py-2 ps-4 text-end">
                          <Input type="number" step="0.01" value={adjustments.box15_credit_carried} onChange={setAdj("box15_credit_carried")} className="h-8 text-end tabular-nums w-40 ms-auto" />
                        </td>
                      </tr>
                      <tr className="bg-muted/40 font-medium">
                        <td className="py-3 pe-4">16</td>
                        <td className="py-3 pe-4">{t("vatReturn.net.box16")}</td>
                        <td className="py-3 ps-4 text-end tabular-nums text-primary">{fmt(result.totals.netVatDue)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
                  <div className="space-y-2">
                    <Label className="text-xs text-muted-foreground">{t("vatReturn.adjReason")}</Label>
                    <Input
                      value={adjReason}
                      onChange={(e) => setAdjReason(e.target.value)}
                      placeholder={t("vatReturn.adjReasonPlaceholder")}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label className="text-xs text-muted-foreground">{t("vatReturn.notes")}</Label>
                    <Textarea
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder={t("vatReturn.notesPlaceholder")}
                      rows={2}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between mt-4">
                  <Button variant="ghost" size="sm" onClick={() => { setAdjustments(EMPTY_ADJUSTMENTS); setNotes(""); }}>
                    <RotateCcw className="h-3.5 w-3.5 me-2" /> {t("vatReturn.reset")}
                  </Button>
                  <p className="text-xs text-muted-foreground">{t("vatReturn.baseCurrency")}</p>
                </div>
              </CardContent>
            </Card>
          </>
        )}

        {step === 4 && (
          <FinalReview
            periodCode={periodCode}
            periodLabel={periodLabel}
            result={result}
            checklistOk={allChecksOk}
            status={status}
            sadadNumber={sadadNumber}
            submittedAt={submittedAt}
            onSadadChange={setSadadNumber}
            onSubmittedAtChange={setSubmittedAt}
            onMarkReady={() => saveMut.mutate("ready")}
            onMarkSubmitted={() => saveMut.mutate("submitted")}
            onMarkPaid={() => saveMut.mutate("paid")}
            onExportPdf={handleExportPdf}
          />
        )}

        {/* Stepper navigation */}
        <div className="flex justify-between">
          <Button variant="outline" size="sm" disabled={step === 1} onClick={() => setStep((s) => Math.max(1, s - 1))}>
            <ArrowLeft className="h-4 w-4 me-2 rtl:rotate-180" /> {t("vatReturn.back")}
          </Button>
          <Button size="sm" disabled={step === 4} onClick={() => setStep((s) => Math.min(4, s + 1))}>
            {t("vatReturn.next")} <ArrowRight className="h-4 w-4 ms-2 rtl:rotate-180" />
          </Button>
        </div>

        {/* Audit log */}
        <AuditLog rows={auditQ.data ?? []} />
      </div>
    </>
  );
}

/* ---------------- Stepper ---------------- */

function Stepper({ current, onSelect }: { current: number; onSelect: (n: number) => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 sm:gap-4 overflow-x-auto py-2">
      {STEPS.map((id, i) => {
        const active = current === id;
        const done = current > id;
        return (
          <div key={id} className="flex items-center gap-2 sm:gap-4 shrink-0">
            <button
              type="button"
              onClick={() => onSelect(id)}
              className={cn(
                "flex items-center gap-2 rounded-full px-3 py-1.5 text-sm transition-colors",
                active && "bg-primary text-primary-foreground",
                !active && done && "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
                !active && !done && "bg-muted text-muted-foreground hover:text-foreground",
              )}
            >
              <span className={cn(
                "h-5 w-5 rounded-full grid place-items-center text-[11px] font-medium",
                active ? "bg-primary-foreground/20" : done ? "bg-emerald-500/20" : "bg-foreground/10",
              )}>
                {done ? <CheckCircle2 className="h-3.5 w-3.5" /> : id}
              </span>
              <span className="hidden sm:inline">{t(`vatReturn.steps.${id}`)}</span>
            </button>
            {i < STEPS.length - 1 && <div className="h-px w-6 sm:w-10 bg-border" />}
          </div>
        );
      })}
    </div>
  );
}

/* ---------------- ZATCA Mapping Sheet ---------------- */

function ZatcaMappingSheet() {
  const { t } = useTranslation();
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline" size="sm">
          <BookOpen className="h-4 w-4 me-2" /> {t("vatReturn.guide.button")}
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t("vatReturn.guide.title")}</SheetTitle>
          <SheetDescription>{t("vatReturn.guide.description")}</SheetDescription>
        </SheetHeader>
        <ScrollArea className="h-[calc(100vh-7rem)] mt-4 pe-2">
          <div className="space-y-3 pb-6">
            {GUIDE_BOXES.map((n) => (
              <div key={n} className="border rounded-md p-3">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="text-[11px]">{t("vatReturn.guide.box", { n })}</Badge>
                  <span className="text-sm font-medium">{t(`vatReturn.guide.items.${n}.name`)}</span>
                </div>
                <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed">{t(`vatReturn.guide.items.${n}.meaning`)}</p>
              </div>
            ))}
            <Alert>
              <Info className="h-4 w-4" />
              <AlertDescription className="text-xs">
                {t("vatReturn.guide.future")}
              </AlertDescription>
            </Alert>
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}

/* ---------------- Final Review ---------------- */

function FinalReview(props: {
  periodCode: string;
  periodLabel: string;
  result: ReturnType<typeof computeVatReturn>;
  checklistOk: boolean;
  status: FilingStatus;
  sadadNumber: string;
  submittedAt: string;
  onSadadChange: (v: string) => void;
  onSubmittedAtChange: (v: string) => void;
  onMarkReady: () => void;
  onMarkSubmitted: () => void;
  onMarkPaid: () => void;
  onExportPdf: () => void;
}) {
  const { result, periodCode, periodLabel, checklistOk, status } = props;
  const { t } = useTranslation();
  const payable = result.totals.netVatDue;
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-medium">
          {payable >= 0 ? t("vatReturn.final.readyTitle") : t("vatReturn.final.refundTitle")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="rounded-lg border bg-muted/20 p-5">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">{t("vatReturn.final.period")}</p>
              <p className="text-lg font-light mt-0.5">{periodCode}</p>
              <p className="text-xs text-muted-foreground">{periodLabel}</p>
            </div>
            <div className="text-end">
              <p className="text-xs text-muted-foreground uppercase tracking-wide">
                {payable >= 0 ? t("vatReturn.final.payable") : t("vatReturn.final.refund")}
              </p>
              <p className="text-3xl font-light tracking-tight tabular-nums mt-0.5">
                {t("vatReturn.final.sarAmount", { amount: fmt(Math.abs(payable)) })}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3 mt-5 text-sm">
            <Stat label={t("vatReturn.final.outputVat")} value={fmt(result.totals.salesVat)} prefix={t("vatReturn.final.sar")} />
            <Stat label={t("vatReturn.final.inputVat")} value={fmt(result.totals.purchasesVat)} prefix={t("vatReturn.final.sar")} />
            <Stat label={t("vatReturn.final.adjustments")} value={fmt(result.corrections - result.creditCarried)} prefix={t("vatReturn.final.sar")} />
          </div>
        </div>

        {!checklistOk && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>{t("vatReturn.final.checksTitle")}</AlertTitle>
            <AlertDescription>{t("vatReturn.final.checksBody")}</AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">{t("vatReturn.final.sadad")}</Label>
            <Input value={props.sadadNumber} onChange={(e) => props.onSadadChange(e.target.value)} placeholder={t("vatReturn.final.sadadPlaceholder")} dir="ltr" />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">{t("vatReturn.final.submittedAt")}</Label>
            <Input type="date" value={props.submittedAt} onChange={(e) => props.onSubmittedAtChange(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">{t("vatReturn.final.currentStatus")}</Label>
            <div className="h-9 flex items-center">
              <Badge className={cn("text-xs", STATUS_TONE[status])}>{t(`vatReturn.status.${status}`)}</Badge>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button onClick={props.onExportPdf}>
            <Download className="h-4 w-4 me-2" /> {t("vatReturn.final.downloadPdf")}
          </Button>
          <Button
            variant="outline"
            onClick={() => window.open("https://zatca.gov.sa", "_blank", "noopener,noreferrer")}
            title={t("vatReturn.final.portalPath")}
          >
            <ExternalLink className="h-4 w-4 me-2" /> {t("vatReturn.final.openPortal")}
          </Button>
          {status === "draft" && (
            <Button variant="secondary" onClick={props.onMarkReady} disabled={!checklistOk}>
              {t("vatReturn.final.markReady")}
            </Button>
          )}
          {status === "ready" && (
            <Button variant="secondary" onClick={props.onMarkSubmitted}>
              {t("vatReturn.final.markSubmitted")}
            </Button>
          )}
          {status === "submitted" && (
            <Button variant="secondary" onClick={props.onMarkPaid}>
              {t("vatReturn.final.markPaid")}
            </Button>
          )}
        </div>

        <p className="text-xs text-muted-foreground">
          {t("vatReturn.final.portalHint")} <span className="font-medium">{t("vatReturn.final.portalPath")}</span>
        </p>
      </CardContent>
    </Card>
  );
}

/* ---------------- Audit Log ---------------- */

function AuditLog({ rows }: { rows: any[] }) {
  const [open, setOpen] = useState(false);
  const { t, i18n } = useTranslation();
  return (
    <Card>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger asChild>
          <button className="w-full flex items-center justify-between p-4 text-start">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-muted-foreground" />
              <span className="text-sm font-medium">{t("vatReturn.audit.title")}</span>
              <Badge variant="outline" className="text-[11px]">{rows.length}</Badge>
            </div>
            <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="px-4 pb-4">
            {rows.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("vatReturn.audit.empty")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b text-muted-foreground uppercase tracking-wide">
                      <th className="text-start py-2 pe-4">{t("vatReturn.audit.when")}</th>
                      <th className="text-start py-2 pe-4">{t("vatReturn.audit.field")}</th>
                      <th className="text-end py-2 pe-4">{t("vatReturn.audit.old")}</th>
                      <th className="text-end py-2 pe-4">{t("vatReturn.audit.new")}</th>
                      <th className="text-start py-2 pe-4">{t("vatReturn.audit.reason")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} className="border-b">
                        <td className="py-2 pe-4 whitespace-nowrap">{new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(new Date(r.created_at))}</td>
                        <td className="py-2 pe-4 font-mono">{r.field_key}</td>
                        <td className="py-2 pe-4 text-end tabular-nums">{fmt(Number(r.old_value ?? 0))}</td>
                        <td className="py-2 pe-4 text-end tabular-nums">{fmt(Number(r.new_value ?? 0))}</td>
                        <td className="py-2 pe-4 text-muted-foreground">{r.reason ?? "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}

/* ---------------- Tiny stat block ---------------- */

function Stat({ label, value, prefix }: { label: string; value: number | string; prefix?: string }) {
  return (
    <div className="rounded-md border bg-background p-3">
      <p className="text-[11px] text-muted-foreground uppercase tracking-wide">{label}</p>
      <p className="text-lg font-light tabular-nums mt-1">
        {prefix && <span className="text-xs text-muted-foreground me-1">{prefix}</span>}
        {value}
      </p>
    </div>
  );
}

/* ---------------- Section card (sales / purchases) ---------------- */

function SectionCard({
  title,
  loading,
  rows,
  totals,
  adjustments,
  setAdj,
  labelOf,
  readOnly = false,
}: {
  title: string;
  loading: boolean;
  rows: BoxRow[];
  totals: { number: string; description: string; amount: number; adjustment: number; vat: number };
  adjustments: VatAdjustments;
  setAdj: (k: keyof VatAdjustments) => (e: React.ChangeEvent<HTMLInputElement>) => void;
  labelOf: (r: BoxRow) => string;
  readOnly?: boolean;
}) {
  const adjKey = (boxKey: string): keyof VatAdjustments => `${boxKey}_adjustment` as any;
  const amtKey = (boxKey: string): keyof VatAdjustments => `${boxKey}_amount` as any;
  const autoBoxes = new Set(["box1", "box7"]);
  const { t } = useTranslation();

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-medium">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-muted-foreground text-xs uppercase tracking-wide">
                  <th className="text-start py-2 pe-4 w-16">{t("vatReturn.col.box")}</th>
                  <th className="text-start py-2 pe-4">{t("vatReturn.col.description")}</th>
                  <th className="text-end py-2 ps-4 w-40">{t("vatReturn.col.amount")}</th>
                  <th className="text-end py-2 ps-4 w-40">{t("vatReturn.col.adjustment")}</th>
                  <th className="text-end py-2 ps-4 w-36">{t("vatReturn.col.vatAmount")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className="border-b">
                    <td className="py-2 pe-4 align-middle">{r.number}</td>
                    <td className="py-2 pe-4 align-middle">{labelOf(r)}</td>
                    <td className="py-2 ps-4 text-end align-middle">
                      {autoBoxes.has(r.key) || readOnly ? (
                        <span className="tabular-nums">{fmt(r.amount)}</span>
                      ) : (
                        <Input type="number" step="0.01" value={adjustments[amtKey(r.key)] as number} onChange={setAdj(amtKey(r.key))} className="h-8 text-end tabular-nums w-32 ms-auto" />
                      )}
                    </td>
                    <td className="py-2 ps-4 text-end align-middle">
                      {readOnly ? (
                        <span className="tabular-nums">{fmt(r.adjustment)}</span>
                      ) : (
                        <Input type="number" step="0.01" value={adjustments[adjKey(r.key)] as number} onChange={setAdj(adjKey(r.key))} className="h-8 text-end tabular-nums w-32 ms-auto" />
                      )}
                    </td>
                    <td className="py-2 ps-4 text-end tabular-nums align-middle">
                      {r.vatRate != null ? fmt((r.amount + r.adjustment) * r.vatRate) : ""}
                    </td>
                  </tr>
                ))}
                <tr className="bg-muted/40 font-medium">
                  <td className="py-3 pe-4">{totals.number}</td>
                  <td className="py-3 pe-4">{totals.description}</td>
                  <td className="py-3 ps-4 text-end tabular-nums">{fmt(totals.amount)}</td>
                  <td className="py-3 ps-4 text-end tabular-nums">{fmt(totals.adjustment)}</td>
                  <td className="py-3 ps-4 text-end tabular-nums">{fmt(totals.vat)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}