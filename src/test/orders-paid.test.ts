import { describe, expect, it } from "vitest";
import { archivedAtRangeUtc, isPaidOrder } from "../lib/orders-paid";

describe("Orders Paid", () => {
  it("includes non-cancelled Kashier orders", () => {
    expect(isPaidOrder({ order_status: "Delivered", payment_gateway: "Kashier" })).toBe(true);
  });

  it("still excludes cancelled orders regardless of payment gateway", () => {
    expect(isPaidOrder({ order_status: "Cancelled", payment_gateway: "Kashier" })).toBe(false);
    expect(isPaidOrder({ order_status: "Cancelled", payment_gateway: "Cash on Delivery" })).toBe(false);
  });

  it("retains the Cairo-aligned archive-date period", () => {
    expect(archivedAtRangeUtc("2026-12-02", "2026-12-02")).toEqual({
      gte: "2026-12-01T22:00:00.000Z",
      lt: "2026-12-02T22:00:00.000Z",
    });
  });
});