// Supplier invoice extraction (AI reads the document) + deterministic SKU matching.
// The AI only transcribes what is written; matching, totals checks and duplicate
// detection are deterministic. Nothing is posted: the result is a DRAFT invoice.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { normKey, sizeKey, supplierKey } from "@/lib/supplier-utils";
export { normKey };

export type ExtractedLine = {
  description?: string | null;
  sku?: string | null;
  product_type?: string | null;
  size?: string | null;
  color?: string | null;
  quantity?: number | null;
  unit_cost?: number | null;
  discount?: number | null;
  tax?: number | null;
  line_total?: number | null;
};
export type ExtractedInvoice = {
  supplier_name?: string | null;
  invoice_number?: string | null;
  invoice_date?: string | null;
  due_date?: string | null;
  payment_terms?: string | null;
  subtotal?: number | null;
  discount_total?: number | null;
  tax_total?: number | null;
  total?: number | null;
  currency?: string | null;
  printed_total_quantity?: number | null;
  lines?: ExtractedLine[];
};

export const EXTRACTION_PROMPT = `You read supplier purchase invoice(s) for Mansouj (Egyptian home textiles) and transcribe them to JSON. Invoices may be in Arabic or English.
Rules: copy only what is printed. If a value is not printed or unreadable use null — never guess, never compute missing values, never invent SKUs.
Numbers as plain numbers (no currency symbols, Western digits). Dates as YYYY-MM-DD. Sizes exactly as printed (e.g. "250*270").
One document can contain SEVERAL separate invoices (separate blocks, each with its own number and its own total). Return each as its own object.
A printed "total quantity"/"اجمال الكميات" can be a running total across invoices: copy it into printed_total_quantity, never use it as a line quantity.
Return ONLY this JSON object:
{"invoices":[{"supplier_name":string|null,"invoice_number":string|null,"invoice_date":string|null,"due_date":string|null,"payment_terms":string|null,
 "subtotal":number|null,"discount_total":number|null,"tax_total":number|null,"total":number|null,"currency":string|null,"printed_total_quantity":number|null,
 "lines":[{"description":string|null,"sku":string|null,"product_type":string|null,"size":string|null,"color":string|null,
           "quantity":number|null,"unit_cost":number|null,"discount":number|null,"tax":number|null,"line_total":number|null}]}]}`;

/** Accept both the multi-invoice shape ({invoices:[...]}) and the legacy single-invoice object. */
export function splitInvoices(raw: any): ExtractedInvoice[] {
  if (!raw || typeof raw !== "object") return [];
  if (Array.isArray(raw)) return raw.filter((x) => x && typeof x === "object");
  if (Array.isArray(raw.invoices)) {
    const shared = raw.supplier_name ?? null;
    return raw.invoices
      .filter((x: any) => x && typeof x === "object")
      .map((x: any) => ({ ...x, supplier_name: x.supplier_name ?? shared }));
  }
  return [raw as ExtractedInvoice];
}

// ---------------------------------------------------------------- sizes & rules
/** "250*270", "250×270", "250 x 270", "٢٥٠*٢٧٠" -> "250x270". Null when no WxH size is present. */
export const normSize = sizeKey;

export type SizeRule = {
  product_keyword: string; // normalized keyword that must appear in the supplier description
  from_size: string | null; // normalized supplier size; null = any size
  sku: string; // verified Mansouj SKU
  to_size?: string | null;
};

/** Deterministic owner-approved supplier size conversion. Most specific rule (with a size) wins. */
export function applySizeRule(line: ExtractedLine, rules: SizeRule[]) {
  const text = normKey(`${line.description ?? ""} ${line.product_type ?? ""}`);
  const size = normSize(line.size) ?? normSize(line.description);
  const hits = rules.filter(
    (r) =>
      r.product_keyword &&
      text.includes(normKey(r.product_keyword)) &&
      (r.from_size == null || r.from_size === "" || normSize(r.from_size) === size),
  );
  const exact = hits.filter((r) => r.from_size);
  const pick = exact.length ? exact : hits;
  const skus = Array.from(new Set(pick.map((r) => r.sku)));
  return skus.length === 1 ? { sku: skus[0], rule: pick[0], size } : null;
}

