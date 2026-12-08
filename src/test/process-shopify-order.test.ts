/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

const db = new FakeDb();
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));

process.env.SHOPIFY_SHOP_DOMAIN = "mansouj-test.myshopify.com";
process.env.SHOPIFY_ALLOWED_ADMIN_DOMAINS = "mansouj-test.myshopify.com";
process.env.SHOPIFY_ADMIN_ACCESS_TOKEN = "test-token";

const { processShopifyOrder, OrderBusyError } = await import("../lib/shopify-webhook.server");

type Line = {
  id: number;
  sku: string;
  title?: string;
  qty: number;
  current?: number;
  price: number;
};

function order(opts: {
  id?: number;
  name?: string;
  lines: Line[];
  total: number;
  current?: number;
  financial?: string;
  fulfillment?: string | null;
  cancelled?: boolean;
  refunds?: any[];
  createdAt?: string;
}) {
  return {
    id: opts.id ?? 1001,
    name: opts.name ?? "#9001",
    created_at: opts.createdAt ?? new Date(Date.now() - 2 * 86_400_000).toISOString(),
    updated_at: new Date().toISOString(),
    total_price: String(opts.total),
    current_total_price: String(opts.current ?? opts.total),
    financial_status: opts.financial ?? "pending",
    fulfillment_status: opts.fulfillment ?? null,
    cancelled_at: opts.cancelled ? new Date().toISOString() : null,
    gateway: "Cash on Delivery (COD)",
    payment_gateway_names: ["Cash on Delivery (COD)"],
    shipping_address: {
      first_name: "Test",
      last_name: "Buyer",
      phone: "01000000000",
      city: "Cairo",
      province: "Cairo",
      address1: "Street 1",
    },
    line_items: opts.lines.map((l) => ({
      id: l.id,
      sku: l.sku,
      title: l.title ?? `Product ${l.sku}`,
      variant_title: (l as any).variant ?? null,
      quantity: l.qty,
      current_quantity: l.current ?? l.qty,
      price: String(l.price),
    })),
    refunds: opts.refunds ?? [],
  } as any;
}

function refund(
  id: number,
  amount: number,
  lines: Array<{ line: number; qty: number; restock?: string }>,
  status = "success",
  at = "2026-11-20T10:00:00Z",
) {
  return {
    id,
    created_at: at,
    processed_at: at,
    transactions: [
      { id: id * 10, kind: "refund", status, amount: String(amount), gateway: "manual" },
    ],
    refund_line_items: lines.map((l, i) => ({
      id: id * 100 + i,
      line_item_id: l.line,
      quantity: l.qty,
      restock_type: l.restock ?? "return",
      subtotal: "0",
    })),
  };
}

function setProductCost(sku: string, cost: number) {
  const rows = db.rows("shopify_inventory_items");
  const row = rows.find((r) => r.sku === sku);
  if (row) row.unit_cost_amount = cost;
  else
    db.seed("shopify_inventory_items", [
      { inventory_item_id: `inv-${sku}`, sku, unit_cost_amount: cost },
    ]);
}

const items = () => db.rows("order_items");
const theOrder = () => db.rows("orders")[0];

beforeEach(() => {
  db.reset();
  setProductCost("BLK-1", 1000);
  setProductCost("SHT-1", 400);
});

