import { describe, expect, it } from "vitest";
import {
  MAX_ORDER_SYNC_ATTEMPTS,
  isDueForRetry,
  nextOrderSyncCursor,
  retryDelayMinutes,
  selectRetries,
} from "../lib/order-sync-checkpoint";
import { normalizeShopifyRefunds, summarizeRefunds } from "../lib/shopify-refunds";

describe("order sync checkpoint", () => {
  it("14. failed-order isolation: a run with a failed order still moves the checkpoint forward", () => {
    expect(
      nextOrderSyncCursor({
        cursorBefore: "2026-10-01T10:00:00Z",
        cursorAfter: "2026-12-04T12:30:00Z",
        completedAllPages: true,
      }),
    ).toBe("2026-12-04T12:30:00Z");
  });

  it("15. interrupted sync: a run that stopped mid-pages keeps the old checkpoint", () => {
    expect(
      nextOrderSyncCursor({
        cursorBefore: "2026-10-01T10:00:00Z",
        cursorAfter: "2026-12-04T12:30:00Z",
        completedAllPages: false,
      }),
    ).toBe("2026-10-01T10:00:00Z");
  });

  it("never moves the checkpoint backwards", () => {
    expect(
      nextOrderSyncCursor({
        cursorBefore: "2026-12-04T00:00:00Z",
        cursorAfter: "2026-12-01T00:00:00Z",
        completedAllPages: true,
      }),
    ).toBe("2026-12-04T00:00:00Z");
  });

  it("13. sync retry: backoff grows 5, 10, 20 … minutes and is capped at 12 hours", () => {
    expect([1, 2, 3, 4].map(retryDelayMinutes)).toEqual([5, 10, 20, 40]);
    expect(retryDelayMinutes(30)).toBe(720);
  });

  it("13b. a failed order is retried only when due, and parked after the attempt limit", () => {
    const now = "2026-12-05T10:00:00Z";
    expect(
      isDueForRetry(
        { shopify_order_id: "a", attempts: 1, last_failed_at: "2026-12-05T09:56:00Z" },
        now,
      ),
    ).toBe(false);
    expect(
      isDueForRetry(
        { shopify_order_id: "a", attempts: 1, last_failed_at: "2026-12-05T09:50:00Z" },
        now,
      ),
    ).toBe(true);
    expect(
      isDueForRetry(
        {
          shopify_order_id: "a",
          attempts: MAX_ORDER_SYNC_ATTEMPTS,
          last_failed_at: "2026-12-01T00:00:00Z",
        },
        now,
      ),
    ).toBe(false);
    expect(
      isDueForRetry(
        {
          shopify_order_id: "a",
          attempts: 1,
          last_failed_at: "2026-12-01T00:00:00Z",
          resolved_at: now,
        },
        now,
      ),
    ).toBe(false);
  });

  it("selects the oldest due failures first, up to the limit", () => {
    const rows = [3, 1, 2].map((d) => ({
      shopify_order_id: String(d),
      attempts: 1,
      last_failed_at: `2026-12-0${d}T00:00:00Z`,
    }));
    expect(selectRetries(rows, "2026-12-05T00:00:00Z", 2).map((r) => r.shopify_order_id)).toEqual([
      "1",
      "2",
    ]);
  });
});

describe("refund normalization", () => {
  it("dedupes a refund listed twice and counts only successful refund transactions", () => {
    const r = {
      id: 1,
      processed_at: "2026-11-01T00:00:00Z",
      transactions: [
        { id: 11, kind: "refund", status: "success", amount: "100.50" },
        { id: 12, kind: "refund", status: "pending", amount: "50" },
        { id: 13, kind: "sale", status: "success", amount: "999" },
      ],
      refund_line_items: [
        { line_item_id: 5, quantity: 2, restock_type: "no_restock", subtotal: "100.5" },
      ],
    };
    const out = normalizeShopifyRefunds("9", [r, r]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      amount_refunded: 100.5,
      amount_pending_or_failed: 50,
      refunded_quantity: 2,
      restocked_quantity: 0,
    });
  });

  it("classifies refund status from Shopify's financial status first, then from money", () => {
    expect(summarizeRefunds([], 1000, "refunded").refund_status).toBe("full");
    expect(summarizeRefunds([], 1000, "paid").refund_status).toBe("none");
    const half = normalizeShopifyRefunds("9", [
      { id: 2, transactions: [{ kind: "refund", status: "success", amount: "500" }] },
    ]);
    expect(summarizeRefunds(half, 1000, "paid")).toMatchObject({
      refund_status: "partial",
      total_refunded: 500,
    });
  });
});
