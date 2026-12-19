/* eslint-disable @typescript-eslint/no-explicit-any */
export type ScheduledSyncResult = {
  outcome: "synced" | "skipped";
  status: string | null;
  created: number;
  updated: number;
  failed: number;
};

/**
 * Runs the same incremental order sync the "Sync Recent Orders" button runs,
 * in-process, so no HTTP call or shared secret is involved.
 */
export async function runScheduledIncrementalSync(): Promise<ScheduledSyncResult> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { runOrderSync } = await import("@/lib/order-sync.server");

  const request = new Request("https://workflow.internal/shopify-order-sync", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode: "incremental" }),
  });
  const res = await runOrderSync(request, { supabaseAdmin, userId: null, startedByCron: true });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;

  // Another sync (manual or scheduled) holds the run lease: nothing to do.
  if (res.status === 409) {
    return { outcome: "skipped", status: null, created: 0, updated: 0, failed: 0 };
  }
  // Database temporarily unreachable: skip; the next run resumes from the same checkpoint.
  if (res.status === 503 && body["retryable"] === true) {
    return {
      outcome: "skipped",
      status: "database_unavailable",
      created: 0,
      updated: 0,
      failed: 0,
    };
  }
  if (!res.ok || body["ok"] !== true) {
    const message = typeof body["error"] === "string" ? body["error"] : `status ${res.status}`;
    throw new Error(`Order sync failed: ${message}`);
  }
  const num = (key: string) => (typeof body[key] === "number" ? (body[key] as number) : 0);
  return {
    outcome: "synced",
    status: typeof body["status"] === "string" ? body["status"] : null,
    created: num("created"),
    updated: num("updated"),
    failed: num("failed"),
  };
}

type StepResult = { ok: boolean; result?: unknown; error?: string; skipped?: string };

/**
 * Background steps share one guard: a step never overlaps with another run of
 * itself (manual button or a slow previous run), is skipped — not failed — when
 * the database is temporarily unreachable, and never throws (so one step cannot
 * stop the rest of the workflow).
 */
async function guardedStep(
  key: string,
  seconds: number,
  fn: (db: any) => Promise<unknown>,
): Promise<StepResult> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { runWithJobLease } = await import("@/lib/job-lease.server");
    const run = await runWithJobLease(supabaseAdmin, key, seconds, () => fn(supabaseAdmin));
    if (!run.ran) {
      console.warn(
        `[workflow] ${key} skipped: ${run.reason}${run.detail ? ` (${run.detail})` : ""}`,
      );
      return { ok: true, skipped: run.reason };
    }
    const r = run.result as { ok?: boolean; error?: string } | undefined;
    if (r && typeof r === "object" && "ok" in r && typeof r.ok === "boolean")
      return r as StepResult;
    return { ok: true, result: run.result };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Refresh / lock sales-based salaries (see migration 20261205270000). Never throws. */
export function runPayrollSnapshot(): Promise<StepResult> {
  return guardedStep("payroll_snapshot", 120, async (db) => {
    const { data, error } = await db.rpc("fin_payroll_snapshot");
    return error ? { ok: false, error: error.message } : { ok: true, result: data };
  });
}

/** Catch-up read of payment transactions/archive events for archived orders (never throws). */
export function runPaymentsBackfill(): Promise<StepResult> {
  return guardedStep("payments_backfill", 300, async (db) => {
    const { backfillOrderPayments } = await import("@/lib/order-payments.server");
    return await backfillOrderPayments(db, 300);
  });
}

/** Deterministic finance monitoring -> AI CFO task inbox (never throws). */
export function runFinanceMonitor(): Promise<StepResult> {
  return guardedStep("finance_monitor", 120, async (db) => {
    const { data, error } = await db.rpc("fin_monitor_run");
    return error ? { ok: false, error: error.message } : { ok: true, result: data };
  });
}

export function runBostaSyncStep(): Promise<StepResult> {
  return guardedStep("bosta_shipping_cost", 300, async (db) => {
    const { runBostaSync } = await import("@/lib/bosta.server");
    return { ok: true, result: await runBostaSync(db) };
  });
}

export function runBostaCollectionsStep(): Promise<StepResult> {
  return guardedStep("bosta_collections", 300, async (db) => {
    const { runBostaCollectionsSync } = await import("@/lib/bosta.server");
    return { ok: true, result: await runBostaCollectionsSync(db) };
  });
}

/**
 * Customer Growth: reads changed Shopify orders into the slim history copy and refreshes customer
 * metrics. Read-only towards orders and finance; never throws.
 */
export function runCustomerGrowthStep(): Promise<StepResult> {
  return guardedStep("customer_growth", 300, async (db) => {
    const { runCustomerGrowthSync } = await import("@/lib/growth-sync.server");
    return await runCustomerGrowthSync(db, { maxMs: 120_000 });
  });
}
