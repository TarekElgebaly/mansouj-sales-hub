// Pure planner for an order's line items on every Shopify sync/webhook.
//
// Phase 02A rules:
// 1. Historical cost is protected. A line that already has a cost keeps it,
//    whatever today's product cost is. Today's cost is used only for a line
//    seen for the first time.
// 2. A line that exists but has no cost (0) is NOT silently filled with today's
//    cost: it stays 0 and is flagged `missing`, so a person can decide.
// 3. Lines are never dropped because they were refunded or edited to 0. They
//    stay with quantity = current quantity (0), plus original and refunded
//    quantities, so history is kept and totals match Shopify.
// 4. Matching is by Shopify line item id first, then by SKU/variant/title.
//    Each stored row is matched at most once, so re-running a sync updates the
//    same rows instead of creating duplicates.

export type CostSource =
  | "historical_preserved" // kept from an earlier save
  | "shopify_cost_at_order_time" // first seen within the fresh window: today's cost ≈ order-time cost
  | "current_cost_backfill" // first seen long after the order: today's cost is an estimate
  | "missing"; // no reliable cost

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
  orderCreatedAt: string | null;
  now: string;
  /** Today's product cost for a line, 0 when unknown. Used only for new lines. */
  currentCost: (line: PlannedLineInput) => number;
  refundedQtyByLine: Map<string, number>;
  isCancelled: boolean;
  /** Days after order creation within which today's cost counts as order-time cost. */
  freshWindowDays?: number;
};

export type PlannedRow = {
  existingId: string | null;
  values: Record<string, unknown>;
  costSource: CostSource;
};

export type LinePlan = {
  rows: PlannedRow[];
  deleteIds: string[];
  itemsCost: number;
  inserted: number;
  updated: number;
  withCost: number;
  missingCost: number;
  costsPreserved: number;
};

export function normalizeSku(value?: string | null): string {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

function fallbackKey(
  sku: string | null | undefined,
  variant?: string | null,
  name?: string | null,
) {
  return [
    normalizeSku(sku),
    (variant ?? "").trim().toLowerCase(),
    (name ?? "").trim().toLowerCase(),
  ].join("|");
}

function num(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function planOrderLines(
  lines: PlannedLineInput[],
  existing: ExistingLineRow[],
  opts: PlanOptions,
): LinePlan {
  const freshDays = opts.freshWindowDays ?? 7;
  const orderAgeDays = opts.orderCreatedAt
    ? (Date.parse(opts.now) - Date.parse(opts.orderCreatedAt)) / 86_400_000
    : Number.POSITIVE_INFINITY;

  const unused = new Set(existing.map((row) => row.id));
  const byLineId = new Map<string, ExistingLineRow>();
  for (const row of existing) {
    if (row.shopify_line_item_id) byLineId.set(String(row.shopify_line_item_id), row);
  }

  const take = (row: ExistingLineRow | undefined | null) => {
    if (!row || !unused.has(row.id)) return null;
    unused.delete(row.id);
    return row;
  };

  const findExisting = (line: PlannedLineInput): ExistingLineRow | null => {
    if (line.lineItemId) {
      const hit = take(byLineId.get(line.lineItemId));
      if (hit) return hit;
    }
    const keys = new Set([
      fallbackKey(line.sku, line.variant, line.productName),
      fallbackKey(line.originalSku ?? line.sku, line.variant, line.productName),
    ]);
    for (const row of existing) {
      if (!unused.has(row.id)) continue;
      if (
        row.shopify_line_item_id &&
        line.lineItemId &&
        row.shopify_line_item_id !== line.lineItemId
      )
        continue;
      if (keys.has(fallbackKey(row.sku, row.variant, row.product_name))) return take(row);
    }
    const skus = new Set([normalizeSku(line.sku), normalizeSku(line.originalSku)]);
    skus.delete("");
    for (const row of existing) {
      if (!unused.has(row.id)) continue;
      if (
        row.shopify_line_item_id &&
        line.lineItemId &&
        row.shopify_line_item_id !== line.lineItemId
      )
        continue;
      if (skus.has(normalizeSku(row.sku)) && (row.variant ?? "") === (line.variant ?? ""))
        return take(row);
    }
    return null;
  };

  const rows: PlannedRow[] = [];
  let itemsCost = 0;
  let inserted = 0;
  let updated = 0;
  let withCost = 0;
  let missingCost = 0;
  let costsPreserved = 0;

  for (const line of lines) {
    const match = findExisting(line);
    const storedCost = match ? num(match.unit_cost) : 0;

    let unitCost = 0;
    let costSource: CostSource = "missing";
    let costSetAt: string | null = null;

    if (match && storedCost > 0) {
      unitCost = storedCost;
      costSource =
        match.cost_source && match.cost_source !== "missing"
          ? (match.cost_source as CostSource)
          : "historical_preserved";
      costsPreserved++;
    } else if (!match) {
      const today = num(opts.currentCost(line));
      if (today > 0) {
        unitCost = today;
        costSource =
          orderAgeDays <= freshDays ? "shopify_cost_at_order_time" : "current_cost_backfill";
        costSetAt = opts.now;
      }
    }
    // match && storedCost <= 0 → stays missing on purpose (rule 2)

    if (unitCost > 0) withCost++;
    else missingCost++;

    const currentQty = Math.max(0, Math.trunc(line.currentQuantity));
    const refundedQty = line.lineItemId ? (opts.refundedQtyByLine.get(line.lineItemId) ?? 0) : 0;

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
      original_quantity: Math.max(0, Math.trunc(line.originalQuantity)),
      refunded_quantity: refundedQty,
      unit_selling_price: line.unitSellingPrice,
      unit_cost: unitCost,
      cost_source: costSource,
    };
    if (costSetAt) values.cost_set_at = costSetAt;

    rows.push({ existingId: match?.id ?? null, values, costSource });
    if (match) updated++;
    else inserted++;

    if (!opts.isCancelled) itemsCost += currentQty * unitCost;
  }

  return {
    rows,
    deleteIds: Array.from(unused),
    itemsCost: Math.round(itemsCost * 100) / 100,
    inserted,
    updated,
    withCost,
    missingCost,
    costsPreserved,
  };
}
