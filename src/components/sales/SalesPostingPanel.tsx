import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, BookOpen, Settings2 } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/contexts/AuthContext";
import { useCurrency } from "@/hooks/useCurrency";
import { getSalesPosting, saveSalesPosting, type SalesPosting } from "@/lib/api/salesPosting";

const STANDARD = "standard";

/** Automatic posting of closed sales days: this day's state, days that are stuck, per-branch settings. Finance roles only. */
export function SalesPostingPanel({ restaurantId, salesDayId }: { restaurantId: string; salesDayId: string | null }) {
  const { t } = useTranslation();
  const { isOwner, isManager, isAccountant } = useAuth();
  const { format } = useCurrency();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["sales-posting", restaurantId],
    enabled: isOwner || isManager || isAccountant,
    queryFn: () => getSalesPosting(restaurantId),
    staleTime: 15_000,
  });
  if (!q.data) return null;
  const today = q.data.days.find((d) => d.salesDayId === salesDayId);
  const stuck = q.data.days.filter((d) => d.salesDayId !== salesDayId && (d.status === "failed" || d.status === "needs_person"));

  const save = async (b: SalesPosting["branches"][number]) => {
    setSaving(b.branchId);
    try {
      await saveSalesPosting({ restaurantId, branchId: b.branchId, autoPost: b.autoPost, revenueAccountId: b.revenueAccountId });
      await qc.invalidateQueries({ queryKey: ["sales-posting", restaurantId] });
      toast.success(t("salesPosting.saved"));
    } catch (e) {
      toast.error(t("salesPosting.saveFailed"), { description: (e as Error).message });
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="space-y-2">
      {today && (
        <Alert variant={today.status === "failed" ? "destructive" : "default"}>
          {today.status === "failed" || today.status === "needs_person" ? <AlertTriangle className="h-4 w-4" /> : <BookOpen className="h-4 w-4" />}
          <AlertDescription>
            {today.status === "waiting" && t("salesPosting.waiting")}
            {today.status === "auto_off" && t("salesPosting.autoOff")}
            {(today.status === "failed" || today.status === "needs_person") && today.message}
            {today.nextAttemptAt && <> {t("salesPosting.retry", { time: new Date(today.nextAttemptAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) })}</>}
          </AlertDescription>
        </Alert>
      )}
      {stuck.length > 0 && (
        <Alert>
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            {t("salesPosting.stuck", { count: stuck.length, total: format(stuck.reduce((s, d) => s + d.total, 0)), dates: stuck.slice(0, 5).map((d) => d.date).join(", ") })}
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>{q.data.older.count > 0 && t("salesPosting.older", { count: q.data.older.count, total: format(q.data.older.total) })}</span>
        <Button variant="ghost" size="sm" className="gap-1" onClick={() => setOpen(true)}>
          <Settings2 className="h-4 w-4" />{t("salesPosting.settings")}
        </Button>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("salesPosting.settings")}</DialogTitle>
            <DialogDescription>{t("salesPosting.description")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {q.data.branches.map((b) => (
              <div key={b.branchId} className="rounded-md border p-3 space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm font-medium">{b.name}</span>
                  <Switch aria-label={`${t("salesPosting.auto")}: ${b.name}`} checked={b.autoPost} disabled={saving !== null}
                    onCheckedChange={(autoPost) => save({ ...b, autoPost })} />
                </div>
                <Select value={b.revenueAccountId ?? STANDARD} disabled={saving !== null}
                  onValueChange={(v) => save({ ...b, revenueAccountId: v === STANDARD ? null : v })}>
                  <SelectTrigger className="h-9" aria-label={`${t("salesPosting.account")}: ${b.name}`}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={STANDARD}>{t("salesPosting.standard")}</SelectItem>
                    {q.data.accounts.filter((a) => !a.branchIds || a.branchIds.includes(b.branchId)).map((a) => (
                      <SelectItem key={a.id} value={a.id}>{a.code} · {a.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
