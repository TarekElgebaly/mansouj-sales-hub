// Pure matching rules for the inventory refresh. SKU uniqueness in `inventory`
// only applies to non-stale rows, so stale rows are released first and a SKU
// held by another current row is never taken over.

export type PlanInventoryRow = {
  id: string;
  sku: string;
  shopify_variant_id?: string | null;
  inventory_item_id?: string | null;
  is_shopify_stale?: boolean | null;
};

export type PlanVariant = {
  shopify_variant_id: string;
  inventory_item_id: string | null;
  sku: string;
};

export type PlanDecision<Row> =
  | { action: "update"; row: Row }
  | { action: "insert" }
  | { action: "conflict"; holder: Row };

/** Rows whose linked Shopify variant is no longer current and are not yet stale. */
export function findStaleRowIds(
  rows: PlanInventoryRow[],
  currentVariantIds: Set<string>,
  currentInventoryItemIds: Set<string>,
) {
  return rows
    .filter((row) => {
      if (row.is_shopify_stale) return false;
      if (row.shopify_variant_id) return !currentVariantIds.has(row.shopify_variant_id);
      if (row.inventory_item_id) return !currentInventoryItemIds.has(row.inventory_item_id);
      return false;
    })
    .map((row) => row.id);
}

export function createInventoryMatcher<Row extends PlanInventoryRow>(rows: Row[]) {
  const byId = new Map<string, Row>();
  const byVariantId = new Map<string, Row>();
  const byInventoryItemId = new Map<string, Row>();
  const activeBySku = new Map<string, Row>();

  for (const row of rows) {
    byId.set(row.id, row);
    if (row.shopify_variant_id) byVariantId.set(row.shopify_variant_id, row);
    if (row.inventory_item_id) byInventoryItemId.set(row.inventory_item_id, row);
    if (row.sku && !row.is_shopify_stale) activeBySku.set(row.sku.trim(), row);
  }

  function releaseSku(row: Row) {
    const key = row.sku?.trim();
    if (key && activeBySku.get(key)?.id === row.id) activeBySku.delete(key);
  }

  return {
    /** Stale rows keep their SKU text but stop reserving it. */
    markStale(ids: string[]) {
      for (const id of ids) {
        const row = byId.get(id);
        if (!row) continue;
        releaseSku(row);
        row.is_shopify_stale = true;
      }
    },

    resolve(variant: PlanVariant): PlanDecision<Row> {
      const existing =
        (variant.inventory_item_id
          ? byInventoryItemId.get(variant.inventory_item_id)
          : undefined) ?? byVariantId.get(variant.shopify_variant_id);
      const holder = activeBySku.get(variant.sku);

      if (existing) {
        if (holder && holder.id !== existing.id) return { action: "conflict", holder };
        return { action: "update", row: existing };
      }
      if (!holder) return { action: "insert" };
      // A legacy row with no Shopify link can be adopted by SKU; a row that
      // belongs to another variant cannot.
      if (!holder.shopify_variant_id && !holder.inventory_item_id) {
        return { action: "update", row: holder };
      }
      return { action: "conflict", holder };
    },

    /** Record a successful write so later variants in the same run see it. */
    commit(row: Row, variant: PlanVariant) {
      releaseSku(row);
      row.sku = variant.sku;
      row.shopify_variant_id = variant.shopify_variant_id;
      row.inventory_item_id = variant.inventory_item_id;
      row.is_shopify_stale = false;
      byId.set(row.id, row);
      byVariantId.set(variant.shopify_variant_id, row);
      if (variant.inventory_item_id) byInventoryItemId.set(variant.inventory_item_id, row);
      activeBySku.set(variant.sku, row);
    },
  };
}
