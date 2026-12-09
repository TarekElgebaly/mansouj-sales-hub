/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const LOCS = [
  {
    district_id: "d1",
    district_name: "Nasr City",
    district_name_ar: "مدينة نصر",
    city_id: "c1",
    city_name: "Cairo",
    city_name_ar: "القاهرة",
  },
  {
    district_id: "d2",
    district_name: "Maadi",
    district_name_ar: "المعادي",
    city_id: "c1",
    city_name: "Cairo",
    city_name_ar: "القاهرة",
  },
];

function makeDb(orders: Record<string, any>) {
  const active = new Map<string, string>(); // order -> status
  const marks: any[] = [];
  const db = {
    marks,
    active,
    rpc: async (name: string, a: any) => {
      if (name === "bosta_claim") {
        const o = orders[a.p_order];
        if (!o) return { data: { ok: false, code: "not_found" } };
        const st = active.get(a.p_order);
        if (st && st !== "failed")
          return { data: { ok: false, code: "duplicate", error: "already sent" } };
        if (o.confirmation_status !== "Confirmed")
          return { data: { ok: false, code: "not_confirmed" } };
        active.set(a.p_order, "submitting");
        return {
          data: {
            ok: true,
            shipment_id: `s-${a.p_order}`,
            cod: o.cod,
            order: {
              order_number: o.n,
              name: "Mona Ali",
              phone: "01001234567",
              second_phone: null,
              province: "Cairo",
              city: o.city,
              address: "12 street nine",
              notes: null,
            },
            items: [{ name: "Sheet", sku: "S1", qty: 2 }],
          },
        };
      }
      if (name === "bosta_mark_result") {
        marks.push(a);
        const order = a.p_id.slice(2);
        active.set(order, a.p_status);
        return { data: null };
      }
      return { data: null };
    },
    from: (table: string) => {
      const q: any = {
        select: () => q,
        eq: () => q,
        range: async () => ({ data: table === "bosta_locations" ? LOCS : [] }),
        maybeSingle: async () => ({
          data: table === "bosta_settings" ? { package_type: "Small" } : null,
        }),
        update: () => q,
        upsert: async () => ({}),
      };
      return q;
    },
  };
  return db;
}

