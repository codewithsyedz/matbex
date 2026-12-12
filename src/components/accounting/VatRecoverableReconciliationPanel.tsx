import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { CheckCircle2, AlertTriangle, Receipt, ChevronDown, Wand2 } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { db } from "@/integrations/db/client";
import { useCurrency } from "@/hooks/useCurrency";
import { useAuth } from "@/contexts/AuthContext";
import { InstallmentVatCorrectionDialog } from "@/components/accounting/InstallmentVatCorrectionDialog";
import {
  breakdownInstallmentVat,
  isInputVatAccount,
  reconcileVatRecoverable,
  sumInstallmentVat,
} from "@/lib/vatRecoverableReconciliation";

interface Props {
  restaurantId?: string;
  /** Inclusive ISO dates (yyyy-MM-dd). */
  dateFrom: string;
  dateTo: string;
  branchId?: string | null;
}

/**
 * Summarises Input VAT Recoverable by journal batch and proves the ledger
 * total equals the VAT captured on the source documents (expenses + purchase
 * invoices) for the same period.
 */
export function VatRecoverableReconciliationPanel({
  restaurantId,
  dateFrom,
  dateTo,
  branchId = null,
}: Props) {
  const { t, i18n } = useTranslation();
  const { format: formatCurrency } = useCurrency();
  const { isOwner, isAccountant, tenant, profile } = useAuth() as any;
  // Accounts and ledger lines belong to the business (tenant); expenses and invoices to the
  // restaurant. Filtering tenant_id by the restaurant id matched nothing except where the two
  // ids happen to be equal.
  const tenantId: string | undefined = tenant?.id ?? profile?.tenant_id;
  const [correctionPlanId, setCorrectionPlanId] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ["vat-recoverable-recon", tenantId, restaurantId, dateFrom, dateTo, branchId],
    enabled: !!tenantId && !!restaurantId && !!dateFrom && !!dateTo,
    queryFn: async () => {
      const { data: accounts, error: accErr } = await db
        .from("chart_of_accounts")
        .select("id, account_code, account_name")
        .eq("tenant_id", tenantId!);
      if (accErr) throw accErr;

      const vatAccounts = (accounts ?? []).filter((a: any) =>
        isInputVatAccount(a.account_code, a.account_name),
      );
      const accountIds = vatAccounts.map((a: any) => a.id);
      const accountById = new Map<any, any>(vatAccounts.map((a: any) => [a.id, a]));

      let lines: any[] = [];
      if (accountIds.length) {
        let q = db
          .from("account_transactions")
          .select("batch_id, account_id, debit, credit, transaction_date, is_voided")
          .eq("tenant_id", tenantId!)
          .in("account_id", accountIds)
          .gte("transaction_date", dateFrom)
          .lte("transaction_date", dateTo);
        if (branchId) q = q.eq("branch_id", branchId);
        const { data: txns, error: txErr } = await q;
        if (txErr) throw txErr;
        lines = (txns ?? []).map((t: any) => ({
          ...t,
          account_code: accountById.get(t.account_id)?.account_code,
          account_name: accountById.get(t.account_id)?.account_name,
        }));
      }

      const batchIds = [...new Set(lines.map((l) => l.batch_id).filter(Boolean))] as string[];
      let batches: any[] = [];
      if (batchIds.length) {
        const { data: b, error: bErr } = await db
          .from("journal_entry_batches")
          .select("id, reference_number, journal_type, batch_date, is_posted")
          .in("id", batchIds);
        if (bErr) throw bErr;
        batches = b ?? [];
      }

      let expQ = db
        .from("expenses")
        .select("vat_amount")
        .eq("restaurant_id", restaurantId!)
        .is("deleted_at", null)
        .gte("expense_date", dateFrom)
        .lte("expense_date", dateTo);
      if (branchId) expQ = expQ.eq("branch_id", branchId);

      let instQ = (db as any)
        .from("installment_plans")
        .select(
          "id, description, supplier_name, provider, purchase_date, branch_id, vat_amount, finance_vat_amount, status",
        )
        .eq("tenant_id", tenantId!)
        .gte("purchase_date", dateFrom)
        .lte("purchase_date", dateTo);
      if (branchId) instQ = instQ.eq("branch_id", branchId);

      const [expRes, purRes, instRes] = await Promise.all([
        expQ,
        db
          .from("purchase_invoices")
          .select("tax_amount")
          .eq("restaurant_id", restaurantId!)
          .gte("invoice_date", dateFrom)
          .lte("invoice_date", dateTo),
        instQ,
      ]);
      if (expRes.error) throw expRes.error;
      if (purRes.error) throw purRes.error;
      if (instRes.error) throw instRes.error;

      const expensesVat =
        (expRes.data ?? []).reduce((s: number, r: any) => s + Number(r.vat_amount || 0), 0);
      const purchasesVat =
        (purRes.data ?? []).reduce((s: number, r: any) => s + Number(r.tax_amount || 0), 0);
      const installmentsVat = sumInstallmentVat((instRes.data ?? []) as any[]);
      const installmentBreakdown = breakdownInstallmentVat((instRes.data ?? []) as any[]);
      const postedVatByBatch = new Map<string, number>();
      for (const l of lines) {
        if (l.is_voided || !l.batch_id) continue;
        postedVatByBatch.set(
          l.batch_id,
          (postedVatByBatch.get(l.batch_id) ?? 0) + Number(l.debit || 0) - Number(l.credit || 0),
        );
      }
      const plansById = new Map<any, any>(
        ((instRes.data ?? []) as any[]).map((p: any) => [String(p.id), p]),
      );
      const rowsWithGap = installmentBreakdown.rows.map((r) => {
        const p = plansById.get(r.id);
        const postedVat = p?.batch_id
          ? Math.round((postedVatByBatch.get(p.batch_id) ?? 0) * 100) / 100
          : null;
        const gap =
          postedVat === null ? null : Math.round(((r.excluded ? 0 : r.totalVat) - postedVat) * 100) / 100;
        return { ...r, postedVat, gap, hasGap: gap !== null && Math.abs(gap) > 0.02 };
      });

      return {
        ...reconcileVatRecoverable({
          lines,
          batches,
          expensesVat,
          purchasesVat,
          installmentsVat,
        }),
        installmentBreakdown: { ...installmentBreakdown, rows: rowsWithGap },
      };
    },
  });

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between flex-wrap gap-2 pb-3">
        <CardTitle className="text-base font-medium flex items-center gap-2">
          <Receipt className="h-4 w-4 text-primary" />
          {t("vatRecon.vatRecoverableReconciliation")}</CardTitle>
        {!isLoading && data && (
          <Badge
            variant="outline"
            className="text-xs font-normal gap-1"
          >
            {data.matched ? (
              <>
                <CheckCircle2 className="h-3 w-3 text-emerald-600" /> {t("vatRecon.ledgerMatchesSource")}</>
            ) : (
              <>
                <AlertTriangle className="h-3 w-3 text-destructive" /> {t("vatRecon.gapAmount", { amount: formatCurrency(Math.abs(data.difference)) })}
              </>
            )}
          </Badge>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading || !data ? (
          <div className="h-24 skeleton-shimmer rounded" />
        ) : (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
              <Figure label={t("vatRecon.postedToLedger1180")} value={formatCurrency(data.ledgerTotal)} />
              <Figure label={t("vatRecon.expensesVat")} value={formatCurrency(data.expensesVat)} />
              <Figure label={t("vatRecon.purchaseInvoicesVat")} value={formatCurrency(data.purchasesVat)} />
              <Figure
                label={t("vatRecon.installmentPurchasesVat")}
                value={formatCurrency(data.installmentsVat)}
              />
              <Figure
                label={t("vatRecon.difference")}
                value={formatCurrency(data.difference)}
                tone={data.matched ? "ok" : "bad"}
              />
            </div>

            {!data.matched && (
              <Alert variant="destructive">
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle>{t("vatRecon.inputVatDoesNotTie")}</AlertTitle>
                <AlertDescription className="text-xs">
                  {t("vatRecon.mismatch", { source: formatCurrency(data.sourceTotal), ledger: formatCurrency(data.ledgerTotal) })}
                </AlertDescription>
              </Alert>
            )}

            {data.unbatchedVat !== 0 && (
              <p className="text-[11px] text-muted-foreground">
                {t("vatRecon.unbatched", { amount: formatCurrency(data.unbatchedVat) })}
              </p>
            )}

            {data.installmentBreakdown.rows.length > 0 && (
              <Collapsible>
                <CollapsibleTrigger className="group flex w-full items-center justify-between rounded-md border px-3 py-2 text-xs hover:bg-muted/50">
                  <span className="flex items-center gap-2">
                    <ChevronDown className="h-3.5 w-3.5 transition-transform group-data-[state=open]:rotate-180" />
                    {t("vatRecon.installmentComponents", { count: data.installmentBreakdown.rows.length })}
                  </span>
                  <span className="text-muted-foreground">
                    {t("vatRecon.goodsFinance", { goods: formatCurrency(data.installmentBreakdown.goodsVat), finance: formatCurrency(data.installmentBreakdown.financeVat) })}
                  </span>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="mt-2 rounded-md border p-2">
                    <p className="mb-2 text-[11px] text-muted-foreground">
                      {t("vatRecon.thesePlansPostInputVat")}</p>
                    <ScrollArea className="max-h-64">
                      <table className="w-full text-xs">
                        <thead className="text-muted-foreground">
                          <tr className="border-b">
                            <th className="py-1.5 text-start font-normal">{t("vatRecon.plan")}</th>
                            <th className="py-1.5 text-start font-normal">{t("vatRecon.date")}</th>
                            <th className="py-1.5 text-end font-normal">{t("vatRecon.goodsVat")}</th>
                            <th className="py-1.5 text-end font-normal">{t("vatRecon.financeVat")}</th>
                            <th className="py-1.5 text-end font-normal">{t("vatRecon.total")}</th>
                            <th className="py-1.5 text-end font-normal">{t("vatRecon.posted")}</th>
                            <th className="py-1.5 text-end font-normal">{t("vatRecon.gap")}</th>
                            <th className="py-1.5 text-end font-normal"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.installmentBreakdown.rows.map((r) => (
                            <tr
                              key={r.id}
                              className={`border-b last:border-0 ${r.excluded ? "opacity-60" : ""}`}
                            >
                              <td className="py-1.5">
                                {r.label}
                                {r.excluded && (
                                  <Badge variant="outline" className="ms-2 text-[10px]">
                                    {t("vatRecon.cancelledExcluded")}</Badge>
                                )}
                              </td>
                              <td className="py-1.5">{r.purchaseDate || "—"}</td>
                              <td className="py-1.5 text-end tabular-nums">
                                {formatCurrency(r.goodsVat)}
                              </td>
                              <td className="py-1.5 text-end tabular-nums">
                                {formatCurrency(r.financeVat)}
                              </td>
                              <td className="py-1.5 text-end tabular-nums font-medium">
                                {formatCurrency(r.totalVat)}
                              </td>
                              <td className="py-1.5 text-end tabular-nums text-muted-foreground">
                                {r.postedVat === null ? t("vatRecon.notPosted") : formatCurrency(r.postedVat)}
                              </td>
                              <td
                                className={`py-1.5 text-end tabular-nums ${r.hasGap ? "font-semibold text-destructive" : "text-muted-foreground"}`}
                              >
                                {r.gap === null ? "—" : formatCurrency(r.gap)}
                              </td>
                              <td className="py-1.5 text-end">
                                {r.hasGap && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-6 gap-1 px-2 text-[11px]"
                                    onClick={() => setCorrectionPlanId(r.id)}
                                  >
                                    <Wand2 className="h-3 w-3" />
                                    {t("vatRecon.suggestFix")}</Button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr className="border-t">
                            <td className="py-1.5 font-medium" colSpan={2}>
                              {t("vatRecon.countedAsSourceVat")}</td>
                            <td className="py-1.5 text-end tabular-nums">
                              {formatCurrency(data.installmentBreakdown.goodsVat)}
                            </td>
                            <td className="py-1.5 text-end tabular-nums">
                              {formatCurrency(data.installmentBreakdown.financeVat)}
                            </td>
                            <td className="py-1.5 text-end tabular-nums font-semibold">
                              {formatCurrency(data.installmentBreakdown.totalVat)}
                            </td>
                            <td colSpan={3} />
                          </tr>
                        </tfoot>
                      </table>
                    </ScrollArea>
                    {data.installmentBreakdown.excludedVat !== 0 && (
                      <p className="mt-2 text-[11px] text-muted-foreground">
                        {t("vatRecon.cancelledPlans", { amount: formatCurrency(data.installmentBreakdown.excludedVat) })}
                      </p>
                    )}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )}

            <div>
              <p className="text-xs text-muted-foreground mb-2">
                {t("vatRecon.byBatch", { count: data.batches.length })}
              </p>
              {data.batches.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t("vatRecon.noInputVatLegsPosted")}</p>
              ) : (
                <ScrollArea className="max-h-64">
                  <table className="w-full text-xs">
                    <thead className="text-muted-foreground">
                      <tr className="border-b">
                        <th className="text-start font-normal py-1.5">{t("vatRecon.batch")}</th>
                        <th className="text-start font-normal py-1.5">{t("vatRecon.type")}</th>
                        <th className="text-start font-normal py-1.5">{t("vatRecon.date")}</th>
                        <th className="text-end font-normal py-1.5">{t("vatRecon.legs")}</th>
                        <th className="text-end font-normal py-1.5">{t("vatRecon.vat")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.batches.map((b) => (
                        <tr key={b.batchId} className="border-b last:border-0">
                          <td className="py-1.5 font-mono">{b.reference}</td>
                          <td className="py-1.5">{t(`vatRecon.journalType.${b.journalType}`, { defaultValue: b.journalType })}</td>
                          <td className="py-1.5">{b.date || "—"}</td>
                          <td className="py-1.5 text-end tabular-nums">{b.lines}</td>
                          <td className="py-1.5 text-end tabular-nums">
                            {formatCurrency(b.vat)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollArea>
              )}
            </div>
          </>
        )}
      </CardContent>
      <InstallmentVatCorrectionDialog
        planId={correctionPlanId}
        open={!!correctionPlanId}
        onOpenChange={(v) => !v && setCorrectionPlanId(null)}
        fmt={formatCurrency}
        canApply={!!isOwner || !!isAccountant}
      />
    </Card>
  );
}

function Figure({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "ok" | "bad";
}) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className="text-lg font-semibold"
        style={
          tone === "ok"
            ? { color: "hsl(var(--success))" }
            : tone === "bad"
              ? { color: "hsl(var(--destructive))" }
              : undefined
        }
      >
        {value}
      </p>
    </div>
  );
}

export default VatRecoverableReconciliationPanel;
