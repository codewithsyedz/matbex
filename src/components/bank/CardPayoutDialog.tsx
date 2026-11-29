import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCurrency } from "@/hooks/useCurrency";
import { getCardPayoutSuggestion, recordCardPayout, type StatementLineRow } from "@/lib/api/bank";
import { parseAmount } from "@/lib/bankStatementParse";

/**
 * Records a mada/card payout from a bank statement line: clears the card days it covers from
 * Card Settlements Receivable (1015), posts the fee, and matches the line.
 */
export function CardPayoutDialog({ line, restaurantId, onClose, onDone }: {
  line: StatementLineRow | null;
  restaurantId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { format: money } = useCurrency();
  const [gross, setGross] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);

  const q = useQuery({
    queryKey: ["card-payout-suggestion", line?.id],
    queryFn: () => getCardPayoutSuggestion(line!.id, restaurantId),
    enabled: !!line,
  });
  const sug = q.data?.suggestion ?? null;
  useEffect(() => {
    if (sug) { setGross(String(sug.gross)); setFrom(sug.periodFrom); setTo(sug.periodTo); }
  }, [sug]);

  const net = line?.amount ?? 0;
  const g = parseAmount(gross) ?? 0;
  const fee = Math.round((g - net) * 100) / 100;
  const feePct = g > 0 ? Math.round((fee / g) * 10000) / 100 : 0;

  const close = () => { setGross(""); setFrom(""); setTo(""); onClose(); };
  const submit = async () => {
    if (!line) return;
    setBusy(true);
    try {
      await recordCardPayout(line.id, { restaurantId, gross: g, periodFrom: from, periodTo: to, branchId: sug && from === sug.periodFrom && to === sug.periodTo ? sug.branchId : null });
      toast.success(t("bankRec.card.done"));
      onDone();
      close();
    } catch (e) {
      toast.error(t("bankRec.card.failed"), { description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!line} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("bankRec.card.title")}</DialogTitle>
          <DialogDescription>{t("bankRec.card.description")}</DialogDescription>
        </DialogHeader>
        {line && (
          <div className="space-y-3 text-sm">
            <div className="rounded-md bg-muted/50 p-3 flex justify-between gap-3">
              <span className="truncate">{line.description ?? "—"} · {line.txn_date}</span>
              <span className="tabular-nums text-emerald-700 dark:text-emerald-400">{money(net)}</span>
            </div>
            {q.isLoading ? <Skeleton className="h-16" /> : (
              <p className="text-muted-foreground">
                {sug ? t("bankRec.card.suggested", { from: sug.periodFrom, to: sug.periodTo, gross: money(sug.gross), pct: sug.feePct })
                     : t("bankRec.card.noSuggestion", { count: q.data?.unclearedDays.length ?? 0 })}
              </p>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5"><Label>{t("bankRec.card.from")}</Label><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
              <div className="space-y-1.5"><Label>{t("bankRec.card.to")}</Label><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
            </div>
            <div className="space-y-1.5">
              <Label>{t("bankRec.card.gross")}</Label>
              <Input value={gross} onChange={(e) => setGross(e.target.value)} inputMode="decimal" dir="ltr" />
            </div>
            <div className="flex justify-between rounded-md border p-3">
              <span>{t("bankRec.card.fee")}</span>
              <span className={`tabular-nums font-semibold ${fee < 0 || feePct > 5 ? "text-rose-700 dark:text-rose-400" : ""}`}>{money(fee)} ({feePct}%)</span>
            </div>
            {fee < 0 && <p className="text-xs text-rose-700 dark:text-rose-400">{t("bankRec.card.grossTooLow")}</p>}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>{t("common.cancel")}</Button>
          <Button onClick={submit} disabled={busy || !from || !to || g <= 0 || fee < 0}>
            {busy && <Loader2 className="h-4 w-4 animate-spin me-1" />}
            {t("bankRec.card.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
