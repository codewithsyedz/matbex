import { useCallback, useSyncExternalStore } from "react";
import { useAuth } from "@/contexts/AuthContext";

/**
 * Whether account pickers show codes ("1030 — Petty Cash") or names only ("Petty Cash") (COD-29).
 * Accountants see codes by default; owners, managers and cashiers see names. Anyone can switch it in
 * the picker ("Show account codes"); the choice is kept on this device.
 */
const KEY = "matbex.showAccountCodes";
const listeners = new Set<() => void>();
const read = () => {
  try { return localStorage.getItem(KEY); } catch { return null; }
};
function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => { if (e.key === KEY) fn(); };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(fn); window.removeEventListener("storage", onStorage); };
}

export function useShowAccountCodes(): [boolean, (show: boolean) => void] {
  const { isAccountant } = useAuth();
  const stored = useSyncExternalStore(subscribe, read, () => null);
  const show = stored === null ? !!isAccountant : stored === "1";
  const set = useCallback((value: boolean) => {
    try { localStorage.setItem(KEY, value ? "1" : "0"); } catch { /* private mode: keep the default */ }
    listeners.forEach((fn) => fn());
  }, []);
  return [show, set];
}

/** "1030 — Petty Cash" with codes shown, "Petty Cash" without. */
export function accountDisplayName(code: string | null | undefined, name: string, showCode: boolean) {
  return showCode && code ? `${code} — ${name}` : name;
}
