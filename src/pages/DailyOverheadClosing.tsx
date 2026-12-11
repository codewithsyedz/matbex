import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { format, startOfMonth, endOfMonth, subDays } from "date-fns";
import {
  CheckCircle2, Lock, AlertTriangle, RefreshCw, Download, History,
  CalendarDays, FileText, Unlock, PencilLine,
} from "lucide-react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";

import { useCurrency } from "@/hooks/useCurrency";
import { useBranch } from "@/contexts/BranchContext";
import { usePermissions } from "@/contexts/PermissionsContext";
import { useOverheadData } from "@/hooks/useOverheadData";
import { useDailyOverhead, type DailyOverheadClosure, type DailyOverheadStatus } from "@/hooks/useDailyOverhead";
import OverheadDayBreakdown from "@/components/accounting/OverheadDayBreakdown";
import { OverheadAccrualCard } from "@/components/accounting/OverheadAccrualCard";

const STATUS_TONE: Record<DailyOverheadStatus | "unopened", string> = {
  unopened: "bg-muted text-muted-foreground",
  draft: "bg-muted text-muted-foreground",
  reopened: "bg-muted text-muted-foreground",
  finalized: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  posting_failed: "bg-destructive/15 text-destructive",
  posted: "bg-primary/15 text-primary",
  adjusted: "bg-primary/15 text-primary",
};
const WORKFLOW = ["open", "review", "finalize", "lock", "post", "posted"] as const;

function StatusBadge({ status }: { status: DailyOverheadStatus | "unopened" }) {
  const { t, i18n } = useTranslation();
  const key = STATUS_TONE[status] ? status : "draft";
  return <Badge variant="outline" className={STATUS_TONE[key]}>{t(`overheadClosing.status.${key}`)}</Badge>;
}

