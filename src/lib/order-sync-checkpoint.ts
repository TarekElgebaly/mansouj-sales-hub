// Pure rules for the incremental order sync checkpoint and failed-order retries.
//
// Before Phase 02A the cursor only moved when a run had zero errors, so one
// order that always failed (#6038) pinned every later run to the same window.
// Now:
// - The cursor moves to the latest `updated_at` the run actually processed
//   (success or failure), because failures are recorded separately and retried.
// - A run that stopped before finishing its pages keeps the cursor where it was.
// - A failed order is retried with growing gaps, and parked after too many tries
//   so it shows up for a person instead of looping forever.

export type CheckpointInput = {
  cursorBefore: string | null;
  /** Latest updated_at among orders this run fetched and attempted. */
  cursorAfter: string | null;
  /** True when every page was fetched (no exception mid-run). */
  completedAllPages: boolean;
};

export function nextOrderSyncCursor(input: CheckpointInput): string | null {
  if (!input.completedAllPages) return input.cursorBefore;
  if (!input.cursorAfter) return input.cursorBefore;
  if (!input.cursorBefore) return input.cursorAfter;
  return Date.parse(input.cursorAfter) > Date.parse(input.cursorBefore)
    ? input.cursorAfter
    : input.cursorBefore;
}

export type SyncFailureRow = {
  shopify_order_id: string;
  attempts: number;
  last_failed_at: string;
  resolved_at?: string | null;
};

export const MAX_ORDER_SYNC_ATTEMPTS = 8;

/** Minutes to wait after the given number of failed attempts: 5, 10, 20, 40 … capped at 12 h. */
export function retryDelayMinutes(attempts: number): number {
  const base = 5 * Math.pow(2, Math.max(0, attempts - 1));
  return Math.min(base, 12 * 60);
}

export function isDueForRetry(row: SyncFailureRow, now: string): boolean {
  if (row.resolved_at) return false;
  if (row.attempts >= MAX_ORDER_SYNC_ATTEMPTS) return false;
  const due = Date.parse(row.last_failed_at) + retryDelayMinutes(row.attempts) * 60_000;
  return Date.parse(now) >= due;
}

export function selectRetries(rows: SyncFailureRow[], now: string, limit = 20): SyncFailureRow[] {
  return rows
    .filter((row) => isDueForRetry(row, now))
    .sort((a, b) => Date.parse(a.last_failed_at) - Date.parse(b.last_failed_at))
    .slice(0, limit);
}
