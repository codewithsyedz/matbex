import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { format, differenceInCalendarDays, parseISO } from "date-fns";
import { Banknote, CreditCard, Download, RotateCcw, Timer, Wallet } from "lucide-react";
import { toast } from "sonner";
import {
  parseReversalLinkageError,
  formatReversalLinkageToast,
  type ReversalLinkageError,
} from "@/lib/reversalLinkageError";
import { ReversalLinkageErrorAlert } from "@/components/accounting/ReversalLinkageErrorAlert";
import { ReversalStatusNotice } from "@/components/accounting/ReversalStatusNotice";
import { evaluateReversalEligibility, formatReversalBlockToast } from "@/lib/reversalGuard";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { useAuth } from "@/contexts/AuthContext";
import { useBranch } from "@/contexts/BranchContext";
import { useCurrency } from "@/hooks/useCurrency";
import { useCardSettlementClearing } from "@/hooks/useCardSettlementClearing";
import { MoyasarPayoutsPanel, type MoyasarPayout } from "@/components/accounting/MoyasarPayoutsPanel";
import { CardSettlementSetupGuide } from "@/components/accounting/CardSettlementSetupGuide";

export default function CardSettlementClearing() {
  const { t } = useTranslation();
  const { tenant } = useAuth();
  const { branches, activeBranchId, pinnedBranchId } = useBranch();
  const { format: fmt } = useCurrency();

  const [branchId, setBranchId] = useState<string>(pinnedBranchId ?? activeBranchId ?? "all");
  const { clearingAccount, bankAccounts, balance, deposits, isLoading, postDeposit, reverseDeposit } =
    useCardSettlementClearing({ branchId });

  const [depositOpen, setDepositOpen] = useState(false);
  const [depositDate, setDepositDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [gross, setGross] = useState("");
  const [fee, setFee] = useState("0");
  const [bankAccountId, setBankAccountId] = useState<string>("");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [periodFrom, setPeriodFrom] = useState("");
  const [periodTo, setPeriodTo] = useState("");

  const [reverseId, setReverseId] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const [reverseError, setReverseError] = useState<ReversalLinkageError | null>(null);

  /** Live reversal eligibility of the deposit selected in the reverse dialog. */
  const reverseStatus = useMemo(() => {
    if (!reverseId) return null;
    const d = deposits.find((x) => x.id === reverseId);
    return evaluateReversalEligibility({
      posted: !!d,
      originalTransactionId: d?.id ?? null,
      reversed: d?.is_reversed,
      reversedAt: d?.reversed_at,
      label: "payout",
    });
  }, [reverseId, deposits]);

  const branchScopeLabel = useMemo(
    () =>
      !branchId || branchId === "all"
        ? "All branches"
        : branches.find((b) => b.id === branchId)?.name ?? branchId,
    [branchId, branches],
  );

  const grossNum = Number(gross || 0);
  const feeNum = Number(fee || 0);
  const netNum = Math.max(0, grossNum - feeNum);
  const canPost = grossNum > 0 && feeNum >= 0 && feeNum <= grossNum && !!depositDate;

  /** Every deposit gets a traceable reference, auto-generated when left blank. */
  const autoReference = useMemo(
    () => `CSD-${(depositDate || format(new Date(), "yyyy-MM-dd")).replace(/-/g, "")}-${format(new Date(), "HHmmss")}`,
    [depositDate],
  );
  const effectiveReference = reference.trim() || autoReference;

  /** Prefill the dialog with the full open 1015 balance for a one-click clearance. */
  const openSettleFull = () => {
    setGross(balance.outstanding > 0 ? balance.outstanding.toFixed(2) : "");
    setFee("0");
    setDepositDate(format(new Date(), "yyyy-MM-dd"));
    setDepositOpen(true);
  };

  /** Prefill the deposit dialog from a Moyasar payout (gross takings, Moyasar fees, payout reference). */
  const openFromMoyasar = (p: MoyasarPayout) => {
    setGross(p.gross.toFixed(2));
    setFee(p.fees.toFixed(2));
    setDepositDate(p.date);
    setReference(p.reference);
    setPeriodFrom(p.period_from ?? "");
    setPeriodTo(p.period_to ?? "");
    setNotes(`Moyasar payout ${p.id}: ${p.transactions} transactions, to bank ${p.net.toFixed(2)}`);
    setBranchId("all");
    setDepositOpen(true);
  };

  const daysInTransit =
    balance.oldestTakingDate && balance.outstanding > 0.005
      ? differenceInCalendarDays(new Date(), parseISO(balance.oldestTakingDate))
      : 0;

  const resetForm = () => {
    setGross("");
    setFee("0");
    setReference("");
    setNotes("");
    setPeriodFrom("");
    setPeriodTo("");
  };

  const handlePost = async () => {
    try {
      await postDeposit.mutateAsync({
        depositDate,
        grossAmount: grossNum,
        feeAmount: feeNum,
        branchId: branchId === "all" ? null : branchId,
        bankAccountId: bankAccountId || null,
        reference: effectiveReference,
        notes: notes || null,
        periodFrom: periodFrom || null,
        periodTo: periodTo || null,
      });
      toast.success(t("cardPayouts.toast.posted"), {
        description: t("cardPayouts.toast.postedDetail", { reference: effectiveReference, net: fmt(netNum), gross: fmt(grossNum) }),
      });
      setDepositOpen(false);
      resetForm();
    } catch (e: any) {
      toast.error(t("cardPayouts.toast.postFailed"), { description: e?.message || t("cardPayouts.toast.unknown") });
    }
  };

  const handleReverse = async () => {
    if (!reverseId) return;
    if (reverseStatus && !reverseStatus.allowed) {
      toast.error(reverseStatus.title ?? t("cardPayouts.toast.reversalBlocked"), {
        description: formatReversalBlockToast(reverseStatus),
      });
      return;
    }
    try {
      setReverseError(null);
      await reverseDeposit.mutateAsync({ depositId: reverseId, reason: reverseReason });
      toast.success(t("cardPayouts.toast.reversed"), { description: t("cardPayouts.toast.reversedDetail") });
      setReverseId(null);
      setReverseReason("");
    } catch (e: any) {
      const parsed = parseReversalLinkageError(e);
      if (parsed) {
        setReverseError(parsed);
        toast.error(parsed.title, { description: formatReversalLinkageToast(parsed) });
        return;
      }
      toast.error(t("cardPayouts.toast.reverseFailed"), { description: e?.message || t("cardPayouts.toast.unknown") });
    }
  };

  const handleExportCsv = () => {
    const lines: string[] = [];
    lines.push(`Card Settlement Clearing,${tenant?.name ?? ""}`);
    lines.push(`Branch,${branchScopeLabel}`);
    lines.push(`Card takings in clearing,${balance.cardTakings.toFixed(2)}`);
    lines.push(`Settled to bank,${balance.settled.toFixed(2)}`);
    lines.push(`Awaiting payout,${balance.outstanding.toFixed(2)}`);
    lines.push("");
    lines.push(
      ["Deposit date", "Period", "Reference", "Posted at", "Gross", "Fee", "Net to bank", "Status"].join(","),
    );
    for (const d of deposits) {
      lines.push(
        [
          d.deposit_date,
          d.period_from && d.period_to ? `${d.period_from} to ${d.period_to}` : "",
          `"${(d.reference ?? "").replace(/"/g, '""')}"`,
          d.created_at ? format(new Date(d.created_at), "yyyy-MM-dd HH:mm") : "",
          Number(d.gross_amount).toFixed(2),
          Number(d.fee_amount).toFixed(2),
          Number(d.net_amount).toFixed(2),
          d.is_reversed ? "Reversed" : "Posted",
        ].join(","),
      );
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `card-settlement-clearing-${format(new Date(), "yyyy-MM-dd")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="container mx-auto max-w-7xl py-5 md:py-7 space-y-5 md:space-y-6">
      <header className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between min-h-[56px]">
          <div className="min-w-[240px] flex-1"><h1 className="font-display text-2xl md:text-3xl font-semibold tracking-tight flex items-center gap-2">
            <CreditCard className="h-7 w-7 text-primary" />
            {t("cardPayouts.cardSettlementClearing")}</h1>
          <p className="text-sm text-muted-foreground mt-1">
            {t("cardPayouts.intro")}
          </p>
        </div>
        <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
          <Select value={branchId} onValueChange={setBranchId}>
            <SelectTrigger className="h-9 w-full sm:w-[200px]">
              <SelectValue placeholder={t("cardPayouts.branch")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("cardPayouts.allBranches")}</SelectItem>
              {branches.map((b) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" className="h-9 gap-1.5" onClick={handleExportCsv}>
            <Download className="h-3.5 w-3.5" />
            {t("cardPayouts.exportCsv")}</Button>
          {balance.outstanding > 0.005 && (
            <Button variant="outline" size="sm" className="h-9 gap-1.5" onClick={openSettleFull}>
              <Wallet className="h-3.5 w-3.5" />
              {t("cardPayouts.settle", { amount: fmt(balance.outstanding) })}
            </Button>
          )}
          <Button size="sm" className="h-9 gap-1.5" onClick={() => setDepositOpen(true)}>
            <Banknote className="h-3.5 w-3.5" />
            {t("cardPayouts.recordPayout")}</Button>
        </div>
      </header>

      <CardSettlementSetupGuide
        cardTakings={balance.cardTakings}
        payoutCount={deposits.filter((d) => !d.is_reversed).length}
      />

      {!isLoading && !clearingAccount && (
        <Alert variant="destructive">
          <AlertDescription>
            {t("cardPayouts.accountMissing")}
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: t("cardPayouts.kpi.booked"), value: balance.cardTakings, icon: CreditCard, hint: t("cardPayouts.kpi.bookedHint") },
          { label: t("cardPayouts.kpi.settled"), value: balance.settled, icon: Wallet, hint: t("cardPayouts.kpi.settledHint") },
          { label: t("cardPayouts.kpi.awaiting"), value: balance.outstanding, icon: Timer, hint: t("cardPayouts.kpi.awaitingHint") },
        ].map((k) => (
          <Card key={k.label}>
            <CardHeader className="pb-3">
              <CardDescription className="flex items-center gap-1.5">
                <k.icon className="h-3.5 w-3.5" />
                {k.label}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <Skeleton className="h-7 w-28" />
              ) : (
                <p className="text-2xl font-semibold tabular-nums">{fmt(k.value)}</p>
              )}
              <p className="text-xs text-muted-foreground mt-1">{k.hint}</p>
            </CardContent>
          </Card>
        ))}
        <Card>
          <CardHeader className="pb-3">
            <CardDescription className="flex items-center gap-1.5">
              <Timer className="h-3.5 w-3.5" />
              {t("cardPayouts.oldestInTransit")}</CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-semibold tabular-nums">
              {balance.outstanding > 0.005 ? t("cardPayouts.daysShort", { count: daysInTransit }) : "—"}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              {balance.oldestTakingDate && balance.outstanding > 0.005
                ? t("cardPayouts.since", { date: balance.oldestTakingDate })
                : t("cardPayouts.nothingOutstanding")}
            </p>
          </CardContent>
        </Card>
      </div>

      <MoyasarPayoutsPanel onRecord={openFromMoyasar} />

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-medium">{t("cardPayouts.recordedPayouts")}</CardTitle>
          <CardDescription>
            {t("cardPayouts.eachPayoutPostsDrBank")}</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-6 space-y-2">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-9 w-full" />
              ))}
            </div>
          ) : deposits.length === 0 ? (
            <p className="p-6 text-sm text-muted-foreground">
              {t("cardPayouts.noPayouts", { scope: branchScopeLabel })}
            </p>
          ) : (
            <ScrollArea className="max-h-[520px]">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("cardPayouts.depositDate")}</TableHead>
                    <TableHead>{t("cardPayouts.covers")}</TableHead>
                    <TableHead>{t("cardPayouts.reference")}</TableHead>
                    <TableHead>{t("cardPayouts.postedAt")}</TableHead>
                    <TableHead className="text-end">{t("cardPayouts.gross")}</TableHead>
                    <TableHead className="text-end">{t("cardPayouts.fee")}</TableHead>
                    <TableHead className="text-end">{t("cardPayouts.netToBank")}</TableHead>
                    <TableHead>{t("cardPayouts.status")}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {deposits.map((d) => (
                    <TableRow key={d.id} className={d.is_reversed ? "opacity-60" : undefined}>
                      <TableCell className="whitespace-nowrap">{d.deposit_date}</TableCell>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                        {d.period_from && d.period_to ? `${d.period_from} → ${d.period_to}` : "—"}
                      </TableCell>
                      <TableCell className="max-w-[220px] truncate">{d.reference ?? "—"}</TableCell>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                        {d.created_at ? format(new Date(d.created_at), "yyyy-MM-dd HH:mm") : "—"}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">{fmt(Number(d.gross_amount))}</TableCell>
                      <TableCell className="text-end tabular-nums">{fmt(Number(d.fee_amount))}</TableCell>
                      <TableCell className="text-end tabular-nums font-medium">
                        {fmt(Number(d.net_amount))}
                      </TableCell>
                      <TableCell>
                        {d.is_reversed ? (
                          <Badge variant="secondary">{t("cardPayouts.reversed")}</Badge>
                        ) : (
                          <Badge variant="outline">{t("cardPayouts.posted")}</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-end">
                        {!d.is_reversed && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="gap-1.5"
                            onClick={() => setReverseId(d.id)}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            {t("cardPayouts.reverse")}</Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </ScrollArea>
          )}
        </CardContent>
      </Card>

      {/* Record payout */}
      <Dialog open={depositOpen} onOpenChange={setDepositOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("cardPayouts.recordAcquirerPayout")}</DialogTitle>
            <DialogDescription>
              {t("cardPayouts.enterTheGrossCardTakings")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>{t("cardPayouts.depositDate")}</Label>
                <Input type="date" value={depositDate} onChange={(e) => setDepositDate(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>{t("cardPayouts.bankAccount")}</Label>
                <Select value={bankAccountId} onValueChange={setBankAccountId}>
                  <SelectTrigger>
                    <SelectValue placeholder={t("cardPayouts.n1010BankAccountPrimary")} />
                  </SelectTrigger>
                  <SelectContent>
                    {bankAccounts.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.account_code} · {a.account_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>{t("cardPayouts.coversSalesFrom")}</Label>
                <Input type="date" value={periodFrom} onChange={(e) => setPeriodFrom(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>{t("cardPayouts.coversSalesTo")}</Label>
                <Input type="date" value={periodTo} onChange={(e) => setPeriodTo(e.target.value)} />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>{t("cardPayouts.grossCardAmount")}</Label>
                <Input
                  type="number"
                  inputMode="decimal"
                  value={gross}
                  onChange={(e) => setGross(e.target.value)}
                  placeholder="0.00"
                />
              </div>
              <div className="space-y-2">
                <Label>{t("cardPayouts.acquirerFee")}</Label>
                <Input
                  type="number"
                  inputMode="decimal"
                  value={fee}
                  onChange={(e) => setFee(e.target.value)}
                  placeholder="0.00"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label>{t("cardPayouts.bankReference")}</Label>
              <Input
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder={t("cardPayouts.payoutStatementReference")}
              />
              <p className="text-xs text-muted-foreground">
                {t("cardPayouts.autoReference", { reference: autoReference })}
              </p>
            </div>

            <div className="space-y-2">
              <Label>{t("cardPayouts.notes")}</Label>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} className="min-h-[70px]" />
            </div>

            <div className="rounded-lg border p-3 text-sm space-y-1">
              <p className="font-medium">{t("cardPayouts.ledgerPreview")}</p>
              <p className="text-muted-foreground">{t("cardPayouts.previewBank", { amount: fmt(netNum) })}</p>
              {feeNum > 0 && <p className="text-muted-foreground">{t("cardPayouts.previewFee", { amount: fmt(feeNum) })}</p>}
              <p className="text-muted-foreground">{t("cardPayouts.previewOwed", { amount: fmt(grossNum) })}</p>
              <p className="text-xs text-muted-foreground pt-1 border-t mt-2">
                {t("cardPayouts.postedAs", { reference: effectiveReference, date: depositDate })}
              </p>
              {feeNum > grossNum && (
                <p className="text-destructive">{t("cardPayouts.feeCannotExceedTheGross")}</p>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDepositOpen(false)}>
              {t("cardPayouts.cancel")}</Button>
            <Button onClick={handlePost} disabled={!canPost || postDeposit.isPending}>
              {postDeposit.isPending ? t("cardPayouts.posting") : t("cardPayouts.postDeposit")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reverse */}
      <Dialog
        open={!!reverseId}
        onOpenChange={(o) => {
          if (!o) {
            setReverseId(null);
            setReverseError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("cardPayouts.reverseThisPayout")}</DialogTitle>
            <DialogDescription>
              {t("cardPayouts.aMirroredJournalEntryIs")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label>{t("cardPayouts.reason")}</Label>
            <Textarea
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder={t("cardPayouts.eGPayoutAmountCorrected")}
              className="min-h-[80px]"
            />
          </div>
          <ReversalLinkageErrorAlert error={reverseError} />
          <ReversalStatusNotice status={reverseStatus} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setReverseId(null)}>
              {t("cardPayouts.cancel")}</Button>
            <Button
              variant="destructive"
              onClick={handleReverse}
              disabled={
                reverseReason.trim().length < 3 ||
                reverseDeposit.isPending ||
                !!(reverseStatus && !reverseStatus.allowed)
              }
            >
              {reverseDeposit.isPending ? t("cardPayouts.reversing") : t("cardPayouts.postReversal")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
