import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/contexts/AuthContext";
import { useCurrency } from "@/hooks/useCurrency";
import { getCustomerStatement, type AgingBucketKey } from "@/lib/api/credit";

const KEYS: AgingBucketKey[] = ["current", "d31_60", "d61_90", "d90_plus"];

/** Statement of account for one customer and period, printable (browser print / save as PDF). */
export default function CustomerStatement() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { restaurant } = useAuth();
  const { format: money } = useCurrency();
  const restaurantId = restaurant?.id;
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const q = useQuery({
    queryKey: ["customer-statement", id, restaurantId, from, to],
    queryFn: () => getCustomerStatement(id!, restaurantId!, from || undefined, to || undefined),
    enabled: !!id && !!restaurantId,
  });
  const s = q.data;

  return (
    <div className="container mx-auto max-w-7xl py-5 md:py-7 space-y-5 md:space-y-6">
      <div className="mx-auto max-w-5xl space-y-5 md:space-y-6 print:max-w-none">
      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <div className="flex items-center gap-2 min-w-[240px] flex-1">
          <Button variant="ghost" size="icon" onClick={() => navigate(-1)} aria-label={t("common.back")}><ArrowLeft className="h-4 w-4" /></Button>
          <h1 className="font-display text-2xl md:text-3xl font-semibold tracking-tight">{t("arStatement.title")}</h1>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label className="text-xs">{t("arStatement.from")}</Label>
            <Input type="date" value={from || s?.from || ""} onChange={(e) => setFrom(e.target.value)} className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">{t("arStatement.to")}</Label>
            <Input type="date" value={to || s?.to || ""} onChange={(e) => setTo(e.target.value)} className="h-9" />
          </div>
          <Button variant="outline" onClick={() => window.print()} disabled={!s}><Printer className="h-4 w-4 me-1" />{t("arStatement.print")}</Button>
        </div>
      </div>

      {q.isLoading ? <Skeleton className="h-96" /> : q.isError ? (
        <Card><CardContent className="py-8 text-sm text-destructive">{(q.error as Error).message}</CardContent></Card>
      ) : s && (
        <Card className="print:border-0 print:shadow-none">
          <CardContent className="pt-6 space-y-6">
            <div className="flex flex-wrap justify-between gap-4">
              <div>
                <div className="text-lg font-semibold">{restaurant?.name}</div>
                <div className="text-sm text-muted-foreground">{t("arStatement.title")}</div>
              </div>
              <div className="text-sm text-end">
                <div className="font-semibold">{s.customer.name}</div>
                {s.customer.phone && <div dir="ltr">{s.customer.phone}</div>}
                {s.customer.email && <div>{s.customer.email}</div>}
                <div className="text-muted-foreground">{t("arStatement.period", { from: s.from, to: s.to })}</div>
              </div>
            </div>

            {s.balanceMismatch && (
              <Alert className="print:hidden">
                <AlertDescription>
                  {t("arStatement.mismatch", { transactions: money(s.balanceMismatch.transactions), recorded: money(s.balanceMismatch.recorded) })}
                </AlertDescription>
              </Alert>
            )}

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
              <div><div className="text-muted-foreground">{t("arStatement.opening")}</div><div className="font-semibold tabular-nums">{money(s.openingBalance)}</div></div>
              <div><div className="text-muted-foreground">{t("arStatement.charges")}</div><div className="font-semibold tabular-nums">{money(s.charges)}</div></div>
              <div><div className="text-muted-foreground">{t("arStatement.payments")}</div><div className="font-semibold tabular-nums">{money(s.payments)}</div></div>
              <div><div className="text-muted-foreground">{t("arStatement.closing")}</div><div className="font-semibold tabular-nums">{money(s.closingBalance)}</div></div>
            </div>

            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("arStatement.date")}</TableHead>
                    <TableHead>{t("arStatement.details")}</TableHead>
                    <TableHead className="text-end">{t("arStatement.debit")}</TableHead>
                    <TableHead className="text-end">{t("arStatement.credit")}</TableHead>
                    <TableHead className="text-end">{t("arStatement.balance")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow>
                    <TableCell>{s.from}</TableCell>
                    <TableCell className="text-muted-foreground">{t("arStatement.openingLine")}</TableCell>
                    <TableCell /><TableCell />
                    <TableCell className="text-end tabular-nums">{money(s.openingBalance)}</TableCell>
                  </TableRow>
                  {s.lines.map((l, i) => (
                    <TableRow key={i}>
                      <TableCell className="whitespace-nowrap">{l.date}</TableCell>
                      <TableCell>
                        {t(`arStatement.kinds.${l.kind}`)}{l.reference ? ` · ${l.reference}` : ""}
                        {l.description && l.kind !== "sale" && <span className="block text-xs text-muted-foreground">{l.description}</span>}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">{l.debit ? money(l.debit) : ""}</TableCell>
                      <TableCell className="text-end tabular-nums">{l.credit ? money(l.credit) : ""}</TableCell>
                      <TableCell className="text-end tabular-nums">{money(l.balance)}</TableCell>
                    </TableRow>
                  ))}
                  {s.lines.length === 0 && (
                    <TableRow><TableCell colSpan={5} className="text-center text-sm text-muted-foreground py-6">{t("arStatement.noActivity")}</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </div>

            {s.aging && (
              <div className="space-y-2">
                <div className="text-sm font-semibold">{t("arStatement.agingTitle", { date: s.asOf })}</div>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-sm">
                  {KEYS.map((k) => (
                    <div key={k}><div className="text-muted-foreground">{t(`arAging.buckets.${k}`)}</div><div className="tabular-nums">{money(s.aging!.buckets[k])}</div></div>
                  ))}
                  <div><div className="text-muted-foreground">{t("arAging.total")}</div><div className="font-semibold tabular-nums">{money(s.aging.total)}</div></div>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}
      </div>
    </div>
  );
}
