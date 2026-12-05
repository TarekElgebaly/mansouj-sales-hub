import { describe, expect, it } from "vitest";
import { invoiceChecks, matchLine, type InventoryRow } from "@/lib/supplier-invoice.server";
import { bucketObligations, checkAllocations, normKey } from "@/lib/supplier-utils";

const inv: InventoryRow[] = [
  {
    sku: "SH-160-WHT",
    product_name: "Cotton Sheet Set",
    variant_name: "160 / White",
    size: "160",
    color: "White",
    inventory_item_id: "1",
    shopify_variant_id: "11",
    shopify_product_type: "Sheets",
  },
  {
    sku: "SH-180-WHT",
    product_name: "Cotton Sheet Set",
    variant_name: "180 / White",
    size: "180",
    color: "White",
    inventory_item_id: "2",
    shopify_variant_id: "22",
    shopify_product_type: "Sheets",
  },
];

describe("supplier invoice matching", () => {
  it("uses remembered supplier mapping first", () => {
    const map = new Map([
      [normKey("ملاية قطن ١٦٠ ابيض"), { sku: "SH-160-WHT", inventory_item_id: "1" }],
    ]);
    expect(matchLine({ description: "ملاية قطن ١٦٠ ابيض" }, inv, map)).toMatchObject({
      status: "matched",
      sku: "SH-160-WHT",
      via: "supplier_mapping",
    });
  });
  it("matches exact SKU ignoring punctuation", () => {
    expect(matchLine({ sku: "sh 180 wht" }, inv, new Map())).toMatchObject({
      status: "matched",
      sku: "SH-180-WHT",
    });
  });
  it("never auto-matches by name: returns candidates for review", () => {
    const m = matchLine({ description: "Cotton sheet set white", size: "180" }, inv, new Map());
    expect(m.status).toBe("ambiguous");
    expect(m.sku).toBeNull();
    expect(m.candidates[0].sku).toBe("SH-180-WHT");
  });
  it("unmatched when nothing is similar", () => {
    expect(matchLine({ description: "zzz" }, inv, new Map()).status).toBe("unmatched");
  });
});

describe("invoice checks", () => {
  it("flags missing data and totals that do not add up", () => {
    const r = invoiceChecks({
      total: 1000,
      lines: [
        { quantity: 2, unit_cost: 300, line_total: 600 },
        { quantity: null, unit_cost: 100, line_total: 100 },
      ],
    });
    expect(r.issues).toContain("missing invoice number");
    expect(r.issues.some((i) => i.includes("line 2: missing quantity"))).toBe(true);
    expect(r.issues.some((i) => i.includes("≠ total"))).toBe(true);
  });
  it("passes a consistent invoice", () => {
    const r = invoiceChecks({
      invoice_number: "7",
      invoice_date: "2026-12-01",
      subtotal: 600,
      discount_total: 50,
      tax_total: 0,
      total: 550,
      lines: [{ quantity: 2, unit_cost: 300, line_total: 600 }],
    });
    expect(r.issues).toEqual([]);
  });
});

describe("payables helpers", () => {
  it("buckets obligations once each, overdue separately", () => {
    const b = bucketObligations(
      [
        { due_date: "2026-12-01", amount: 100 },
        { due_date: "2026-12-08", amount: 200 },
        { due_date: "2026-12-30", amount: 300 },
        { due_date: null, amount: 50 },
      ],
      "2026-12-05",
    );
    expect(b.overdue).toBe(100);
    expect(b.no_due_date).toBe(50);
    expect(b.horizons.find((h) => h.days === 7)?.amount).toBe(200);
    expect(b.horizons.find((h) => h.days === 30)?.amount).toBe(500);
  });
  it("rejects over-allocation", () => {
    expect(
      checkAllocations(1000, [
        { open: 600, amount: 600 },
        { open: 300, amount: 300 },
      ]),
    ).toEqual([]);
    expect(checkAllocations(500, [{ open: 600, amount: 600 }]).length).toBeGreaterThan(0);
    expect(checkAllocations(1000, [{ open: 200, amount: 300 }]).length).toBeGreaterThan(0);
  });
});
