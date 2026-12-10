import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrency } from "@/hooks/useCurrency";
import { db } from "@/integrations/db/client";

interface Props {
  expenseId: string | null;
  onOpenChange: (open: boolean) => void;
}

/**
 * Read-only view of an expense waiting for an owner or manager to approve it. Shown to people
 * who can't approve (accountants), so the review list never sends them to a queue they can't use.
 */
export function ExpenseWaitingApprovalDialog({ expenseId, onOpenChange }: Props) {
  const { t } = useTranslation();
  const { format: money } = useCurrency();
  const { data: expense, isLoading, isError } = useQuery({
    queryKey: ["expense-waiting-approval", expenseId],
    enabled: !!expenseId,
    queryFn: async () => {
      const { data, error } = await db
        .from("expenses")
        .select("id, expense_date, description, amount, vat_amount, status, payment_method, expense_categories(name), branches(name)")
        .eq("id", expenseId!)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const rows: [string, string | null | undefined][] = expense
    ? [
        [t("app.expenses.waitingApproval.date"), expense.expense_date],
        [t("app.expenses.waitingApproval.description"), expense.description],
        [t("app.expenses.waitingApproval.category"), expense.expense_categories?.name],
        [t("app.expenses.waitingApproval.branch"), expense.branches?.name],
        [t("app.expenses.waitingApproval.amount"), money(Number(expense.amount))],
        [t("app.expenses.waitingApproval.vat"), money(Number(expense.vat_amount ?? 0))],
        [t("app.expenses.waitingApproval.paymentStatus"), expense.status],
      ]
    : [];

  return (
    <Dialog open={!!expenseId} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Clock className="h-5 w-5 text-primary" />
            {t("app.expenses.waitingApproval.title")}
          </DialogTitle>
          <DialogDescription>{t("app.expenses.waitingApproval.description_text")}</DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : isError || !expense ? (
          <p role="alert" className="text-sm text-destructive">{t("app.expenses.waitingApproval.notFound")}</p>
        ) : (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            {rows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="break-words">{value || "—"}</dd>
              </div>
            ))}
          </dl>
        )}
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)}>{t("app.expenses.waitingApproval.close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
