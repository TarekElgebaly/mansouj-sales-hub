/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

const db = new FakeDb();
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));
vi.mock("@/lib/inventory-refresh-queue.server", async (importActual) => {
  const actual = await importActual<typeof import("../lib/inventory-refresh-queue.server")>();
  return {
    ...actual,
    enqueueInventoryRefresh: async () => ({}),
    scheduleOpportunisticFlush: () => undefined,
  };
});

process.env.SHOPIFY_WEBHOOK_SECRET = "webhook-secret-for-tests";

const { Route } = await import("../routes/api/public/shopify/webhooks/orders-updated");
const POST = (Route as any).options.server.handlers.POST as (ctx: {
  request: Request;
}) => Promise<Response>;

const payload = {
  id: 7001,
  name: "#7001",
  created_at: "2026-12-04T10:00:00Z",
  updated_at: "2026-12-04T11:00:00Z",
  total_price: "1000",
  current_total_price: "1000",
  financial_status: "pending",
  fulfillment_status: null,
  gateway: "Cash on Delivery (COD)",
  payment_gateway_names: ["Cash on Delivery (COD)"],
  shipping_address: {
    first_name: "A",
    last_name: "B",
    phone: "0100",
    city: "Cairo",
    province: "Cairo",
    address1: "x",
  },
  line_items: [
    { id: 70010, sku: "BLK-1", title: "Blanket", quantity: 1, current_quantity: 1, price: "1000" },
  ],
  refunds: [],
};

function delivery(
  webhookId: string,
  body = JSON.stringify(payload),
  secret = "webhook-secret-for-tests",
) {
  const hmac = createHmac("sha256", secret).update(body, "utf8").digest("base64");
  return new Request("https://app.test/api/public/shopify/webhooks/orders-updated", {
    method: "POST",
    headers: {
      "x-shopify-hmac-sha256": hmac,
      "x-shopify-webhook-id": webhookId,
      "content-type": "application/json",
    },
    body,
  });
}

beforeEach(() => {
  db.reset();
  db.seed("shopify_inventory_items", [
    { inventory_item_id: "i1", sku: "BLK-1", unit_cost_amount: 400 },
  ]);
});

describe("orders/updated webhook — Phase 02A", () => {
  it("rejects a delivery with a wrong signature", async () => {
    expect((await POST({ request: delivery("w0", undefined, "wrong-secret") })).status).toBe(401);
  });

  it("a failed delivery is processed again when Shopify retries it (not skipped as duplicate)", async () => {
    db.failNext = { table: "orders", op: "upsert" };
    expect((await POST({ request: delivery("w1") })).status).toBe(500);
    expect(db.rows("shopify_webhook_deliveries")).toHaveLength(0);

    const retry = await POST({ request: delivery("w1") });
    expect(retry.status).toBe(200);
    expect((await retry.json()).duplicate).toBeUndefined();
    expect(db.rows("orders")).toHaveLength(1);
    expect(db.rows("shopify_webhook_deliveries")).toHaveLength(1);

    const again = await POST({ request: delivery("w1") });
    expect((await again.json()).duplicate).toBe(true);
    expect(db.rows("order_items")).toHaveLength(1);
  });
});