describe("processShopifyOrder — Phase 02A", () => {
  it("1. new order: lines get today's cost, labelled as an estimate (not verified)", async () => {
    await processShopifyOrder(
      order({ lines: [{ id: 1, sku: "BLK-1", qty: 2, price: 3000 }], total: 6000 }),
    );
    expect(db.rows("orders")).toHaveLength(1);
    expect(theOrder().total_selling_price).toBe(6000);
    expect(theOrder().items_cost).toBe(2000);
    expect(items()).toHaveLength(1);
    expect(items()[0]).toMatchObject({
      shopify_line_item_id: "1",
      unit_cost: 1000,
      cost_source: "current_cost_estimate",
      quantity: 2,
    });
  });

  it("2+3. update and duplicate delivery: same rows, no duplicate orders, lines or refunds", async () => {
    const payload = order({
      lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }],
      total: 3000,
      refunds: [],
    });
    await processShopifyOrder(payload);
    const firstLineId = items()[0].id;
    await processShopifyOrder(payload);
    await processShopifyOrder({ ...payload, financial_status: "paid" });
    expect(db.rows("orders")).toHaveLength(1);
    expect(items()).toHaveLength(1);
    expect(items()[0].id).toBe(firstLineId); // updated in place, not deleted and re-inserted
  });

  it("4+8. fully refunded order with no remaining items is saved, not rejected (#6038)", async () => {
    await processShopifyOrder(
      order({
        id: 6038,
        name: "#6038",
        lines: [{ id: 7, sku: "SHT-1", qty: 1, price: 3100 }],
        total: 3100,
      }),
    );
    expect(theOrder().total_selling_price).toBe(3100);

    const refunded = order({
      id: 6038,
      name: "#6038",
      total: 3100,
      current: 0,
      financial: "refunded",
      fulfillment: "fulfilled",
      lines: [{ id: 7, sku: "SHT-1", qty: 1, current: 0, price: 3100 }],
      refunds: [refund(501, 3100, [{ line: 7, qty: 1 }])],
    });
    await expect(processShopifyOrder(refunded)).resolves.toBeTruthy();

    expect(theOrder().total_selling_price).toBe(0); // current total, not the original 3,100
    expect(theOrder()).toMatchObject({
      refund_status: "full",
      total_refunded: 3100,
      original_total_price: 3100,
    });
    expect(items()).toHaveLength(1); // the line is kept as history
    expect(items()[0]).toMatchObject({
      quantity: 0,
      original_quantity: 1,
      refunded_quantity: 1,
      unit_cost: 400,
    });
    expect(db.rows("order_refunds")).toHaveLength(1);
    expect(db.rows("order_refunds")[0]).toMatchObject({
      shopify_refund_id: "501",
      amount_refunded: 3100,
    });
  });

  it("8b. an order that Shopify returns with no line items at all is still refused", async () => {
    const empty = order({ lines: [], total: 500 });
    empty.line_items = [];
    // ensureShopifyOrderLineItems would call Shopify; make that fail loudly instead.
    await expect(processShopifyOrder(empty)).rejects.toThrow();
  });

  it("5. partial refund: revenue is the current total, refunded units recorded", async () => {
    await processShopifyOrder(
      order({
        lines: [{ id: 1, sku: "BLK-1", qty: 2, current: 1, price: 3000 }],
        total: 6000,
        current: 3000,
        financial: "partially_refunded",
        refunds: [refund(601, 3000, [{ line: 1, qty: 1 }])],
      }),
    );
    expect(theOrder()).toMatchObject({
      total_selling_price: 3000,
      refund_status: "partial",
      total_refunded: 3000,
      items_cost: 1000,
    });
    expect(items()[0]).toMatchObject({ quantity: 1, original_quantity: 2, refunded_quantity: 1 });
  });

  it("6. multiple refunds are stored once each and summed; a failed refund moves no money", async () => {
    const base = {
      lines: [{ id: 1, sku: "BLK-1", qty: 3, current: 1, price: 3000 }],
      total: 9000,
      current: 3000,
      financial: "partially_refunded",
    };
    const refunds = [
      refund(701, 3000, [{ line: 1, qty: 1 }]),
      refund(702, 3000, [{ line: 1, qty: 1 }]),
      refund(703, 500, [], "failure"),
    ];
    await processShopifyOrder(order({ ...base, refunds }));
    await processShopifyOrder(order({ ...base, refunds })); // same refunds again
    expect(db.rows("order_refunds")).toHaveLength(3);
    expect(theOrder().total_refunded).toBe(6000);
    const failed = db.rows("order_refunds").find((r) => r.shopify_refund_id === "703");
    expect(failed).toMatchObject({ amount_refunded: 0, amount_pending_or_failed: 500 });
    expect(items()[0].refunded_quantity).toBe(2);
  });

  it("7. cancelled order: revenue and cost count as 0, but the line cost is not wiped", async () => {
    await processShopifyOrder(
      order({ lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }], total: 3000 }),
    );
    await processShopifyOrder(
      order({
        lines: [{ id: 1, sku: "BLK-1", qty: 1, current: 0, price: 3000 }],
        total: 3000,
        current: 0,
        cancelled: true,
        financial: "voided",
      }),
    );
    expect(theOrder()).toMatchObject({
      order_status: "Cancelled",
      total_selling_price: 0,
      items_cost: 0,
    });
    expect(items()[0].unit_cost).toBe(1000);
  });

  it("9. changing a product's current cost does not change an existing order's profit", async () => {
    await processShopifyOrder(
      order({ lines: [{ id: 1, sku: "BLK-1", qty: 2, price: 3000 }], total: 6000 }),
    );
    const before = { unit: items()[0].unit_cost, itemsCost: theOrder().items_cost };
    setProductCost("BLK-1", 1500); // supplier price went up
    await processShopifyOrder(
      order({
        lines: [{ id: 1, sku: "BLK-1", qty: 2, price: 3000 }],
        total: 6000,
        financial: "paid",
        fulfillment: "fulfilled",
      }),
    );
    expect(items()[0].unit_cost).toBe(before.unit);
    expect(theOrder().items_cost).toBe(before.itemsCost);
    expect(items()[0].cost_source).toBe("current_cost_estimate"); // an estimate stays an estimate
  });

  it("9b. legacy rows saved before Phase 02A (no line id) keep their cost", async () => {
    db.seed("orders", [
      {
        id: "o-legacy",
        shopify_order_id: "1001",
        order_number: "#9001",
        shipping_cost: 200,
        packaging_cost: 0,
        delivered: false,
      },
    ]);
    db.seed("order_items", [
      {
        id: "li-legacy",
        order_id: "o-legacy",
        sku: "BLK-1",
        product_name: "Product BLK-1",
        variant: null,
        quantity: 1,
        unit_cost: 800,
      },
    ]);
    setProductCost("BLK-1", 1500);
    await processShopifyOrder(
      order({ lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }], total: 3000 }),
    );
    expect(items()).toHaveLength(1);
    expect(items()[0]).toMatchObject({
      id: "li-legacy",
      unit_cost: 800,
      shopify_line_item_id: "1",
      cost_source: "recorded_unverified",
    });
  });

  it("10. a missing historical cost stays missing and flagged; today's cost is not slipped in", async () => {
    db.seed("orders", [
      {
        id: "o-1",
        shopify_order_id: "1001",
        order_number: "#9001",
        shipping_cost: 200,
        packaging_cost: 0,
        delivered: false,
      },
    ]);
    db.seed("order_items", [
      {
        id: "li-1",
        order_id: "o-1",
        shopify_line_item_id: "1",
        sku: "BLK-1",
        product_name: "Product BLK-1",
        variant: null,
        quantity: 1,
        unit_cost: 0,
      },
    ]);
    const result = await processShopifyOrder(
      order({ lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }], total: 3000 }),
    );
    expect(items()[0]).toMatchObject({ unit_cost: 0, cost_source: "missing" });
    expect(result.order_items_missing_cost).toBe(1);
  });

  it("11+12. a newly added line gets today's cost; a quantity change keeps the old cost", async () => {
    await processShopifyOrder(
      order({ lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }], total: 3000 }),
    );
    setProductCost("BLK-1", 1500);
    await processShopifyOrder(
      order({
        lines: [
          { id: 1, sku: "BLK-1", qty: 3, price: 3000 },
          { id: 2, sku: "SHT-1", qty: 1, price: 900 },
        ],
        total: 9900,
      }),
    );
    const blk = items().find((r) => r.shopify_line_item_id === "1")!;
    const sht = items().find((r) => r.shopify_line_item_id === "2")!;
    expect(blk).toMatchObject({ quantity: 3, unit_cost: 1000 });
    expect(sht).toMatchObject({ quantity: 1, unit_cost: 400 });
    expect(theOrder().items_cost).toBe(3400);
  });

  it("16. repeating a historical backfill five times leaves the same data", async () => {
    const payload = order({
      lines: [{ id: 1, sku: "BLK-1", qty: 2, current: 1, price: 3000 }],
      total: 6000,
      current: 3000,
      financial: "partially_refunded",
      refunds: [refund(801, 3000, [{ line: 1, qty: 1 }])],
      createdAt: "2026-03-01T10:00:00Z",
    });
    for (let i = 0; i < 5; i++) await processShopifyOrder(payload);
    expect(db.rows("orders")).toHaveLength(1);
    expect(items()).toHaveLength(1);
    expect(db.rows("order_refunds")).toHaveLength(1);
    expect(items()[0].cost_source).toBe("current_cost_estimate"); // never presented as verified
  });

  it("17. manual operational data is preserved", async () => {
    await processShopifyOrder(
      order({ lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }], total: 3000 }),
    );
    Object.assign(theOrder(), {
      shipping_cost: 85,
      confirmation_status: "Confirmed",
      internal_notes: "call after 5pm",
      phone: "01111111111",
      customer_full_name: "Real Name",
    });
    await processShopifyOrder(
      order({
        lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }],
        total: 3000,
        financial: "paid",
      }),
    );
    expect(theOrder()).toMatchObject({
      shipping_cost: 85,
      confirmation_status: "Confirmed",
      internal_notes: "call after 5pm",
      phone: "01111111111",
      customer_full_name: "Real Name",
    });
  });

  it("17b. an order cancelled through the app's cancellation form stays Cancelled after sync", async () => {
    const payload = order({
      lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }],
      total: 3000,
      fulfillment: "fulfilled",
    });
    await processShopifyOrder(payload);
    expect(theOrder().order_status).toBe("Shipped");
    Object.assign(theOrder(), { order_status: "Cancelled", delivered: false });
    db.seed("order_cancellations", [{ id: "c1", order_id: theOrder().id, voided_at: null }]);
    await processShopifyOrder({
      ...payload,
      updated_at: new Date(Date.now() + 1000).toISOString(),
    });
    expect(theOrder().order_status).toBe("Cancelled");
    expect(theOrder().total_selling_price).toBe(0);
    // a voided form record no longer holds the status
    db.rows("order_cancellations")[0].voided_at = new Date().toISOString();
    await processShopifyOrder({
      ...payload,
      updated_at: new Date(Date.now() + 2000).toISOString(),
    });
    expect(theOrder().order_status).toBe("Shipped");
  });

  it("works before the migration is applied (missing columns and tables): order still saved", async () => {
    db.missingColumns.set(
      "order_items",
      new Set([
        "shopify_line_item_id",
        "original_quantity",
        "refunded_quantity",
        "cost_source",
        "cost_set_at",
        "shopify_order_id",
      ]),
    );
    db.missingColumns.set(
      "orders",
      new Set(["original_total_price", "total_refunded", "refund_status"]),
    );
    db.missingTables.add("order_refunds");
    await processShopifyOrder(
      order({
        lines: [{ id: 1, sku: "BLK-1", qty: 1, current: 0, price: 3000 }],
        total: 3000,
        current: 0,
        financial: "refunded",
        refunds: [refund(901, 3000, [{ line: 1, qty: 1 }])],
      }),
    );
    expect(theOrder().total_selling_price).toBe(0);
    expect(items()).toHaveLength(1);
    expect(items()[0].unit_cost).toBe(1000);
    // and a second run does not duplicate the line even without line ids
    await processShopifyOrder(
      order({
        lines: [{ id: 1, sku: "BLK-1", qty: 1, current: 0, price: 3000 }],
        total: 3000,
        current: 0,
        financial: "refunded",
      }),
    );
    expect(items()).toHaveLength(1);
  });
});

