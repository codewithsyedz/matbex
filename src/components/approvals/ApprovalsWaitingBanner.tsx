import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Inbox } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useApprovalCount } from "@/hooks/useApprovalCount";
import { approvalBreakdown } from "./approvalBreakdown";

/** Dashboard notice for owners and managers when journal entries or expenses wait for approval. */
export function ApprovalsWaitingBanner() {
  const { t } = useTranslation();
  const { count } = useApprovalCount();
  if (!count || count.total === 0) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-primary/30 bg-primary/5 p-4">
      <p className="flex items-center gap-2 text-sm">
        <Inbox className="h-4 w-4 text-primary" />
        <span className="font-medium">{t("app.approvals.waiting", { count: count.total })}</span>
        <span className="text-muted-foreground">
          {approvalBreakdown(t, count)}
        </span>
      </p>
      <Button asChild size="sm">
        <Link to="/accounting/approvals">{t("app.approvals.review")}</Link>
      </Button>
    </div>
  );
}

export default ApprovalsWaitingBanner;
