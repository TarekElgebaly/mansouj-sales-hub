// Pure planner for an order's line items on every Shopify sync/webhook.
//
// Phase 02A rules:
// 1. Historical cost is protected. A line that already has a cost keeps it and
//    keeps its provenance label, whatever today's product cost is.
// 2. Cost provenance has four labels and the code never upgrades a label:
//      verified_historical  — set only by an approved manual verification, never here
//      recorded_unverified  — a cost stored before Phase 02A; kept, accuracy unknown
//      current_cost_estimate — today's product cost, used for a line seen the first time
//      missing              — no cost
//    An estimate stays an estimate on every later sync.
// 3. A stored line with no cost (0) is NOT filled with today's cost: it stays
//    `missing` so a person can decide.
// 4. Lines are never deleted by sync. A stored row that matches no Shopify line
//    is flagged `unmatched` and left untouched for review. Refunded or edited
//    lines stay with quantity = current quantity (0) plus original/refunded counts.
// 5. Matching is by Shopify line item id first, then SKU/variant/title. Each
//    stored row is matched at most once, so repeated syncs never duplicate lines.
// 6. Cost of goods counts current units plus units refunded WITHOUT restock
//    ("no_restock"): goods that did not come back are not reversed out of cost.

export type CostSource =
  | "verified_historical"
  | "recorded_unverified"
  | "current_cost_estimate"
  | "missing";

const KNOWN_SOURCES = new Set<CostSource>([
  "verified_historical",
  "recorded_unverified",
  "current_cost_estimate",
  "missing",
]);

export type PlannedLineInput = {
  lineItemId: string | null;
  adminGraphqlApiId?: string | null;
  sku: string;
  /** SKU as Shopify sent it on the order, before current-product enrichment. */
  originalSku?: string | null;
  productName: string;
  variant: string | null;
  originalQuantity: number;
  currentQuantity: number;
  unitSellingPrice: number;
  variantId?: string | null;
  productId?: string | null;
  barcode?: string | null;
  productType?: string | null;
  imageUrl?: string | null;
  color?: string | null;
  size?: string | null;
};

export type ExistingLineRow = {
  id: string;
  shopify_line_item_id?: string | null;
  sku: string;
  product_name: string;
  variant: string | null;
  quantity: number;
  unit_cost: number | string | null;
  cost_source?: string | null;
};

export type PlanOptions = {
  orderId: string;
  shopifyOrderId: string;
  now: string;
  /** Today's product cost for a line, 0 when unknown. Used only for new lines. */
  currentCost: (line: PlannedLineInput) => number;
  refundedQtyByLine: Map<string, number>;
  /** Units refunded with restock_type "no_restock", per Shopify line id. */
  noRestockQtyByLine?: Map<string, number>;
  isCancelled: boolean;
};

export type PlannedRow = {
  existingId: string | null;
  values: Record<string, unknown>;
  costSource: CostSource;
};

export type LinePlan = {
  rows: PlannedRow[];
  /** Stored rows that match no Shopify line: flagged, never deleted. */
  unmatchedIds: string[];
  itemsCost: number;
  inserted: number;
  updated: number;
  withCost: number;
  missingCost: number;
  costsPreserved: number;
  estimatedCosts: number;
  /** Legacy rows matched by SKU/title where candidates had different costs. */
  ambiguousMatches: number;
};

export function normalizeSku(value?: string | null): string {
  return (value ?? "").trim().toLowerCase().replace(/[\s_-]+/g, "");
}

function fallbackKey(sku: string | null | undefined, variant?: string | null, name?: string | null) {
  return [normalizeSku(sku), (variant ?? "").trim().toLowerCase(), (name ?? "").trim().toLowerCase()].join("|");
}

/**
 * Order-independent SKU signature: "JER 120 - OF", "JER - OF120" and
 * "jer-of-120" all become "120|JER|OF". Used only to re-link legacy rows
 * (saved before line ids existed) after a SKU was renamed in Shopify.
 */
