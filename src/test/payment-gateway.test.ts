import { describe, expect, it } from "vitest";
import {
  derivePaymentGateway,
  legacyPaymentGateway,
  usesTransactionGateway,
} from "../lib/payment-gateway";

const KASHIER = "Pay with Card, Wallet and Installment via Kashier";
const COD = "Cash on Delivery (COD)";

describe("payment gateway derivation", () => {
  it("uses the successful method, not earlier failed attempts (order #6391)", () => {
    const txs = [
      { gateway: KASHIER, kind: "sale", status: "error", amount: "3485.00", created_at: "2026-12-01T18:10:00Z" },
      { gateway: KASHIER, kind: "sale", status: "error", amount: "3485.00", created_at: "2026-12-01T18:12:00Z" },
      { gateway: KASHIER, kind: "sale", status: "error", amount: "3485.00", created_at: "2026-12-01T18:14:00Z" },
      { gateway: COD, kind: "sale", status: "pending", amount: "3485.00", created_at: "2026-12-01T18:16:00Z" },
      { gateway: COD, kind: "sale", status: "success", amount: "3485.00", created_at: "2026-12-02T21:37:00Z" },
    ];
    expect(derivePaymentGateway([KASHIER, COD], txs)).toBe(COD);
  });

  it("picks the gateway with the largest successful amount", () => {
    const txs = [
      { gateway: COD, kind: "sale", status: "success", amount: "500" },
      { gateway: KASHIER, kind: "capture", status: "success", amount: "3000" },
      { gateway: KASHIER, kind: "authorization", status: "success", amount: "3000" },
    ];
    expect(derivePaymentGateway([COD, KASHIER], txs)).toBe(KASHIER);
  });

  it("does not double count an authorization and its capture", () => {
    const txs = [
      { gateway: KASHIER, kind: "authorization", status: "success", amount: "600" },
      { gateway: KASHIER, kind: "capture", status: "success", amount: "600" },
      { gateway: COD, kind: "sale", status: "success", amount: "1000" },
    ];
    expect(derivePaymentGateway([KASHIER, COD], txs)).toBe(COD);
  });

  it("falls back to the latest pending sale when nothing succeeded", () => {
    const txs = [
      { gateway: KASHIER, kind: "sale", status: "error", amount: "100", created_at: "2026-12-01T10:00:00Z" },
      { gateway: COD, kind: "sale", status: "pending", amount: "100", created_at: "2026-12-01T10:05:00Z" },
    ];
    expect(derivePaymentGateway([KASHIER, COD], txs)).toBe(COD);
  });

  it("falls back to the last listed method when transactions are unavailable or unhelpful", () => {
    expect(derivePaymentGateway([KASHIER, COD], null)).toBe(COD);
    expect(derivePaymentGateway([KASHIER, COD], [])).toBe(COD);
    expect(
      derivePaymentGateway([KASHIER, COD], [{ gateway: KASHIER, kind: "sale", status: "error", amount: "1" }]),
    ).toBe(COD);
  });

  it("only applies to multi-method orders created from December 2026", () => {
    expect(usesTransactionGateway({ created_at: "2026-12-01T20:16:27+02:00", payment_gateway_names: [KASHIER, COD] })).toBe(true);
    expect(usesTransactionGateway({ created_at: "2026-11-30T20:16:27+02:00", payment_gateway_names: [KASHIER, COD] })).toBe(false);
    expect(usesTransactionGateway({ created_at: "2026-12-05T10:00:00+02:00", payment_gateway_names: [KASHIER] })).toBe(false);
  });

  it("keeps today's behaviour for single-method orders", () => {
    expect(legacyPaymentGateway({ payment_gateway_names: [KASHIER] })).toBe(KASHIER);
    expect(legacyPaymentGateway({ gateway: COD, payment_gateway_names: [KASHIER] })).toBe(COD);
    expect(legacyPaymentGateway({})).toBeNull();
  });
});
