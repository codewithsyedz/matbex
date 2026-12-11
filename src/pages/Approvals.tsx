import { useEffect, useRef } from "react";
import { useIsMutating } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Inbox } from "lucide-react";
import { RouteSeo } from "@/components/seo/RouteSeo";
import { ExpenseApprovalQueue } from "@/components/expenses/ExpenseApprovalQueue";
import { PendingJournalEntriesCard } from "@/components/accounting/PendingJournalEntriesCard";
import { useApprovalCount } from "@/hooks/useApprovalCount";
import { approvalBreakdown } from "@/components/approvals/approvalBreakdown";

/**
 * Approvals inbox: expenses and journal entries waiting for an owner or manager, on one page.
 * Approve and Reject come from the existing queues; accountants see only their own submissions.
 */
export default function Approvals() {
  const { t } = useTranslation();
  const { canApprove, count, refetch } = useApprovalCount();

  // Refresh the count once an approve or reject finishes, so the badge follows the queues.
  const mutating = useIsMutating();
  const wasMutating = useRef(false);
  useEffect(() => {
    if (wasMutating.current && mutating === 0) void refetch();
    wasMutating.current = mutating > 0;
  }, [mutating, refetch]);

  return (
    <div className="container mx-auto max-w-7xl py-5 md:py-7 space-y-5 md:space-y-6">
      <RouteSeo title={`${t("app.approvals.title")} | Matbex`} description={t("app.approvals.subtitle")} path="/accounting/approvals" noindex />
      <header>
        <h1 className="font-display text-2xl md:text-3xl font-semibold tracking-tight flex items-center gap-2">
          <Inbox className="h-7 w-7 text-primary" />
          {t("app.approvals.title")}
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          {canApprove
            ? count
              ? approvalBreakdown(t, count)
              : t("app.approvals.subtitle")
            : t("app.approvals.notApprover")}
        </p>
      </header>

      <section className="space-y-3" aria-labelledby="approvals-expenses">
        <h2 id="approvals-expenses" className="text-lg font-semibold">{t("app.approvals.expenses")}</h2>
        {canApprove ? <ExpenseApprovalQueue /> : <p className="text-sm text-muted-foreground">{t("app.approvals.expensesNotApprover")}</p>}
      </section>

      <section className="space-y-3" aria-labelledby="approvals-journals">
        <h2 id="approvals-journals" className="text-lg font-semibold">{t("app.approvals.journals")}</h2>
        <PendingJournalEntriesCard />
      </section>
    </div>
  );
}
