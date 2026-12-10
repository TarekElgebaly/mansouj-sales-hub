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

/** Refresh / lock sales-based salaries (see migration 20261205270000). Never throws. */
export async function runPayrollSnapshot(): Promise<{
  ok: boolean;
  result?: unknown;
  error?: string;
}> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabaseAdmin as any).rpc("fin_payroll_snapshot");
    return error ? { ok: false, error: error.message } : { ok: true, result: data };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Catch-up read of payment transactions/archive events for archived orders (never throws). */
export async function runPaymentsBackfill(): Promise<{
  ok: boolean;
  processed?: number;
  error?: string;
}> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { backfillOrderPayments } = await import("@/lib/order-payments.server");
    return await backfillOrderPayments(supabaseAdmin, 300);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Deterministic finance monitoring -> AI CFO task inbox (never throws). */
export async function runFinanceMonitor(): Promise<{
  ok: boolean;
  result?: unknown;
  error?: string;
}> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabaseAdmin as any).rpc("fin_monitor_run");
    return error ? { ok: false, error: error.message } : { ok: true, result: data };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function runBostaSyncStep(): Promise<{
  ok: boolean;
  result?: unknown;
  error?: string;
}> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { runBostaSync } = await import("@/lib/bosta.server");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { ok: true, result: await runBostaSync(supabaseAdmin as any) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function runBostaCollectionsStep(): Promise<{
  ok: boolean;
  result?: unknown;
  error?: string;
}> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { runBostaCollectionsSync } = await import("@/lib/bosta.server");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { ok: true, result: await runBostaCollectionsSync(supabaseAdmin as any) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