describe("Bosta send (single, bulk, duplicates, failures)", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    process.env.BOSTA_API_KEY = "test-key";
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("bulk: sends each confirmed order once, outstanding COD, webhook header, no key leaked", async () => {
    const { sendOrderToBosta } = await import("@/lib/bosta.server");
    let n = 0;
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({ success: true, data: { _id: `D${++n}`, trackingNumber: 1000 + n } }),
          { status: 200 },
        ),
    );
    const db = makeDb({
      a: { n: "#1", confirmation_status: "Confirmed", cod: 3000, city: "Nasr City" },
      b: { n: "#2", confirmation_status: "Confirmed", cod: 0, city: "المعادى" },
      c: { n: "#3", confirmation_status: "Fresh Calls", cod: 500, city: "Maadi" },
    });
    const user = { id: "u", name: "Arwa" };
    const results = [];
    for (const id of ["a", "b", "c", "a"]) results.push(await sendOrderToBosta(db, id, user));
    expect(results.map((r) => r.ok)).toEqual([true, true, false, false]);
    expect(results[2].code).toBe("not_confirmed");
    expect(results[3].code).toBe("duplicate"); // repeated click / second employee
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const body1 = JSON.parse(fetchMock.mock.calls[0][1].body);
    const body2 = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body1.cod).toBe(3000);
    expect(body2.cod).toBe(0); // prepaid
    expect(body1.dropOffAddress.districtId).toBe("d1");
    expect(body2.dropOffAddress.districtId).toBe("d2");
    expect(body1.webhookCustomHeaders["X-Mansouj-Token"]).toMatch(/^[0-9a-f]{64}$/);
    // the stored request never contains the webhook secret or the receiver's data
    for (const m of db.marks) {
      expect(JSON.stringify(m)).not.toContain("test-key");
      expect(m.p_request?.webhookCustomHeaders).toBeUndefined();
    }
    expect(db.marks.filter((m) => m.p_status === "created").map((m) => m.p_tracking)).toEqual([
      "1001",
      "1002",
    ]);
  });

  it("network failure is 'unknown' and blocks re-sending; Bosta rejection allows a fixed retry", async () => {
    const { sendOrderToBosta } = await import("@/lib/bosta.server");
    const db = makeDb({
      a: { n: "#1", confirmation_status: "Confirmed", cod: 100, city: "Nasr City" },
      b: { n: "#2", confirmation_status: "Confirmed", cod: 100, city: "Nasr City" },
    });
    fetchMock.mockRejectedValueOnce(new Error("socket hang up"));
    const r1 = await sendOrderToBosta(db, "a", { id: "u", name: "x" });
    expect(r1.code).toBe("unknown");
    const r1b = await sendOrderToBosta(db, "a", { id: "u", name: "x" });
    expect(r1b.code).toBe("duplicate");

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, message: "Invalid phone" }), { status: 400 }),
    );
    const r2 = await sendOrderToBosta(db, "b", { id: "u", name: "x" });
    expect(r2.code).toBe("rejected");
    expect(r2.error).toContain("Invalid phone");
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, data: { _id: "D9", trackingNumber: "9" } }), {
        status: 200,
      }),
    );
    const r3 = await sendOrderToBosta(db, "b", { id: "u", name: "x" });
    expect(r3.ok).toBe(true);
  });

  it("ambiguous area asks the employee instead of guessing", async () => {
    const { sendOrderToBosta } = await import("@/lib/bosta.server");
    const db = makeDb({
      a: { n: "#1", confirmation_status: "Confirmed", cod: 100, city: "Cairo" },
    });
    const r = await sendOrderToBosta(db, "a", { id: "u", name: "x" });
    expect(r.code).toBe("location");
    expect(r.candidates?.length).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("link a shipment created in Bosta's dashboard", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    process.env.BOSTA_API_KEY = "test-key";
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  function linkDb() {
    const inserted: any[] = [];
    const rpcs: any[] = [];
    const db: any = {
      inserted,
      rpcs,
      rpc: async (name: string, a: any) => {
        rpcs.push({ name, a });
        return {
          data:
            name === "bosta_apply_cost"
              ? { ok: true, applied: true, actual: a.p_shipping }
              : { matched: true },
        };
      },
      from: (table: string) => {
        let filters: Record<string, unknown> = {};
        const q: any = {
          select: () => q,
          eq: (k: string, v: unknown) => ((filters[k] = v), q),
          neq: () => q,
          in: () => q,
          maybeSingle: async () => {
            if (table === "orders")
              return {
                data: { id: "o1", order_number: "#6414", phone: "01124329013", second_phone: null },
              };
            if (table === "bosta_settings")
              return { data: { cost_fields: ["wallet.cashCycle.bosta_fees"], return_fields: [] } };
            return { data: null };
          },
          insert: (row: any) => {
            inserted.push(row);
            return {
              select: () => ({
                single: async () => ({ data: { id: "s1", tracking_number: row.tracking_number } }),
              }),
            };
          },
        };
        filters = {};
        return q;
      },
    };
    return db;
  }

  it("verifies the customer, records the delivery and applies the settled fee", async () => {
    const { linkExistingShipment } = await import("@/lib/bosta.server");
    const detail = {
      _id: "D",
      cod: 0,
      receiver: { phone: "+201124329013" },
      state: { code: 45 },
      wallet: { cashCycle: { bosta_fees: "147.06" } },
    };
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ success: true, data: detail }), { status: 200 }),
    );
    const db = linkDb();
    const r: any = await linkExistingShipment(db, "o1", "5134195221", { id: "u", name: "Tarek" });
    expect(r.ok).toBe(true);
    expect(db.inserted[0]).toMatchObject({
      order_id: "o1",
      status: "created",
      tracking_number: "5134195221",
      cod_amount: 0,
    });
    expect(db.rpcs.find((x: any) => x.name === "bosta_record_event").a.p.state).toBe(45);
    expect(db.rpcs.find((x: any) => x.name === "bosta_apply_cost").a.p_shipping).toBe(147.06);
  });

  it("refuses a shipment of another customer", async () => {
    const { linkExistingShipment } = await import("@/lib/bosta.server");
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: { receiver: { phone: "01000000000" }, state: { code: 45 } },
          }),
          { status: 200 },
        ),
    );
    const db = linkDb();
    const r: any = await linkExistingShipment(db, "o1", "999", { id: "u", name: "x" });
    expect(r.ok).toBe(false);
    expect(db.inserted).toHaveLength(0);
  });
});
