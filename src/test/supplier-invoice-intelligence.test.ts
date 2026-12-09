import { describe, expect, it, vi } from "vitest";
import {
  applySizeRule,
  matchLine,
  normSize,
  priceFlags,
  splitInvoices,
  type SizeRule,
} from "@/lib/supplier-invoice.server";
import { applyCorrections, totals } from "@/lib/purchase-draft.server";
import { purchasePdf, purchaseSheets, docFromAction } from "@/lib/purchase-docs";

/* eslint-disable @typescript-eslint/no-explicit-any */
// Shopify push is mocked: tests never touch real stock.
const pushed: string[] = [];
const counts: any[] = [];
vi.mock("@/lib/receipt-push.server", () => ({
  setShopifyStock: vi.fn(async (_db: any, items: any[]) => {
    counts.push(items);
    return { ok: true, results: items.map((i) => ({ sku: i.sku, before: 10, counted: i.counted, after: i.counted, status: "verified" })) };
  }),
  pushReceiptToShopify: vi.fn(async (db: any, receiptId: string) => {
    pushed.push(receiptId);
    const lines = db._t.fin_inventory_receipt_lines.filter((l: any) => l.receipt_id === receiptId);
    return {
      ok: true,
      results: lines.map((l: any) => {
        const inv = db._t.inventory.find((i: any) => i.sku === l.sku);
        return { sku: l.sku, status: "adjusted", quantity: l.quantity, shopify_delta: l.quantity, available_after: inv.available_quantity + l.quantity };
      }),
    };
  }),
}));
const { executeAction, proposeAction } = await import("@/lib/cfo-actions.server");

// ---------------------------------------------------------------- fixtures
const CLOUDY = "sup-cloudy";
const RULES: SizeRule[] = [
  { product_keyword: "ميكروفايبر", from_size: "240x260", sku: "Duvet-240" },
  { product_keyword: "ميكروفايبر", from_size: "250x270", sku: "Duvet-240" },
  { product_keyword: "ميكروفايبر", from_size: "230x250", sku: "Duvet-220" },
  { product_keyword: "ميكروفايبر", from_size: "190x250", sku: "Duvet-180" },
  { product_keyword: "ريش", from_size: null, sku: "Duvet-F240" },
];
const inv = (sku: string, size: string, stock: number, cost: number, name: string) => ({
  sku, size, variant_name: size, product_name: name, inventory_item_id: `ii-${sku}`, shopify_variant_id: `v-${sku}`,
  shopify_product_type: "Duvet", available_quantity: stock, current_inventory: stock, cost_price: cost, is_shopify_stale: false, color: null,
});
const MF = "Luxury Hotel Microfiber Duvet";
const INVENTORY = [
  inv("Duvet-240", "240*260", -5, 2950, MF),
  inv("Duvet-220", "220*240", 0, 2750, MF),
  inv("Duvet-180", "180*240", 1, 2450, MF),
  inv("Duvet-F240", "240*260", 10, 5796, "Luxury Hotel Feather Duvet"),
  inv("Duvet-F220", "220*240", 5, 5000, "Luxury Hotel Feather Duvet"),
  { ...inv("Duvet-240", "old", 0, 0, MF), is_shopify_stale: true }, // stale row keeps the SKU
];
// Lines as transcribed from the Cloudy file (the large size appears twice, at two prices).
const CLOUDY_LINES = [
  { description: "لحاف ميكروفايبر", size: "240*260", quantity: 12, unit_cost: 2950 },
  { description: "لحاف ميكروفايبر", size: "250×270", quantity: 8, unit_cost: 3245 },
  { description: "لحاف ميكروفايبر", size: "230*250", quantity: 15, unit_cost: 2750 },
  { description: "لحاف ميكروفايبر", size: "190 x 250", quantity: 15, unit_cost: 2450 },
  { description: "لحاف ريش", size: "250*270", quantity: 5, unit_cost: 5796 },
];

