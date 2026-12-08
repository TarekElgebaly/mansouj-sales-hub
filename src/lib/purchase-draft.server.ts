// Supplier invoice drafts: read a draft with everything the owner needs to decide, and
// compute the corrected invoice (owner corrections + consolidation) deterministically.
// Nothing here writes: posting happens only through the approved post_purchase_draft action.
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  consolidateLines,
  lineTotal,
  priceFlags,
  type DraftLine,
} from "@/lib/supplier-invoice.server";

export type Correction = {
  line_no?: number; // the draft line to change (1-based, as shown by purchase_draft)
  sku?: string; // owner-chosen verified SKU
  quantity?: number;
  unit_cost?: number;
  remove?: boolean;
};

export type PlannedLine = DraftLine & {
  line_no: number | null;
  inventory_item_id: string | null;
  shopify_variant_id: string | null;
  product_name: string | null;
  variant_name: string | null;
  size: string | null;
  merged_ids: string[];
  corrected: string[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Apply owner corrections to the draft lines, then merge lines with the same SKU and cost. */
export function applyCorrections(
  lines: Array<DraftLine & Record<string, any>>,
  corrections: Correction[] = [],
  consolidate = true,
): { lines: PlannedLine[]; errors: string[] } {
  const errors: string[] = [];
  const work = lines.map(
    (l) =>
      ({ ...l, corrected: [] as string[] }) as Record<string, any> &
        DraftLine & { corrected: string[] },
  );
  for (const c of corrections) {
    const target = work.find((l) => Number(l.line_no) === Number(c.line_no));
    if (!target) {
      errors.push(`line ${c.line_no} is not on the draft`);
      continue;
    }
    if (c.remove) {
      target.quantity = 0;
      target.corrected.push("removed");
      continue;
    }
    if (c.sku && c.sku !== target.sku) {
      target.corrected.push(`SKU ${target.sku ?? "—"} → ${c.sku}`);
      target.sku = c.sku;
      target.inventory_item_id = null;
      target.shopify_variant_id = null;
      target.match_status = "approved";
    }
    if (c.quantity != null && Number(c.quantity) !== Number(target.quantity)) {
      if (!(Number(c.quantity) > 0)) errors.push(`line ${c.line_no}: quantity must be > 0`);
      target.corrected.push(`qty ${target.quantity} → ${c.quantity}`);
      target.quantity = Number(c.quantity);
    }
    if (c.unit_cost != null && Number(c.unit_cost) !== Number(target.unit_cost)) {
      if (!(Number(c.unit_cost) > 0)) errors.push(`line ${c.line_no}: unit cost must be > 0`);
      target.corrected.push(`cost ${target.unit_cost ?? "—"} → ${c.unit_cost}`);
      target.unit_cost = Number(c.unit_cost);
    }
    target.line_total = lineTotal(target);
  }
  const kept = work.filter((l) => Number(l.quantity) > 0);
  const merged = consolidate
    ? consolidateLines(kept).map((l: any) => {
        const parts = kept.filter((k) => k === l || l.merged_ids.includes(k.id));
        return { ...l, corrected: Array.from(new Set(parts.flatMap((p: any) => p.corrected))) };
      })
    : kept.map((l) => ({ ...l, line_total: lineTotal(l), merged_ids: [] }));
  return { lines: merged as PlannedLine[], errors };
}

export const totals = (lines: Array<{ quantity: number; line_total?: number | null }>) => ({
  quantity: r2(lines.reduce((s, l) => s + Number(l.quantity), 0)),
  value: r2(lines.reduce((s, l) => s + Number(l.line_total ?? 0), 0)),
});

/** Read a draft with live inventory, approved and last prices, and its issues. */
export async function loadPurchaseDraft(db: any, purchaseId: string) {
  const { data: purchase } = await db
    .from("fin_purchases")
    .select(
      "id,supplier,supplier_id,invoice_number,purchase_date,due_date,amount,status,extraction,attachment_path,source",
    )
    .eq("id", purchaseId)
    .maybeSingle();
  if (!purchase) throw new Error(`Purchase ${purchaseId} not found`);
  const { data: rawLines } = await db
    .from("fin_purchase_lines")
    .select(
      "id,line_no,supplier_description,sku,inventory_item_id,shopify_variant_id,size,quantity,unit_cost,discount,tax,line_total,match_status,match_candidates",
    )
    .eq("purchase_id", purchaseId)
    .order("line_no");
  const lines = (rawLines ?? []).map((l: any) => ({
    ...l,
    quantity: Number(l.quantity),
    unit_cost: l.unit_cost == null ? null : Number(l.unit_cost),
    line_total: l.line_total == null ? null : Number(l.line_total),
    discount: Number(l.discount ?? 0),
    tax: Number(l.tax ?? 0),
  }));
  const skus = Array.from(new Set(lines.map((l: any) => l.sku).filter(Boolean)));
  const [{ data: inv }, ap, hist, sup] = await Promise.all([
    skus.length
      ? db
          .from("inventory")
          .select(
            "sku,product_name,variant_name,size,inventory_item_id,shopify_variant_id,available_quantity,current_inventory,cost_price",
          )
          .in("sku", skus)
          .eq("is_shopify_stale", false)
      : { data: [] },
    purchase.supplier_id
      ? db
          .from("fin_supplier_approved_prices")
          .select("sku,unit_cost")
          .eq("supplier_id", purchase.supplier_id)
      : { data: [] },
    skus.length
      ? db
          .from("fin_purchase_cost_history")
          .select("sku,unit_cost,purchase_date,supplier,invoice_number")
          .in("sku", skus)
          .order("purchase_date", { ascending: false })
          .limit(200)
      : { data: [] },
    purchase.supplier_id
      ? db
          .from("fin_suppliers")
          .select("id,name,name_ar,phone,payment_terms_days")
          .eq("id", purchase.supplier_id)
          .maybeSingle()
      : { data: null },
  ]);
  const approved = new Map<string, number>(
    (ap.data ?? []).map((x: any) => [x.sku, Number(x.unit_cost)]),
  );
  const last = new Map<string, number>();
  for (const h of hist.data ?? []) if (!last.has(h.sku)) last.set(h.sku, Number(h.unit_cost));
  const live = (sku: string | null) => (inv ?? []).filter((i: any) => i.sku === sku);
  const out = lines.map((l: any) => {
    const v = live(l.sku);
    return {
      ...l,
      verified: v.length === 1,
      product_name: v[0]?.product_name ?? null,
      variant_name: v[0]?.variant_name ?? null,
      mansouj_size: v[0]?.size ?? v[0]?.variant_name ?? null,
      stock_now: v.length === 1 ? Number(v[0].available_quantity ?? v[0].current_inventory) : null,
      current_cost: v.length === 1 ? Number(v[0].cost_price) : null,
      approved_price: l.sku ? (approved.get(l.sku) ?? null) : null,
      last_price: l.sku ? (last.get(l.sku) ?? null) : null,
      matched_via: purchase.extraction?.matched_via?.[Number(l.line_no) - 1] ?? null,
    };
  });
  const t = totals(out);
  const issues: string[] = [...(purchase.extraction?.issues ?? [])];
  out.forEach((l: any) => {
    if (!l.sku) issues.push(`line ${l.line_no}: needs a SKU (${l.match_status})`);
    else if (!l.verified)
      issues.push(`line ${l.line_no}: SKU ${l.sku} is not exactly one live Shopify variant`);
  });
  const printed = purchase.extraction?.raw?.total;
  if (printed != null && Math.abs(Number(printed) - t.value) > 1)
    issues.push(`lines total ${t.value} ≠ printed invoice total ${printed}`);
  return {
    title: `${sup.data?.name ?? purchase.supplier} ${purchase.invoice_number ? `#${purchase.invoice_number}` : "(no number)"}`,
    purchase,
    supplier: sup.data ?? null,
    lines: out,
    totals: t,
    printed_total: printed ?? null,
    price_flags: priceFlags(out, approved, last),
    issues,
    approved_prices: Object.fromEntries(approved),
  };
}
