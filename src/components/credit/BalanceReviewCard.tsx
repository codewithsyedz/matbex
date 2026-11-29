import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { useCurrency } from "@/hooks/useCurrency";
import { getBalanceCheck, repairCustomerBalance, type BalanceMismatch } from "@/lib/api/credit";

/**
 * Customers whose stored balance disagrees with their transactions (legacy invoices that credited
 * the same sales twice). Owners can repair each one after review; nothing is changed automatically.
 */
export function BalanceReviewCard({ restaurantId }: { restaurantId: string }) {
  const { t } = useTranslation();
  const { isOwner } = useAuth();
  const { format: money } = useCurrency();
  const qc = useQueryClient();
  const [repairing, setRepairing] = useState<BalanceMismatch | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ["customer-balance-check", restaurantId], queryFn: () => getBalanceCheck(restaurantId) });
  const list = q.data?.mismatches ?? [];
  if (!list.length) return null;

  const submit = async () => {
    if (!repairing) return;
    setBusy(true);
    try {
      const r = await repairCustomerBalance(repairing.customerId, { restaurantId, reason: reason.trim(), transactions: repairing.transactions });
      toast.success(t("arReview.done", { amount: money(r.recordedAfter) }));
      setRepairing(null);
      setReason("");
      qc.invalidateQueries({ queryKey: ["customer-balance-check", restaurantId] });
      qc.invalidateQueries({ queryKey: ["customer-aging"] });
    } catch (e) {
      toast.error(t("arReview.failed"), { description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="border-amber-300 dark:border-amber-800">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-amber-600" />{t("arReview.title", { count: list.length })}</CardTitle>
        <CardDescription>{t("arReview.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-1">
        {list.map((m) => (
          <div key={m.customerId} className="flex flex-wrap items-center gap-3 rounded-md border p-2 text-sm">
            <Link to={`/customers/${m.customerId}/statement`} className="font-medium hover:underline min-w-0 flex-1 truncate">{m.name}</Link>
            <span>{t("arReview.recorded")}: <b className="tabular-nums">{money(m.recorded)}</b></span>
            <span>{t("arReview.transactions")}: <b className="tabular-nums">{money(Math.max(m.transactions, 0))}</b></span>
            {isOwner && <Button size="sm" variant="outline" onClick={() => { setRepairing(m); setReason(""); }}>{t("arReview.review")}</Button>}
          </div>
        ))}
        {!isOwner && <p className="text-xs text-muted-foreground">{t("arReview.ownerOnly")}</p>}
      </CardContent>

      <Dialog open={!!repairing} onOpenChange={(o) => !o && setRepairing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("arReview.dialogTitle", { name: repairing?.name })}</DialogTitle>
            <DialogDescription>{t("arReview.dialogHelp")}</DialogDescription>
          </DialogHeader>
          {repairing && (
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-3 rounded-md bg-muted/50 p-3">
                <div><div className="text-muted-foreground">{t("arReview.recorded")}</div><div className="font-semibold tabular-nums">{money(repairing.recorded)}</div></div>
                <div><div className="text-muted-foreground">{t("arReview.transactions")}</div><div className="font-semibold tabular-nums">{money(Math.max(repairing.transactions, 0))}</div></div>
              </div>
              <Link to={`/customers/${repairing.customerId}/statement`} className="text-primary hover:underline">{t("arReview.openStatement")}</Link>
              <div className="space-y-1.5">
                <Label htmlFor="repair-reason">{t("arReview.reason")}</Label>
                <Textarea id="repair-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("arReview.reasonPlaceholder")} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setRepairing(null)}>{t("common.cancel")}</Button>
            <Button onClick={submit} disabled={busy || reason.trim().length < 5}>
              {busy && <Loader2 className="h-4 w-4 animate-spin me-1" />}
              {t("arReview.repair", { amount: money(Math.max(repairing?.transactions ?? 0, 0)) })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
