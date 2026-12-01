import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCurrency } from "@/hooks/useCurrency";
import { postEntryFromStatementLine, type BankAccountRow, type StatementLineRow } from "@/lib/api/bank";
import { AccountPicker } from "./AccountPicker";

/** Posts the entry a statement line is missing from the books (bank charge, transfer, refund) and matches it. */
export function PostEntryDialog({ line, account, restaurantId, onClose, onDone }: {
  line: StatementLineRow | null;
  account: BankAccountRow;
  restaurantId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { format: money } = useCurrency();
  const [accountId, setAccountId] = useState("");
  const [description, setDescription] = useState("");
  const [vat, setVat] = useState(false);
  const [busy, setBusy] = useState(false);
  const out = (line?.amount ?? 0) < 0;
  const gross = Math.abs(line?.amount ?? 0);
  const vatAmount = Math.round((gross * 15 / 115) * 100) / 100;

  const close = () => { setAccountId(""); setDescription(""); setVat(false); onClose(); };

  const submit = async () => {
    if (!line) return;
    setBusy(true);
    try {
      const r = await postEntryFromStatementLine(line.id, {
        restaurantId, accountId, description: description.trim() || null, vatIncluded: out && vat,
      });
      if (r.status === "pending") toast.success(t("bankRec.post.pending"));
      else toast.success(t("bankRec.post.done"));
      onDone();
      close();
    } catch (e) {
      toast.error(t("bankRec.post.failed"), { description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!line} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("bankRec.post.title")}</DialogTitle>
          <DialogDescription>{t(out ? "bankRec.post.descriptionOut" : "bankRec.post.descriptionIn")}</DialogDescription>
        </DialogHeader>
        {line && (
          <div className="space-y-3 text-sm">
            <div className="rounded-md bg-muted/50 p-3">
              <div className="flex justify-between gap-3">
                <span className="truncate">{line.description ?? "—"}</span>
                <span className={`tabular-nums ${out ? "text-rose-700 dark:text-rose-400" : "text-emerald-700 dark:text-emerald-400"}`}>{money(line.amount)}</span>
              </div>
              <div className="text-xs text-muted-foreground">{line.txn_date}{line.reference ? ` · ${line.reference}` : ""}</div>
            </div>
            <div className="space-y-1.5">
              <Label>{t(out ? "bankRec.post.accountOut" : "bankRec.post.accountIn")}</Label>
              <AccountPicker value={accountId} onChange={setAccountId} excludeId={account.account_id} />
            </div>
            <div className="space-y-1.5">
              <Label>{t("bankRec.post.memo")}</Label>
              <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={line.description ?? ""} maxLength={300} />
            </div>
            {out && (
              <div className="flex items-center justify-between gap-3 rounded-md border p-3">
                <div>
                  <Label htmlFor="vat-included">{t("bankRec.post.vat")}</Label>
                  <p className="text-xs text-muted-foreground">{t("bankRec.post.vatHelp", { vat: money(vatAmount), net: money(gross - vatAmount) })}</p>
                </div>
                <Switch id="vat-included" checked={vat} onCheckedChange={setVat} />
              </div>
            )}
            <p className="text-xs text-muted-foreground">{t("bankRec.post.approvalHelp")}</p>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>{t("common.cancel")}</Button>
          <Button onClick={submit} disabled={busy || !accountId}>
            {busy && <Loader2 className="h-4 w-4 animate-spin me-1" />}
            {t("bankRec.post.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
