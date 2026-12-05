import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useCurrency } from "@/hooks/useCurrency";
import { getBankReconciliation, signOffBankReconciliation, type BankAccountRow } from "@/lib/api/bank";
import { parseAmount } from "@/lib/bankStatementParse";

/** Statement balance vs book balance through a date, and the sign-off. */
export function ReconcilePanel({ restaurantId, account }: { restaurantId: string; account: BankAccountRow }) {
  const { t } = useTranslation();
  const { format: money } = useCurrency();
  const qc = useQueryClient();
  const [asOf, setAsOf] = useState("");
  const [balanceText, setBalanceText] = useState("");
  const [busy, setBusy] = useState(false);

  const q = useQuery({
    queryKey: ["bank-reconciliation", account.id, asOf],
    queryFn: () => getBankReconciliation(account.id, restaurantId, asOf || undefined),
  });
  const v = q.data;
  useEffect(() => {
    if (v && !asOf) setAsOf(v.asOf);
  }, [v, asOf]);
  useEffect(() => {
    if (v) setBalanceText(String(v.lastRunningBalance ?? v.computedStatementBalance));
  }, [v?.asOf, v?.lastRunningBalance, v?.computedStatementBalance]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isLoading || !v) return <Skeleton className="h-64" />;

  const statementBalance = parseAmount(balanceText) ?? 0;
  const adjusted = Math.round((statementBalance - v.ignoredStatement.total - v.unmatchedStatement.total + v.outstandingLedger.total) * 100) / 100;
  const difference = Math.round((adjusted - v.ledgerBalance) * 100) / 100;
  const statementOff = Math.round((statementBalance - v.computedStatementBalance) * 100) !== 0;
  const canSign = v.unmatchedStatement.count === 0 && !statementOff && difference === 0 && (!v.reconciledThrough || asOf > v.reconciledThrough);

  const Row = ({ label, value, strong, hint }: { label: string; value: number; strong?: boolean; hint?: string }) => (
    <div className={`flex items-baseline justify-between gap-4 py-1.5 ${strong ? "border-t font-semibold" : ""}`}>
      <span>{label}{hint && <span className="block text-xs font-normal text-muted-foreground">{hint}</span>}</span>
      <span className="tabular-nums whitespace-nowrap">{money(value)}</span>
    </div>
  );

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("bankRec.rec.title")}</CardTitle>
          <CardDescription>
            {v.reconciledThrough ? t("bankRec.rec.lastThrough", { date: v.reconciledThrough }) : t("bankRec.rec.never", { date: v.openingDate })}
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm">
          <Row label={t("bankRec.rec.statementBalance")} value={statementBalance} />
          <Row label={t("bankRec.rec.lessUnmatched")} value={-v.unmatchedStatement.total} hint={t("bankRec.rec.items", { count: v.unmatchedStatement.count })} />
          <Row label={t("bankRec.rec.lessIgnored")} value={-v.ignoredStatement.total} hint={t("bankRec.rec.items", { count: v.ignoredStatement.count })} />
          <Row label={t("bankRec.rec.plusOutstanding")} value={v.outstandingLedger.total} hint={t("bankRec.rec.outstandingHelp", { count: v.outstandingLedger.count })} />
          <Row label={t("bankRec.rec.adjusted")} value={adjusted} strong />
          <Row label={t("bankRec.rec.books", { code: account.account_code })} value={v.ledgerBalance} />
          <Row label={t("bankRec.rec.difference")} value={difference} strong />
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">{t("bankRec.rec.signOff")}</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="space-y-1.5">
            <Label>{t("bankRec.rec.through")}</Label>
            <Input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>{t("bankRec.rec.statementBalanceInput")}</Label>
            <Input value={balanceText} onChange={(e) => setBalanceText(e.target.value)} inputMode="decimal" dir="ltr" />
            <p className="text-xs text-muted-foreground">{t("bankRec.rec.fromImport", { amount: money(v.computedStatementBalance) })}</p>
          </div>
          {v.unmatchedStatement.count > 0 && <Alert><AlertDescription>{t("bankRec.rec.blockUnmatched", { count: v.unmatchedStatement.count })}</AlertDescription></Alert>}
          {statementOff && <Alert><AlertDescription>{t("bankRec.rec.blockStatement")}</AlertDescription></Alert>}
          {!statementOff && v.unmatchedStatement.count === 0 && difference !== 0 && (
            <Alert><AlertDescription>{t("bankRec.rec.blockDifference", { amount: money(difference) })}</AlertDescription></Alert>
          )}
          <Button className="w-full" disabled={!canSign || busy} onClick={async () => {
            setBusy(true);
            try {
              await signOffBankReconciliation(account.id, { restaurantId, throughDate: asOf, statementBalance });
              toast.success(t("bankRec.rec.signed", { date: asOf }));
              qc.invalidateQueries({ queryKey: ["bank-reconciliation", account.id] });
              qc.invalidateQueries({ queryKey: ["bank-accounts"] });
            } catch (e) {
              toast.error((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <CheckCircle2 className="h-4 w-4 me-1" />}
            {t("bankRec.rec.signOffButton", { date: asOf })}
          </Button>
          <p className="text-xs text-muted-foreground">{t("bankRec.rec.signOffHelp")}</p>
        </CardContent>
      </Card>
    </div>
  );
}
