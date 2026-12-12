import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Activity, ArrowUpRight, CheckCircle2, CircleDashed, ScrollText, TriangleAlert } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useBranch } from "@/contexts/BranchContext";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { RouteSeo } from "@/components/seo/RouteSeo";
import { CHECK_PAGES, getHealthChecks, type HealthCheck } from "@/lib/api/health";
import { cn } from "@/lib/utils";

/** One card per reconciliation or audit, with its open problems where the server counts them (COD-28). */
export default function HealthChecks() {
  const { t } = useTranslation();
  const { restaurant } = useAuth();
  const { activeBranchId, pinnedBranchId } = useBranch();
  const branch = pinnedBranchId || (activeBranchId && activeBranchId !== "all" ? activeBranchId : null);
  const q = useQuery({
    queryKey: ["health-checks", restaurant?.id, branch],
    enabled: !!restaurant?.id,
    queryFn: () => getHealthChecks(restaurant!.id, branch),
  });
  const checks = q.data ?? [];
  const attention = checks.filter((c) => c.status === "attention").length;

  return (
    <div className="container mx-auto max-w-7xl py-5 md:py-7 space-y-5 md:space-y-6">
      <RouteSeo title={t("healthChecks.seoTitle")} description={t("healthChecks.subtitle")} path="/reports/health-checks" noindex />
      <div>
        <h1 className="font-display text-2xl md:text-3xl font-semibold tracking-tight flex items-center gap-2">
          <Activity className="h-7 w-7 text-primary" />
          {t("healthChecks.title")}
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          {q.data ? t("healthChecks.summary", { count: attention }) : t("healthChecks.subtitle")}
        </p>
      </div>
      {q.isError ? (
        <Card><CardContent className="py-6 flex items-center justify-between gap-3">
          <span className="text-sm text-destructive">{t("healthChecks.loadError")}</span>
          <Button variant="outline" size="sm" onClick={() => q.refetch()}>{t("healthChecks.retry")}</Button>
        </CardContent></Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {q.isLoading
            ? Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-32" aria-label={t("healthChecks.loading")} />)
            : checks.map((c) => <CheckCard key={c.key} check={c} />)}
        </div>
      )}
    </div>
  );
}

function CheckCard({ check }: { check: HealthCheck }) {
  const { t } = useTranslation();
  const to = CHECK_PAGES[check.key];
  const red = check.status === "attention";
  const Icon = check.kind === "log" ? ScrollText : red ? TriangleAlert : check.status === "ok" ? CheckCircle2 : CircleDashed;
  return (
    <Card className={cn(red && "border-destructive/50")}>
      <CardHeader className="pb-2">
        <CardTitle className="text-base font-medium flex items-center gap-2">
          <Icon className={cn("h-4 w-4", red ? "text-destructive" : check.status === "ok" ? "text-emerald-600" : "text-muted-foreground")} />
          {t(`healthChecks.items.${check.key}.name`)}
        </CardTitle>
        <CardDescription className="text-xs">{t(`healthChecks.items.${check.key}.hint`)}</CardDescription>
      </CardHeader>
      <CardContent className="flex items-end justify-between gap-2">
        {check.count !== null ? (
          <div>
            <p className={cn("text-2xl font-semibold tabular-nums", red ? "text-destructive" : "text-emerald-600")}>{check.count}</p>
            <p className="text-xs text-muted-foreground">{t(`healthChecks.window.${check.window === "this month" ? "month" : check.window === "last 30 days" ? "days30" : "all"}`)}</p>
          </div>
        ) : (
          <Badge variant="outline" className="font-normal">
            {check.kind === "log" ? t("healthChecks.log") : t("healthChecks.notCounted")}
          </Badge>
        )}
        {to && (
          <Button asChild variant="ghost" size="sm">
            <Link to={to}>{t("healthChecks.open")}<ArrowUpRight className="ms-1 h-3.5 w-3.5" /></Link>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
