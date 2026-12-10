/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from "vitest";

vi.stubEnv("BOSTA_API_KEY", "test-key");

function fakeDb(closed: string[]) {
  const calls: string[] = [];
  const q = (table: string) => {
    calls.push(table);
    const data =
      table === "bosta_settings"
        ? { baseline_at: "2026-12-10T19:10:00Z", cost_fields: [], return_fields: [] }
        : table === "bosta_baseline_closures"
          ? closed.map((t) => ({ tracking_number: t }))
          : [];
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({ data, error: null }),
      then: (res: any) => res({ data, error: null }),
    };
    return chain;
  };
  return { calls, from: q, rpc: vi.fn(async () => ({ data: null, error: null })) };
}

describe("Bosta opening baseline", () => {
  it("never links or costs a shipment closed under the baseline", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { linkExistingShipment, syncShipmentCost } = await import("@/lib/bosta.server");
    const db = fakeDb(["5134195221"]);
    const link = await linkExistingShipment(db, "order-1", "5134195221", { id: null, name: "t" });
    expect(link.ok).toBe(false);
    const cost = await syncShipmentCost(db, { id: "s1", tracking_number: "5134195221" });
    expect(cost).toEqual({ ok: false, reason: "closed under the opening baseline" });
    expect(db.rpc).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