describe("supplier invoice intelligence", () => {
  it("normalizes printed sizes", () => {
    expect(normSize("250*270")).toBe("250x270");
    expect(normSize("250 × 270")).toBe("250x270");
    expect(normSize("٢٥٠*٢٧٠")).toBe("250x270");
    expect(normSize("لحاف")).toBeNull();
  });

  it("maps every Cloudy line to a verified Mansouj SKU with the approved size rules", () => {
    const live = INVENTORY.filter((i) => !i.is_shopify_stale) as any;
    const got = CLOUDY_LINES.map((l) => matchLine(l, live, new Map(), RULES));
    expect(got.map((g) => [g.status, g.sku, g.via])).toEqual([
      ["matched", "Duvet-240", "size_rule"],
      ["matched", "Duvet-240", "size_rule"],
      ["matched", "Duvet-220", "size_rule"],
      ["matched", "Duvet-180", "size_rule"],
      ["matched", "Duvet-F240", "size_rule"],
    ]);
    // an unknown size is never guessed
    expect(applySizeRule({ description: "لحاف ميكروفايبر", size: "200*200" }, RULES)).toBeNull();
  });

  it("remembered wording uses the printed size, and size rules win over old wording memory", () => {
    const live = INVENTORY.filter((i) => !i.is_shopify_stale) as any;
    const map = new Map([
      ["لحاف ميكروفايبر 230x250", { sku: "Duvet-220", inventory_item_id: null }],
      ["لحاف ميكروفايبر", { sku: "Duvet-180", inventory_item_id: null }], // old size-less memory
    ]);
    expect(matchLine(CLOUDY_LINES[2], live, map).sku).toBe("Duvet-220");
    expect(matchLine(CLOUDY_LINES[0], live, map, RULES).sku).toBe("Duvet-240");
  });

  it("does not trust a rule whose SKU is not exactly one live variant", () => {
    const m = matchLine(CLOUDY_LINES[0], [] as any, new Map(), RULES);
    expect(m.status).toBe("ambiguous");
    expect(m.sku).toBeNull();
  });

  it("acceptance: approved 3,097 + consolidation gives 55 units / EGP 168,920", () => {
    const draft = CLOUDY_LINES.map((l, i) => ({
      id: `L${i + 1}`, line_no: i + 1, supplier_description: l.description,
      sku: ["Duvet-240", "Duvet-240", "Duvet-220", "Duvet-180", "Duvet-F240"][i],
      quantity: l.quantity, unit_cost: l.unit_cost, line_total: l.quantity * l.unit_cost,
    }));
    const { lines, errors } = applyCorrections(draft, [
      { line_no: 1, unit_cost: 3097 },
      { line_no: 2, unit_cost: 3097 },
    ]);
    expect(errors).toEqual([]);
    expect(lines.map((l) => [l.sku, l.quantity, l.unit_cost, l.line_total])).toEqual([
      ["Duvet-240", 20, 3097, 61940],
      ["Duvet-220", 15, 2750, 41250],
      ["Duvet-180", 15, 2450, 36750],
      ["Duvet-F240", 5, 5796, 28980],
    ]);
    expect(totals(lines)).toEqual({ quantity: 55, value: 168920 });
    // without the owner's correction the two prices stay as two lines (never merged silently)
    expect(applyCorrections(draft, []).lines.filter((l) => l.sku === "Duvet-240")).toHaveLength(2);
  });

  it("flags price differences against approved and last prices, without changing them", () => {
    const f = priceFlags(
      [{ sku: "Duvet-240", unit_cost: 3245 }, { sku: "Duvet-220", unit_cost: 2750 }, { sku: "Duvet-180", unit_cost: 2500 }],
      new Map([["Duvet-240", 3097]]),
      new Map([["Duvet-240", 2950], ["Duvet-220", 2750], ["Duvet-180", 2450]]),
    );
    expect(f.map((x) => [x.sku, x.kind, x.reference])).toEqual([
      ["Duvet-240", "differs_from_approved", 3097],
      ["Duvet-240", "increase", 2950],
      ["Duvet-180", "increase", 2450],
    ]);
  });

  it("splits several invoices in one file and keeps the legacy single-invoice shape", () => {
    const multi = splitInvoices({ invoices: [{ invoice_number: "500", lines: [] }, { invoice_number: "502", supplier_name: "كلاودي" }], supplier_name: "Cloudy" });
    expect(multi.map((i) => [i.invoice_number, i.supplier_name])).toEqual([["500", "Cloudy"], ["502", "كلاودي"]]);
    expect(splitInvoices({ invoice_number: "9", lines: [] })).toHaveLength(1);
  });

  it("builds a valid PDF and Excel rows for the corrected invoice", () => {
    const action = { status: "proposed", params: {
      supplier_name: "Cloudy", invoice_number: "502", date: "2026-12-09", amount: 168920, payment: { mode: "credit", paid: 0 },
      lines: [{ sku: "Duvet-240", product_name: MF, mansouj_size: "240*260", quantity: 20, unit_cost: 3097, line_total: 61940 }],
    } };
    const pdf = new TextDecoder().decode(purchasePdf(docFromAction(action)));
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("(Duvet-240)");
    expect(pdf).toContain("(61,940)");
    const off = Number(pdf.match(/startxref\n(\d+)/)![1]);
    expect(pdf.slice(off, off + 4)).toBe("xref");
    const rows = purchaseSheets(docFromAction(action))[0].rows;
    expect(rows.at(-1)).toMatchObject({ Quantity: 20, "Line total": 61940 });
  });
});

