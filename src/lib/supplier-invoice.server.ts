// Supplier invoice extraction (AI reads the document) + deterministic SKU matching.
// The AI only transcribes what is written; matching, totals checks and duplicate
// detection are deterministic. Nothing is posted: the result is a DRAFT invoice.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { normKey } from "@/lib/supplier-utils";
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
  lines?: ExtractedLine[];
};

export const EXTRACTION_PROMPT = `You read a supplier purchase invoice for Mansouj (Egyptian home textiles) and transcribe it to JSON.
Rules: copy only what is printed. If a value is not printed or unreadable use null — never guess, never compute missing values, never invent SKUs.
Numbers as plain numbers (no currency symbols, Western digits). Dates as YYYY-MM-DD.
Return ONLY this JSON object:
{"supplier_name":string|null,"invoice_number":string|null,"invoice_date":string|null,"due_date":string|null,"payment_terms":string|null,
 "subtotal":number|null,"discount_total":number|null,"tax_total":number|null,"total":number|null,"currency":string|null,
 "lines":[{"description":string|null,"sku":string|null,"product_type":string|null,"size":string|null,"color":string|null,
           "quantity":number|null,"unit_cost":number|null,"discount":number|null,"tax":number|null,"line_total":number|null}]}`;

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

/** Deterministic matching: approved supplier mapping > exact SKU > fuzzy name (always needs review). */
export function matchLine(
  line: ExtractedLine,
  inventory: InventoryRow[],
  supplierMap: Map<string, { sku: string; inventory_item_id: string | null }>,
) {
  const key = normKey(line.description);
  const mapped = key ? supplierMap.get(key) : undefined;
  if (mapped) {
    const inv = inventory.find((i) => i.sku === mapped.sku);
    return {
      status: "matched" as const,
      sku: mapped.sku,
      inv: inv ?? null,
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
