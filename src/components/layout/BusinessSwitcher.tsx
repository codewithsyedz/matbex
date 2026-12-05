import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Briefcase, Check, ChevronsUpDown, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAuth } from "@/contexts/AuthContext";
import { listBusinesses, setActiveBusiness } from "@/lib/api/account";
import { clearPersistedQueryCache } from "@/lib/queryPersist";

/**
 * For people who belong to more than one business (an accountant with several clients): switches
 * the active business. The page reloads afterwards so nothing of the previous business stays on
 * screen or in any cache.
 */
export function BusinessSwitcher() {
  const { t } = useTranslation();
  const { user, tenant } = useAuth();
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["account-businesses", user?.id],
    enabled: !!user?.id,
    queryFn: listBusinesses,
    staleTime: 5 * 60_000,
  });
  const businesses = q.data ?? [];
  if (businesses.length <= 1) return null;

  const choose = async (tenantId: string) => {
    if (tenantId === tenant?.id) return setOpen(false);
    setSwitching(tenantId);
    try {
      await setActiveBusiness(tenantId);
      clearPersistedQueryCache();
      try {
        window.sessionStorage.removeItem("auth-context-hydration");
      } catch {
        /* ignore */
      }
      window.location.assign("/dashboard");
    } catch (e) {
      setSwitching(null);
      toast.error(t("switchers.businessFailed"), { description: (e as Error).message });
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" role="combobox" aria-expanded={open} aria-label={t("switchers.business")}
          className="w-[200px] justify-between text-sm font-normal">
          <span className="flex items-center gap-2 truncate">
            <Briefcase className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{tenant?.name ?? t("switchers.business")}</span>
          </span>
          <ChevronsUpDown className="ms-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[260px] p-0">
        <Command>
          <CommandInput placeholder={t("switchers.searchBusiness")} />
          <CommandList>
            <CommandEmpty>{t("switchers.noBusiness")}</CommandEmpty>
            <CommandGroup heading={t("switchers.businesses")}>
              {businesses.map((b) => (
                <CommandItem key={b.tenantId} value={b.name} disabled={!!switching} onSelect={() => void choose(b.tenantId)}>
                  {switching === b.tenantId
                    ? <Loader2 className="me-2 h-4 w-4 animate-spin" />
                    : <Check className={cn("me-2 h-4 w-4", b.tenantId === tenant?.id ? "opacity-100" : "opacity-0")} />}
                  <span className="flex-1 truncate">{b.name}</span>
                  <span className="ms-2 text-xs text-muted-foreground">{b.roles.map((r) => t(`switchers.role.${r}`, r)).join(", ")}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