export function skuSignature(value?: string | null): string {
  const parts = (value ?? "").toUpperCase().match(/[A-Z]+|\d+/g) ?? [];
  return parts.sort().join("|");
}

/** Product name (letters and digits only) + order-independent variant parts. */
export function nameVariantKey(name?: string | null, variant?: string | null): string {
  const n = (name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!n) return "";
  const v = ((variant ?? "").toUpperCase().replace(/\+\d+/g, "").match(/[A-Z]+|\d+/g) ?? []).sort().join("|");
  return `${n}#${v}`;
}

function num(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function planOrderLines(lines: PlannedLineInput[], existing: ExistingLineRow[], opts: PlanOptions): LinePlan {
  const unused = new Set(existing.map((row) => row.id));
  const byLineId = new Map<string, ExistingLineRow>();
  for (const row of existing) {
    if (row.shopify_line_item_id) byLineId.set(String(row.shopify_line_item_id), row);
  }
  let ambiguousMatches = 0;

  const take = (row: ExistingLineRow | undefined | null) => {
    if (!row || !unused.has(row.id)) return null;
    unused.delete(row.id);
    return row;
  };

  const pickFrom = (candidates: ExistingLineRow[]) => {
    if (!candidates.length) return null;
    const costs = new Set(candidates.map((c) => num(c.unit_cost)));
    if (candidates.length > 1 && costs.size > 1) ambiguousMatches++;
    return take(candidates[0]);
  };

  const legacyCompatible = (row: ExistingLineRow, line: PlannedLineInput) =>
    unused.has(row.id) && !(row.shopify_line_item_id && line.lineItemId && row.shopify_line_item_id !== line.lineItemId);

  const findExisting = (line: PlannedLineInput): ExistingLineRow | null => {
    if (line.lineItemId) {
      const hit = take(byLineId.get(line.lineItemId));
      if (hit) return hit;
    }
    const keys = new Set([
      fallbackKey(line.sku, line.variant, line.productName),
      fallbackKey(line.originalSku ?? line.sku, line.variant, line.productName),
    ]);
    const byKey = existing.filter(
      (row) => legacyCompatible(row, line) && keys.has(fallbackKey(row.sku, row.variant, row.product_name)),
    );
    if (byKey.length) return pickFrom(byKey);
    const skus = new Set([normalizeSku(line.sku), normalizeSku(line.originalSku)]);
    skus.delete("");
    const bySku = existing.filter(
      (row) =>
        legacyCompatible(row, line) &&
        skus.has(normalizeSku(row.sku)) &&
        (row.variant ?? "") === (line.variant ?? ""),
    );
    return pickFrom(bySku);
  };

  const rows: PlannedRow[] = [];
  let itemsCost = 0;
  let inserted = 0;
  let updated = 0;
  let withCost = 0;
  let missingCost = 0;
  let costsPreserved = 0;
  let estimatedCosts = 0;

  // Pass 1: line id, then exact legacy keys.
  const matches: Array<ExistingLineRow | null> = lines.map((line) => findExisting(line));

  // Pass 2: legacy rows (no line id) whose SKU or variant label was renamed in
  // Shopify. Group the still-open lines and the remaining legacy rows by an
  // order-independent key; pair a group only when both sides have the same
  // number of rows and every legacy row in it has the same cost, so the result
  // never depends on which row is paired with which. First by SKU signature,
  // then by product name + variant parts.
  const keyFns: Array<[(line: PlannedLineInput) => string, (row: ExistingLineRow) => string]> = [
    [(line) => skuSignature(line.originalSku ?? line.sku), (row) => skuSignature(row.sku)],
    [(line) => nameVariantKey(line.productName, line.variant), (row) => nameVariantKey(row.product_name, row.variant)],
  ];
  for (const [lineKey, rowKey] of keyFns) {
    const legacyLeft = existing.filter((row) => unused.has(row.id) && !row.shopify_line_item_id);
    if (!legacyLeft.length) break;
    const openByKey = new Map<string, number[]>();
    lines.forEach((line, i) => {
      if (matches[i]) return;
      const k = lineKey(line);
      if (k) openByKey.set(k, [...(openByKey.get(k) ?? []), i]);
    });
    const rowsByKey = new Map<string, ExistingLineRow[]>();
    for (const row of legacyLeft) {
      const k = rowKey(row);
      if (k) rowsByKey.set(k, [...(rowsByKey.get(k) ?? []), row]);
    }
    for (const [k, idxs] of openByKey) {
      const rows = rowsByKey.get(k);
      if (!rows || rows.length !== idxs.length) continue;
      if (new Set(rows.map((r) => num(r.unit_cost))).size !== 1) continue;
      idxs.forEach((i, j) => { matches[i] = take(rows[j]); });
    }
  }

  for (const [index, line] of lines.entries()) {
    const match = matches[index];
    const storedCost = match ? num(match.unit_cost) : 0;

    let unitCost = 0;
    let costSource: CostSource = "missing";
    let costSetAt: string | null = null;

    if (match && storedCost > 0) {
      unitCost = storedCost;
      const stored = match.cost_source as CostSource | null | undefined;
      // Keep the stored label (an estimate stays an estimate). Rows saved before
      // Phase 02A have no label: their cost is recorded but unverified.
      costSource = stored && KNOWN_SOURCES.has(stored) && stored !== "missing" ? stored : "recorded_unverified";
      costsPreserved++;
    } else if (!match) {
      const today = num(opts.currentCost(line));
      if (today > 0) {
        unitCost = today;
        costSource = "current_cost_estimate";
        costSetAt = opts.now;
        estimatedCosts++;
      }
    }
    // match && storedCost <= 0 → stays missing on purpose (rule 3)

    if (unitCost > 0) withCost++;
    else missingCost++;

    const currentQty = Math.max(0, Math.trunc(line.currentQuantity));
    const originalQty = Math.max(0, Math.trunc(line.originalQuantity));
    const refundedQty = line.lineItemId ? opts.refundedQtyByLine.get(line.lineItemId) ?? 0 : 0;
    const noRestockQty = line.lineItemId ? opts.noRestockQtyByLine?.get(line.lineItemId) ?? 0 : 0;
    const costQty = Math.min(originalQty || currentQty + noRestockQty, currentQty + noRestockQty);

    const values: Record<string, unknown> = {
      order_id: opts.orderId,
      shopify_order_id: opts.shopifyOrderId,
      shopify_line_item_id: line.lineItemId,
      shopify_admin_graphql_api_id: line.adminGraphqlApiId ?? null,
      shopify_variant_id: line.variantId ?? null,
      shopify_product_id: line.productId ?? null,
      sku: line.sku,
      product_name: line.productName,
      variant: line.variant,
      barcode: line.barcode ?? null,
      product_type: line.productType ?? null,
      image_url: line.imageUrl ?? null,
      color: line.color ?? null,
      size: line.size ?? null,
      quantity: currentQty,
      original_quantity: originalQty,
      refunded_quantity: refundedQty,
      cogs_quantity: costQty,
      unit_selling_price: line.unitSellingPrice,
      unit_cost: unitCost,
      cost_source: costSource,
      line_status: "active",
    };
    if (costSetAt) values.cost_set_at = costSetAt;

    rows.push({ existingId: match?.id ?? null, values, costSource });
    if (match) updated++;
    else inserted++;

    if (!opts.isCancelled) itemsCost += costQty * unitCost;
  }

  return {
    rows,
    unmatchedIds: Array.from(unused),
    itemsCost: Math.round(itemsCost * 100) / 100,
    inserted,
    updated,
    withCost,
    missingCost,
    costsPreserved,
    estimatedCosts,
    ambiguousMatches,
  };
}