// ---------------------------------------------------------------- prices
export type PriceFlag = {
  sku: string;
  unit_cost: number;
  kind: "differs_from_approved" | "increase" | "decrease" | "first_purchase";
  reference: number | null;
  change_pct: number | null;
};
/** Compare each line's unit cost with the owner-approved supplier price and the last purchase price. Never changes a price. */
export function priceFlags(
  lines: Array<{ sku: string | null; unit_cost: number | null }>,
  approved: Map<string, number>,
  last: Map<string, number>,
): PriceFlag[] {
  const out: PriceFlag[] = [];
  for (const l of lines) {
    if (!l.sku || l.unit_cost == null) continue;
    const pct = (ref: number) => Math.round(((l.unit_cost! - ref) / ref) * 1000) / 10;
    const a = approved.get(l.sku);
    if (a != null && Math.abs(a - l.unit_cost) > 0.005)
      out.push({
        sku: l.sku,
        unit_cost: l.unit_cost,
        kind: "differs_from_approved",
        reference: a,
        change_pct: pct(a),
      });
    const p = last.get(l.sku);
    if (p == null) {
      if (a == null)
        out.push({
          sku: l.sku,
          unit_cost: l.unit_cost,
          kind: "first_purchase",
          reference: null,
          change_pct: null,
        });
    } else if (Math.abs(p - l.unit_cost) > 0.005)
      out.push({
        sku: l.sku,
        unit_cost: l.unit_cost,
        kind: l.unit_cost > p ? "increase" : "decrease",
        reference: p,
        change_pct: pct(p),
      });
  }
  return out;
}

// ---------------------------------------------------------------- consolidation
export type DraftLine = {
  id?: string;
  line_no?: number | null;
  supplier_description?: string | null;
  sku: string | null;
  quantity: number;
  unit_cost: number | null;
  discount?: number;
  tax?: number;
  line_total?: number | null;
};
const r2 = (n: number) => Math.round(n * 100) / 100;
/** Merge lines with the same verified SKU and the same unit cost (quantities add up). */
export function consolidateLines<T extends DraftLine>(
  lines: T[],
): Array<T & { merged_ids: string[] }> {
  const out: Array<T & { merged_ids: string[] }> = [];
  for (const l of lines) {
    const hit = l.sku
      ? out.find((o) => o.sku === l.sku && (o.unit_cost ?? null) === (l.unit_cost ?? null))
      : undefined;
    if (hit) {
      hit.quantity = r2(Number(hit.quantity) + Number(l.quantity));
      hit.discount = r2(Number(hit.discount ?? 0) + Number(l.discount ?? 0));
      hit.tax = r2(Number(hit.tax ?? 0) + Number(l.tax ?? 0));
      hit.line_total = lineTotal(hit);
      if (l.id) hit.merged_ids.push(l.id);
      if (l.supplier_description && hit.supplier_description !== l.supplier_description)
        hit.supplier_description =
          `${hit.supplier_description ?? ""} + ${l.supplier_description}`.trim();
    } else out.push({ ...l, line_total: lineTotal(l), merged_ids: [] });
  }
  return out;
}
export const lineTotal = (l: DraftLine) =>
  l.unit_cost == null
    ? (l.line_total ?? null)
    : r2(Number(l.quantity) * Number(l.unit_cost) - Number(l.discount ?? 0) + Number(l.tax ?? 0));

const tokens = (s?: string | null) =>
  new Set(
    normKey(s)
      .split(" ")
      .filter((t) => t.length > 1),
  );
const skuKey = (s?: string | null) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export type InventoryRow = {
  sku: string;
  product_name: string | null;
  variant_name: string | null;
  size: string | null;
  color: string | null;
  inventory_item_id: string | null;
  shopify_variant_id: string | null;
  shopify_product_type: string | null;
};

