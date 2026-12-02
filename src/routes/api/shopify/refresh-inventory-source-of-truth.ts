import { createFileRoute } from "@tanstack/react-router";
import { createInventoryMatcher, findStaleRowIds } from "@/lib/inventory-refresh-plan";
import { mediaFromVariant, ShopifyVariantLike } from "@/lib/product-media";
import {
  requireOpsUser,
  saveShopifySyncRun,
  updateShopifySyncSettings,
} from "@/lib/shopify-sync.server";

type ShopifyProduct = {
  title: string | null;
  product_type: string | null;
  status: string | null;
  image: unknown;
  raw: unknown;
};

type ShopifyVariant = ShopifyVariantLike & {
  id: string;
  shopify_variant_id: string;
  shopify_product_id: string;
  sku: string | null;
  barcode: string | null;
  title: string | null;
  option1: string | null;
  option2: string | null;
  option3: string | null;
  price: number | string | null;
  inventory_item_id: string | null;
  raw: unknown;
  shopify_products?: ShopifyProduct | ShopifyProduct[] | null;
};

type InventoryItem = {
  inventory_item_id: string;
  unit_cost_amount: number | string | null;
};

type InventoryLevel = {
  inventory_item_id: string;
  available: number | null;
  available_quantity?: number | null;
  on_hand?: number | null;
  on_hand_quantity?: number | null;
  committed_quantity?: number | null;
  unavailable_quantity?: number | null;
  incoming_quantity?: number | null;
};

type LocalInventoryRow = {
  id: string;
  sku: string;
  shopify_variant_id?: string | null;
  inventory_item_id?: string | null;
  is_shopify_stale?: boolean | null;
  current_inventory: number;
  cost_price: number;
  sale_price: number;
};

