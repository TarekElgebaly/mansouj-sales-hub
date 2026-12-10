/**
 * Recognises errors that come from a temporary database / network problem
 * (connection refused, pool exhausted, gateway timeout, database restarting),
 * as opposed to errors that will fail the same way every time (permission,
 * validation, missing row). Only temporary errors are worth retrying.
 *
 * Works on Supabase/PostgREST error objects, fetch errors and the plain
 * `new Error(message)` wrappers used across the app.
 */
const TRANSIENT_CODES = new Set([
  // PostgREST: could not connect / connection pool / schema cache while restarting
  "PGRST000",
  "PGRST001",
  "PGRST002",
  "PGRST003",
  // PostgreSQL: connection failures, admin shutdown, cannot connect now, too many connections
  "08000",
  "08001",
  "08003",
  "08004",
  "08006",
  "57P01",
  "57P02",
  "57P03",
  "53300",
  "40001", // serialization failure
  "40P01", // deadlock detected
]);

const TRANSIENT_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);

const TRANSIENT_TEXT =
  /failed to fetch|fetch failed|networkerror|network request failed|load failed|econnreset|econnrefused|etimedout|socket hang up|connection (?:refused|reset|terminated|timed out)|could not connect|connection to (?:the )?(?:server|database)|too many (?:connections|clients)|remaining connection slots|the database system is (?:starting up|shutting down|in recovery)|upstream|bad gateway|gateway time-?out|service unavailable|temporarily unavailable|\b(?:502|503|504|522|524)\b/i;

export function isTransientError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "string") return TRANSIENT_TEXT.test(error);
  if (typeof error !== "object") return false;
  const e = error as {
    code?: unknown;
    status?: unknown;
    message?: unknown;
    name?: unknown;
    cause?: unknown;
  };
  if (typeof e.code === "string" && TRANSIENT_CODES.has(e.code)) return true;
  if (typeof e.status === "number" && TRANSIENT_STATUS.has(e.status)) return true;
  if (e.name === "AbortError" || e.name === "TimeoutError") return true;
  if (typeof e.message === "string" && TRANSIENT_TEXT.test(e.message)) return true;
  if (e.cause && e.cause !== error) return isTransientError(e.cause);
  return false;
}

/** Exponential backoff with jitter: ~1s, ~2.5s, ~6s … capped at 15s. */
export function retryDelayMs(attempt: number): number {
  const base = Math.min(15_000, 1_000 * 2.5 ** attempt);
  return Math.round(base * (0.75 + Math.random() * 0.5));
}

/** Retries `fn` only on temporary errors (thrown, or returned as `{ error }`). */
export async function withTransientRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const out = await fn();
      const err = (out as { error?: unknown } | null)?.error;
      if (err && isTransientError(err) && i < attempts - 1) {
        last = err;
      } else {
        return out;
      }
    } catch (e) {
      if (!isTransientError(e) || i === attempts - 1) throw e;
      last = e;
    }
    await new Promise((r) => setTimeout(r, retryDelayMs(i)));
  }
  throw last;
}
