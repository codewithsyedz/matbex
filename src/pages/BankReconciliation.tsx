import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Landmark, Plus, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/contexts/AuthContext";
import { useCurrency } from "@/hooks/useCurrency";
import { listBankAccounts } from "@/lib/api/bank";
import { LinkBankAccountDialog } from "@/components/bank/LinkBankAccountDialog";
import { ImportStatementDialog } from "@/components/bank/ImportStatementDialog";
import { MatchWorkspace } from "@/components/bank/MatchWorkspace";
import { ReconcilePanel } from "@/components/bank/ReconcilePanel";

const maskIban = (iban: string | null) => (iban ? `${iban.slice(0, 4)} •••• ${iban.slice(-4)}` : null);

/** Bank reconciliation (phase 1): link accounts, import statements, match, sign off. */
export default function BankReconciliation() {
  const { t } = useTranslation();
  const { restaurant, isOwner, isManager } = useAuth();
  const { format: money } = useCurrency();
  const qc = useQueryClient();
  const restaurantId = restaurant?.id;
  const [selected, setSelected] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const q = useQuery({
    queryKey: ["bank-accounts", restaurantId],
    queryFn: () => listBankAccounts(restaurantId!),
    enabled: !!restaurantId,
  });
  const accounts = q.data ?? [];
  const account = accounts.find((a) => a.id === selected) ?? accounts.find((a) => a.is_active) ?? null;
  useEffect(() => {
    if (!selected && account) setSelected(account.id);
  }, [selected, account]);

  const canLink = isOwner || isManager;

  return (
    <div className="container mx-auto max-w-7xl py-5 md:py-7 space-y-5 md:space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl md:text-3xl font-semibold tracking-tight flex items-center gap-2"><Landmark className="h-6 w-6" />{t("bankRec.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("bankRec.subtitle")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {accounts.length > 0 && (
            <Select value={account?.id ?? ""} onValueChange={setSelected}>
              <SelectTrigger className="w-[260px]"><SelectValue placeholder={t("bankRec.chooseAccount")} /></SelectTrigger>
              <SelectContent>
                {accounts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>{a.name}{a.is_active ? "" : ` (${t("bankRec.inactive")})`}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {account && (
            <Button variant="outline" onClick={() => setImportOpen(true)} disabled={!account.is_active}>
              <Upload className="h-4 w-4 me-1" />{t("bankRec.importStatement")}
            </Button>
          )}
          {canLink && <Button onClick={() => setLinkOpen(true)}><Plus className="h-4 w-4 me-1" />{t("bankRec.linkAccount")}</Button>}
        </div>
      </div>

      {q.isLoading ? <Skeleton className="h-40" /> : q.isError ? (
        <Card><CardContent className="py-8 text-sm text-destructive">{(q.error as Error).message}</CardContent></Card>
      ) : !account ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("bankRec.emptyTitle")}</CardTitle>
            <CardDescription>{t("bankRec.emptyBody")}</CardDescription>
          </CardHeader>
          {!canLink && <CardContent className="text-sm text-muted-foreground">{t("bankRec.askOwner")}</CardContent>}
        </Card>
      ) : (
        <>
          <div className="grid gap-3 grid-cols-2 md:grid-cols-4">
            <Card><CardContent className="pt-4">
              <div className="text-xs text-muted-foreground">{t("bankRec.kpi.account")}</div>
              <div className="font-medium truncate">{account.account_code} · {account.account_name}</div>
              <div className="text-xs text-muted-foreground" dir="ltr">{[account.bank_name, maskIban(account.iban)].filter(Boolean).join(" · ")}</div>
            </CardContent></Card>
            <Card><CardContent className="pt-4">
              <div className="text-xs text-muted-foreground">{t("bankRec.kpi.books")}</div>
              <div className="text-lg font-semibold tabular-nums">{money(account.ledger_balance)}</div>
            </CardContent></Card>
            <Card><CardContent className="pt-4">
              <div className="text-xs text-muted-foreground">{t("bankRec.kpi.toMatch")}</div>
              <div className="text-lg font-semibold">{account.unmatched_count}</div>
              <div className="text-xs text-muted-foreground">{account.last_line_date ? t("bankRec.kpi.lastLine", { date: account.last_line_date }) : t("bankRec.kpi.noImport")}</div>
            </CardContent></Card>
            <Card><CardContent className="pt-4">
              <div className="text-xs text-muted-foreground">{t("bankRec.kpi.reconciled")}</div>
              <div className="text-lg font-semibold">
                {account.reconciled_through ?? <Badge variant="outline">{t("bankRec.kpi.notYet")}</Badge>}
              </div>
            </CardContent></Card>
          </div>

          <Tabs defaultValue="match">
            <TabsList>
              <TabsTrigger value="match">{t("bankRec.tabs.match")}</TabsTrigger>
              <TabsTrigger value="reconcile">{t("bankRec.tabs.reconcile")}</TabsTrigger>
            </TabsList>
            <TabsContent value="match" className="mt-4">
              <MatchWorkspace key={account.id} restaurantId={restaurantId!} account={account} />
            </TabsContent>
            <TabsContent value="reconcile" className="mt-4">
              <ReconcilePanel key={account.id} restaurantId={restaurantId!} account={account} />
            </TabsContent>
          </Tabs>

          <ImportStatementDialog
            open={importOpen}
            onOpenChange={setImportOpen}
            restaurantId={restaurantId!}
            account={account}
            onImported={() => {
              qc.invalidateQueries({ queryKey: ["bank-accounts"] });
              qc.invalidateQueries({ queryKey: ["bank-statement-lines", account.id] });
              qc.invalidateQueries({ queryKey: ["bank-reconciliation", account.id] });
            }}
          />
        </>
      )}

      {restaurantId && (
        <LinkBankAccountDialog
          open={linkOpen}
          onOpenChange={setLinkOpen}
          restaurantId={restaurantId}
          linked={accounts}
          onLinked={(a) => {
            qc.invalidateQueries({ queryKey: ["bank-accounts"] });
            setSelected(a.id);
          }}
        />
      )}
    </div>
  );
}
