/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

const db = new FakeDb();
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));
vi.mock("@/lib/route-auth.server", () => ({
  requireRoles: async () => ({
    ok: false,
    response: new Response("unauthorized", { status: 401 }),
  }),
}));
vi.mock("@/lib/repair-missing-order-line-items.server", () => ({
  repairMissingOrderLineItems: async () => ({ failed_count: 0, errors: [], repaired_count: 0 }),
}));
vi.mock("@/lib/inventory-refresh-queue.server", () => ({
  enqueueInventoryRefresh: async () => ({}),
  processInventoryRefreshQueue: async () => ({
    inventory_items_refreshed: 0,
    failures: [],
    duration_ms: 0,
  }),
}));
vi.mock("@/lib/order-intake.server", () => ({ applyPendingIntake: async () => null }));

process.env.SHOPIFY_SHOP_DOMAIN = "mansouj-test.myshopify.com";
process.env.SHOPIFY_ALLOWED_ADMIN_DOMAINS = "mansouj-test.myshopify.com";
process.env.SHOPIFY_ADMIN_ACCESS_TOKEN = "test-token";
process.env.ORDER_SYNC_CRON_SECRET = "cron-secret-for-tests";

const { Route } = await import("../routes/api/shopify/sync-orders");
const POST = (Route as any).options.server.handlers.POST as (ctx: {
  request: Request;
}) => Promise<Response>;

function shopOrder(id: number, name: string, updatedAt: string, withLines = true) {
  return {
    id,
    name,
    created_at: updatedAt,
    updated_at: updatedAt,
    total_price: "1000",
    current_total_price: "1000",
    financial_status: "pending",
    fulfillment_status: null,
    gateway: "Cash on Delivery (COD)",
    payment_gateway_names: ["Cash on Delivery (COD)"],
    shipping_address: {
      first_name: "A",
      last_name: "B",
      phone: `010${id}`,
      city: "Cairo",
      province: "Cairo",
      address1: "x",
    },
    line_items: withLines
      ? [
          {
            id: id * 10,
            sku: "BLK-1",
            title: "Blanket",
            quantity: 1,
            current_quantity: 1,
            price: "1000",
          },
        ]
      : [],
    refunds: [],
  };
}

let shopifyOrders: any[] = [];
const requestedUrls: string[] = [];
const fixedOrders = new Map<string, any>();

beforeEach(() => {
  db.reset();
  requestedUrls.length = 0;
  fixedOrders.clear();
  db.seed("shopify_sync_settings", [
    { id: 1, last_orders_sync_cursor: "2026-12-01T00:00:00.000Z" },
  ]);
  db.seed("shopify_inventory_items", [
    { inventory_item_id: "i1", sku: "BLK-1", unit_cost_amount: 400 },
  ]);
  shopifyOrders = [
    shopOrder(1, "#6401", "2026-12-04T12:56:31Z"),
    shopOrder(2, "#BAD", "2026-12-04T13:00:00Z", false), // Shopify returns no lines: fails
    shopOrder(3, "#6402", "2026-12-04T14:18:49Z"),
  ];
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const url = String(input);
    requestedUrls.push(url);
    const single = url.match(/orders\/(\d+)\.json/);
    if (single) {
      const fixed = fixedOrders.get(single[1]);
      const order = fixed ?? shopifyOrders.find((o) => String(o.id) === single[1]) ?? null;
      return new Response(JSON.stringify({ order }), { status: 200 });
    }
    return new Response(JSON.stringify({ orders: shopifyOrders }), {
      status: 200,
      headers: { link: "" },
    });
  });
});

const cronRequest = (secret = "cron-secret-for-tests") =>
  new Request("https://app.test/api/shopify/sync-orders", {
    method: "POST",
    headers: { "content-type": "application/json", "x-order-sync-secret": secret },
    body: JSON.stringify({ mode: "incremental" }),
  });

