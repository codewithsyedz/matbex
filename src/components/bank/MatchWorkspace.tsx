import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Link2, Loader2, EyeOff, Undo2, FilePlus2, Scale, CreditCard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { useCurrency } from "@/hooks/useCurrency";
import { useAuth } from "@/contexts/AuthContext";
import {
  confirmExactMatches, getMatchSuggestions, ignoreStatementLine, listBankLedgerLines, listStatementLines, matchBankLines,
  undoBankMatch, unignoreStatementLine,
  type BankAccountRow, type LedgerLineRow, type MatchRule, type MatchSuggestion, type StatementLineRow,
} from "@/lib/api/bank";
import { SuggestionsStrip } from "./SuggestionsStrip";
import { PostEntryDialog } from "./PostEntryDialog";
import { CardPayoutDialog } from "./CardPayoutDialog";
import { AccountPicker } from "./AccountPicker";

const cents = (n: number) => Math.round(n * 100);
const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

/**
 * Statement lines on one side, book entries (live ledger lines on the bank's chart account) on
 * the other. Select lines on both sides; Match is enabled when the totals agree.
 */
export function MatchWorkspace({ restaurantId, account }: { restaurantId: string; account: BankAccountRow }) {
  const { t } = useTranslation();
  const { format: money } = useCurrency();
  const qc = useQueryClient();
  const [view, setView] = useState<"unmatched" | "matched" | "ignored">("unmatched");
  const [stmtSel, setStmtSel] = useState<Set<string>>(new Set());
  const [ledSel, setLedSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [ignoring, setIgnoring] = useState<StatementLineRow | null>(null);
  const [reason, setReason] = useState("");
  const [posting, setPosting] = useState<StatementLineRow | null>(null);
  const [payout, setPayout] = useState<StatementLineRow | null>(null);
  const [rule, setRule] = useState<MatchRule>("manual");
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffAccount, setDiffAccount] = useState("");
  const [diffMemo, setDiffMemo] = useState("");
  const { isOwner, isManager } = useAuth();
  const canPostDifference = isOwner || isManager;

  const stmtQ = useQuery({
    queryKey: ["bank-statement-lines", account.id, view],
    queryFn: () => listStatementLines(account.id, restaurantId, view),
  });
  const ledQ = useQuery({
    queryKey: ["bank-ledger-lines", account.id],
    queryFn: () => listBankLedgerLines(account.id, restaurantId, "unmatched"),
    enabled: view === "unmatched",
  });
  const sugQ = useQuery({
    queryKey: ["bank-suggestions", account.id],
    queryFn: () => getMatchSuggestions(account.id, restaurantId),
    enabled: view === "unmatched",
  });
  const stmt = useMemo(() => stmtQ.data ?? [], [stmtQ.data]);
  const ledger = useMemo(() => ledQ.data ?? [], [ledQ.data]);
  const locked = (day: string) => !!account.reconciled_through && day <= account.reconciled_through;

  const stmtTotal = stmt.filter((l) => stmtSel.has(l.id)).reduce((s, l) => s + l.amount, 0);
  const ledTotal = ledger.filter((l) => ledSel.has(l.id)).reduce((s, l) => s + l.amount, 0);
  const diff = (cents(stmtTotal) - cents(ledTotal)) / 100;
  const canMatch = stmtSel.size > 0 && diff === 0 && (ledSel.size > 0 || cents(stmtTotal) === 0);

  // Light hint: book entries with the same amount within a week of a selected statement line.
  const hinted = useMemo(() => {
    const picked = stmt.filter((l) => stmtSel.has(l.id));
    if (picked.length !== 1) return new Set<string>();
    const [p] = picked;
    return new Set(ledger.filter((l) => cents(l.amount) === cents(p.amount) && daysApart(l.transaction_date, p.txn_date) <= 7).map((l) => l.id));
  }, [stmt, ledger, stmtSel]);

  const refresh = () => {
    setStmtSel(new Set());
    setLedSel(new Set());
    setRule("manual");
    qc.invalidateQueries({ queryKey: ["bank-suggestions", account.id] });
    qc.invalidateQueries({ queryKey: ["bank-statement-lines", account.id] });
    qc.invalidateQueries({ queryKey: ["bank-ledger-lines", account.id] });
    qc.invalidateQueries({ queryKey: ["bank-accounts"] });
    qc.invalidateQueries({ queryKey: ["bank-reconciliation", account.id] });
  };

  const run = async <T,>(fn: () => Promise<T>, ok: string | ((r: T) => string)) => {
    setBusy(true);
    try {
      const r = await fn();
      toast.success(typeof ok === "function" ? ok(r) : ok);
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const review = (sug: MatchSuggestion) => {
    setStmtSel(new Set(sug.statementLineIds));
    setLedSel(new Set(sug.ledgerLineIds));
    setRule(sug.rule);
  };

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => {
    setRule("manual");
    const next = new Set(set);
    if (next.has(id)) next.delete(id); else next.add(id);
    setter(next);
  };

  const amountClass = (n: number) => `text-end tabular-nums whitespace-nowrap ${n < 0 ? "text-rose-700 dark:text-rose-400" : "text-emerald-700 dark:text-emerald-400"}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={view} onValueChange={(v) => { setView(v as typeof view); setStmtSel(new Set()); setLedSel(new Set()); }}>
          <TabsList>
            <TabsTrigger value="unmatched">{t("bankRec.match.toMatch")}</TabsTrigger>
            <TabsTrigger value="matched">{t("bankRec.match.matched")}</TabsTrigger>
            <TabsTrigger value="ignored">{t("bankRec.match.ignored")}</TabsTrigger>
          </TabsList>
        </Tabs>
        {view === "unmatched" && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>{t("bankRec.match.selectedStatement")}: <b className="tabular-nums">{money(stmtTotal)}</b></span>
            <span>{t("bankRec.match.selectedBooks")}: <b className="tabular-nums">{money(ledTotal)}</b></span>
            <Badge variant={diff === 0 ? "secondary" : "destructive"} className="tabular-nums">{t("bankRec.match.difference")}: {money(diff)}</Badge>
            <Button size="sm" disabled={!canMatch || busy} onClick={() => run(
              () => matchBankLines({ restaurantId, bankAccountId: account.id, statementLineIds: [...stmtSel], ledgerLineIds: [...ledSel], rule }),
              t("bankRec.match.done"),
            )}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Link2 className="h-4 w-4 me-1" />}
              {t("bankRec.match.match")}
            </Button>
            {canPostDifference && stmtSel.size > 0 && diff !== 0 && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => { setDiffMemo(""); setDiffOpen(true); }}>
                <Scale className="h-4 w-4 me-1" />{t("bankRec.diff.button")}
              </Button>
            )}
          </div>
        )}
      </div>

      {view === "unmatched" && (
        <SuggestionsStrip
          suggestions={sugQ.data ?? []}
          statement={stmt}
          busy={busy}
          onReview={review}
          onConfirmExact={() => run(() => confirmExactMatches(account.id, restaurantId), (r) => t("bankRec.sug.confirmed", { count: r.matched }))}
        />
      )}

      <div className={`grid gap-4 ${view === "unmatched" ? "lg:grid-cols-2" : ""}`}>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">{t("bankRec.match.statement")}</CardTitle></CardHeader>
          <CardContent className="space-y-1 max-h-[60vh] overflow-y-auto">
            {stmtQ.isLoading ? <Skeleton className="h-24" /> : stmt.length === 0 ? (
              <p className="text-sm text-muted-foreground py-6 text-center">{t(`bankRec.match.empty.${view}`)}</p>
            ) : stmt.map((l) => (
              <div key={l.id} className={`flex items-start gap-2 rounded-md border p-2 text-sm ${stmtSel.has(l.id) ? "border-primary bg-primary/5" : ""}`}>
                {view === "unmatched" && (
                  <Checkbox checked={stmtSel.has(l.id)} disabled={locked(l.txn_date)} onCheckedChange={() => toggle(stmtSel, setStmtSel, l.id)} aria-label={t("bankRec.match.select")} />
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate">{l.description ?? "—"}</div>
                  <div className="text-xs text-muted-foreground">
                    {l.txn_date}{l.reference ? ` · ${l.reference}` : ""}{l.ignore_reason ? ` · ${l.ignore_reason}` : ""}
                  </div>
                </div>
                <div className={amountClass(l.amount)}>{money(l.amount)}</div>
                {view === "unmatched" && !locked(l.txn_date) && (
                  <>
                    {l.amount > 0 && (
                      <Button variant="ghost" size="icon" className="h-7 w-7" title={t("bankRec.card.title")} aria-label={t("bankRec.card.title")} onClick={() => setPayout(l)}>
                        <CreditCard className="h-4 w-4" />
                      </Button>
                    )}
                    <Button variant="ghost" size="icon" className="h-7 w-7" title={t("bankRec.post.title")} aria-label={t("bankRec.post.title")} onClick={() => setPosting(l)}>
                      <FilePlus2 className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-7 w-7" title={t("bankRec.match.ignore")} aria-label={t("bankRec.match.ignore")} onClick={() => { setIgnoring(l); setReason(""); }}>
                      <EyeOff className="h-4 w-4" />
                    </Button>
                  </>
                )}
                {view === "ignored" && !locked(l.txn_date) && (
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => run(() => unignoreStatementLine(l.id, restaurantId), t("bankRec.match.unignored"))}>
                    {t("bankRec.match.unignore")}
                  </Button>
                )}
                {view === "matched" && l.match_id && !locked(l.txn_date) && (
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => run(() => undoBankMatch(l.match_id!, restaurantId), t("bankRec.match.undone"))}>
                    <Undo2 className="h-4 w-4 me-1" />{t("bankRec.match.undo")}
                  </Button>
                )}
              </div>
            ))}
          </CardContent>
        </Card>

        {view === "unmatched" && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">{t("bankRec.match.books", { code: account.account_code })}</CardTitle></CardHeader>
            <CardContent className="space-y-1 max-h-[60vh] overflow-y-auto">
              {ledQ.isLoading ? <Skeleton className="h-24" /> : ledger.length === 0 ? (
                <p className="text-sm text-muted-foreground py-6 text-center">{t("bankRec.match.noBooks")}</p>
              ) : ledger.map((l: LedgerLineRow) => (
                <label key={l.id} className={`flex items-start gap-2 rounded-md border p-2 text-sm cursor-pointer ${ledSel.has(l.id) ? "border-primary bg-primary/5" : hinted.has(l.id) ? "border-amber-400 bg-amber-50 dark:bg-amber-950/30" : ""}`}>
                  <Checkbox checked={ledSel.has(l.id)} disabled={locked(l.transaction_date)} onCheckedChange={() => toggle(ledSel, setLedSel, l.id)} aria-label={t("bankRec.match.select")} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{l.description ?? "—"}</div>
                    <div className="text-xs text-muted-foreground">
                      {l.transaction_date}{l.entry_number ? ` · #${l.entry_number}` : ""}{l.reference_type ? ` · ${l.reference_type.replace(/_/g, " ")}` : ""}
                      {hinted.has(l.id) ? ` · ${t("bankRec.match.sameAmount")}` : ""}
                    </div>
                  </div>
                  <div className={amountClass(l.amount)}>{money(l.amount)}</div>
                </label>
              ))}
            </CardContent>
          </Card>
        )}
      </div>

      <Dialog open={!!ignoring} onOpenChange={(o) => !o && setIgnoring(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{t("bankRec.match.ignoreTitle")}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{t("bankRec.match.ignoreHelp")}</p>
          <div className="space-y-1.5">
            <Label htmlFor="ignore-reason">{t("bankRec.match.reason")}</Label>
            <Textarea id="ignore-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIgnoring(null)}>{t("common.cancel")}</Button>
            <Button disabled={busy || reason.trim().length < 3} onClick={async () => {
              const line = ignoring!;
              await run(() => ignoreStatementLine(line.id, restaurantId, reason.trim()), t("bankRec.match.ignoredDone"));
              setIgnoring(null);
            }}>{t("bankRec.match.ignore")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <CardPayoutDialog line={payout} restaurantId={restaurantId} onClose={() => setPayout(null)} onDone={refresh} />
      <PostEntryDialog line={posting} account={account} restaurantId={restaurantId} onClose={() => setPosting(null)} onDone={refresh} />

      <Dialog open={diffOpen} onOpenChange={setDiffOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>{t("bankRec.diff.title")}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            {t(diff < 0 ? "bankRec.diff.helpLess" : "bankRec.diff.helpMore", { amount: money(Math.abs(diff)) })}
          </p>
          <div className="space-y-1.5">
            <Label>{t("bankRec.diff.account")}</Label>
            <AccountPicker value={diffAccount} onChange={setDiffAccount} excludeId={account.account_id} />
          </div>
          <div className="space-y-1.5">
            <Label>{t("bankRec.post.memo")}</Label>
            <Input value={diffMemo} onChange={(e) => setDiffMemo(e.target.value)} placeholder={t("bankRec.diff.memoPlaceholder")} maxLength={300} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDiffOpen(false)}>{t("common.cancel")}</Button>
            <Button disabled={busy || !diffAccount} onClick={async () => {
              await run(() => matchBankLines({
                restaurantId, bankAccountId: account.id, statementLineIds: [...stmtSel], ledgerLineIds: [...ledSel], rule,
                adjustment: { accountId: diffAccount, description: diffMemo.trim() || null },
              }), t("bankRec.diff.done"));
              setDiffOpen(false);
            }}>{t("bankRec.diff.submit", { amount: money(Math.abs(diff)) })}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
