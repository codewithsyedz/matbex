import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/contexts/AuthContext";
import { getReminderSettings, saveReminderSettings } from "@/lib/api/credit";

/** Opt-in weekly overdue statement emails to credit customers (off by default). */
export function ReminderSettingsCard({ restaurantId }: { restaurantId: string }) {
  const { t } = useTranslation();
  const { isOwner, isManager } = useAuth();
  const canEdit = isOwner || isManager;
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["credit-reminder-settings", restaurantId], queryFn: () => getReminderSettings(restaurantId) });
  const [enabled, setEnabled] = useState(false);
  const [days, setDays] = useState<"30" | "60" | "90">("30");
  const [replyTo, setReplyTo] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!q.data) return;
    setEnabled(q.data.enabled);
    setDays(String(q.data.minDaysOverdue) as "30" | "60" | "90");
    setReplyTo(q.data.replyTo ?? "");
  }, [q.data]);

  const dirty = !!q.data && (enabled !== q.data.enabled || Number(days) !== q.data.minDaysOverdue || (replyTo.trim() || null) !== q.data.replyTo);

  const save = async () => {
    setBusy(true);
    try {
      await saveReminderSettings({ restaurantId, enabled, minDaysOverdue: Number(days) as 30 | 60 | 90, replyTo: replyTo.trim() || null });
      toast.success(enabled ? t("arReminders.savedOn") : t("arReminders.savedOff"));
      qc.invalidateQueries({ queryKey: ["credit-reminder-settings", restaurantId] });
    } catch (e) {
      toast.error(t("arReminders.failed"), { description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  if (!q.data) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2"><Mail className="h-4 w-4" />{t("arReminders.title")}</CardTitle>
        <CardDescription>{t("arReminders.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="reminders-on">{t("arReminders.enable")}</Label>
          <Switch id="reminders-on" checked={enabled} onCheckedChange={setEnabled} disabled={!canEdit} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>{t("arReminders.threshold")}</Label>
            <Select value={days} onValueChange={(v) => setDays(v as "30" | "60" | "90")} disabled={!canEdit}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {(["30", "60", "90"] as const).map((d) => <SelectItem key={d} value={d}>{t("arReminders.days", { count: Number(d) })}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>{t("arReminders.replyTo")}</Label>
            <Input type="email" value={replyTo} onChange={(e) => setReplyTo(e.target.value)} placeholder="accounts@your-restaurant.com" dir="ltr" disabled={!canEdit} />
          </div>
        </div>
        <p className="text-muted-foreground">
          {t("arReminders.status", { count: q.data.wouldReceive })}
          {q.data.lastRunAt ? ` ${t("arReminders.lastWeek", { count: q.data.sentLast7Days })}` : ""}
        </p>
        {canEdit ? (
          <Button onClick={save} disabled={busy || !dirty}>{busy && <Loader2 className="h-4 w-4 animate-spin me-1" />}{t("common.save")}</Button>
        ) : (
          <p className="text-xs text-muted-foreground">{t("arReminders.ownerOnly")}</p>
        )}
      </CardContent>
    </Card>
  );
}
