import { describe, expect, it } from "vitest";
import { cairoToday, cleanFilters, pctChange, scopeRange } from "@/lib/growth";
import { mapShopifyOrder } from "@/lib/growth-sync.server";

describe("growth scope ranges", () => {
  const today = "2026-12-19";
  it("rolling windows include today", () => {
    expect(scopeRange("7d", today)).toEqual({ from: "2026-12-13", to: today });
    expect(scopeRange("30d", today)).toEqual({ from: "2026-11-20", to: today });
    expect(scopeRange("yesterday", today)).toEqual({ from: "2026-12-18", to: "2026-12-18" });
  });
  it("calendar scopes", () => {
    expect(scopeRange("mtd", today)).toEqual({ from: "2026-12-01", to: today });
    expect(scopeRange("qtd", today)).toEqual({ from: "2026-10-01", to: today });
    expect(scopeRange("ytd", today)).toEqual({ from: "2026-01-01", to: today });
    expect(scopeRange("prev_month", today)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(scopeRange("prev_month", "2026-01-10")).toEqual({
      from: "2025-12-01",
      to: "2025-12-31",
    });
    expect(scopeRange("prev_year", today)).toEqual({ from: "2025-01-01", to: "2025-12-31" });
  });
  it("custom range is ordered", () => {
    expect(scopeRange("custom", today, { from: "2026-05-10", to: "2026-05-01" })).toEqual({
      from: "2026-05-01",
      to: "2026-05-10",
    });
  });
  it("Cairo day, not UTC day", () => {
    expect(cairoToday(new Date("2026-12-19T22:30:00Z"))).toBe("2026-12-20");
  });
  it("helpers", () => {
    expect(pctChange(120, 100)).toBe(20);
    expect(pctChange(5, 0)).toBeNull();
    expect(cleanFilters({ a: "", b: null, c: "x" })).toEqual({ c: "x" });
  });
});

describe("mapShopifyOrder", () => {
  it("keeps ids, contact and totals; never invents values", () => {
    const m = mapShopifyOrder({
      id: "gid://shopify/Order/123",
      name: "#1001",
      createdAt: "2025-03-01T10:00:00Z",
      updatedAt: "2025-03-02T10:00:00Z",
      cancelledAt: null,
      test: false,
      displayFinancialStatus: "PAID",
      displayFulfillmentStatus: "FULFILLED",
      tags: ["a"],
      discountCodes: ["WELCOME"],
      phone: null,
      email: "A@B.com",
      totalPriceSet: { shopMoney: { amount: "3500.0" } },
      totalRefundedSet: { shopMoney: { amount: "0.0" } },
      totalDiscountsSet: { shopMoney: { amount: "100.0" } },
      customer: { id: "gid://shopify/Customer/77", displayName: "X Y" },
      shippingAddress: { name: "X Y", phone: "01001234567", city: "Cairo", province: "Cairo" },
      lineItems: {
        nodes: [
          {
            id: "gid://shopify/LineItem/9",
            title: "Jersey Fitted Sheet",
            variantTitle: "200*200 / Grey",
            sku: "J1",
            quantity: 2,
            currentQuantity: 1,
            product: { id: "gid://shopify/Product/5", productType: "Bed Sheets" },
            variant: { id: "gid://shopify/ProductVariant/6" },
            originalUnitPriceSet: { shopMoney: { amount: "1750.0" } },
          },
        ],
      },
    });
    expect(m?.order.shopify_order_id).toBe("123");
    expect(m?.order.shopify_customer_id).toBe("77");
    expect(m?.order.phone).toBe("01001234567");
    expect(m?.order.email).toBe("a@b.com");
    expect(m?.order.total_price).toBe(3500);
    expect(m?.order.discount_codes).toEqual(["WELCOME"]);
    expect(m?.items[0]).toMatchObject({
      shopify_line_item_id: "9",
      quantity: 2,
      current_quantity: 1,
      unit_price: 1750,
    });
  });
  it("guest order without customer or phone stays unidentified", () => {
    const m = mapShopifyOrder({ id: "gid://shopify/Order/5", createdAt: "2025-01-01T00:00:00Z" });
    expect(m?.order.shopify_customer_id).toBeNull();
    expect(m?.order.phone).toBeNull();
    expect(m?.items).toEqual([]);
  });
  it("skips nodes without id", () => {
    expect(mapShopifyOrder({})).toBeNull();
  });
});
