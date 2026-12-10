/* eslint-disable @typescript-eslint/no-explicit-any */
import { isTransientError, withTransientRetry } from "@/lib/transient-errors";

export type LeasedRun<T> =
  | { ran: true; result: T }
  | { ran: false; reason: "already_running" | "database_unavailable"; detail?: string };

/**
 * Runs `fn` only if no other run of the same job holds the lease
 * (`sync_leases`, via claim_sync_lease / release_sync_lease from
 * 20261205090000_phase02a_data_integrity.sql). The lease expires on its own
 * after `seconds`, so a crashed run never blocks the next one.
 *
 * If the database cannot be reached even after a few short retries, the job is
 * skipped (not failed): the next scheduled run picks up the same work.
 */
export async function runWithJobLease<T>(
  db: any,
  key: string,
  seconds: number,
  fn: () => Promise<T>,
): Promise<LeasedRun<T>> {
  const holder = `${key}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let claimed = false;
  if (typeof db?.rpc === "function") {
    let res: { data: unknown; error: { message?: string } | null };
    try {
      res = await withTransientRetry(() =>
        db.rpc("claim_sync_lease", { p_key: `job:${key}`, p_holder: holder, p_seconds: seconds }),
      );
    } catch (e) {
      return {
        ran: false,
        reason: "database_unavailable",
        detail: e instanceof Error ? e.message : String(e),
      };
    }
    if (res.error) {
      if (isTransientError(res.error)) {
        return { ran: false, reason: "database_unavailable", detail: res.error.message };
      }
      // Lease function missing or refused: keep the previous behaviour (run without a lease).
      console.warn(`[job-lease] ${key}: lease unavailable, running without it`, res.error.message);
    } else if (res.data !== true) {
      return { ran: false, reason: "already_running" };
    } else {
      claimed = true;
    }
  }
  try {
    return { ran: true, result: await fn() };
  } finally {
    if (claimed) {
      try {
        await db.rpc("release_sync_lease", { p_key: `job:${key}`, p_holder: holder });
      } catch {
        /* lease expires by itself */
      }
    }
  }
}