describe("sync-orders route — Phase 02A", () => {
  it("rejects a scheduled call with a wrong or missing secret", async () => {
    expect((await POST({ request: cronRequest("wrong") })).status).toBe(401);
    expect(
      (await POST({ request: new Request("https://app.test/x", { method: "POST", body: "{}" }) }))
        .status,
    ).toBe(401);
  });

  it("one failing order does not block the others, and the checkpoint moves on", async () => {
    const res = await POST({ request: cronRequest() });
    expect(res.status).toBe(200);
    const numbers = db
      .rows("orders")
      .map((o) => o.order_number)
      .sort();
    expect(numbers).toEqual(["#6401", "#6402"]);

    const failures = db.rows("shopify_order_sync_failures");
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ shopify_order_id: "2", attempts: 1, resolved_at: null });

    const settings = db.rows("shopify_sync_settings")[0];
    expect(settings.last_orders_sync_cursor).toBe("2026-12-04T14:18:49.000Z");
    const run = db.rows("shopify_sync_runs").at(-1)!;
    expect(run.status).toBe("partial");
    expect(run.metadata.trigger).toBe("scheduled_reconciliation");
  });

  it("the next run starts from the new checkpoint, not from 30 days ago", async () => {
    await POST({ request: cronRequest() });
    requestedUrls.length = 0;
    await POST({ request: cronRequest() });
    const listUrl = new URL(requestedUrls.find((u) => u.includes("/orders.json"))!);
    expect(listUrl.searchParams.get("updated_at_min")).toBe("2026-12-04T14:13:49.000Z"); // checkpoint − 5 min overlap
  });

  it("scheduled sync filters by last-updated date: an order created 200 days ago and refunded today is picked up", async () => {
    const old = shopOrder(9, "#5039", "2026-05-19T10:00:00Z");
    old.updated_at = "2026-12-04T20:00:00Z"; // refunded/edited today
    (old as any).financial_status = "partially_refunded";
    shopifyOrders = [old];
    await POST({ request: cronRequest() });
    const listUrl = new URL(requestedUrls.find((u) => u.includes("/orders.json"))!);
    expect(listUrl.searchParams.get("updated_at_min")).not.toBeNull();
    expect(listUrl.searchParams.get("created_at_min")).toBeNull();
    expect(listUrl.searchParams.get("status")).toBe("any");
    expect(listUrl.searchParams.get("order")).toBe("updated_at asc");
    expect(db.rows("orders").map((o) => o.order_number)).toEqual(["#5039"]);
  });

  it("a failed order is retried when due and closed once it succeeds; no duplicates", async () => {
    await POST({ request: cronRequest() });
    db.rows("shopify_order_sync_failures")[0].last_failed_at = new Date(
      Date.now() - 10 * 60_000,
    ).toISOString();
    fixedOrders.set("2", shopOrder(2, "#6403", "2026-12-04T21:06:39Z", true)); // Shopify now returns its lines
    shopifyOrders = []; // nothing new in the window: only the retry can bring it in
    await POST({ request: cronRequest() });
    expect(db.rows("shopify_order_sync_failures")[0].resolved_at).not.toBeNull();
    expect(
      db
        .rows("orders")
        .map((o) => o.order_number)
        .sort(),
    ).toEqual(["#6401", "#6402", "#6403"]);
    await POST({ request: cronRequest() });
    expect(db.rows("orders")).toHaveLength(3);
    expect(db.rows("order_items")).toHaveLength(3);
  });

  it("a retry that is not yet due is skipped (no hammering Shopify)", async () => {
    await POST({ request: cronRequest() });
    requestedUrls.length = 0;
    shopifyOrders = [];
    await POST({ request: cronRequest() });
    expect(requestedUrls.some((u) => /orders\/2\.json/.test(u))).toBe(false);
    expect(db.rows("shopify_order_sync_failures")[0].attempts).toBe(1);
  });
});

describe("sync-orders route — Phase 02A final checks", () => {
  it("overlapping runs: a second run while one is active is refused (409), nothing written", async () => {
    db.leases.set("run:orders_sync", { holder: "manual-run", expires: Date.now() + 600_000 });
    const res = await POST({ request: cronRequest() });
    expect(res.status).toBe(409);
    expect(db.rows("orders")).toHaveLength(0);
    expect(db.rows("shopify_sync_runs")).toHaveLength(0);
  });

  it("the run lease is released after a run, so the next scheduled run proceeds", async () => {
    await POST({ request: cronRequest() });
    expect(db.leases.has("run:orders_sync")).toBe(false);
    expect((await POST({ request: cronRequest() })).status).toBe(200);
  });

  it("if a failed order cannot be recorded, the checkpoint does not move past it", async () => {
    db.failNext = { table: "shopify_order_sync_failures", op: "upsert" };
    await POST({ request: cronRequest() });
    expect(db.rows("shopify_sync_settings")[0].last_orders_sync_cursor).toBe("2026-12-01T00:00:00.000Z");
    expect(db.rows("orders").map((o) => o.order_number).sort()).toEqual(["#6401", "#6402"]); // good orders still saved
  });

  it("a busy order (held by a webhook) is recorded as a failure and retried, not lost", async () => {
    db.leases.set("order:3", { holder: "webhook", expires: Date.now() + 60_000 });
    await POST({ request: cronRequest() });
    const failed = db.rows("shopify_order_sync_failures").map((f) => f.shopify_order_id).sort();
    expect(failed).toEqual(["2", "3"]);
    db.leases.delete("order:3");
    for (const f of db.rows("shopify_order_sync_failures")) f.last_failed_at = new Date(Date.now() - 10 * 60_000).toISOString();
    fixedOrders.set("3", shopOrder(3, "#6402", "2026-12-04T14:18:49Z")); // Shopify still has it
    shopifyOrders = []; // nothing new in the window: only the retry can bring it in
    await POST({ request: cronRequest() });
    expect(db.rows("orders").map((o) => o.order_number)).toContain("#6402");
  }, 20_000);
});

describe("sync-orders route — secret kept in the database", () => {
  it("accepts the stored secret checked by the database, rejects anything else", async () => {
    const saved = process.env.ORDER_SYNC_CRON_SECRET;
    delete process.env.ORDER_SYNC_CRON_SECRET;
    db.vaultSecret = "vault-generated-secret";
    try {
      expect((await POST({ request: cronRequest("vault-generated-secret") })).status).toBe(200);
      expect((await POST({ request: cronRequest("wrong") })).status).toBe(401);
      db.rpcAvailable = false; // before the migration: no check function, so no scheduled access
      expect((await POST({ request: cronRequest("vault-generated-secret") })).status).toBe(401);
    } finally {
      process.env.ORDER_SYNC_CRON_SECRET = saved;
    }
  });
});
