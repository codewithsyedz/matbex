import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ClipboardCheck } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useCurrency } from "@/hooks/useCurrency";
import { getCloseChecklist, type CheckRow } from "@/lib/api/close";
import { monthEndItems } from "./monthEndItems";

/**
 * Month-end box for the accountant, owner and manager dashboards: the open rows of the close
 * checklist (GET /api/v1/close/checklist) for the last fiscal month that has ended, in the
 * restaurant's timezone. Renders nothing when everything is done or the checklist can't be read.
 */
export function MonthEndBox({ branchId }: { branchId: string | null }) {
  const { t } = useTranslation();
  const { restaurant } = useAuth();
  const { format: money } = useCurrency();
  const { data } = useQuery({
    queryKey: ["month-end-box", restaurant?.id, branchId],
    enabled: !!restaurant?.id,
    queryFn: () => getCloseChecklist({ restaurantId: restaurant!.id, branch: branchId }),
    staleTime: 60_000,
    retry: false,
  });
  const items = data ? monthEndItems(data.checks) : [];
  if (!data || items.length === 0) return null;

  const detail = (row: CheckRow) =>
    row.key === "vat_return" ? t(`monthEnd.vatStatus.${row.detail ?? "missing"}`)
    : row.amount !== null ? money(row.amount)
    : null;

  return (
    <div role="status" className="rounded-md border bg-card p-4 space-y-2">
      <p className="font-medium flex items-center gap-2">
        <ClipboardCheck className="h-4 w-4 text-primary" />
        {t("monthEnd.title", { month: data.month })}
      </p>
      <ul className="text-sm space-y-1">
        {items.map((row) => (
          <li key={row.key} className="flex flex-wrap items-center gap-2">
            <span>{t(`monthEnd.rows.${row.key}`, { count: row.count })}</span>
            {detail(row) && <span className="font-medium tabular-nums">· {detail(row)}</span>}
            <Link className="text-primary underline" to={row.fixUrl}>{t("monthEnd.fix")}</Link>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        {t("monthEnd.hint")}{" "}
        <Link className="text-primary underline" to={`/accounting/close?month=${data.month}`}>{t("monthEnd.openClose")}</Link>
      </p>
    </div>
  );
}

export default MonthEndBox;
