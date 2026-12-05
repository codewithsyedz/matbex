import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { FileUp, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useCurrency } from "@/hooks/useCurrency";
import {
  guessMapping, mapStatementRows, readStatementFile, type ColumnMapping, type ParsedSheet,
} from "@/lib/bankStatementParse";
import { importBankStatement, updateBankAccount, type BankAccountRow } from "@/lib/api/bank";

const NONE = "__none__";
type Field = "date" | "description" | "reference" | "amount" | "debit" | "credit" | "balance";
const FIELDS: Field[] = ["date", "description", "reference", "amount", "debit", "credit", "balance"];

/** Upload a CSV/XLSX statement, map its columns (saved per bank account), preview, import. */
export function ImportStatementDialog({ open, onOpenChange, restaurantId, account, onImported }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restaurantId: string;
  account: BankAccountRow;
  onImported: () => void;
}) {
  const { t } = useTranslation();
  const { format: money } = useCurrency();
  const [fileName, setFileName] = useState<string | null>(null);
  const [sheet, setSheet] = useState<ParsedSheet | null>(null);
  const [mapping, setMapping] = useState<Partial<ColumnMapping>>({});
  const [busy, setBusy] = useState(false);

  const reset = () => { setFileName(null); setSheet(null); setMapping({}); };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = readStatementFile(await file.arrayBuffer());
      if (!parsed.headers.length) return toast.error(t("bankRec.import.empty"));
      setFileName(file.name);
      setSheet(parsed);
      const saved = account.column_mapping ?? {};
      const usable = saved.date && parsed.headers.includes(saved.date);
      setMapping(usable ? (saved as Partial<ColumnMapping>) : guessMapping(parsed.headers));
    } catch (e) {
      toast.error(t("bankRec.import.unreadable"), { description: (e as Error).message });
    }
  };

  const ready = !!mapping.date && (!!mapping.amount || !!mapping.debit || !!mapping.credit);
  const result = useMemo(() => (sheet && ready ? mapStatementRows(sheet, mapping as ColumnMapping) : null), [sheet, mapping, ready]);
  const totalIn = result?.rows.filter((r) => r.amount > 0).reduce((s, r) => s + r.amount, 0) ?? 0;
  const totalOut = result?.rows.filter((r) => r.amount < 0).reduce((s, r) => s + r.amount, 0) ?? 0;

  const setField = (f: Field, v: string) => {
    const value = v === NONE ? undefined : v;
    setMapping((m) => {
      const next = { ...m, [f]: value };
      if (f === "amount" && value) { next.debit = undefined; next.credit = undefined; }
      if ((f === "debit" || f === "credit") && value) next.amount = undefined;
      return next;
    });
  };

  const submit = async () => {
    if (!result?.rows.length) return;
    setBusy(true);
    try {
      const r = await importBankStatement(account.id, { restaurantId, fileName, rows: result.rows });
      const clean = Object.fromEntries(Object.entries(mapping).filter(([, v]) => typeof v === "string" && v)) as Record<string, string>;
      await updateBankAccount(account.id, { restaurantId, columnMapping: clean }).catch(() => undefined);
      toast.success(t("bankRec.import.done", { added: r.added, duplicates: r.duplicates }), {
        description: r.rejectedCount ? t("bankRec.import.rejected", { count: r.rejectedCount, reason: t(`bankRec.reasons.${r.rejected[0]?.reason}`, r.rejected[0]?.reason) }) : undefined,
      });
      onImported();
      reset();
      onOpenChange(false);
    } catch (e) {
      toast.error(t("bankRec.import.failed"), { description: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) reset(); onOpenChange(o); }}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("bankRec.import.title", { name: account.name })}</DialogTitle>
          <DialogDescription>{t("bankRec.import.description")}</DialogDescription>
        </DialogHeader>

        {!sheet ? (
          <label className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-8 text-sm cursor-pointer hover:bg-muted/40">
            <FileUp className="h-6 w-6 text-muted-foreground" />
            <span>{t("bankRec.import.choose")}</span>
            <Input type="file" accept=".csv,.xlsx,.xls,text/csv" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">{fileName} · {t("bankRec.import.rowsFound", { count: sheet.rows.length })}</p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {FIELDS.map((f) => (
                <div key={f} className="space-y-1">
                  <Label className="text-xs">{t(`bankRec.import.fields.${f}`)}</Label>
                  <Select value={mapping[f] ?? NONE} onValueChange={(v) => setField(f, v)}>
                    <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>{t("bankRec.import.notInFile")}</SelectItem>
                      {sheet.headers.map((h) => <SelectItem key={h} value={h}>{h}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ))}
              <div className="space-y-1">
                <Label className="text-xs">{t("bankRec.import.fields.dateOrder")}</Label>
                <Select value={mapping.dateOrder ?? "dmy"} onValueChange={(v) => setMapping((m) => ({ ...m, dateOrder: v as "dmy" | "mdy" }))}>
                  <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="dmy">31/12/2026</SelectItem>
                    <SelectItem value="mdy">12/31/2026</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">{t("bankRec.import.amountHelp")}</p>

            {result && (
              <>
                {result.errors.length > 0 && (
                  <Alert variant="destructive">
                    <AlertDescription>
                      {t("bankRec.import.errors", { count: result.errors.length })} {result.errors.slice(0, 3).map((e) => `#${e.row}: ${e.message}`).join("; ")}
                    </AlertDescription>
                  </Alert>
                )}
                <div className="flex flex-wrap gap-4 text-sm">
                  <span>{t("bankRec.import.toImport", { count: result.rows.length })}</span>
                  <span className="text-emerald-700 dark:text-emerald-400">{t("bankRec.moneyIn")}: {money(totalIn)}</span>
                  <span className="text-rose-700 dark:text-rose-400">{t("bankRec.moneyOut")}: {money(Math.abs(totalOut))}</span>
                </div>
                <div className="rounded-md border overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t("bankRec.date")}</TableHead>
                        <TableHead>{t("bankRec.description")}</TableHead>
                        <TableHead className="text-end">{t("bankRec.amount")}</TableHead>
                        <TableHead className="text-end">{t("bankRec.balance")}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {result.rows.slice(0, 8).map((r, i) => (
                        <TableRow key={i}>
                          <TableCell className="whitespace-nowrap">{r.date}</TableCell>
                          <TableCell className="max-w-[280px] truncate">{r.description ?? "—"}</TableCell>
                          <TableCell className={`text-end tabular-nums ${r.amount < 0 ? "text-rose-700 dark:text-rose-400" : ""}`}>{money(r.amount)}</TableCell>
                          <TableCell className="text-end tabular-nums">{r.balance == null ? "—" : money(r.balance)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
                {result.rows.length > 8 && <p className="text-xs text-muted-foreground">{t("bankRec.import.more", { count: result.rows.length - 8 })}</p>}
              </>
            )}
            <p className="text-xs text-muted-foreground">{t("bankRec.import.duplicatesHelp")}</p>
          </div>
        )}

        <DialogFooter>
          {sheet && <Button variant="ghost" onClick={reset}>{t("bankRec.import.another")}</Button>}
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button onClick={submit} disabled={busy || !result?.rows.length}>
            {busy && <Loader2 className="h-4 w-4 animate-spin me-1" />}
            {t("bankRec.import.submit", { count: result?.rows.length ?? 0 })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
