import { useTranslation } from "react-i18next";
import { Sparkles, CheckCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useCurrency } from "@/hooks/useCurrency";
import type { MatchSuggestion, StatementLineRow } from "@/lib/api/bank";

/** Suggested matches with a plain-language reason. "Review" loads a suggestion into the selection. */
export function SuggestionsStrip({ suggestions, statement, busy, onReview, onConfirmExact }: {
  suggestions: MatchSuggestion[];
  statement: StatementLineRow[];
  busy: boolean;
  onReview: (s: MatchSuggestion) => void;
  onConfirmExact: () => void;
}) {
  const { t } = useTranslation();
  const { format: money } = useCurrency();
  if (!suggestions.length) return null;
  const exact = suggestions.filter((s) => s.exact).length;
  const byId = new Map(statement.map((l) => [l.id, l]));

  const reason = (s: MatchSuggestion) => {
    const r = s.reason;
    switch (s.rule) {
      case "reference": return t("bankRec.sug.reference", { reference: r.reference });
      case "same_day": return t("bankRec.sug.sameDay");
      case "window": return t("bankRec.sug.window", { count: r.days ?? 0 });
      case "card_payout": return t("bankRec.sug.cardPayout", { count: r.days_covered ?? 1, fee: money(Math.abs(s.difference)), pct: r.fee_pct });
      case "name": return t("bankRec.sug.name", { word: r.word, count: r.days ?? 0 });
    }
  };

  return (
    <Card className="border-amber-300 dark:border-amber-800">
      <CardHeader className="pb-2 flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle className="text-base flex items-center gap-2"><Sparkles className="h-4 w-4" />{t("bankRec.sug.title", { count: suggestions.length })}</CardTitle>
        {exact > 0 && (
          <Button size="sm" onClick={onConfirmExact} disabled={busy}>
            <CheckCheck className="h-4 w-4 me-1" />{t("bankRec.sug.confirmExact", { count: exact })}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-1 max-h-64 overflow-y-auto">
        {suggestions.map((s) => {
          const first = byId.get(s.statementLineIds[0]);
          return (
            <div key={s.statementLineIds.join(",")} className="flex items-center gap-2 rounded-md border p-2 text-sm">
              <div className="min-w-0 flex-1">
                <div className="truncate">{first?.description ?? "—"} <span className="text-muted-foreground">· {first?.txn_date}</span></div>
                <div className="text-xs text-muted-foreground">
                  {reason(s)} · {t("bankRec.sug.books", { count: s.ledgerLineIds.length })}
                </div>
              </div>
              <span className="tabular-nums whitespace-nowrap">{money(s.statementTotal)}</span>
              {s.exact ? <Badge variant="secondary">{t("bankRec.sug.exact")}</Badge> : <Badge variant="outline">{t("bankRec.sug.check")}</Badge>}
              <Button size="sm" variant="outline" onClick={() => onReview(s)}>{t("bankRec.sug.review")}</Button>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