describe("Phase 02A final checks — line safety, provenance, concurrency, failures", () => {
  it("unmatched legacy lines are flagged for review, never deleted, and left out of cost", async () => {
    db.seed("orders", [
      {
        id: "o-1",
        shopify_order_id: "1001",
        order_number: "#9001",
        shipping_cost: 200,
        packaging_cost: 0,
        delivered: false,
      },
    ]);
    db.seed("order_items", [
      {
        id: "li-keep",
        order_id: "o-1",
        sku: "BLK-1",
        product_name: "Product BLK-1",
        variant: null,
        quantity: 1,
        unit_cost: 900,
      },
      {
        id: "li-old",
        order_id: "o-1",
        sku: "OLD-SKU",
        product_name: "Renamed product",
        variant: null,
        quantity: 1,
        unit_cost: 777,
      },
    ]);
    await processShopifyOrder(
      order({ lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }], total: 3000 }),
    );
    expect(items()).toHaveLength(2);
    const old = items().find((r) => r.id === "li-old")!;
    expect(old).toMatchObject({ line_status: "unmatched", unit_cost: 777, quantity: 1 }); // untouched apart from the flag
    expect(theOrder().items_cost).toBe(900);
  });

  it("an incomplete Shopify payload (no lines) never wipes an order that has saved lines", async () => {
    await processShopifyOrder(
      order({ lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }], total: 3000 }),
    );
    const before = JSON.stringify(items());
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(JSON.stringify({ order: { id: 1001, line_items: [] } }), { status: 200 }),
    );
    const broken = order({ lines: [], total: 0, current: 0 });
    broken.line_items = [];
    await expect(processShopifyOrder(broken)).rejects.toThrow(/no line_items/);
    expect(JSON.stringify(items())).toBe(before);
    vi.unstubAllGlobals();
  });

  it("units refunded without restock stay in cost of goods (not reversed)", async () => {
    await processShopifyOrder(
      order({
        lines: [{ id: 1, sku: "BLK-1", qty: 2, current: 1, price: 3000 }],
        total: 6000,
        current: 3000,
        financial: "partially_refunded",
        refunds: [refund(950, 3000, [{ line: 1, qty: 1, restock: "no_restock" }])],
      }),
    );
    expect(items()[0]).toMatchObject({ quantity: 1, refunded_quantity: 1, cogs_quantity: 2 });
    expect(theOrder().items_cost).toBe(2000);
  });

  it("an older Shopify payload never overwrites a newer saved state", async () => {
    const newer = order({
      lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }],
      total: 3000,
      financial: "paid",
      fulfillment: "fulfilled",
    });
    newer.updated_at = "2026-12-05T10:00:00Z";
    await processShopifyOrder(newer);
    const statusAfterNewer = theOrder().order_status;
    const older = order({
      lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }],
      total: 3000,
      financial: "pending",
      fulfillment: null,
    });
    older.updated_at = "2026-12-05T09:00:00Z";
    const result = await processShopifyOrder(older);
    expect(result.skipped_stale).toBe(true);
    expect(theOrder().order_status).toBe(statusAfterNewer);
    expect(theOrder().shopify_updated_at).toBe("2026-12-05T10:00:00Z");
  });

  it("two requests for the same order at once are serialised: one order, one line", async () => {
    const payload = order({ lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }], total: 3000 });
    await Promise.all([processShopifyOrder(payload), processShopifyOrder(payload)]);
    expect(db.rows("orders")).toHaveLength(1);
    expect(items()).toHaveLength(1);
    expect(db.leases.size).toBe(0); // released
  });

  it("an order held by another request is reported busy, so it is retried later", async () => {
    db.leases.set("order:1001", { holder: "someone-else", expires: Date.now() + 60_000 });
    await expect(
      processShopifyOrder(
        order({ lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }], total: 3000 }),
      ),
    ).rejects.toBeInstanceOf(OrderBusyError);
    expect(db.rows("orders")).toHaveLength(0);
  }, 15_000);

  it("a database failure mid-order fails the order; re-processing converges with no duplicates", async () => {
    const payload = order({
      lines: [{ id: 1, sku: "BLK-1", qty: 2, current: 1, price: 3000 }],
      total: 6000,
      current: 3000,
      financial: "partially_refunded",
      refunds: [refund(960, 3000, [{ line: 1, qty: 1 }])],
    });
    db.failNext = { table: "order_refunds", op: "upsert" };
    await expect(processShopifyOrder(payload)).rejects.toThrow(/order_refunds upsert failed/);
    expect(db.leases.size).toBe(0); // lease released even on failure
    db.failNext = { table: "order_items", op: "update" };
    await expect(processShopifyOrder(payload)).rejects.toThrow(/order_items update failed/);
    await processShopifyOrder(payload); // retry
    expect(db.rows("orders")).toHaveLength(1);
    expect(items()).toHaveLength(1);
    expect(db.rows("order_refunds")).toHaveLength(1);
    expect(theOrder()).toMatchObject({
      total_selling_price: 3000,
      items_cost: 1000,
      total_refunded: 3000,
    });
  });

  it("before the migration (no lease functions, no new columns) orders still save", async () => {
    db.rpcAvailable = false;
    db.missingColumns.set(
      "orders",
      new Set(["shopify_updated_at", "original_total_price", "total_refunded", "refund_status"]),
    );
    db.missingColumns.set(
      "order_items",
      new Set([
        "shopify_line_item_id",
        "line_status",
        "cogs_quantity",
        "cost_source",
        "original_quantity",
        "refunded_quantity",
        "cost_set_at",
        "shopify_order_id",
      ]),
    );
    await processShopifyOrder(
      order({ lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }], total: 3000 }),
    );
    await processShopifyOrder(
      order({ lines: [{ id: 1, sku: "BLK-1", qty: 1, price: 3000 }], total: 3000 }),
    );
    expect(db.rows("orders")).toHaveLength(1);
    expect(items()).toHaveLength(1);
  });
});

