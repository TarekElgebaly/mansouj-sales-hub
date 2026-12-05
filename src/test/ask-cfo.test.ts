import { describe, expect, it } from "vitest";
import { applyAccountingRules, composeAnswer, parseIntent, parsePeriod } from "../lib/ask-cfo";

const summary: any = {
  sales_by_order_date: { orders: 10, cancelled_orders: 1, gross_sales: 100000, shopify_current_total: 90000 },
  costs_by_order_date: { cogs: 40000, shipping: 2000, packaging: 1000, gateway_fees_estimate: 500 },
  operating_expenses: { recorded_expenses: 0, payroll_estimate: 10000 },
  data_quality: { months_without_any_expense: 1, orders_cost_missing: 0, orders_cost_estimated: 2 },
};

describe("Ask CFO", () => {
  it("net sales subtract money refunds and store credit, but not refunds of cancelled orders", () => {
    const f = applyAccountingRules(summary, [
      { amount_refunded: 3000, gateways: ["manual"], refunded_quantity: 1, order_status: "Delivered" },
      { amount_refunded: 2000, gateways: ["shopify_store_credit"], refunded_quantity: 1, order_status: "Delivered" },
      { amount_refunded: 700, gateways: ["Kashier"], refunded_quantity: 0, order_status: "Shipped" },
      { amount_refunded: 9999, gateways: ["Kashier"], refunded_quantity: 1, order_status: "Cancelled" },
    ]);
    expect(f).toMatchObject({ moneyRefunded: 3700, storeCredit: 2000, refundsWithoutItems: 700, netSales: 94300, grossProfit: 54300, contribution: 50800, netProfit: 40800, expensesIncomplete: true });
  });

  it("understands Egyptian Arabic and English questions", () => {
    const today = new Date("2026-12-05T10:00:00Z");
    expect(parseIntent("كسبنا كام الشهر ده؟")).toBe("profit");
    expect(parseIntent("Refunds in November")).toBe("refunds");
    expect(parseIntent("قيمة المخزون")).toBe("inventory");
    expect(parsePeriod("مبيعات الشهر اللي فات", today)).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(parsePeriod("profit in october", today)).toMatchObject({ from: "2026-10-01", to: "2026-10-31" });
    expect(parsePeriod("الربح", today)).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
  });

  it("flags provisional net profit when expenses are incomplete", () => {
    const f = applyAccountingRules(summary, []);
    const ar = composeAnswer("profit", f, parsePeriod("نوفمبر", new Date("2026-12-05")), "ar");
    expect(ar.join(" ")).toContain("مبدئي");
  });
});

import { detectProduct, parseAmount } from "../lib/ask-cfo";
describe("Ask CFO phase 03", () => {
  it("routes the owner's example questions", () => {
    expect(parseIntent("ليه أرباح الجيرسية قلت؟")).toBe("product");
    expect(detectProduct("ليه أرباح الجيرسية قلت؟")).toBe("jersey");
    expect(parseIntent("عندي كام فلوس في المخزون؟")).toBe("inventory");
    expect(parseIntent("إيه الفلوس اللي لسه متحصلتش؟")).toBe("receivables");
    expect(parseIntent("إيه المنتجات اللي محتاج أزود مخزونها؟")).toBe("reorder");
    expect(parseIntent("لو اشتريت بضاعة بـ300 ألف جنيه، السيولة هتكفي؟")).toBe("scenario");
    expect(parseIntent("إيه المشاكل المالية اللي محتاجة تدخلي النهارده؟")).toBe("issues");
    expect(parseIntent("طب والشهر اللي فات؟")).toBeNull(); // follow-up keeps the previous intent
    expect(parseAmount("لو اشتريت بضاعة بـ300 ألف جنيه")).toBe(300000);
    expect(parseAmount("if I buy 1.5 million")).toBe(1500000);
  });
});
