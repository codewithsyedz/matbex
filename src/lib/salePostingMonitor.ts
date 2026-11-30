export interface SalePostingMonitorStats {
  failures_total: number;
  failures_unresolved: number;
  unposted_closed_days: number;
  unposted_night_shifts: number;
  idempotency_replays: number;
  idempotency_replayed_keys: number;
  affected_shift_ids: string[];
}

export const EMPTY_MONITOR_STATS: SalePostingMonitorStats = {
  failures_total: 0,
  failures_unresolved: 0,
  unposted_closed_days: 0,
  unposted_night_shifts: 0,
  idempotency_replays: 0,
  idempotency_replayed_keys: 0,
  affected_shift_ids: [],
};

export function normaliseMonitorStats(raw: unknown): SalePostingMonitorStats {
  const r = (raw ?? {}) as Partial<SalePostingMonitorStats>;
  return {
    ...EMPTY_MONITOR_STATS,
    ...r,
    affected_shift_ids: Array.isArray(r.affected_shift_ids)
      ? (r.affected_shift_ids as string[]).filter(Boolean)
      : [],
  };
}
