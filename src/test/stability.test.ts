import { describe, expect, it, vi } from "vitest";
import { isTransientError, withTransientRetry } from "@/lib/transient-errors";
import { runWithJobLease } from "@/lib/job-lease.server";
import { createAppQueryClient } from "@/router";

describe("isTransientError", () => {
  it("recognises outage / restart errors", () => {
    expect(isTransientError({ code: "PGRST000", message: "Could not connect" })).toBe(true);
    expect(
      isTransientError({
        code: "57P01",
        message: "terminating connection due to administrator command",
      }),
    ).toBe(true);
    expect(isTransientError({ code: "53300", message: "too many connections" })).toBe(true);
    expect(isTransientError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isTransientError(new Error("fin_alerts: upstream connect error"))).toBe(true);
    expect(isTransientError({ status: 503, message: "x" })).toBe(true);
    expect(isTransientError(new Error("Request failed with status 522"))).toBe(true);
  });
  it("does not retry permanent errors", () => {
    expect(
      isTransientError({ code: "42501", message: "permission denied for function fin_alerts" }),
    ).toBe(false);
    expect(
      isTransientError({ code: "57014", message: "canceling statement due to statement timeout" }),
    ).toBe(false);
    expect(isTransientError(new Error("finance role required"))).toBe(false);
    expect(isTransientError({ code: "23505", message: "duplicate key value" })).toBe(false);
    expect(isTransientError(null)).toBe(false);
  });
});

describe("withTransientRetry", () => {
  it("retries temporary failures, then succeeds", async () => {
    vi.useFakeTimers();
    let n = 0;
    const p = withTransientRetry(async () => {
      n++;
      if (n < 3) return { data: null, error: { code: "PGRST001", message: "pool" } };
      return { data: 1, error: null };
    });
    await vi.runAllTimersAsync();
    expect(await p).toEqual({ data: 1, error: null });
    expect(n).toBe(3);
    vi.useRealTimers();
  });
  it("does not retry a permanent error", async () => {
    let n = 0;
    const out = await withTransientRetry(async () => {
      n++;
      return { data: null, error: { code: "42501", message: "denied" } };
    });
    expect(n).toBe(1);
    expect(out.error?.code).toBe("42501");
  });
});

function leaseDb() {
  const leases = new Map<string, string>();
  return {
    leases,
    rpc: vi.fn(async (fn: string, a: { p_key: string; p_holder: string }) => {
      if (fn === "claim_sync_lease") {
        if (leases.has(a.p_key) && leases.get(a.p_key) !== a.p_holder)
          return { data: false, error: null };
        leases.set(a.p_key, a.p_holder);
        return { data: true, error: null };
      }
      if (fn === "release_sync_lease") {
        if (leases.get(a.p_key) === a.p_holder) leases.delete(a.p_key);
        return { data: null, error: null };
      }
      return { data: null, error: { message: "unknown" } };
    }),
  };
}

describe("runWithJobLease", () => {
  it("never runs the same job twice at once and releases afterwards", async () => {
    const db = leaseDb();
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const calls: string[] = [];
    const first = runWithJobLease(db, "bosta_collections", 300, async () => {
      calls.push("first");
      await slow;
      return 1;
    });
    await Promise.resolve();
    await Promise.resolve();
    const second = await runWithJobLease(db, "bosta_collections", 300, async () => {
      calls.push("second");
      return 2;
    });
    expect(second).toEqual({ ran: false, reason: "already_running" });
    release();
    expect(await first).toEqual({ ran: true, result: 1 });
    expect(db.leases.size).toBe(0);
    const third = await runWithJobLease(db, "bosta_collections", 300, async () => 3);
    expect(third).toEqual({ ran: true, result: 3 });
    expect(calls).toEqual(["first"]);
  });
  it("skips (does not fail) when the database is down", async () => {
    vi.useFakeTimers();
    const db = {
      rpc: vi.fn(async () => ({
        data: null,
        error: { code: "PGRST000", message: "Could not connect" },
      })),
    };
    const fn = vi.fn(async () => 1);
    const p = runWithJobLease(db, "finance_monitor", 120, fn);
    await vi.runAllTimersAsync();
    const out = await p;
    vi.useRealTimers();
    expect(out.ran).toBe(false);
    expect(out.ran === false && out.reason).toBe("database_unavailable");
    expect(fn).not.toHaveBeenCalled();
  });
  it("releases the lease even when the job throws", async () => {
    const db = leaseDb();
    await expect(
      runWithJobLease(db, "payments_backfill", 300, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(db.leases.size).toBe(0);
  });
});

describe("query client defaults", () => {
  it("retries only temporary errors, at most twice; never retries writes", () => {
    const qc = createAppQueryClient();
    const q = qc.getDefaultOptions().queries!;
    const retry = q.retry as (n: number, e: unknown) => boolean;
    expect(retry(0, { code: "PGRST000", message: "x" })).toBe(true);
    expect(retry(1, new TypeError("Failed to fetch"))).toBe(true);
    expect(retry(2, new TypeError("Failed to fetch"))).toBe(false);
    expect(retry(0, new Error("permission denied"))).toBe(false);
    expect(qc.getDefaultOptions().mutations!.retry).toBe(false);
    expect(q.staleTime).toBe(20_000);
  });
  it("a write's invalidation marks every cached screen stale, refetching only the targeted ones", async () => {
    const qc = createAppQueryClient();
    qc.setQueryData(["ov-cash"], { verified_cash: 1 });
    qc.setQueryData(["cfo-cash", "pos"], { verified_cash: 1 });
    expect(qc.getQueryState(["ov-cash"])!.isInvalidated).toBe(false);
    await qc.invalidateQueries({ queryKey: ["cfo-cash"] });
    expect(qc.getQueryState(["cfo-cash", "pos"])!.isInvalidated).toBe(true);
    expect(qc.getQueryState(["ov-cash"])!.isInvalidated).toBe(true);
  });
});