function productRelation(value: ShopifyVariant["shopify_products"]) {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

function cleanOption(value: string | null | undefined) {
  if (!value || value === "Default Title") return null;
  return value;
}

function stockStatus(quantity: number) {
  if (quantity <= 0) return "Out of Stock";
  if (quantity <= 5) return "Low Stock";
  return "In Stock";
}

function numberValue(value: number | string | null | undefined) {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function addQuantity(
  map: Map<string, number>,
  itemId: string | null | undefined,
  value: number | null,
) {
  if (!itemId || value == null || !Number.isFinite(value)) return;
  map.set(itemId, (map.get(itemId) ?? 0) + Number(value));
}

function isMissingColumnError(error: unknown, column?: string) {
  const message =
    typeof error === "object" && error && "message" in error
      ? String((error as { message?: unknown }).message ?? "")
      : String(error ?? "");
  const lower = message.toLowerCase();
  return lower.includes("column") && (!column || message.includes(column));
}

function stripSourceColumns(payload: Record<string, unknown>) {
  const {
    shopify_product_id: _shopifyProductId,
    shopify_variant_id: _shopifyVariantId,
    inventory_item_id: _inventoryItemId,
    shopify_product_status: _shopifyProductStatus,
    shopify_product_type: _shopifyProductType,
    shopify_synced_at: _shopifySyncedAt,
    is_shopify_stale: _isShopifyStale,
    shopify_raw: _shopifyRaw,
    on_hand_quantity: _onHandQuantity,
    available_quantity: _availableQuantity,
    committed_quantity: _committedQuantity,
    unavailable_quantity: _unavailableQuantity,
    incoming_quantity: _incomingQuantity,
    ...legacyPayload
  } = payload;
  return legacyPayload;
}

async function loadInventoryLevels(supabaseAdmin: any) {
  const withOnHand = await supabaseAdmin
    .from("shopify_inventory_levels")
    .select(
      "inventory_item_id,available,available_quantity,on_hand,on_hand_quantity,committed_quantity,unavailable_quantity,incoming_quantity",
    );
  if (!withOnHand.error) {
    return {
      data: (withOnHand.data ?? []) as InventoryLevel[],
      hasOnHandColumn: true,
    };
  }
  if (!isMissingColumnError(withOnHand.error)) {
    throw new Error(`Could not load shopify_inventory_levels: ${withOnHand.error.message}`);
  }
  const legacyWithOnHand = await supabaseAdmin
    .from("shopify_inventory_levels")
    .select("inventory_item_id,available,on_hand");
  if (!legacyWithOnHand.error) {
    return {
      data: (legacyWithOnHand.data ?? []) as InventoryLevel[],
      hasOnHandColumn: true,
    };
  }
  if (!isMissingColumnError(legacyWithOnHand.error, "on_hand")) {
    throw new Error(`Could not load shopify_inventory_levels: ${legacyWithOnHand.error.message}`);
  }
  const availableOnly = await supabaseAdmin
    .from("shopify_inventory_levels")
    .select("inventory_item_id,available");
  if (availableOnly.error) {
    throw new Error(`Could not load shopify_inventory_levels: ${availableOnly.error.message}`);
  }
  return {
    data: (availableOnly.data ?? []) as InventoryLevel[],
    hasOnHandColumn: false,
  };
}

async function loadLocalInventory(supabaseAdmin: any) {
  const full = await supabaseAdmin
    .from("inventory")
    .select(
      "id,sku,shopify_variant_id,inventory_item_id,is_shopify_stale,current_inventory,cost_price,sale_price",
    );
  if (!full.error)
    return { data: (full.data ?? []) as LocalInventoryRow[], hasSourceColumns: true };
  if (!isMissingColumnError(full.error)) {
    throw new Error(`Could not load local inventory: ${full.error.message}`);
  }
  const legacy = await supabaseAdmin
    .from("inventory")
    .select("id,sku,current_inventory,cost_price,sale_price");
  if (legacy.error) throw new Error(`Could not load local inventory: ${legacy.error.message}`);
  return { data: (legacy.data ?? []) as LocalInventoryRow[], hasSourceColumns: false };
}

async function updateInventoryRow(
  supabaseAdmin: any,
  id: string,
  payload: Record<string, unknown>,
  hasSourceColumns: boolean,
) {
  const rowPayload = hasSourceColumns ? payload : stripSourceColumns(payload);
  const { error } = await supabaseAdmin.from("inventory").update(rowPayload).eq("id", id);
  if (!error) return hasSourceColumns;
  if (!hasSourceColumns || !isMissingColumnError(error)) {
    throw new Error(`Could not update inventory row ${id}: ${error.message}`);
  }
  const fallback = stripSourceColumns(payload);
  const fallbackResult = await supabaseAdmin.from("inventory").update(fallback).eq("id", id);
  if (fallbackResult.error) {
    throw new Error(`Could not update inventory row ${id}: ${fallbackResult.error.message}`);
  }
  return false;
}

async function insertInventoryRow(
  supabaseAdmin: any,
  payload: Record<string, unknown>,
  hasSourceColumns: boolean,
) {
  const rowPayload = hasSourceColumns ? payload : stripSourceColumns(payload);
  const { error } = await supabaseAdmin.from("inventory").insert(rowPayload);
  if (!error) return { inserted: true, hasSourceColumns };
  if (hasSourceColumns && isMissingColumnError(error)) {
    const fallback = await supabaseAdmin.from("inventory").insert(stripSourceColumns(payload));
    if (!fallback.error) return { inserted: true, hasSourceColumns: false };
    return { inserted: false, hasSourceColumns: false, error: fallback.error };
  }
  return { inserted: false, hasSourceColumns, error };
}

export type RefreshInventoryOptions = {
  filterInventoryItemIds?: string[] | null;
  filterVariantIds?: string[] | null;
  skipStaleMarking?: boolean;
  skipRunLog?: boolean;
};

export async function runRefreshInventoryFromSourceOfTruth(
  supabaseAdmin: any,
  options: RefreshInventoryOptions = {},
) {
  const filterInventoryItemIds =
    options.filterInventoryItemIds?.filter((v): v is string => Boolean(v)) ?? null;
  const filterVariantIds =
    options.filterVariantIds?.filter((v): v is string => Boolean(v)) ?? null;
  const hasFilter =
    (filterInventoryItemIds && filterInventoryItemIds.length > 0) ||
    (filterVariantIds && filterVariantIds.length > 0);
  const skipStaleMarking = options.skipStaleMarking ?? Boolean(hasFilter);
  const skipRunLog = options.skipRunLog ?? Boolean(hasFilter);



        const startedAt = new Date().toISOString();
        const syncType = "inventory_source_of_truth_refresh";
        let finishedAt: string | null = null;
        let variantsProcessed = 0;
        let rowsCreated = 0;
        let rowsUpdated = 0;
        let staleRowsMarked = 0;
        const skuConflicts: Array<{
          sku: string;
          shopify_variant_id: string;
          inventory_item_id: string | null;
          held_by_inventory_row_id: string;
          held_by_shopify_variant_id: string | null;
        }> = [];
        let missingOnHandCount = 0;
        let committedValuesReturnedFromShopify = 0;
        let committedValuesCalculatedByFallback = 0;
        let hasOnHandColumn = true;
        let hasInventorySourceColumns = true;
        let failedCount = 0;
        let stoppedReason = "not_started";

        const metadata = (extra: Record<string, unknown> = {}) => ({
          source: "synced_shopify_products_variants_inventory_levels",
          variants_processed: variantsProcessed,
          inventory_rows_created: rowsCreated,
          inventory_rows_updated: rowsUpdated,
          stale_rows_marked: staleRowsMarked,
          sku_conflicts_skipped: skuConflicts.length,
          sku_conflicts: skuConflicts,
          missing_on_hand_count: missingOnHandCount,
          committed_values_returned_from_shopify: committedValuesReturnedFromShopify,
          committed_values_calculated_by_fallback: committedValuesCalculatedByFallback,
          on_hand_column_present: hasOnHandColumn,
          inventory_source_columns_present: hasInventorySourceColumns,
          matching_priority: [
            "shopify_inventory_item_id",
            "shopify_variant_id",
            "shopify_product_id_plus_variant_id",
            "sku_fallback_for_unlinked_rows",
          ],
          sku_remaps_used: false,
          shopify_write_calls: false,
          failed_count: failedCount,
          stopped_reason: stoppedReason,
          ...extra,
        });

        try {
          if (!skipRunLog) {
            await updateShopifySyncSettings(supabaseAdmin, {
              last_sync_mode: syncType,
              last_sync_status: "running",
              last_error: null,
              updated_at: startedAt,
            });
          }


          stoppedReason = "loading_synced_shopify_tables";
          let variantsQuery = supabaseAdmin
            .from("shopify_variants")
            .select(
              "id,shopify_variant_id,shopify_product_id,sku,barcode,title,option1,option2,option3,price,inventory_item_id,raw,shopify_products(title,product_type,status,image,raw)",
            )
            // Variants Shopify no longer returns are not live: they must not
            // claim a SKU or revive their old inventory row.
            .eq("is_shopify_stale", false);
          if (filterInventoryItemIds && filterInventoryItemIds.length > 0) {
            variantsQuery = variantsQuery.in("inventory_item_id", filterInventoryItemIds);
          } else if (filterVariantIds && filterVariantIds.length > 0) {
            variantsQuery = variantsQuery.in("shopify_variant_id", filterVariantIds);
          }
          const [variantsResult, itemsResult, levelsResult, localResult] = await Promise.all([
            variantsQuery,
            supabaseAdmin
              .from("shopify_inventory_items")
              .select("inventory_item_id,unit_cost_amount"),
            loadInventoryLevels(supabaseAdmin),
            loadLocalInventory(supabaseAdmin),
          ]);


          if (variantsResult.error) {
            throw new Error(`Could not load shopify_variants: ${variantsResult.error.message}`);
          }
          if (itemsResult.error) {
            throw new Error(`Could not load shopify_inventory_items: ${itemsResult.error.message}`);
          }

          const variants = (variantsResult.data ?? []) as ShopifyVariant[];
          const items = (itemsResult.data ?? []) as InventoryItem[];
          const levels = levelsResult.data;
          const localRows = localResult.data;
          hasOnHandColumn = levelsResult.hasOnHandColumn;
          hasInventorySourceColumns = localResult.hasSourceColumns;
          variantsProcessed = variants.length;

          const costByItemId = new Map(
            items.map((item) => [item.inventory_item_id, numberValue(item.unit_cost_amount)]),
          );
          const availableByItemId = new Map<string, number>();
          const onHandByItemId = new Map<string, number>();
          const committedByItemId = new Map<string, number>();
          const unavailableByItemId = new Map<string, number>();
          const incomingByItemId = new Map<string, number>();
          for (const level of levels) {
            addQuantity(
              availableByItemId,
              level.inventory_item_id,
              level.available_quantity ?? level.available,
            );
            addQuantity(
              onHandByItemId,
              level.inventory_item_id,
              level.on_hand_quantity ?? level.on_hand ?? null,
            );
            addQuantity(
              committedByItemId,
              level.inventory_item_id,
              level.committed_quantity ?? null,
            );
            addQuantity(
              unavailableByItemId,
              level.inventory_item_id,
              level.unavailable_quantity ?? null,
            );
            addQuantity(incomingByItemId, level.inventory_item_id, level.incoming_quantity ?? null);
          }

          const currentVariantIds = new Set(
            variants.map((variant) => String(variant.shopify_variant_id)),
          );
          const currentInventoryItemIds = new Set(
            variants.map((variant) => variant.inventory_item_id).filter(Boolean) as string[],
          );
          const matcher = createInventoryMatcher(localRows);
          const refreshedAt = new Date().toISOString();

          // Mark rows of variants Shopify no longer has as stale FIRST. A stale
          // row keeps its historical SKU but stops reserving it, so the live
          // variant's row can take that SKU later in this same run.
          if (!skipStaleMarking && hasInventorySourceColumns) {
            stoppedReason = "marking_stale_local_inventory_rows";
            const staleIds = findStaleRowIds(localRows, currentVariantIds, currentInventoryItemIds);
            for (let i = 0; i < staleIds.length; i += 100) {
              const chunk = staleIds.slice(i, i + 100);
              const { error } = await supabaseAdmin
                .from("inventory")
                .update({
                  is_shopify_stale: true,
                  current_inventory: 0,
                  on_hand_quantity: 0,
                  available_quantity: 0,
                  committed_quantity: 0,
                  unavailable_quantity: 0,
                  incoming_quantity: 0,
                  shopify_synced_at: refreshedAt,
                } as never)
                .in("id", chunk);
              if (error) throw new Error(`Could not mark stale inventory rows: ${error.message}`);
              staleRowsMarked += chunk.length;
            }
            matcher.markStale(staleIds);
          }

          stoppedReason = "refreshing_local_inventory_rows";
          // A variant whose SKU is still held by another live row is retried
          // once at the end (covers SKUs swapped between two variants). If it
          // still conflicts, it is skipped and reported, never merged.
          const queue = [...variants];
          const retried = new Set<string>();
          for (let index = 0; index < queue.length; index++) {
            const variant = queue[index];
            if (!variant) continue;
            const sku = variant.sku?.trim() || `shopify-variant-${variant.shopify_variant_id}`;
            const planVariant = {
              shopify_variant_id: String(variant.shopify_variant_id),
              inventory_item_id: variant.inventory_item_id ?? null,
              sku,
            };
            const decision = matcher.resolve(planVariant);
            const recordConflict = (holder: LocalInventoryRow) =>
              skuConflicts.push({
                sku,
                shopify_variant_id: planVariant.shopify_variant_id,
                inventory_item_id: planVariant.inventory_item_id,
                held_by_inventory_row_id: holder.id,
                held_by_shopify_variant_id: holder.shopify_variant_id ?? null,
              });
            if (decision.action === "conflict") {
              if (!retried.has(planVariant.shopify_variant_id)) {
                retried.add(planVariant.shopify_variant_id);
                queue.push(variant);
              } else {
                recordConflict(decision.holder);
              }
              continue;
            }
            const product = productRelation(variant.shopify_products);
            const media = mediaFromVariant(variant);
            const inventoryItemId = variant.inventory_item_id ?? null;
            const hasOnHand = inventoryItemId ? onHandByItemId.has(inventoryItemId) : false;
            const hasAvailable = inventoryItemId ? availableByItemId.has(inventoryItemId) : false;
            const available = inventoryItemId ? (availableByItemId.get(inventoryItemId) ?? 0) : 0;
            const onHand = inventoryItemId ? (onHandByItemId.get(inventoryItemId) ?? 0) : 0;
            let committed = inventoryItemId
              ? (committedByItemId.get(inventoryItemId) ?? null)
              : null;
            if (committed != null) {
              committedValuesReturnedFromShopify++;
            } else if (hasOnHand && hasAvailable) {
              committed = Number((onHand - available).toFixed(2));
              committedValuesCalculatedByFallback++;
            } else {
              committed = 0;
            }
            const unavailable = inventoryItemId
              ? (unavailableByItemId.get(inventoryItemId) ?? 0)
              : 0;
            const incoming = inventoryItemId ? (incomingByItemId.get(inventoryItemId) ?? 0) : 0;
            if (!hasOnHand) missingOnHandCount++;

            const color = cleanOption(variant.option1);
            const size = cleanOption(variant.option2);
            const variantName =
              cleanOption(variant.title) ??
              ([color, size, cleanOption(variant.option3)].filter(Boolean).join(" / ") || null);
            const payload: any = {
              sku,
              product_name: product?.title ?? media.productTitle ?? "Untitled product",
              variant_name: variantName,
              color,
              size,
              barcode: variant.barcode ?? null,
              current_inventory: onHand,
              on_hand_quantity: hasOnHand ? onHand : null,
              available_quantity: available,
              committed_quantity: committed,
              unavailable_quantity: unavailable,
              incoming_quantity: incoming,
              cost_price: inventoryItemId ? (costByItemId.get(inventoryItemId) ?? 0) : 0,
              sale_price: numberValue(variant.price),
              status: stockStatus(onHand),
              product_images: media.imageUrl ? [media.imageUrl] : [],
              shopify_product_id: variant.shopify_product_id,
              shopify_variant_id: variant.shopify_variant_id,
              inventory_item_id: inventoryItemId,
              shopify_product_status:
                String(product?.status ?? "")
                  .trim()
                  .toLowerCase() || null,
              shopify_product_type: product?.product_type ?? null,
              shopify_synced_at: refreshedAt,
              is_shopify_stale: false,
              shopify_raw: {
                product: product?.raw ?? null,
                variant: variant.raw ?? null,
                on_hand_quantity_source: hasOnHand
                  ? "shopify_inventory_levels.on_hand_quantity"
                  : "missing_from_shopify_response",
                available_quantity: available,
                committed_quantity: committed,
                unavailable_quantity: unavailable,
                incoming_quantity: incoming,
              },
            };

            if (decision.action === "update") {
              hasInventorySourceColumns = await updateInventoryRow(
                supabaseAdmin,
                decision.row.id,
                payload,
                hasInventorySourceColumns,
              );
              rowsUpdated++;
              matcher.commit(decision.row, planVariant);
              continue;
            }

            const insertResult = await insertInventoryRow(
              supabaseAdmin,
              payload,
              hasInventorySourceColumns,
            );
            hasInventorySourceColumns = insertResult.hasSourceColumns;
            if (!insertResult.inserted) {
              throw new Error(
                `Could not insert inventory row for ${sku}: ${insertResult.error?.message}`,
              );
            }
            rowsCreated++;
            matcher.commit(
              {
                id: `pending:${planVariant.shopify_variant_id}`,
                sku,
                current_inventory: onHand,
                cost_price: payload.cost_price,
                sale_price: payload.sale_price,
              },
              planVariant,
            );
          }

          stoppedReason = "success";
          finishedAt = new Date().toISOString();
          if (!skipRunLog) {
            await updateShopifySyncSettings(supabaseAdmin, {
              last_sync_at: finishedAt,
              last_sync_mode: syncType,
              last_sync_status: missingOnHandCount > 0 ? "partial" : "success",
              last_error:
                missingOnHandCount > 0
                  ? "Some Shopify inventory levels did not include on_hand quantity."
                  : null,
              updated_at: finishedAt,
            });
            await saveShopifySyncRun(supabaseAdmin, {
              syncType,
              status: missingOnHandCount > 0 ? "partial" : "success",
              startedAt,
              finishedAt,
              recordsProcessed: variantsProcessed,
              createdCount: rowsCreated,
              updatedCount: rowsUpdated + staleRowsMarked,
              failedCount,
              pagesFetched: 0,
              metadata: metadata(),
            });
          }

          return Response.json({
            ok: true,
            status: missingOnHandCount > 0 ? "partial" : "success",
            variants_processed: variantsProcessed,
            inventory_rows_created: rowsCreated,
            inventory_rows_updated: rowsUpdated,
            stale_rows_marked: staleRowsMarked,
            sku_conflicts_skipped: skuConflicts.length,
            sku_conflicts: skuConflicts,
            missing_on_hand_count: missingOnHandCount,
            committed_values_returned_from_shopify: committedValuesReturnedFromShopify,
            committed_values_calculated_by_fallback: committedValuesCalculatedByFallback,
            on_hand_column_present: hasOnHandColumn,
            inventory_source_columns_present: hasInventorySourceColumns,
            source: "synced_shopify_products_variants_inventory_levels",
            sku_remaps_used: false,
            shopify_write_calls: false,
            filter_applied: Boolean(hasFilter),
          });
        } catch (error) {
          finishedAt = new Date().toISOString();
          failedCount = 1;
          const message = error instanceof Error ? error.message : String(error);
          if (!skipRunLog) {
            await updateShopifySyncSettings(supabaseAdmin, {
              last_sync_at: finishedAt,
              last_sync_mode: syncType,
              last_sync_status: "error",
              last_error: message,
              updated_at: finishedAt,
            }).catch(() => undefined);
            await saveShopifySyncRun(supabaseAdmin, {
              syncType,
              status: "error",
              startedAt,
              finishedAt,
              recordsProcessed: variantsProcessed,
              createdCount: rowsCreated,
              updatedCount: rowsUpdated + staleRowsMarked,
              failedCount,
              pagesFetched: 0,
              errorMessage: message,
              metadata: metadata(),
            }).catch(() => undefined);
          }

          return Response.json({ ok: false, error: message }, { status: 500 });
        }
}

export const Route = createFileRoute("/api/shopify/refresh-inventory-source-of-truth")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireOpsUser(request);
        if (!auth.ok) return auth.response;
        const { supabaseAdmin } = auth;
        let body: { variant_ids?: unknown; inventory_item_ids?: unknown } = {};
        try {
          const raw = await request.text();
          if (raw.trim().length > 0) body = JSON.parse(raw);
        } catch {
          body = {};
        }
        const filterVariantIds = Array.isArray(body.variant_ids)
          ? (body.variant_ids as unknown[]).map(String).filter(Boolean)
          : null;
        const filterInventoryItemIds = Array.isArray(body.inventory_item_ids)
          ? (body.inventory_item_ids as unknown[]).map(String).filter(Boolean)
          : null;
        return runRefreshInventoryFromSourceOfTruth(supabaseAdmin, {
          filterVariantIds,
          filterInventoryItemIds,
        });
      },
    },
  },
});