// ---------------------------------------------------------------- action flow
const DEFAULTS: Record<string, Record<string, unknown>> = {
  fin_inventory_receipt_lines: { shopify_status: "pending" },
};
const NOT_NULL: Record<string, string[]> = { fin_inventory_receipt_lines: ["shopify_status"] };
function fakeDb(seed: Record<string, any[]>) {
  const t: Record<string, any[]> = JSON.parse(JSON.stringify(seed));
  let n = 0;
  const builder = (table: string) => {
    t[table] ??= [];
    const filters: Array<(r: any) => boolean> = [];
    let op: "select" | "insert" | "update" | "delete" | "upsert" = "select";
    let payload: any = null, conflict: string[] = [];
    let single = false, maybe = false, lim = Infinity;
    const run = () => {
      let res = t[table].filter((r) => filters.every((f) => f(r)));
      if (op === "insert") {
        // like PostgREST: a bulk insert uses the union of keys; a key missing in one row is NULL
        // there (column defaults apply only when no row has the key), then NOT NULL is checked
        const rows = Array.isArray(payload) ? payload : [payload];
        const keys = Array.from(new Set(rows.flatMap((r: any) => Object.keys(r))));
        const items = rows.map((p: any) => {
          const row: any = { id: `id${++n}` };
          for (const k of keys) row[k] = k in p ? p[k] : null;
          for (const [k, v] of Object.entries(DEFAULTS[table] ?? {})) if (!keys.includes(k)) row[k] = v;
          return row;
        });
        const bad = (NOT_NULL[table] ?? []).find((k) => items.some((r: any) => r[k] == null));
        if (bad) return { data: null, error: { message: `null value in column "${bad}" of relation "${table}" violates not-null constraint` } };
        t[table].push(...items);
        res = items;
      } else if (op === "upsert") {
        res = (Array.isArray(payload) ? payload : [payload]).map((p: any) => {
          const hit = t[table].find((r) => conflict.every((k) => r[k] === p[k]));
          if (hit) return Object.assign(hit, p);
          const row = { id: `id${++n}`, ...p };
          t[table].push(row);
          return row;
        });
      } else if (op === "update") res.forEach((r) => Object.assign(r, payload));
      else if (op === "delete") t[table] = t[table].filter((r) => !res.includes(r));
      res = res.slice(0, lim);
      if (single && !res.length) return { data: null, error: { message: "no rows" } };
      return { data: single || maybe ? res[0] ?? null : res, error: null };
    };
    const q: any = {
      select: () => q, order: () => q,
      eq: (k: string, v: any) => (filters.push((r) => r[k] === v), q),
      neq: (k: string, v: any) => (filters.push((r) => r[k] !== v), q),
      in: (k: string, v: any[]) => (filters.push((r) => v.includes(r[k])), q),
      ilike: (k: string, v: string) => (filters.push((r) => String(r[k] ?? "").toLowerCase() === v.toLowerCase()), q),
      limit: (l: number) => ((lim = l), q),
      insert: (p: any) => ((op = "insert"), (payload = p), q),
      upsert: (p: any, o: any) => ((op = "upsert"), (payload = p), (conflict = String(o?.onConflict ?? "id").split(",")), q),
      update: (p: any) => ((op = "update"), (payload = p), q),
      delete: () => ((op = "delete"), q),
      single: () => ((single = true), q), maybeSingle: () => ((maybe = true), q),
      then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  };
  return { db: { from: builder, _t: t }, t };
}

const seed = () => ({
  fin_suppliers: [{ id: CLOUDY, name: "Cloudy", name_ar: "كلاودي", payment_terms_days: 0 }],
  fin_supplier_balances: [{ supplier_id: CLOUDY, balance_owed: 10000 }],
  fin_accounts: [{ id: "A", name: "الكاش · Cash in hand", kind: "cash", active: true }],
  fin_cash_ledger: [{ account_id: "A", amount: 100000 }],
  fin_supplier_approved_prices: [{ supplier_id: CLOUDY, sku: "Duvet-240", unit_cost: 3097 }],
  fin_purchase_cost_history: [{ sku: "Duvet-240", unit_cost: 2950, purchase_date: "2026-10-01" }],
  inventory: INVENTORY,
  fin_purchases: [
    { id: "P1", supplier: "Cloudy", supplier_id: CLOUDY, invoice_number: "502", purchase_date: "2026-12-08", amount: 170100, status: "draft",
      extraction: { raw: { total: 170100 }, issues: [], matched_via: Array(5).fill("size_rule") } },
  ],
  fin_purchase_lines: CLOUDY_LINES.map((l, i) => ({
    id: `L${i + 1}`, purchase_id: "P1", line_no: i + 1, supplier_description: l.description, size: l.size,
    sku: ["Duvet-240", "Duvet-240", "Duvet-220", "Duvet-180", "Duvet-F240"][i], inventory_item_id: null,
    quantity: l.quantity, unit_cost: l.unit_cost, line_total: l.quantity * l.unit_cost, discount: 0, tax: 0, match_status: "matched",
  })),
  fin_supplier_sku_map: [] as any[],
  fin_supplier_payments: [] as any[],
  fin_payment_allocations: [] as any[],
  fin_inventory_receipts: [] as any[],
  fin_inventory_receipt_lines: [] as any[],
  fin_supplier_size_rules: [] as any[],
  cfo_actions: [] as any[],
});
const CORRECT = [{ line_no: 1, unit_cost: 3097 }, { line_no: 2, unit_cost: 3097 }];

describe("post_purchase_draft (one approval card)", () => {
  it("previews the corrected Cloudy invoice and changes nothing before approval", async () => {
    const { db, t } = fakeDb(seed());
    const ctx = { db, admin: db, userId: "u1" };
    const p: any = await proposeAction(ctx, "post_purchase_draft", { purchase_id: "P1", corrections: CORRECT, receive: { now: true, push_to_shopify: true } }, "c1");
    expect(p.status).toBe("proposed");
    expect(p.preview.title).toContain("55 قطعة");
    expect(p.preview.title).toContain("168,920");
    expect(p.preview.impact[0]).toMatchObject({ before: 10000, after: 178920, change: 168920 });
    expect(p.preview.impact.find((i: any) => i.label.includes("Duvet-240"))).toMatchObject({ before: -5, after: 15 });
    expect(p.preview.warnings.join(" ")).toContain("170,100"); // printed total differs → flagged
    // nothing posted, no cash, no stock, draft untouched
    expect(t.fin_purchases[0].status).toBe("draft");
    expect(t.fin_purchase_lines).toHaveLength(5);
    expect(t.fin_inventory_receipts).toHaveLength(0);
    expect(pushed).toHaveLength(0);
    const again: any = await proposeAction(ctx, "post_purchase_draft", { purchase_id: "P1", corrections: CORRECT, receive: { now: true, push_to_shopify: true } }, "c1");
    expect(again.duplicate).toBe(true);
  });

  it("after approval: posts once, consolidates lines, remembers wording, records receipt and verifies Shopify", async () => {
    const { db, t } = fakeDb(seed());
    const ctx = { db, admin: db, userId: "u1" };
    const p: any = await proposeAction(ctx, "post_purchase_draft", {
      purchase_id: "P1", corrections: CORRECT, receive: { now: true, push_to_shopify: true },
      payment: { mode: "cash", paid_amount: 50000, account: "الكاش" },
    }, "c1");
    expect(p.preview.impact[1]).toMatchObject({ before: 100000, after: 50000, change: -50000 });
    const r1: any = await executeAction(ctx, p.action_id);
    const r2: any = await executeAction(ctx, p.action_id);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(false);
    expect(t.fin_purchases[0]).toMatchObject({ status: "open", amount: 168920, cfo_action_id: p.action_id });
    expect(t.fin_purchase_lines.map((l) => [l.sku, l.quantity, l.unit_cost, l.line_total])).toEqual([
      ["Duvet-240", 20, 3097, 61940], ["Duvet-220", 15, 2750, 41250], ["Duvet-180", 15, 2450, 36750], ["Duvet-F240", 5, 5796, 28980],
    ]);
    expect(t.fin_supplier_payments).toEqual([expect.objectContaining({ amount: 50000, method: "cash", status: "paid" })]);
    expect(t.fin_payment_allocations).toEqual([expect.objectContaining({ purchase_id: "P1", amount: 50000 })]);
    expect(t.fin_inventory_receipt_lines.map((l) => [l.sku, l.quantity])).toEqual([["Duvet-240", 20], ["Duvet-220", 15], ["Duvet-180", 15], ["Duvet-F240", 5]]);
    expect(r1.result.verification.every((v: any) => v.ok)).toBe(true);
    expect(r1.result.verification[0]).toMatchObject({ sku: "Duvet-240", expected_after: 15, shopify_after: 15 });
    // wording is remembered WITH the printed size, so one name in 4 sizes never collapses to one SKU
    expect(t.fin_supplier_sku_map.map((m) => [m.supplier_key, m.sku])).toEqual([
      ["لحاف ميكروفايبر 240x260", "Duvet-240"], ["لحاف ميكروفايبر 250x270", "Duvet-240"],
      ["لحاف ميكروفايبر 230x250", "Duvet-220"], ["لحاف ميكروفايبر 190x250", "Duvet-180"], ["لحاف ريش 250x270", "Duvet-F240"],
    ]);
    expect(t.fin_supplier_approved_prices).toHaveLength(1); // not remembered unless asked
    // re-proposing after posting is refused
    await expect(proposeAction(ctx, "post_purchase_draft", { purchase_id: "P1" }, "c1")).rejects.toThrow(/already open/);
  });

  it("on credit without receipt: no cash and no stock change", async () => {
    const { db, t } = fakeDb(seed());
    const ctx = { db, admin: db, userId: "u1" };
    const before = pushed.length;
    const p: any = await proposeAction(ctx, "post_purchase_draft", { purchase_id: "P1", corrections: CORRECT }, null);
    expect(p.preview.lines.join(" ")).toContain("آجل");
    await executeAction(ctx, p.action_id);
    expect(t.fin_supplier_payments).toHaveLength(0);
    expect(t.fin_inventory_receipts).toHaveLength(0);
    expect(pushed.length).toBe(before);
  });

  it("refuses unresolved SKUs and duplicate invoice numbers instead of guessing", async () => {
    const s = seed();
    (s.fin_purchase_lines[2] as any).sku = null;
    const { db } = fakeDb(s);
    const ctx = { db, admin: db, userId: "u1" };
    await expect(proposeAction(ctx, "post_purchase_draft", { purchase_id: "P1" }, null)).rejects.toThrow(/no SKU/);
    await expect(proposeAction(ctx, "post_purchase_draft", { purchase_id: "P1", corrections: [{ line_no: 3, sku: "Duvet-999" }] }, null)).rejects.toThrow(/not exactly one live/);
    const s2 = seed();
    s2.fin_purchases.push({ ...s2.fin_purchases[0], id: "P0", status: "open" });
    const d2 = fakeDb(s2);
    await expect(proposeAction({ db: d2.db, admin: d2.db, userId: "u1" }, "post_purchase_draft", { purchase_id: "P1" }, null)).rejects.toThrow(/already exists/);
  });

  it("supplier_knowledge: remembers a size rule and an approved price, reversible", async () => {
    const { db, t } = fakeDb(seed());
    const ctx = { db, admin: db, userId: "u1" };
    const p: any = await proposeAction(ctx, "supplier_knowledge", {
      supplier: "كلاودي", size_rule: { product_keyword: "ميكروفايبر", from_size: "250*270", sku: "Duvet-240" },
      approved_price: { sku: "Duvet-220", unit_cost: 2800 },
    }, null);
    expect(t.fin_supplier_size_rules).toHaveLength(0);
    const r: any = await executeAction(ctx, p.action_id);
    expect(r.ok).toBe(true);
    expect(t.fin_supplier_size_rules[0]).toMatchObject({ from_size: "250x270", sku: "Duvet-240", to_size: "240x260" });
    expect(t.fin_supplier_approved_prices.find((x) => x.sku === "Duvet-220").unit_cost).toBe(2800);
    await expect(proposeAction(ctx, "supplier_knowledge", { supplier: "Cloudy", size_rule: { product_keyword: "ريش", sku: "Duvet-F999" } }, null)).rejects.toThrow(/live/);
  });
});

describe("stock_count", () => {
  it("previews the physical count and sets Shopify only after approval", async () => {
    const { db } = fakeDb(seed());
    const ctx = { db, admin: db, userId: "u1" };
    const p: any = await proposeAction(ctx, "stock_count", { counts: [{ sku: "Duvet-F240", counted: 6 }, { sku: "Duvet-F220", counted: 0 }] }, null);
    expect(p.preview.impact.map((i: any) => [i.before, i.after])).toEqual([[10, 6], [5, 0]]);
    expect(counts).toHaveLength(0);
    const r: any = await executeAction(ctx, p.action_id);
    expect(r.ok).toBe(true);
    expect(counts[0].map((i: any) => [i.sku, i.counted, i.inventory_item_id])).toEqual([["Duvet-F240", 6, "ii-Duvet-F240"], ["Duvet-F220", 0, "ii-Duvet-F220"]]);
    await expect(proposeAction(ctx, "stock_count", { counts: [{ sku: "Duvet-X", counted: 1 }] }, null)).rejects.toThrow(/live/);
    await expect(proposeAction(ctx, "stock_count", { counts: [{ sku: "Duvet-F240", counted: -1 }] }, null)).rejects.toThrow(/whole number/);
  });
});

describe("agent tool list", () => {
  it("every tool the model sees is a named function with an object schema", async () => {
    vi.doMock("@supabase/supabase-js", () => ({ createClient: () => ({}) }));
    const { CFO_TOOLS } = await import("@/lib/cfo-agent-tools.server");
    const { ACTION_TOOLS } = await import("@/lib/cfo-actions.server");
    const all = [...CFO_TOOLS, ...ACTION_TOOLS];
    for (let i = 0; i < all.length; i++) {
      const t: any = all[i];
      expect(t, `tool #${i}`).toBeTruthy();
      expect(t.name).toMatch(/^[a-z_]+$/);
      expect(t.parameters?.type).toBe("object");
    }
    expect(new Set(all.map((t: any) => t.name)).size).toBe(all.length);
  });
});

describe("one combined invoice from the 3 drafts of the real Cloudy file", () => {
  const draft = (id: string, num: string | null, total: number, lines: any[]) => ({
    purchase: { id, supplier: "Cloudy", supplier_id: CLOUDY, invoice_number: num, purchase_date: "2026-12-08", amount: total, status: "draft", extraction: { raw: { total }, issues: [] } },
    lines: lines.map((l, i) => ({
      id: `${id}-L${i + 1}`, purchase_id: id, line_no: i + 1, supplier_description: l[0], size: l[1], sku: l[2],
      quantity: l[3], unit_cost: l[4], line_total: l[3] * l[4], discount: 0, tax: 0, match_status: "matched",
    })),
  });
  const realSeed = () => {
    const s: any = seed();
    const ds = [
      draft("D0", null, 18000, [["لحاف ميكروفايبر مقاس 240*260", "240*260", "Duvet-240", 6, 3000]]),
      draft("D500", "500", 72338, [["لحاف ميكروفايبر مقاس 250*270", "250*270", "Duvet-240", 14, 3097], ["لحاف ريش طبيعي", null, "Duvet-F240", 5, 5796]]),
      draft("D502", "502", 78000, [["لحاف ميكروفايبر 230*250", "230*250", "Duvet-220", 15, 2750], ["لحاف ميكروفايبر مقاس 190*250", "190*250", "Duvet-180", 15, 2450]]),
    ];
    s.fin_purchases = ds.map((d) => d.purchase);
    s.fin_purchase_lines = ds.flatMap((d) => d.lines);
    return s;
  };
  const args = {
    purchase_id: "D0",
    merge_with: ["D500", "D502"],
    corrections: [{ purchase_id: "D0", line_no: 1, unit_cost: 3097 }],
    payment: { mode: "cheque", cheque_due_date: "2027-01-10" },
    receive: { now: true, push_to_shopify: true, skip_push_skus: ["Duvet-F240"] },
  };

  it("previews 55 units / EGP 168,920 as one invoice, feather not added to Shopify", async () => {
    const { db, t } = fakeDb(realSeed());
    const p: any = await proposeAction({ db, admin: db, userId: "u1" }, "post_purchase_draft", args, null);
    expect(p.preview.title).toContain("#500+502");
    expect(p.preview.title).toContain("55 قطعة");
    expect(p.preview.title).toContain("168,920");
    expect(p.preview.lines.join("\n")).toContain("Duvet-240 (240*260): 20 × 3,097 = 61,940");
    expect(p.preview.lines.join("\n")).toContain("ما عدا Duvet-F240");
    expect(p.preview.impact.map((i: any) => i.label).join(" ")).not.toContain("Duvet-F240");
    expect(p.preview.impact.find((i: any) => i.label.includes("Duvet-240"))).toMatchObject({ unit: "qty", before: -5, after: 15 });
    expect(t.fin_purchases.every((x) => x.status === "draft")).toBe(true);
  });

  it("after approval: one posted invoice, other drafts merged, cheque scheduled, feather receipt skipped", async () => {
    const { db, t } = fakeDb(realSeed());
    const ctx = { db, admin: db, userId: "u1" };
    const p: any = await proposeAction(ctx, "post_purchase_draft", args, null);
    const r: any = await executeAction(ctx, p.action_id);
    expect(r.ok).toBe(true);
    expect(t.fin_purchases.map((x) => [x.id, x.status, x.invoice_number])).toEqual([
      ["D0", "open", "500+502"], ["D500", "cancelled", "500"], ["D502", "cancelled", "502"],
    ]);
    expect(t.fin_purchases[0].amount).toBe(168920);
    const posted = t.fin_purchase_lines.filter((l) => l.purchase_id === "D0" && l.match_status === "approved");
    expect(posted.map((l) => [l.sku, l.quantity, l.line_total])).toEqual([
      ["Duvet-240", 20, 61940], ["Duvet-F240", 5, 28980], ["Duvet-220", 15, 41250], ["Duvet-180", 15, 36750],
    ]);
    expect(t.fin_supplier_payments).toEqual([expect.objectContaining({ amount: 168920, method: "cheque", status: "scheduled", due_date: "2027-01-10" })]);
    const feather = t.fin_inventory_receipt_lines.find((l) => l.sku === "Duvet-F240");
    expect(feather).toMatchObject({ quantity: 5, shopify_status: "skipped" });
    expect(r.result.verification.map((v: any) => v.sku)).not.toContain("Duvet-F240");
    expect(t.fin_supplier_approved_prices).toHaveLength(1); // not changed unless asked
  });
});

describe("second real reading: sizes read right-to-left, supplier not printed", () => {
  it("normalizes reversed sizes", () => {
    expect(normSize("260*240")).toBe("240x260");
    expect(normSize("270*250")).toBe("250x270");
  });

  it("owner names the supplier: lines are matched with its rules and combined into 55 / 168,920", async () => {
    const s: any = seed();
    const mk = (id: string, num: string | null, ls: any[]) => {
      s.fin_purchases.push({ id, supplier: "Unknown supplier", supplier_id: null, invoice_number: num, purchase_date: "2026-12-08", amount: 0, status: "draft", extraction: { raw: {}, issues: [] } });
      ls.forEach((l, i) => s.fin_purchase_lines.push({ id: `${id}-${i + 1}`, purchase_id: id, line_no: i + 1, supplier_description: l[0], size: l[1], sku: null, quantity: l[2], unit_cost: l[3], line_total: l[2] * l[3], discount: 0, tax: 0, match_status: "unmatched" }));
    };
    s.fin_purchases = [];
    s.fin_purchase_lines = [];
    mk("A", "500", [["لحاف ميكروفايبر مقاس 260*240", "260*240", 6, 3000]]);
    mk("B", "502", [["لحاف ميكروفايبر مقاس 270*250", "270*250", 14, 3097], ["لحاف ريش طبيعي", null, 5, 5796]]);
    mk("C", null, [["لحاف ميكروفايبر مقاس 250*230", "250*230", 15, 2750], ["لحاف ميكروفايبر مقاس 250*190", "250*190", 15, 2450]]);
    s.fin_supplier_size_rules = RULES.map((r) => ({ ...r, supplier_id: CLOUDY, active: true }));
    const { db, t } = fakeDb(s);
    const ctx = { db, admin: db, userId: "u1" };
    await expect(proposeAction(ctx, "post_purchase_draft", { purchase_id: "A", merge_with: ["B", "C"] }, null)).rejects.toThrow(/Supplier not recognized/);
    const p: any = await proposeAction(ctx, "post_purchase_draft", {
      purchase_id: "A", supplier: "كلاودي", merge_with: ["B", "C"],
      corrections: [{ purchase_id: "A", line_no: 1, unit_cost: 3097 }],
      payment: { mode: "cheque", cheque_due_date: "2027-01-10" },
      receive: { now: true, push_to_shopify: true, skip_push_skus: ["Duvet-F240"] },
    }, null);
    expect(p.preview.title).toContain("55 قطعة");
    expect(p.preview.title).toContain("168,920");
    const r: any = await executeAction(ctx, p.action_id);
    expect(r.ok).toBe(true);
    expect(t.fin_purchases.find((x) => x.id === "A")).toMatchObject({ status: "open", supplier_id: CLOUDY, supplier: "Cloudy", amount: 168920 });
  });
});

describe("receipt for a posted invoice (finishing the real Cloudy invoice)", () => {
  it("receives the remaining quantities, adds microfiber to Shopify and skips feather", async () => {
    const s: any = seed();
    s.fin_purchases = [{ id: "P", supplier: "Cloudy", supplier_id: CLOUDY, invoice_number: "500+502", status: "open", amount: 168920 }];
    s.fin_purchase_lines = [
      ["Duvet-240", 20, 3097], ["Duvet-F240", 5, 5796], ["Duvet-220", 15, 2750], ["Duvet-180", 15, 2450],
    ].map(([sku, q, c]: any, i) => ({ id: `PL${i}`, purchase_id: "P", sku, inventory_item_id: `ii-${sku}`, quantity: q, unit_cost: c, line_total: q * c }));
    s.fin_purchase_line_receipts = [];
    const { db, t } = fakeDb(s);
    const ctx = { db, admin: db, userId: "u1" };
    const before = pushed.length;
    const p: any = await proposeAction(ctx, "inventory_receipt", { supplier: "Cloudy", invoice_number: "500+502", all_remaining: true, push_to_shopify: true, skip_push_skus: ["Duvet-F240"] }, null);
    expect(p.preview.lines.join(" ")).toContain("ما عدا Duvet-F240");
    const r: any = await executeAction(ctx, p.action_id);
    expect(r.ok).toBe(true);
    expect(t.fin_inventory_receipt_lines.map((l) => [l.sku, l.quantity, l.shopify_status])).toEqual([
      ["Duvet-240", 20, "pending"], ["Duvet-F240", 5, "skipped"], ["Duvet-220", 15, "pending"], ["Duvet-180", 15, "pending"],
    ]);
    expect(pushed.length).toBe(before + 1);
  });
});