describe("historical orders (older than 60 days) — edits, replacements, refunds, exchanges", () => {
  const OLD = new Date(Date.now() - 200 * 86_400_000).toISOString();
  let stamp = Date.parse("2026-12-05T08:00:00Z");
  const next = (o: any) => {
    stamp += 60_000;
    o.updated_at = new Date(stamp).toISOString();
    return o;
  };

  async function seedHistorical() {
    await processShopifyOrder(
      next(
        order({
          createdAt: OLD,
          lines: [{ id: 1, sku: "BLK-1", qty: 2, price: 3000 }],
          total: 6000,
          financial: "paid",
          fulfillment: "fulfilled",
        }),
      ),
    );
    // historical state: the cost stored back then, before Phase 02A
    Object.assign(items()[0], { unit_cost: 900, cost_source: "recorded_unverified" });
    // customer data filled by MESA / the team
    Object.assign(theOrder(), {
      customer_full_name: "Mona Real",
      phone: "01222222222",
      full_address: "12 Nile St, Maadi",
      city: "Cairo",
      second_phone: "01033333333",
      confirmation_status: "Confirmed",
    });
    setProductCost("BLK-1", 1500); // today's cost is different
  }
  const customerKept = () =>
    expect(theOrder()).toMatchObject({
      customer_full_name: "Mona Real",
      phone: "01222222222",
      full_address: "12 Nile St, Maadi",
      city: "Cairo",
      second_phone: "01033333333",
      confirmation_status: "Confirmed",
    });

  it("H1. order edit (quantity change) keeps the historical cost, not today's", async () => {
    await seedHistorical();
    await processShopifyOrder(
      next(
        order({
          createdAt: OLD,
          lines: [{ id: 1, sku: "BLK-1", qty: 2, current: 1, price: 3000 }],
          total: 6000,
          current: 3000,
          financial: "paid",
          fulfillment: "fulfilled",
        }),
      ),
    );
    expect(items()).toHaveLength(1);
    expect(items()[0]).toMatchObject({
      unit_cost: 900,
      cost_source: "recorded_unverified",
      quantity: 1,
    });
    expect(theOrder().items_cost).toBe(900);
    customerKept();
  });

  it("H2. product replacement: removed line keeps its cost at 0 units, new line gets an estimate", async () => {
    await seedHistorical();
    await processShopifyOrder(
      next(
        order({
          createdAt: OLD,
          lines: [
            { id: 1, sku: "BLK-1", qty: 2, current: 0, price: 3000 },
            { id: 2, sku: "SHT-1", qty: 2, price: 3000 },
          ],
          total: 6000,
          financial: "paid",
          fulfillment: "fulfilled",
        }),
      ),
    );
    const [a, b] = [
      items().find((r) => r.shopify_line_item_id === "1"),
      items().find((r) => r.shopify_line_item_id === "2"),
    ];
    expect(items()).toHaveLength(2);
    expect(a).toMatchObject({ unit_cost: 900, cost_source: "recorded_unverified", quantity: 0 });
    expect(b).toMatchObject({ unit_cost: 400, cost_source: "current_cost_estimate", quantity: 2 });
    expect(theOrder().items_cost).toBe(800);
    customerKept();
  });

  it("H3. exchange: returned line out of cost, replacement in, refund stored once", async () => {
    await seedHistorical();
    const ex = order({
      createdAt: OLD,
      lines: [
        { id: 1, sku: "BLK-1", qty: 2, current: 1, price: 3000 },
        { id: 3, sku: "SHT-1", qty: 1, price: 3000 },
      ],
      total: 6000,
      current: 6000,
      financial: "paid",
      fulfillment: "fulfilled",
      refunds: [refund(700, 0, [{ line: 1, qty: 1, restock: "return" }])],
    });
    await processShopifyOrder(next(ex));
    await processShopifyOrder(next({ ...ex })); // redelivered
    const a = items().find((r) => r.shopify_line_item_id === "1");
    expect(a).toMatchObject({
      unit_cost: 900,
      quantity: 1,
      refunded_quantity: 1,
      cogs_quantity: 1,
    });
    expect(theOrder().items_cost).toBe(900 + 400);
    expect(db.rows("order_refunds")).toHaveLength(1);
    expect(theOrder().total_selling_price).toBe(6000);
    customerKept();
  });

  it("H4. partial refund months later: money recorded, historical cost kept", async () => {
    await seedHistorical();
    await processShopifyOrder(
      next(
        order({
          createdAt: OLD,
          lines: [{ id: 1, sku: "BLK-1", qty: 2, current: 1, price: 3000 }],
          total: 6000,
          current: 3000,
          financial: "partially_refunded",
          fulfillment: "fulfilled",
          refunds: [
            refund(
              701,
              3000,
              [{ line: 1, qty: 1, restock: "return" }],
              "success",
              "2026-12-05T07:00:00Z",
            ),
          ],
        }),
      ),
    );
    expect(theOrder()).toMatchObject({
      refund_status: "partial",
      total_refunded: 3000,
      original_total_price: 6000,
      total_selling_price: 3000,
    });
    expect(items()[0]).toMatchObject({ unit_cost: 900, cogs_quantity: 1 });
    customerKept();
  });

  it("H5. full refund months later: revenue 0, cost row kept, customer kept", async () => {
    await seedHistorical();
    await processShopifyOrder(
      next(
        order({
          createdAt: OLD,
          lines: [{ id: 1, sku: "BLK-1", qty: 2, current: 0, price: 3000 }],
          total: 6000,
          current: 0,
          financial: "refunded",
          fulfillment: "fulfilled",
          refunds: [refund(702, 6000, [{ line: 1, qty: 2, restock: "return" }])],
        }),
      ),
    );
    expect(theOrder()).toMatchObject({
      refund_status: "full",
      total_refunded: 6000,
      total_selling_price: 0,
      items_cost: 0,
    });
    expect(items()[0]).toMatchObject({ unit_cost: 900, cost_source: "recorded_unverified" });
    customerKept();
  });

  it("H6. Shopify payload without customer fields (restricted data) never blanks saved customer info", async () => {
    await seedHistorical();
    const p = order({
      createdAt: OLD,
      lines: [{ id: 1, sku: "BLK-1", qty: 2, price: 3000 }],
      total: 6000,
      financial: "paid",
      fulfillment: "fulfilled",
    });
    p.shipping_address = null;
    p.billing_address = null;
    p.customer = null;
    p.phone = null;
    p.email = null;
    await processShopifyOrder(next(p));
    customerKept();
  });
});

