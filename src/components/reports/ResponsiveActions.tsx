import type { ComponentType } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

export interface PageAction {
  key: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  onClick: () => void;
  disabled?: boolean;
  variant?: "default" | "outline" | "secondary";
  spinning?: boolean;
}

/** Page actions as buttons from 640 px up, and as one "⋯" menu on phones (COD-30). */
export function ResponsiveActions({ actions, moreLabel }: { actions: PageAction[]; moreLabel: string }) {
  return (
    <>
      <div className="hidden sm:contents">
        {actions.map((a) => (
          <Button key={a.key} variant={a.variant ?? "outline"} size="sm" className="h-9 gap-1.5" onClick={a.onClick} disabled={a.disabled}>
            <a.icon className={cn("h-3.5 w-3.5", a.spinning && "animate-spin")} />
            {a.label}
          </Button>
        ))}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" className="h-9 gap-1.5 self-end sm:hidden" aria-label={moreLabel}>
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {actions.map((a) => (
            <DropdownMenuItem key={a.key} onSelect={a.onClick} disabled={a.disabled} className="gap-2">
              <a.icon className={cn("h-4 w-4", a.spinning && "animate-spin")} />
              {a.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
