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
import { useAuth } from "@/contexts/AuthContext";
import { getAccountingAlertSettings, saveAccountingAlertSettings } from "@/lib/api/accountingAlerts";

/** Opt-in daily email of open accounting work (off by default; owners and managers change it). */
export function AccountingAlertsCard() {
  const { t } = useTranslation();
  const { restaurant, isOwner, isManager } = useAuth();
  const restaurantId = restaurant?.id;
  const canEdit = isOwner || isManager;
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["accounting-alert-settings", restaurantId],
    queryFn: () => getAccountingAlertSettings(restaurantId!),
    enabled: !!restaurantId,
  });
  const [enabled, setEnabled] = useState(false);
  const [recipient, setRecipient] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!q.data) return;
    setEnabled(q.data.enabled);
    setRecipient(q.data.recipientEmail ?? "");
  }, [q.data]);

  const trimmed = recipient.trim() || null;
  const dirty = !!q.data && (enabled !== q.data.enabled || trimmed !== q.data.recipientEmail);

  const save = async () => {
    if (!restaurantId) return;
    if (enabled && !trimmed) { toast.error(t("accountingAlerts.recipientRequired")); return; }
    setBusy(true);
    try {
      await saveAccountingAlertSettings({ restaurantId, enabled, recipientEmail: trimmed });
      toast.success(enabled ? t("accountingAlerts.savedOn") : t("accountingAlerts.savedOff"));
      qc.invalidateQueries({ queryKey: ["accounting-alert-settings", restaurantId] });
    } catch (e) {
      toast.error(t("accountingAlerts.failed"), { description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  if (!q.data) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2"><Mail className="h-4 w-4" />{t("accountingAlerts.title")}</CardTitle>
        <CardDescription>{t("accountingAlerts.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="accounting-alerts-on">{t("accountingAlerts.enable")}</Label>
          <Switch id="accounting-alerts-on" checked={enabled} onCheckedChange={setEnabled} disabled={!canEdit} />
        </div>
        <div className="space-y-1.5 sm:max-w-sm">
          <Label htmlFor="accounting-alerts-to">{t("accountingAlerts.recipient")}</Label>
          <Input id="accounting-alerts-to" type="email" value={recipient} onChange={(e) => setRecipient(e.target.value)}
            placeholder="accounts@your-restaurant.com" dir="ltr" disabled={!canEdit} />
        </div>
        {canEdit ? (
          <Button onClick={save} disabled={busy || !dirty}>{busy && <Loader2 className="h-4 w-4 animate-spin me-1" />}{t("common.save")}</Button>
        ) : (
          <p className="text-xs text-muted-foreground">{t("accountingAlerts.ownerOnly")}</p>
        )}
      </CardContent>
    </Card>
  );
}
