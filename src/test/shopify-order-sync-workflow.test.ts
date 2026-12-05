import { beforeEach, describe, expect, it, vi } from "vitest";

const runOrderSync = vi.fn();
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
vi.mock("@/lib/order-sync.server", () => ({ runOrderSync }));

const { runScheduledIncrementalSync } = await import(
  "../lib/workflows/shopify-order-sync/run-incremental-sync"
);

describe("scheduled Shopify order sync", () => {
  beforeEach(() => runOrderSync.mockReset());

  it("asks for an incremental sync as a scheduled run", async () => {
    runOrderSync.mockResolvedValue(
      Response.json({ ok: true, status: "success", created: 2, updated: 3, failed: 0 }),
    );
    const result = await runScheduledIncrementalSync();
    const [request, auth] = runOrderSync.mock.calls[0] as [Request, Record<string, unknown>];
    expect(await request.json()).toEqual({ mode: "incremental" });
    expect(auth["startedByCron"]).toBe(true);
    expect(result).toEqual({ outcome: "synced", status: "success", created: 2, updated: 3, failed: 0 });
  });

  it("skips quietly when another sync is already running", async () => {
    runOrderSync.mockResolvedValue(Response.json({ ok: false, skipped: true }, { status: 409 }));
    expect((await runScheduledIncrementalSync()).outcome).toBe("skipped");
  });

  it("fails the run when the sync reports an error", async () => {
    runOrderSync.mockResolvedValue(Response.json({ ok: false, error: "Shopify 500" }, { status: 500 }));
    await expect(runScheduledIncrementalSync()).rejects.toThrow("Shopify 500");
  });
});
