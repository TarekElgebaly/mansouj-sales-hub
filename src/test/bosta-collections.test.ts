import { describe, expect, it } from "vitest";
import { matchDelivery, pickBySkus, terminalAt, walletInfo, type MatchOrder } from "@/lib/bosta";

const delivered = {
  trackingNumber: "1823017847",
  state: { code: 45, deliveryTime: "2026-12-09T11:34:41.341Z" },
  createdAt: "Mon Dec 07 2026 18:37:00 GMT+0000 (Coordinated Universal Time)",
  cod: 5695,
  wallet: {
    cashCycle: {
      cod: 5695,
      bosta_fees: "237.01",
      deposited_amt: "5457.99",
      deposited_at: "2026-12-09T18:40:49.000Z",
      shipping_fees: "97",
      collection_fees: "36.95",
      vat: "29.11",
      insurance_fees: "10",
      expedite_fees: "56.95",
      opening_package_fees: "7",
      cod_fees: "0",
    },
    cashout: {
      transaction_id: "ABC123",
      transaction_date: "2026-12-10T00:00:00.000Z",
      amount: "14360.50",
    },
  },
  receiver: { phone: "+201001234567" },
};

describe("Bosta collections helpers", () => {
  it("reads COD, actual fees, Bosta net and the cashout", () => {
    const w = walletInfo(delivered);
    expect(w.cod).toBe(5695);
    expect(w.fees).toBe(237.01);
    expect(w.wallet_net).toBe(5457.99);
    expect(w.cashout_ref).toBe("ABC123");
    expect(w.cashout_date).toBe("2026-12-10");
    expect(w.cashout_amount).toBe(14360.5);
    expect(w.fee_breakdown).toMatchObject({ shipping_fees: 97, vat: 29.11, insurance_fees: 10 });
    expect(w.fee_breakdown).not.toHaveProperty("cod_fees");
  });

  it("fees stay null (estimated) until Bosta settles; no cashout yet", () => {
    const w = walletInfo({ cod: 7000, wallet: { cashout: { next_cashout_date: null } } });
    expect(w.fees).toBeNull();
    expect(w.cashout_ref).toBeNull();
    expect(w.cod).toBe(7000);
  });

  it("refused shipment: no COD, fee and negative net", () => {
    const w = walletInfo({
      state: { code: 46, lastExceptionCode: 8 },
      wallet: { cashCycle: { cod: 0, bosta_fees: 164.16, deposited_amt: -164.16 } },
    });
    expect(w.cod).toBe(0);
    expect(w.fees).toBe(164.16);
    expect(w.wallet_net).toBe(-164.16);
  });

  it("terminal time only for finished deliveries", () => {
    expect(terminalAt(delivered)).toBe("2026-12-09T11:34:41.341Z");
    expect(terminalAt({ state: { code: 24 }, updatedAt: "2026-12-09T10:00:00Z" })).toBeNull();
    expect(
      terminalAt({
        state: { code: 46, returnedToBusiness: "2026-12-10T08:00:00Z" },
        updatedAt: "2026-12-11T00:00:00Z",
      }),
    ).toBe("2026-12-10T08:00:00.000Z");
  });

  const orders: MatchOrder[] = [
    {
      id: "o1",
      order_number: "#6420",
      phone: "01001234567",
      second_phone: null,
      order_date: "2026-12-06",
    },
    {
      id: "o2",
      order_number: "#6100",
      phone: "01001234567",
      second_phone: null,
      order_date: "2026-10-01",
    },
    {
      id: "o3",
      order_number: "#6421",
      phone: "01119998888",
      second_phone: null,
      order_date: "2026-12-06",
    },
  ];

  it("links by phone only when exactly one order in the window", () => {
    const m = matchDelivery(delivered, orders, new Set());
    expect(m.status).toBe("linked");
    expect(m.order?.order_number).toBe("#6420");
  });

  it("never guesses: two candidate orders → ambiguous", () => {
    const two = [
      ...orders,
      { ...orders[0], id: "o4", order_number: "#6422", order_date: "2026-12-07" },
    ];
    expect(matchDelivery(delivered, two, new Set()).status).toBe("ambiguous");
  });

  it("an order already tied to another shipment is not reused", () => {
    expect(matchDelivery(delivered, orders, new Set(["o1"])).status).toBe("unmatched");
  });

  it("business reference wins", () => {
    const m = matchDelivery({ ...delivered, businessReference: "6421" }, orders, new Set());
    expect(m.order?.id).toBe("o3");
    expect(m.by).toBe("reference");
  });

  it("no phone → unmatched", () => {
    expect(matchDelivery({ createdAt: delivered.createdAt }, orders, new Set()).status).toBe(
      "unmatched",
    );
  });

  it("same customer, several orders: the products decide (Nevine: #6415 not #6359)", () => {
    const c: MatchOrder[] = [
      { id: "a", order_number: "#6415", phone: null, second_phone: null, order_date: "2026-12-08" },
      { id: "b", order_number: "#6359", phone: null, second_phone: null, order_date: "2026-11-27" },
    ];
    const items = {
      a: [
        { sku: "JER - GR120", quantity: 2 },
        { sku: "Duvet-220", quantity: 1 },
      ],
      b: [
        { sku: "JER - OF160", quantity: 2 },
        { sku: "Duvet-240", quantity: 1 },
      ],
    };
    expect(pickBySkus("JER-GR120*2, DUVET-220", c, items)?.order_number).toBe("#6415");
    // dash-joined description (Wafaa #6366); zero-quantity lines are ignored
    const w = [
      { id: "w", order_number: "#6366", phone: null, second_phone: null, order_date: "2026-11-28" },
    ];
    expect(
      pickBySkus("SAT400- OF180-TA5-JER - GR180", w, {
        w: [
          { sku: "SAT400- OF180", quantity: 1 },
          { sku: "TA5", quantity: 1 },
          { sku: "JER - GR180", quantity: 1 },
          { sku: "TA28", quantity: 0 },
        ],
      })?.order_number,
    ).toBe("#6366");
    // vague description: stays for the owner
    expect(pickBySkus("ta7", c, items)).toBeNull();
  });
});

import { parseTransferReceipt } from "@/lib/bosta";
describe("Bosta transfer receipt", () => {
  it("THUCOD10DEC26: amount, pickup fees, no bank details", () => {
    const r = parseTransferReceipt({
      data: {
        transaction_id: "THUCOD10DEC26",
        receiptData: {
          cash_collection_cycle: { amount: 7000, category: 0, number_of_orders: 3 },
          bosta_fees_cycle: { amount: 686.28, category: 1, number_of_orders: 3 },
          compensation: {},
          pickup_fees: { category: 13, number_of_orders: "2", amount: "70.00" },
        },
        payoutIdentifier: "1000xxxx",
        beneficiaryName: "x",
        transactionDate: "2026-12-10T00:00:00.000Z",
        amount: 6243.72,
      },
    });
    expect(r).toMatchObject({
      reference: "THUCOD10DEC26",
      date: "2026-12-10",
      amount: 6243.72,
      collected: 7000,
      bosta_fees: 686.28,
      pickup_fees: 70,
      other_charges: 0,
      consistent: true,
    });
    expect(JSON.stringify(r)).not.toContain("1000xxxx");
  });
  it("flags a receipt whose lines don't explain the amount", () => {
    const r = parseTransferReceipt({
      data: {
        transaction_id: "X",
        amount: 100,
        receiptData: { cash_collection_cycle: { amount: 300 } },
      },
    });
    expect(r?.consistent).toBe(false);
  });
});
