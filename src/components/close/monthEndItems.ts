import type { CheckRow } from "@/lib/api/close";

/** Checklist rows that still need work, in checklist order; the lock row comes last. */
export function monthEndItems(checks: CheckRow[]): CheckRow[] {
  const open = checks.filter((c) => c.status !== "ok");
  return [...open.filter((c) => c.key !== "period_locked"), ...open.filter((c) => c.key === "period_locked")];
}
