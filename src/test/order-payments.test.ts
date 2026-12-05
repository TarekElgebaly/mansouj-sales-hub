import { describe, expect, it } from "vitest";
import { collectionEvents, normalizePaymentTransactions } from "@/lib/order-payments";

// Order #6334 as returned by Shopify (2026-12-05).
const gql = [
  {
    id: "gid://shopify/OrderTransaction/20992937427197",
    kind: "SALE",
    status: "PENDING",
    gateway: "Cash on Delivery (COD)",
    processedAt: "2026-11-25T15:00:32Z",
    amountSet: { shopMoney: { amount: "16955.0" } },
  },
  {
    id: "gid://shopify/OrderTransaction/21023034867965",
    kind: "SALE",
    status: "SUCCESS",
    gateway: "Cash on Delivery (COD)",
    processedAt: "2026-11-29T18:21:38Z",
    amountSet: { shopMoney: { amount: "16955.0" } },
    parentTransaction: { id: "gid://shopify/OrderTransaction/20992937427197" },
  },
  {
    id: "gid://shopify/OrderTransaction/21036788515069",
    kind: "SALE",
    status: "SUCCESS",
    gateway: "Cash on Delivery (COD)",
    processedAt: "2026-12-01T13:46:29Z",
    amountSet: { shopMoney: { amount: "2790.0" } },
  },
];

describe("order payment events", () => {
  it("normalizes GraphQL and REST transactions to the same stable ids", () => {
    const a = normalizePaymentTransactions("o1", "19055850750205", gql);
    const b = normalizePaymentTransactions("o1", "19055850750205", [
      {
        id: 21036788515069,
        kind: "sale",
        status: "success",
        gateway: "Cash on Delivery (COD)",
        amount: "2790.00",
        processed_at: "2026-12-01T15:46:29+02:00",
      },
    ]);
    expect(a.map((r) => r.shopify_transaction_id)).toEqual([
      "20992937427197",
      "21023034867965",
      "21036788515069",
    ]);
    expect(a[1]).toMatchObject({
      kind: "sale",
      status: "success",
      amount: 16955,
      parent_transaction_id: "20992937427197",
    });
    expect(b[0].shopify_transaction_id).toBe("21036788515069");
  });

  it("#6334: original payment stays in November, the extra payment goes to December", () => {
    const rows = normalizePaymentTransactions("o1", "x", gql);
    const ev = collectionEvents(rows, [{ amount: 0, processed_at: "2026-11-26T12:12:52Z" }]);
    expect(ev).toEqual([
      { date: "2026-11-29", amount: 16955, kind: "payment" },
      { date: "2026-12-01", amount: 2790, kind: "payment" },
    ]);
  });

  it("re-syncing the same transactions cannot add cash twice", () => {
    const rows = normalizePaymentTransactions("o1", "x", [...gql, ...gql]);
    const unique = new Map(rows.map((r) => [r.shopify_transaction_id, r]));
    const ev = collectionEvents([...unique.values()], []);
    expect(ev.reduce((s, e) => s + e.amount, 0)).toBe(19745);
  });

  it("exchange with no price difference creates no cash; refunds count only after payment, store credit never", () => {
    const rows = normalizePaymentTransactions("o1", "x", gql.slice(0, 2));
    const ev = collectionEvents(rows, [
      { amount: 500, processed_at: "2026-11-27T10:00:00Z" }, // before payment: reduced what was collected
      { amount: 1000, processed_at: "2026-12-03T10:00:00Z" },
      { amount: 700, processed_at: "2026-12-04T10:00:00Z", store_credit: true },
    ]);
    expect(ev).toEqual([
      { date: "2026-11-29", amount: 16955, kind: "payment" },
      { date: "2026-12-03", amount: -1000, kind: "refund" },
    ]);
  });

  it("pending or failed payments are not collected", () => {
    expect(collectionEvents(normalizePaymentTransactions("o1", "x", gql.slice(0, 1)), [])).toEqual(
      [],
    );
  });
});