export default function DailyOverheadClosing() {
  const { t, i18n } = useTranslation();
  const { format: formatCurrency } = useCurrency();
  const { activeBranchId, pinnedBranchId } = useBranch();
  const { isOwner, isManager, isAccountant } = usePermissions();
  const canManage = isOwner || isManager || isAccountant;

  const branchId = pinnedBranchId ?? activeBranchId ?? null;

  const [searchParams] = useSearchParams();
  const dateParam = searchParams.get("date");
  const [businessDate, setBusinessDate] = useState(
    dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
      ? dateParam
      : format(subDays(new Date(), 1), "yyyy-MM-dd")
  );
  const [periodStart, setPeriodStart] = useState(format(startOfMonth(new Date()), "yyyy-MM-dd"));
  const [periodEnd, setPeriodEnd] = useState(format(endOfMonth(new Date()), "yyyy-MM-dd"));

  const { data: overheadData, isLoading: overheadLoading } = useOverheadData();
  const suggested = Number(overheadData?.dailyOverhead ?? 0);

  const { closure, period, audit, finalizeDay, retryPosting, reopenDay, adjustDay } =
    useDailyOverhead({ branchId, businessDate, periodStart, periodEnd });

  const row: DailyOverheadClosure | null = closure.data ?? null;
  const status: DailyOverheadStatus | "unopened" = row?.status ?? "unopened";
  const isLocked = !!row && ["finalized", "posted", "posting_failed", "adjusted"].includes(row.status);

  const [draftAmount, setDraftAmount] = useState<string>("");
  const effectiveAmount = isLocked
    ? Number(row?.overhead_amount ?? 0)
    : draftAmount !== "" ? Number(draftAmount) : suggested;

  const [reopenOpen, setReopenOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState("");
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustAmount, setAdjustAmount] = useState("");
  const [adjustReason, setAdjustReason] = useState("");

  /** Mirrors the reference the database generates on finalize. */
  const previewReference = useMemo(() => {
    const suffix = branchId ? `-${branchId.replace(/-/g, "").slice(0, 6).toUpperCase()}` : "";
    return `OH-${businessDate.replace(/-/g, "")}${suffix}`;
  }, [branchId, businessDate]);

  const totals = useMemo(() => {
    const rows = period.data ?? [];
    const posted = rows.filter(r => r.status === "posted" || r.status === "adjusted");
    const unposted = rows.filter(r => !["posted", "adjusted"].includes(r.status));
    const sum = (list: DailyOverheadClosure[]) =>
      list.reduce((s, r) => s + Number(r.overhead_amount || 0), 0);
    return {
      total: sum(rows),
      posted: sum(posted),
      unposted: sum(unposted),
      adjustedCount: rows.filter(r => r.status === "adjusted").length,
      failedCount: rows.filter(r => r.status === "posting_failed").length,
      count: rows.length,
    };
  }, [period.data]);

  const handleFinalize = async () => {
    if (!Number.isFinite(effectiveAmount) || effectiveAmount < 0) {
      toast.error(t("overheadClosing.toast.invalidAmount"));
      return;
    }
    try {
      await finalizeDay.mutateAsync({
        amount: Number(effectiveAmount.toFixed(2)),
        breakdown: {
          fixed_overhead: overheadData?.fixedOverhead ?? null,
          payroll_payable: overheadData?.totalPayable ?? null,
          days_in_period: overheadData?.totalDays ?? null,
          source: draftAmount !== "" ? "manual_override" : "calculated",
        },
      });
      toast.success(`Day ${businessDate} finalized and posted`);
    } catch (e: any) {
      toast.error(e?.message || t("overheadClosing.toast.finalizeFailed"));
    }
  };

  const handleRetry = async () => {
    if (!row) return;
    try {
      await retryPosting.mutateAsync(row.id);
      toast.success("GL posting completed");
    } catch (e: any) {
      toast.error(e?.message ?? "GL posting failed again");
    }
  };

  const handleReopen = async () => {
    if (!row) return;
    try {
      await reopenDay.mutateAsync({ closureId: row.id, reason: reopenReason });
      setReopenOpen(false);
      setReopenReason("");
      toast.success(t("overheadClosing.toast.reopened"));
    } catch (e: any) {
      toast.error(e?.message || t("overheadClosing.toast.reopenFailed"));
    }
  };

  const handleAdjust = async () => {
    if (!row) return;
    try {
      await adjustDay.mutateAsync({
        closureId: row.id,
        newAmount: Number(adjustAmount),
        reason: adjustReason,
      });
      setAdjustOpen(false);
      setAdjustAmount("");
      setAdjustReason("");
      toast.success(t("overheadClosing.toast.adjusted"));
    } catch (e: any) {
      toast.error(e?.message || t("overheadClosing.toast.adjustFailed"));
    }
  };

  const exportCsv = () => {
    const rows = period.data ?? [];
    const header = [
      "Business Date", "Overhead Amount", "Status", "GL Reference",
      "GL Posting Date", "Original Amount", "Posting Error",
    ];
    const body = rows.map(r => [
      r.business_date,
      Number(r.overhead_amount).toFixed(2),
      r.status,
      r.gl_reference,
      r.posted_at ? format(new Date(r.posted_at), "yyyy-MM-dd HH:mm") : "",
      r.original_amount != null ? Number(r.original_amount).toFixed(2) : "",
      (r.posting_error ?? "").replace(/[\r\n,]+/g, " "),
    ]);
    const csv = [header, ...body].map(cols => cols.map(c => `"${c}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `daily-overhead-${periodStart}_${periodEnd}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="container mx-auto max-w-7xl py-5 md:py-7 space-y-5 md:space-y-6">
      <header className="space-y-1">
        <h1 className="font-display text-2xl md:text-3xl font-semibold tracking-tight">{t("overheadClosing.dailyOverheadClosing")}</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {t("overheadClosing.reviewTheDayAposS")}</p>
      </header>

      {!canManage && (
        <Alert>
          <Lock className="h-4 w-4" />
          <AlertTitle>{t("overheadClosing.viewOnly")}</AlertTitle>
          <AlertDescription>
            {t("overheadClosing.onlyFinanceRolesOwnerManager")}</AlertDescription>
        </Alert>
      )}

      <OverheadAccrualCard />

      {/* Workflow strip */}
      <Card>
        <CardContent className="pt-6 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {WORKFLOW.map((step, i, arr) => (
            <span key={step} className="flex items-center gap-2">
              <span className={i <= (status === "posted" || status === "adjusted" ? 5 : isLocked ? 3 : 1) ? "font-medium text-foreground" : ""}>
                {t(`overheadClosing.workflow.${step}`)}
              </span>
              {i < arr.length - 1 && <span aria-hidden>→</span>}
            </span>
          ))}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Day panel */}
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0 pb-3">
            <div>
              <CardTitle className="text-base font-medium flex items-center gap-2">
                <CalendarDays className="h-4 w-4" /> {t("overheadClosing.businessDay")}</CardTitle>
              <CardDescription>
                {branchId ? t("overheadClosing.scopedToTheActiveBranch") : t("overheadClosing.consolidatedNoBranchScope")}
              </CardDescription>
            </div>
            <StatusBadge status={status} />
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="business-date">{t("overheadClosing.businessDate")}</Label>
                <Input
                  id="business-date"
                  type="date"
                  value={businessDate}
                  max={format(new Date(), "yyyy-MM-dd")}
                  onChange={e => { setBusinessDate(e.target.value); setDraftAmount(""); }}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="overhead-amount" className="flex items-center gap-2">
                  {t("overheadClosing.overheadPerDay")}
                  {isLocked && <Lock className="h-3.5 w-3.5 text-muted-foreground" />}
                </Label>
                <Input
                  id="overhead-amount"
                  type="number"
                  step="0.01"
                  min="0"
                  disabled={isLocked || !canManage}
                  value={isLocked ? Number(row?.overhead_amount ?? 0).toFixed(2) : draftAmount !== "" ? draftAmount : suggested.toFixed(2)}
                  onChange={e => setDraftAmount(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  {isLocked
                    ? t("overheadClosing.lockedFinalizedValuesAreRead")
                    : overheadLoading
                      ? t("overheadClosing.calculatingSuggestedOverhead")
                      : t("overheadClosing.calculated", { amount: formatCurrency(suggested) })}
                </p>
              </div>
            </div>

            {closure.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : (
              <OverheadDayBreakdown effectiveAmount={effectiveAmount} isLocked={isLocked} />
            )}

            {closure.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : (
              <div className="grid gap-3 rounded-lg border p-4 text-sm sm:grid-cols-2">
                <div>
                  <p className="text-xs text-muted-foreground">{t("overheadClosing.glReference")}</p>
                  <p className="font-mono">{row?.gl_reference ?? previewReference}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">{t("overheadClosing.glPostingDate")}</p>
                  <p>{row?.posted_at ? new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(new Date(row.posted_at)) : "—"}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">{t("overheadClosing.finalized")}</p>
                  <p>{row?.finalized_at ? new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(new Date(row.finalized_at)) : t("overheadClosing.notFinalized")}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">{t("overheadClosing.accountingEntry")}</p>
                  <p className="text-xs">{t("overheadClosing.drDailyOverheadExpenseCr")}</p>
                </div>
              </div>
            )}

            {row?.status === "posting_failed" && (
              <Alert variant="destructive">
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle>{t("overheadClosing.glPostingFailed")}</AlertTitle>
                <AlertDescription className="space-y-2">
                  <p className="text-xs">{row.posting_error ?? t("overheadClosing.unknownError")}</p>
                  <p className="text-xs">{t("overheadClosing.theDayStaysFinalizedAnd")}</p>
                </AlertDescription>
              </Alert>
            )}

            {(row?.status === "posted" || row?.status === "adjusted") && (
              <Alert>
                <CheckCircle2 className="h-4 w-4" />
                <AlertTitle>{t("overheadClosing.postedToTheGeneralLedger")}</AlertTitle>
                <AlertDescription className="text-xs">
                  {t("overheadClosing.postedUnder", { amount: formatCurrency(Number(row.overhead_amount)), reference: row.gl_reference })}
                </AlertDescription>
              </Alert>
            )}

            <Separator />

            <div className="flex flex-wrap gap-2">
              {!isLocked && (
                <Button onClick={handleFinalize} disabled={!canManage || finalizeDay.isPending}>
                  <Lock className="me-2 h-4 w-4" />
                  {t("overheadClosing.finalizeAndPost", { amount: formatCurrency(effectiveAmount || 0) })}
                </Button>
              )}
              {row?.status === "posting_failed" && (
                <Button onClick={handleRetry} disabled={!canManage || retryPosting.isPending}>
                  <RefreshCw className="me-2 h-4 w-4" /> {t("overheadClosing.retryGlPosting")}</Button>
              )}
              {row && ["finalized", "posting_failed"].includes(row.status) && (
                <Button variant="outline" onClick={() => setReopenOpen(true)} disabled={!canManage}>
                  <Unlock className="me-2 h-4 w-4" /> {t("overheadClosing.reopenDay")}</Button>
              )}
              {row && ["posted", "adjusted"].includes(row.status) && (
                <Button
                  variant="outline"
                  onClick={() => { setAdjustAmount(Number(row.overhead_amount).toFixed(2)); setAdjustOpen(true); }}
                  disabled={!canManage}
                >
                  <PencilLine className="me-2 h-4 w-4" /> {t("overheadClosing.adjustReverse")}</Button>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Audit trail */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-medium flex items-center gap-2">
              <History className="h-4 w-4" /> {t("overheadClosing.auditTrail")}</CardTitle>
            <CardDescription>{t("overheadClosing.everyFinalizePostingRetryAnd")}</CardDescription>
          </CardHeader>
          <CardContent>
            <ScrollArea className="h-[320px] pe-3">
              {(audit.data ?? []).length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("overheadClosing.noActivityForThisBusiness")}</p>
              ) : (
                <ol className="space-y-4">
                  {(audit.data ?? []).map(a => (
                    <li key={a.id} className="border-l-2 border-border ps-3">
                      <p className="text-sm font-medium capitalize">{a.action.replace(/_/g, " ")}</p>
                      <p className="text-xs text-muted-foreground">
                        {new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(new Date(a.performed_at))}
                      </p>
                      {a.amount_after != null && (
                        <p className="text-xs">
                          {a.amount_before != null && a.amount_before !== a.amount_after
                            ? t("overheadClosing.auditAmountWas", { amount: formatCurrency(Number(a.amount_after)), was: formatCurrency(Number(a.amount_before)) })
                            : t("overheadClosing.auditAmount", { amount: formatCurrency(Number(a.amount_after)) })}
                        </p>
                      )}
                      {a.gl_reference && <p className="font-mono text-xs text-muted-foreground">{a.gl_reference}</p>}
                      {a.reason && <p className="text-xs italic">{t("overheadClosing.auditReason", { reason: a.reason })}</p>}
                      {a.error_message && <p className="text-xs text-destructive">{a.error_message}</p>}
                    </li>
                  ))}
                </ol>
              )}
            </ScrollArea>
          </CardContent>
        </Card>
      </div>

      {/* Reporting */}
      <Card>
        <CardHeader className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between pb-3">
          <div>
            <CardTitle className="text-base font-medium flex items-center gap-2">
              <FileText className="h-4 w-4" /> {t("overheadClosing.overheadPostingReport")}</CardTitle>
            <CardDescription>{t("overheadClosing.dailyOverheadPostedVsUnposted")}</CardDescription>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label className="text-xs">{t("overheadClosing.from")}</Label>
              <Input type="date" value={periodStart} onChange={e => setPeriodStart(e.target.value)} className="w-[150px]" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t("overheadClosing.to")}</Label>
              <Input type="date" value={periodEnd} onChange={e => setPeriodEnd(e.target.value)} className="w-[150px]" />
            </div>
            <Button variant="outline" onClick={exportCsv} disabled={(period.data ?? []).length === 0}>
              <Download className="me-2 h-4 w-4" /> {t("overheadClosing.csv")}</Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">{t("overheadClosing.totalOverhead")}</p>
              <p className="text-lg font-light">{formatCurrency(totals.total)}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">{t("overheadClosing.posted")}</p>
              <p className="text-lg font-light text-primary">{formatCurrency(totals.posted)}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">{t("overheadClosing.unposted")}</p>
              <p className="text-lg font-light">{formatCurrency(totals.unposted)}</p>
            </div>
            <div className="rounded-lg border p-3">
              <p className="text-xs text-muted-foreground">{t("overheadClosing.adjustedFailed")}</p>
              <p className="text-lg font-light">{totals.adjustedCount} / {totals.failedCount}</p>
            </div>
          </div>

          <div className="rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("overheadClosing.businessDate2")}</TableHead>
                  <TableHead className="text-end">{t("overheadClosing.overhead")}</TableHead>
                  <TableHead>{t("overheadClosing.statusLabel")}</TableHead>
                  <TableHead>{t("overheadClosing.glReference")}</TableHead>
                  <TableHead>{t("overheadClosing.postedAt")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {period.isLoading ? (
                  <TableRow><TableCell colSpan={5}><Skeleton className="h-8 w-full" /></TableCell></TableRow>
                ) : (period.data ?? []).length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center text-sm text-muted-foreground">
                      {t("overheadClosing.noOverheadClosuresInThis")}</TableCell>
                  </TableRow>
                ) : (
                  (period.data ?? []).map(r => (
                    <TableRow key={r.id} className="cursor-pointer" onClick={() => setBusinessDate(r.business_date)}>
                      <TableCell>{new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" }).format(new Date(r.business_date))}</TableCell>
                      <TableCell className="text-end">{formatCurrency(Number(r.overhead_amount))}</TableCell>
                      <TableCell><StatusBadge status={r.status} /></TableCell>
                      <TableCell className="font-mono text-xs">{r.gl_reference}</TableCell>
                      <TableCell className="text-xs">
                        {r.posted_at ? new Intl.DateTimeFormat(i18n.language, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(r.posted_at)) : "—"}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Reopen dialog */}
      <Dialog open={reopenOpen} onOpenChange={setReopenOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("overheadClosing.reopenFinalizedDay")}</DialogTitle>
            <DialogDescription>
              {t("overheadClosing.reopeningUnlocksTheOverheadValue")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="reopen-reason">{t("overheadClosing.reasonRequired")}</Label>
            <Textarea id="reopen-reason" value={reopenReason} onChange={e => setReopenReason(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReopenOpen(false)}>{t("overheadClosing.cancel")}</Button>
            <Button onClick={handleReopen} disabled={!reopenReason.trim() || reopenDay.isPending}>{t("overheadClosing.reopen")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Adjustment dialog */}
      <Dialog open={adjustOpen} onOpenChange={setAdjustOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("overheadClosing.authorisedOverheadAdjustment")}</DialogTitle>
            <DialogDescription>
              {t("overheadClosing.theOriginalPostingIsReversed")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="adjust-amount">{t("overheadClosing.correctedOverheadAmount")}</Label>
              <Input id="adjust-amount" type="number" step="0.01" min="0" value={adjustAmount} onChange={e => setAdjustAmount(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="adjust-reason">{t("overheadClosing.reasonRequired")}</Label>
              <Textarea id="adjust-reason" value={adjustReason} onChange={e => setAdjustReason(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdjustOpen(false)}>{t("overheadClosing.cancel")}</Button>
            <Button onClick={handleAdjust} disabled={!adjustReason.trim() || adjustAmount === "" || adjustDay.isPending}>
              {t("overheadClosing.postAdjustment")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
