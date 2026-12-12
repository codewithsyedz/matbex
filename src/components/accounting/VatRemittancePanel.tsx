import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { format } from "date-fns";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Banknote, Landmark, RotateCcw } from "lucide-react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { db } from "@/integrations/db/client";
import { useAuth } from "@/contexts/AuthContext";
import { useBranch } from "@/contexts/BranchContext";
import { useCurrency } from "@/hooks/useCurrency";
import { AccountSelect } from "@/components/accounting/AccountSelect";
import { useChartOfAccounts } from "@/hooks/useChartOfAccounts";

interface VatRemittancePanelProps {
  restaurantId?: string;
  /** Period being filed — pre-fills the remittance form. */
  periodStart?: string;
  periodEnd?: string;
  vatReturnId?: string | null;
}

interface RemittanceRow {
  id: string;
  payment_date: string;
  amount: number;
  reference: string | null;
  notes: string | null;
  branch_id: string | null;
  is_voided: boolean;
  void_reason: string | null;
  payment_account_id: string;
  journal_batch_id: string | null;
}

export function VatRemittancePanel({
  restaurantId,
  periodStart,
  periodEnd,
  vatReturnId,
}: VatRemittancePanelProps) {
  const { t, i18n } = useTranslation();
  const { tenant, profile } = useAuth() as any;
  const { branches, activeBranchId, pinnedBranchId } = useBranch();
  const { format: fmtMoney } = useCurrency();
  const queryClient = useQueryClient();
  const { accounts } = useChartOfAccounts();

  // The ledger is per business (tenant), not per restaurant: a restaurant id here matched
  // nothing except where the two ids happen to be equal.
  const tenantId: string | undefined = tenant?.id ?? profile?.tenant_id;
  const [branchId, setBranchId] = useState<string>(pinnedBranchId ?? activeBranchId ?? "all");
  const [open, setOpen] = useState(false);
  const [paymentDate, setPaymentDate] = useState(format(new Date(), "yyyy-MM-dd"));
  const [amount, setAmount] = useState("");
  const [paymentAccountId, setPaymentAccountId] = useState("");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");

  const cashAndBankAccounts = useMemo(
    () => (accounts ?? []).filter((a) => a.account_type === "asset" && /^1(0|1)\d\d$/.test(a.account_code)),
    [accounts],
  );

  const vatAccount = useMemo(
    () => (accounts ?? []).find((a) => a.account_code === "2200"),
    [accounts],
  );

  const balanceQ = useQuery({
    queryKey: ["vat-payable-balance", tenantId, branchId],
    enabled: !!tenantId && !!vatAccount?.id,
    queryFn: async () => {
      let q = db
        .from("account_transactions")
        .select("debit, credit")
        .eq("tenant_id", tenantId)
        .eq("account_id", vatAccount!.id)
        .or("is_voided.is.null,is_voided.eq.false");
      if (branchId !== "all") q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []).reduce(
        (sum: number, r: any) => sum + Number(r.credit ?? 0) - Number(r.debit ?? 0),
        0,
      );
    },
  });

  const remittancesQ = useQuery({
    queryKey: ["vat-remittances", tenantId, branchId],
    enabled: !!tenantId,
    queryFn: async () => {
      let q = db
        .from("vat_remittances" as any)
        .select("*")
        .eq("tenant_id", tenantId)
        .order("payment_date", { ascending: false })
        .limit(50);
      if (branchId !== "all") q = q.eq("branch_id", branchId);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as unknown as RemittanceRow[];
    },
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["vat-remittances"] });
    queryClient.invalidateQueries({ queryKey: ["vat-payable-balance"] });
    queryClient.invalidateQueries({ queryKey: ["trial-balance"] });
    queryClient.invalidateQueries({ queryKey: ["ledger"] });
  };

  const postMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await db.rpc("post_vat_remittance" as any, {
        p_payment_date: paymentDate,
        p_amount: Number(amount),
        p_payment_account_id: paymentAccountId,
        p_branch_id: branchId === "all" ? null : branchId,
        p_vat_return_id: vatReturnId ?? null,
        p_period_start: periodStart ?? null,
        p_period_end: periodEnd ?? null,
        p_reference: reference || null,
        p_notes: notes || null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast.success(t("vatRemit.toast.posted"), {
        description: t("vatRemit.toast.postedDetail"),
      });
      setOpen(false);
      setAmount("");
      setReference("");
      setNotes("");
      invalidate();
    },
    onError: (e: any) => {
      const msg = String(e?.message ?? e);
      toast.error(t("vatRemit.toast.postFailed"), {
        description: msg.replace(/^.*?(VAT_[A-Z_]+ERROR:\s*)?/, ""),
      });
    },
  });

  const voidMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await db.rpc("void_vat_remittance" as any, {
        p_remittance_id: id,
        p_reason: "Voided from VAT return screen",
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success(t("vatRemit.toast.voided"));
      invalidate();
    },
    onError: (e: any) => toast.error(String(e?.message ?? e)),
  });

  const outstanding = balanceQ.data ?? 0;
  const canSubmit =
    !!paymentAccountId && Number(amount) > 0 && !postMutation.isPending;

  const accountName = (id: string) => {
    const a = (accounts ?? []).find((x) => x.id === id);
    return a ? `${a.account_code} — ${a.account_name}` : "—";
  };

  const branchName = (id: string | null) =>
    id ? branches.find((b) => b.id === id)?.name ?? t("vatRemit.branch") : t("vatRemit.allBranches");

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base font-medium flex items-center gap-2">
              <Landmark className="h-4 w-4 text-muted-foreground" />
              {t("vatRemit.vatRemittanceToTheTax")}</CardTitle>
            <CardDescription>
              {t("vatRemit.recordsThePaymentAsDr")}</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Select value={branchId} onValueChange={setBranchId}>
              <SelectTrigger className="w-[190px]">
                <SelectValue placeholder={t("vatRemit.branch")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("vatRemit.allBranches")}</SelectItem>
                {branches.map((b) => (
                  <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button size="sm" onClick={() => setOpen(true)} disabled={!vatAccount}>
              <Banknote className="h-4 w-4 me-1.5" />
              {t("vatRemit.recordPayment")}</Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {!vatAccount && (
          <Alert variant="destructive">
            <AlertDescription>
              {t("vatRemit.account2200VatPayableIs")}</AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="rounded-lg border p-3">
            <p className="text-xs text-muted-foreground">{t("vatRemit.outstandingVatPayable2200")}</p>
            {balanceQ.isLoading ? (
              <Skeleton className="h-6 w-28 mt-1" />
            ) : (
              <p className="font-display text-xl font-semibold tabular-nums mt-0.5">{fmtMoney(outstanding)}</p>
            )}
            <p className="text-[11px] text-muted-foreground mt-1">{branchName(branchId === "all" ? null : branchId)}</p>
          </div>
          <div className="rounded-lg border p-3">
            <p className="text-xs text-muted-foreground">{t("vatRemit.remittedLast50Payments")}</p>
            <p className="font-display text-xl font-semibold tabular-nums mt-0.5">
              {fmtMoney(
                (remittancesQ.data ?? [])
                  .filter((r) => !r.is_voided)
                  .reduce((s, r) => s + Number(r.amount), 0),
              )}
            </p>
          </div>
        </div>

        {remittancesQ.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : (remittancesQ.data ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("vatRemit.noVatPaymentsRecordedYet")}</p>
        ) : (
          <div className="rounded-lg border overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("vatRemit.date")}</TableHead>
                  <TableHead>{t("vatRemit.branch")}</TableHead>
                  <TableHead>{t("vatRemit.paidFrom")}</TableHead>
                  <TableHead>{t("vatRemit.reference")}</TableHead>
                  <TableHead className="text-end">{t("vatRemit.amount")}</TableHead>
                  <TableHead className="text-end">{t("vatRemit.actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(remittancesQ.data ?? []).map((r) => (
                  <TableRow key={r.id} className={r.is_voided ? "opacity-60" : undefined}>
                    <TableCell className="whitespace-nowrap">{r.payment_date}</TableCell>
                    <TableCell>{branchName(r.branch_id)}</TableCell>
                    <TableCell className="text-xs">{accountName(r.payment_account_id)}</TableCell>
                    <TableCell className="text-xs">{r.reference ?? "—"}</TableCell>
                    <TableCell className="text-end tabular-nums">{fmtMoney(Number(r.amount))}</TableCell>
                    <TableCell className="text-end">
                      {r.is_voided ? (
                        <Badge variant="outline">{t("vatRemit.voided")}</Badge>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => voidMutation.mutate(r.id)}
                          disabled={voidMutation.isPending}
                        >
                          <RotateCcw className="h-3.5 w-3.5 me-1" />
                          {t("vatRemit.void")}</Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("vatRemit.recordVatPayment")}</DialogTitle>
            <DialogDescription>
              {t("vatRemit.outstanding", { amount: fmtMoney(outstanding) })}
              {branchId !== "all" ? ` · ${branchName(branchId)}` : ""}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>{t("vatRemit.paymentDate")}</Label>
                <Input type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>{t("vatRemit.amount")}</Label>
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>{t("vatRemit.paidFromCashBank")}</Label>
              <AccountSelect
                value={paymentAccountId}
                onValueChange={setPaymentAccountId}
                accounts={cashAndBankAccounts}
                placeholder={t("vatRemit.selectThePayingAccount")}
              />
            </div>

            <div className="space-y-1.5">
              <Label>{t("vatRemit.sadadReferenceNumber")}</Label>
              <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder={t("vatRemit.optional")} />
            </div>

            <div className="space-y-1.5">
              <Label>{t("vatRemit.notes")}</Label>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
            </div>

            {Number(amount) > outstanding + 0.01 && (
              <Alert variant="destructive">
                <AlertDescription>
                  {t("vatRemit.overpay", { amount: fmtMoney(outstanding) })}
                </AlertDescription>
              </Alert>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>{t("vatRemit.cancel")}</Button>
            <Button onClick={() => postMutation.mutate()} disabled={!canSubmit}>
              {postMutation.isPending ? t("vatRemit.posting") : t("vatRemit.recordPostToLedger")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
