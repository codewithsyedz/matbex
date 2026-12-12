import { Helmet } from "react-helmet-async";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { buildCrumbs } from "@/lib/routeLabels";

/**
 * Browser tab title for app pages that don't set their own (COD-30): the page's sidebar name, e.g.
 * "Trial Balance | Matbex" instead of the site-wide "Matbex | Restaurant OS for COGS, …". A page's own
 * <RouteSeo> mounts later and wins. The robots tag also marks the head as owned by the route, so
 * HeadSync doesn't put the site title back; these pages are behind the login anyway.
 */
export function DefaultRouteTitle() {
  const { pathname } = useLocation();
  const { t } = useTranslation();
  const crumbs = buildCrumbs(pathname);
  const last = crumbs[crumbs.length - 1];
  if (!last) return null;
  const name = t(last.labelKey, { defaultValue: last.label });
  return (
    <Helmet>
      <title>{`${name} | Matbex`}</title>
      <meta name="robots" content="noindex, follow" />
    </Helmet>
  );
}
