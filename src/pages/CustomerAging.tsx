import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Download, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/contexts/AuthContext";
import { useCurrency } from "@/hooks/useCurrency";
import { getCustomerAging, type AgingBucketKey } from "@/lib/api/credit";
import { BalanceReviewCard } from "@/components/credit/BalanceReviewCard";
import { ReminderSettingsCard } from "@/components/credit/ReminderSettingsCard";

const KEYS: AgingBucketKey[] = ["current", "d31_60", "d61_90", "d90_plus"];
const csvCell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

/** What each credit customer owes, by age (receivables aging). Totals equal the customers' balances. */
export default function CustomerAging() {
  const { t } = useTranslation();
  const { restaurant } = useAuth();
  const { format: money } = useCurrency();
  const restaurantId = restaurant?.id;
  const q = useQuery({ queryKey: ["customer-aging", restaurantId], queryFn: () => getCustomerAging(restaurantId!), enabled: !!restaurantId });
  const data = q.data;

  const exportCsv = () => {
    if (!data) return;
    const head = [t("arAging.customer"), t("arAging.phone"), ...KEYS.map((k) => t(`arAging.buckets.${k}`)), t("arAging.total"), t("arAging.lastPayment")];
    const rows = data.customers.map((r) => [r.name, r.phone, ...KEYS.map((k) => r.buckets[k].toFixed(2)), r.total.toFixed(2), r.lastPaymentDate]);
    const csv = [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `customer-aging-${data.asOf}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="container mx-auto max-w-7xl py-5 md:py-7 space-y-5 md:space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-[240px] flex-1">
          <h1 className="font-display text-2xl md:text-3xl font-semibold tracking-tight">{t("arAging.title")}</h1>
          <p className="text-sm text-muted-foreground mt-1">{t("arAging.subtitle")}</p>
        </div>
        <Button variant="outline" onClick={exportCsv} disabled={!data?.customers.length}>
          <Download className="h-4 w-4 me-1" />{t("arAging.export")}
        </Button>
      </div>

      {restaurantId && <BalanceReviewCard restaurantId={restaurantId} />}

      {q.isLoading ? <Skeleton className="h-64" /> : q.isError ? (
        <Card><CardContent className="py-8 text-sm text-destructive">{(q.error as Error).message}</CardContent></Card>
      ) : data && (
        <>
          <div className="grid gap-3 grid-cols-2 md:grid-cols-5">
            <Card><CardContent className="pt-4">
              <div className="text-xs text-muted-foreground">{t("arAging.totalOwed")}</div>
              <div className="text-lg font-semibold tabular-nums">{money(data.total)}</div>
            </CardContent></Card>
            {KEYS.map((k) => (
              <Card key={k}><CardContent className="pt-4">
                <div className="text-xs text-muted-foreground">{t(`arAging.buckets.${k}`)}</div>
                <div className={`text-lg font-semibold tabular-nums ${k === "d90_plus" && data.totals[k] > 0 ? "text-rose-700 dark:text-rose-400" : ""}`}>{money(data.totals[k])}</div>
              </CardContent></Card>
            ))}
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("arAging.byCustomer")}</CardTitle>
              <CardDescription>{t("arAging.asOf", { date: data.asOf })}</CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              {data.customers.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">{t("arAging.empty")}</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("arAging.customer")}</TableHead>
                      {KEYS.map((k) => <TableHead key={k} className="text-end whitespace-nowrap">{t(`arAging.buckets.${k}`)}</TableHead>)}
                      <TableHead className="text-end">{t("arAging.total")}</TableHead>
                      <TableHead className="whitespace-nowrap">{t("arAging.lastPayment")}</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.customers.map((r) => (
                      <TableRow key={r.customerId}>
                        <TableCell>
                          <Link to={`/customers/${r.customerId}`} className="font-medium hover:underline">{r.name}</Link>
                          <div className="text-xs text-muted-foreground flex flex-wrap gap-2" dir="ltr">
                            {r.phone}
                            {r.overLimit && <Badge variant="destructive" className="h-4 px-1 text-[10px]">{t("arAging.overLimit")}</Badge>}
                            {r.unappliedCredit > 0 && <span>{t("arAging.credit", { amount: money(r.unappliedCredit) })}</span>}
                          </div>
                        </TableCell>
                        {KEYS.map((k) => (
                          <TableCell key={k} className={`text-end tabular-nums ${r.buckets[k] === 0 ? "text-muted-foreground" : k === "d90_plus" ? "text-rose-700 dark:text-rose-400" : ""}`}>
                            {r.buckets[k] === 0 ? "—" : money(r.buckets[k])}
                          </TableCell>
                        ))}
                        <TableCell className="text-end tabular-nums font-semibold">{money(r.total)}</TableCell>
                        <TableCell className="whitespace-nowrap text-sm">{r.lastPaymentDate ?? t("arAging.never")}</TableCell>
                        <TableCell>
                          <Button asChild variant="ghost" size="sm">
                            <Link to={`/customers/${r.customerId}/statement`}><FileText className="h-4 w-4 me-1" />{t("arAging.statement")}</Link>
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                  <TableFooter>
                    <TableRow>
                      <TableCell className="font-semibold">{t("arAging.total")}</TableCell>
                      {KEYS.map((k) => <TableCell key={k} className="text-end tabular-nums font-semibold">{money(data.totals[k])}</TableCell>)}
                      <TableCell className="text-end tabular-nums font-semibold">{money(data.total)}</TableCell>
                      <TableCell colSpan={2} />
                    </TableRow>
                  </TableFooter>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}
      {restaurantId && <ReminderSettingsCard restaurantId={restaurantId} />}
    </div>
  );
}