/** Deterministic matching: approved size rule > remembered supplier wording > exact SKU > fuzzy name (always needs review). */
export function matchLine(
  line: ExtractedLine,
  inventory: InventoryRow[],
  supplierMap: Map<string, { sku: string; inventory_item_id: string | null }>,
  sizeRules: SizeRule[] = [],
) {
  // 1. owner-approved size rules (most specific knowledge)
  const ruled = sizeRules.length ? applySizeRule(line, sizeRules) : null;
  if (ruled) {
    // the rule's SKU must exist exactly once among live Shopify variants before it counts
    const live = inventory.filter((i) => i.sku === ruled.sku);
    if (live.length === 1)
      return {
        status: "matched" as const,
        sku: ruled.sku,
        inv: live[0],
        candidates: [] as any[],
        via: "size_rule",
      };
    return {
      status: "ambiguous" as const,
      sku: null,
      inv: null,
      candidates: [{ sku: ruled.sku, name: `size rule (${live.length} live variants)`, score: 0 }],
      via: "size_rule_unverified",
    };
  }
  // 2. remembered wording (with its printed size first, then wording alone)
  const keys = Array.from(
    new Set([supplierKey(line.description, line.size), normKey(line.description)].filter(Boolean)),
  );
  const mapped = keys.map((k) => supplierMap.get(k)).find(Boolean);
  if (mapped) {
    const inv = inventory.filter((i) => i.sku === mapped.sku);
    return {
      status: "matched" as const,
      sku: mapped.sku,
      inv: inv.length === 1 ? inv[0] : null,
      candidates: [] as any[],
      via: "supplier_mapping",
    };
  }
  if (line.sku) {
    const exact = inventory.filter((i) => skuKey(i.sku) === skuKey(line.sku));
    if (exact.length === 1)
      return {
        status: "matched" as const,
        sku: exact[0].sku,
        inv: exact[0],
        candidates: [],
        via: "exact_sku",
      };
  }
  const want = new Set([
    ...tokens(line.description),
    ...tokens(line.size),
    ...tokens(line.color),
    ...tokens(line.product_type),
  ]);
  if (!want.size)
    return { status: "unmatched" as const, sku: null, inv: null, candidates: [], via: "none" };
  const scored = inventory
    .map((i) => {
      const have = new Set([
        ...tokens(i.product_name),
        ...tokens(i.variant_name),
        ...tokens(i.size),
        ...tokens(i.color),
        ...tokens(i.sku),
      ]);
      let hit = 0;
      for (const t of want) if (have.has(t)) hit++;
      return { i, score: hit / want.size };
    })
    .filter((x) => x.score >= 0.34)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  if (!scored.length)
    return { status: "unmatched" as const, sku: null, inv: null, candidates: [], via: "none" };
  return {
    status: "ambiguous" as const,
    sku: null,
    inv: null,
    via: "fuzzy",
    candidates: scored.map((x) => ({
      sku: x.i.sku,
      name: `${x.i.product_name ?? ""} ${x.i.variant_name ?? ""}`.trim(),
      score: Math.round(x.score * 100),
    })),
  };
}

/** Deterministic checks on what the AI transcribed. */
export function invoiceChecks(inv: ExtractedInvoice) {
  const issues: string[] = [];
  const lines = inv.lines ?? [];
  if (!inv.invoice_number) issues.push("missing invoice number");
  if (!inv.invoice_date) issues.push("missing invoice date");
  if (inv.total == null) issues.push("missing invoice total");
  lines.forEach((l, i) => {
    if (l.quantity == null) issues.push(`line ${i + 1}: missing quantity`);
    if (l.unit_cost == null && l.line_total == null) issues.push(`line ${i + 1}: missing price`);
    if (l.quantity != null && l.unit_cost != null && l.line_total != null) {
      const calc = l.quantity * l.unit_cost - (l.discount ?? 0) + (l.tax ?? 0);
      if (Math.abs(calc - l.line_total) > 1)
        issues.push(
          `line ${i + 1}: quantity × price ≠ line total (${calc.toFixed(2)} vs ${l.line_total})`,
        );
    }
  });
  const linesSum = lines.reduce(
    (a, l) => a + (l.line_total ?? (l.quantity ?? 0) * (l.unit_cost ?? 0)),
    0,
  );
  if (inv.total != null && lines.length) {
    const expect = (inv.subtotal ?? linesSum) - (inv.discount_total ?? 0) + (inv.tax_total ?? 0);
    if (Math.abs(linesSum - (inv.subtotal ?? linesSum)) > 1)
      issues.push(`lines sum ${linesSum.toFixed(2)} ≠ subtotal ${inv.subtotal}`);
    if (Math.abs(expect - inv.total) > 1)
      issues.push(`subtotal − discount + tax (${expect.toFixed(2)}) ≠ total ${inv.total}`);
  }
  return { issues, linesSum: Math.round(linesSum * 100) / 100 };
}