describe("legacy rows after a SKU rename in Shopify", () => {
  it("L1. 'JER 120 - OF' (old) re-links to 'JER - OF120' (new): historical cost kept, no new row", async () => {
    setProductCost("JER - OF120", 1350);
    const o = order({
      createdAt: new Date(Date.now() - 250 * 86_400_000).toISOString(),
      lines: [
        { id: 11, sku: "JER - OF120", qty: 2, price: 2600 },
        { id: 12, sku: "TH15", qty: 1, price: 1500 },
      ],
      total: 6700,
      financial: "paid",
      fulfillment: "fulfilled",
    });
    // legacy state saved before line ids existed, with the old SKU / variant labels
    await processShopifyOrder(o);
    db.rows("order_items").length = 0;
    db.seed("order_items", [
      {
        id: "old-a",
        order_id: theOrder().id,
        sku: "JER 120 - OF",
        product_name: "Jersy Fitted Sheet",
        variant: "120*200 / Off-White",
        quantity: 2,
        unit_cost: 1225,
        unit_selling_price: 2600,
      },
      {
        id: "old-b",
        order_id: theOrder().id,
        sku: "TH15",
        product_name: "Throw TH15",
        variant: "150*200",
        quantity: 1,
        unit_cost: 800,
        unit_selling_price: 1500,
      },
    ]);
    o.updated_at = new Date(Date.now() + 60_000).toISOString();
    await processShopifyOrder(o);
    expect(items()).toHaveLength(2);
    expect(items().find((r) => r.id === "old-a")).toMatchObject({
      shopify_line_item_id: "11",
      unit_cost: 1225,
      cost_source: "recorded_unverified",
      line_status: "active",
    });
    expect(items().find((r) => r.id === "old-b")).toMatchObject({
      shopify_line_item_id: "12",
      unit_cost: 800,
      line_status: "active",
    });
    expect(theOrder().items_cost).toBe(2 * 1225 + 800);
  });

  it("L2. two legacy rows with the same signature are not guessed: stay unmatched, new lines estimated", async () => {
    setProductCost("JER - OF120", 1350);
    const o = order({
      lines: [
        { id: 21, sku: "JER - OF120", qty: 1, price: 2600 },
        { id: 22, sku: "JER-OF-120", qty: 1, price: 2600 },
      ],
      total: 5200,
    });
    await processShopifyOrder(o);
    db.rows("order_items").length = 0;
    db.seed("order_items", [
      { id: "x1", order_id: theOrder().id, sku: "JER 120 - OF", quantity: 1, unit_cost: 1225 },
      { id: "x2", order_id: theOrder().id, sku: "OF JER 120", quantity: 1, unit_cost: 1100 },
    ]);
    o.updated_at = new Date(Date.now() + 60_000).toISOString();
    await processShopifyOrder(o);
    expect(
      items()
        .filter((r) => r.line_status === "unmatched")
        .map((r) => r.id)
        .sort(),
    ).toEqual(["x1", "x2"]);
  });
});

