// Push a confirmed physical receipt to Shopify inventory. Each receipt line is claimed
// once (pending -> adjusted), so a double click, a retry or an approved AI action can
// never add the same quantity twice. Selling prices are never changed; the unit cost
// is updated only when the receipt says update_costs.
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  fetchShopifyWithRetry,
  getShopifyAdminConfig,
  shopifyHeaders,
} from "@/lib/shopify-sync.server";
import { enqueueInventoryRefresh } from "@/lib/inventory-refresh-queue.server";

async function gql(cfg: any, query: string, variables: any) {
  const res = await fetchShopifyWithRetry(
    `https://${cfg.domain}/admin/api/${cfg.apiVersion}/graphql.json`,
    shopifyHeaders(cfg.accessToken),
    {
      method: "POST",
      body: JSON.stringify({ query, variables }),
    },
  );
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || json.errors) throw new Error(JSON.stringify(json.errors ?? json).slice(0, 300));
  return json.data;
}

export async function pushReceiptToShopify(
  db: any,
  receipt_id: string,
): Promise<{ ok: boolean; status?: number; error?: string; results?: any[] }> {
  const cfg = getShopifyAdminConfig();
  if (!cfg.ok) return { ok: false, error: cfg.error, status: cfg.status };

  const { data: receipt } = await db
    .from("fin_inventory_receipts")
    .select("id,update_costs,status")
    .eq("id", receipt_id)
    .maybeSingle();
  if (!receipt || receipt.status === "cancelled")
    return { ok: false, error: "receipt not found", status: 404 };
  const { data: loc } = await db
    .from("shopify_locations")
    .select("shopify_location_id")
    .eq("active", true)
    .limit(2);
  if (!loc?.length) return { ok: false, error: "no active Shopify location", status: 400 };
  if (loc.length > 1)
    return Response.json(
      { error: "more than one active location: choose a location first" },
      { status: 400 },
    );
  const locationId = `gid://shopify/Location/${loc[0].shopify_location_id}`;

  const { data: lines } = await db
    .from("fin_inventory_receipt_lines")
    .select("*")
    .eq("receipt_id", receipt_id)
    .eq("shopify_status", "pending");
  const results: any[] = [];
  const variantIds: string[] = [];
  for (const line of lines ?? []) {
    // claim the line first: only one request can move it out of 'pending'
    const { data: claimed } = await db
      .from("fin_inventory_receipt_lines")
      .update({ shopify_status: "adjusted", shopify_adjusted_at: new Date().toISOString() })
      .eq("id", line.id)
      .eq("shopify_status", "pending")
      .select("id")
      .maybeSingle();
    if (!claimed) continue;
    let itemId = line.inventory_item_id;
    if (!itemId) {
      const { data: inv } = await db
        .from("inventory")
        .select("inventory_item_id,shopify_variant_id")
        .eq("sku", line.sku)
        .eq("is_shopify_stale", false)
        .limit(2);
      if (inv?.length === 1) itemId = inv[0].inventory_item_id;
    }
    if (!itemId) {
      await db
        .from("fin_inventory_receipt_lines")
        .update({
          shopify_status: "skipped",
          shopify_error: "SKU not linked to one Shopify inventory item",
        })
        .eq("id", line.id);
      results.push({ sku: line.sku, status: "skipped" });
      continue;
    }
    try {
      const data = await gql(
        cfg,
        `mutation($input: InventoryAdjustQuantitiesInput!) { inventoryAdjustQuantities(input: $input) { inventoryAdjustmentGroup { changes { name delta quantityAfterChange } } userErrors { field message } } }`,
        {
          input: {
            reason: "received",
            name: "available",
            referenceDocumentUri: `gid://mansouj/PurchaseReceipt/${receipt_id}`,
            changes: [
              {
                inventoryItemId: `gid://shopify/InventoryItem/${itemId}`,
                locationId,
                delta: Math.round(Number(line.quantity)),
              },
            ],
          },
        },
      );
      const ue = data?.inventoryAdjustQuantities?.userErrors ?? [];
      if (ue.length) throw new Error(ue.map((u: any) => u.message).join("; "));
      if (receipt.update_costs && line.unit_cost != null) {
        await gql(
          cfg,
          `mutation($id: ID!, $input: InventoryItemInput!) { inventoryItemUpdate(id: $id, input: $input) { userErrors { message } } }`,
          {
            id: `gid://shopify/InventoryItem/${itemId}`,
            input: { cost: Number(line.unit_cost) },
          },
        );
      }
      await db
        .from("fin_inventory_receipt_lines")
        .update({ inventory_item_id: itemId, shopify_error: null })
        .eq("id", line.id);
      const { data: v } = await db
        .from("inventory")
        .select("shopify_variant_id")
        .eq("inventory_item_id", itemId)
        .limit(1);
      if (v?.[0]?.shopify_variant_id) variantIds.push(String(v[0].shopify_variant_id));
      // Shopify's own answer is the verification: the delta it applied and the quantity after it
      const ch = (data?.inventoryAdjustQuantities?.inventoryAdjustmentGroup?.changes ?? []).find(
        (c: any) => c.name === "available",
      );
      results.push({
        sku: line.sku,
        status: "adjusted",
        quantity: line.quantity,
        shopify_delta: ch?.delta ?? null,
        available_after: ch?.quantityAfterChange ?? null,
      });
    } catch (e) {
      // Shopify did not confirm: release the claim as failed (safe to retry after review)
      await db
        .from("fin_inventory_receipt_lines")
        .update({
          shopify_status: "failed",
          shopify_adjusted_at: null,
          shopify_error: e instanceof Error ? e.message : String(e),
        })
        .eq("id", line.id);
      results.push({
        sku: line.sku,
        status: "failed",
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  const { data: all } = await db
    .from("fin_inventory_receipt_lines")
    .select("shopify_status")
    .eq("receipt_id", receipt_id);
  const done = (all ?? []).every((l: any) => l.shopify_status === "adjusted");
  await db
    .from("fin_inventory_receipts")
    .update({ status: done ? "pushed" : "partially_pushed" })
    .eq("id", receipt_id);
  if (variantIds.length)
    await enqueueInventoryRefresh(db, {
      variantIds,
      sourceEventType: "purchase_receipt",
      sourceOrderId: receipt_id,
      sourceOrderNumber: null,
    } as any).catch(() => null);
  return { ok: true, results };
}

/** Read the live "available" quantity of inventory items at the single active location. */
async function readAvailable(cfg: any, locationId: string, itemIds: string[]) {
  const data = await gql(
    cfg,
    `query($ids: [ID!]!, $loc: ID!) { nodes(ids: $ids) { ... on InventoryItem { id tracked inventoryLevel(locationId: $loc) { quantities(names: ["available"]) { name quantity } } } } }`,
    { ids: itemIds.map((i) => `gid://shopify/InventoryItem/${i}`), loc: locationId },
  );
  const out = new Map<string, { tracked: boolean; available: number | null }>();
  for (const n of data?.nodes ?? []) {
    if (!n?.id) continue;
    const q = n.inventoryLevel?.quantities?.find((x: any) => x.name === "available");
    out.set(String(n.id).split("/").pop()!, {
      tracked: !!n.tracked,
      available: q ? Number(q.quantity) : null,
    });
  }
  return out;
}

/**
 * Stock count: set Shopify "available" to the physically counted quantity. Reads the live
 * quantity right before, applies the difference once (reason "correction"), then reads
 * again: the second read is the verification. Untracked items are never touched.
 */
export async function setShopifyStock(
  db: any,
  items: Array<{ sku: string; inventory_item_id: string; counted: number }>,
  reference: string,
): Promise<{ ok: boolean; error?: string; results: any[] }> {
  const cfg = getShopifyAdminConfig();
  if (!cfg.ok) return { ok: false, error: cfg.error, results: [] };
  const { data: loc } = await db
    .from("shopify_locations")
    .select("shopify_location_id")
    .eq("active", true)
    .limit(2);
  if (loc?.length !== 1)
    return { ok: false, error: "exactly one active Shopify location is required", results: [] };
  const locationId = `gid://shopify/Location/${loc[0].shopify_location_id}`;
  const ids = items.map((i) => String(i.inventory_item_id));
  const before = await readAvailable(cfg, locationId, ids);
  const changes: any[] = [];
  const results: any[] = [];
  for (const it of items) {
    const b = before.get(String(it.inventory_item_id));
    if (!b || !b.tracked || b.available == null) {
      results.push({ sku: it.sku, status: "skipped", error: "not tracked at this location" });
      continue;
    }
    const delta = Math.round(it.counted) - b.available;
    results.push({
      sku: it.sku,
      before: b.available,
      counted: it.counted,
      delta,
      status: delta ? "pending" : "unchanged",
    });
    if (delta)
      changes.push({
        inventoryItemId: `gid://shopify/InventoryItem/${it.inventory_item_id}`,
        locationId,
        delta,
      });
  }
  if (changes.length) {
    const data = await gql(
      cfg,
      `mutation($input: InventoryAdjustQuantitiesInput!) { inventoryAdjustQuantities(input: $input) { inventoryAdjustmentGroup { id } userErrors { field message } } }`,
      {
        input: {
          reason: "correction",
          name: "available",
          referenceDocumentUri: reference,
          changes,
        },
      },
    );
    const ue = data?.inventoryAdjustQuantities?.userErrors ?? [];
    if (ue.length) {
      results.forEach(
        (r) =>
          r.status === "pending" &&
          ((r.status = "failed"), (r.error = ue.map((u: any) => u.message).join("; "))),
      );
      return { ok: false, error: "Shopify refused the stock count", results };
    }
  }
  const after = await readAvailable(cfg, locationId, ids);
  for (const r of results) {
    const it = items.find((i) => i.sku === r.sku)!;
    const a = after.get(String(it.inventory_item_id));
    if (r.status === "skipped") continue;
    r.after = a?.available ?? null;
    r.status = r.after === Math.round(it.counted) ? "verified" : "mismatch";
  }
  await enqueueInventoryRefresh(db, {
    inventoryItemIds: ids,
    sourceEventType: "stock_count",
    sourceOrderId: null,
    sourceOrderNumber: null,
  }).catch(() => null);
  return { ok: results.every((r) => r.status !== "failed" && r.status !== "mismatch"), results };
}
