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
