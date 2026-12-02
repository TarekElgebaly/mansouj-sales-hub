import { describe, expect, it } from "vitest";
import { createInventoryMatcher, findStaleRowIds } from "../lib/inventory-refresh-plan";

const row = (id: string, sku: string, variant: string | null, item: string | null, stale = false) => ({
  id,
  sku,
  shopify_variant_id: variant,
  inventory_item_id: item,
  is_shopify_stale: stale,
});

describe("inventory refresh matching", () => {
  it("releases a renamed variant's old row before the live variant takes its SKU", () => {
    const rows = [row("old", "JER - BL140", "v-old", "i-old"), row("live", "JER 140 - BL", "v-live", "i-live")];
    const live = { shopify_variant_id: "v-live", inventory_item_id: "i-live", sku: "JER - BL140" };

    const before = createInventoryMatcher(rows.map((r) => ({ ...r })));
    expect(before.resolve(live).action).toBe("conflict");

    const staleIds = findStaleRowIds(rows, new Set(["v-live"]), new Set(["i-live"]));
    expect(staleIds).toEqual(["old"]);

    const matcher = createInventoryMatcher(rows.map((r) => ({ ...r })));
    matcher.markStale(staleIds);
    const decision = matcher.resolve(live);
    expect(decision).toMatchObject({ action: "update", row: { id: "live" } });
  });

  it("never lets a second current variant take over a SKU held by another current variant", () => {
    const matcher = createInventoryMatcher([row("a", "JER - MI100", "v-a", "i-a")]);
    const owner = matcher.resolve({ shopify_variant_id: "v-a", inventory_item_id: "i-a", sku: "JER - MI100" });
    expect(owner).toMatchObject({ action: "update", row: { id: "a" } });
    const other = matcher.resolve({ shopify_variant_id: "v-b", inventory_item_id: "i-b", sku: "JER - MI100" });
    expect(other).toMatchObject({ action: "conflict", holder: { id: "a" } });
  });

  it("inserts a new row when the SKU is only held by a stale row", () => {
    const matcher = createInventoryMatcher([row("s", "X-1", "v-gone", "i-gone", true)]);
    expect(matcher.resolve({ shopify_variant_id: "v-new", inventory_item_id: "i-new", sku: "X-1" }).action).toBe("insert");
  });

  it("does not re-mark rows that are already stale", () => {
    expect(findStaleRowIds([row("s", "X-1", "v-gone", null, true)], new Set(), new Set())).toEqual([]);
  });
});
