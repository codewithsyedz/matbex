import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useChartOfAccounts } from "@/hooks/useChartOfAccounts";
import { createBankAccount, type BankAccountRow } from "@/lib/api/bank";
import { parseAmount } from "@/lib/bankStatementParse";

/** Links a cash/bank chart account (1000–1099) as a bank account with its statement opening balance. */
export function LinkBankAccountDialog({ open, onOpenChange, restaurantId, linked, onLinked }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restaurantId: string;
  linked: BankAccountRow[];
  onLinked: (a: BankAccountRow) => void;
}) {
  const { t } = useTranslation();
  const { accounts } = useChartOfAccounts();
  const taken = new Set(linked.map((a) => a.account_id));
  const candidates = accounts.filter((a) => a.account_type === "asset" && a.is_active !== false && /^10\d\d$/.test(a.account_code) && !taken.has(a.id));
  const [accountId, setAccountId] = useState("");
  const [name, setName] = useState("");
  const [bankName, setBankName] = useState("");
  const [iban, setIban] = useState("");
  const [openingDate, setOpeningDate] = useState("");
  const [openingBalance, setOpeningBalance] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const balance = openingBalance.trim() ? parseAmount(openingBalance) : 0;
    if (balance == null) return toast.error(t("bankRec.link.badBalance"));
    setSaving(true);
    try {
      const a = await createBankAccount({
        restaurantId, accountId, name: name.trim(), bankName: bankName.trim() || null, iban: iban.trim() || null,
        openingDate, openingBalance: balance,
      });
      toast.success(t("bankRec.link.done"));
      onLinked(a);
      onOpenChange(false);
    } catch (e) {
      toast.error(t("bankRec.link.failed"), { description: (e as Error).message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("bankRec.link.title")}</DialogTitle>
          <DialogDescription>{t("bankRec.link.description")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>{t("bankRec.link.chartAccount")}</Label>
            <Select value={accountId} onValueChange={(v) => {
              setAccountId(v);
              const a = candidates.find((c) => c.id === v);
              if (a && !name) setName(a.account_name);
            }}>
              <SelectTrigger><SelectValue placeholder={t("bankRec.link.chooseAccount")} /></SelectTrigger>
              <SelectContent>
                {candidates.map((a) => (
                  <SelectItem key={a.id} value={a.id}>{a.account_code} · {a.account_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {candidates.length === 0 && <p className="text-xs text-muted-foreground">{t("bankRec.link.noCandidates")}</p>}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{t("bankRec.link.name")}</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
            </div>
            <div className="space-y-1.5">
              <Label>{t("bankRec.link.bank")}</Label>
              <Input value={bankName} onChange={(e) => setBankName(e.target.value)} placeholder="Al Rajhi, SNB, Riyad Bank…" maxLength={120} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>{t("bankRec.link.iban")}</Label>
            <Input value={iban} onChange={(e) => setIban(e.target.value)} placeholder="SA00 0000 0000 0000 0000 0000" maxLength={34} dir="ltr" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{t("bankRec.link.openingDate")}</Label>
              <Input type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>{t("bankRec.link.openingBalance")}</Label>
              <Input value={openingBalance} onChange={(e) => setOpeningBalance(e.target.value)} inputMode="decimal" placeholder="0.00" dir="ltr" />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t("bankRec.link.openingHelp")}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button onClick={submit} disabled={saving || !accountId || !name.trim() || !openingDate}>
            {saving && <Loader2 className="h-4 w-4 animate-spin me-1" />}
            {t("bankRec.link.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