describe("legacy rows — grouped and name/variant re-linking", () => {
  const seedLegacy = async (lines: any[], legacy: any[]) => {
    const o = order({ lines, total: 1000 });
    await processShopifyOrder(o);
    db.rows("order_items").length = 0;
    db.seed(
      "order_items",
      legacy.map((r) => ({ order_id: theOrder().id, ...r })),
    );
    o.updated_at = new Date(Date.now() + 60_000).toISOString();
    await processShopifyOrder(o);
  };

  it("L3. same product twice with one historical cost: both re-linked, no new rows", async () => {
    setProductCost("JER - OF120", 1350);
    await seedLegacy(
      [
        { id: 31, sku: "JER - OF120", qty: 1, price: 2600 },
        { id: 32, sku: "JER - OF120", qty: 1, price: 2600 },
      ],
      [
        { id: "a", sku: "JER 120 - OF", quantity: 1, unit_cost: 1225 },
        { id: "b", sku: "JER 120 - OF", quantity: 1, unit_cost: 1225 },
      ],
    );
    expect(items()).toHaveLength(2);
    expect(
      items().every(
        (r) => r.unit_cost === 1225 && r.line_status === "active" && r.shopify_line_item_id,
      ),
    ).toBe(true);
  });

  it("L4. SKU fully renamed, same product name and variant parts in another order: re-linked", async () => {
    setProductCost("SAT-DU600 - WH240", 3500);
    await seedLegacy(
      [
        {
          id: 41,
          sku: "SAT-DU600 - WH240",
          title: "Sateen Duvet Cover Set 600 TC",
          variant: "White / 240*260",
          qty: 1,
          price: 6000,
        } as any,
      ],
      [
        {
          id: "s1",
          sku: "Sateen - DCWHK600",
          product_name: "Sateen Duvet Cover Set 600 TC",
          variant: "240*260 / White",
          quantity: 1,
          unit_cost: 3165,
        },
      ],
    );
    // the payload's variant label is "White / 240*260" in Shopify today
    expect(items()).toHaveLength(1);
    expect(items()[0]).toMatchObject({
      id: "s1",
      unit_cost: 3165,
      cost_source: "recorded_unverified",
      shopify_line_item_id: "41",
    });
  });
});
