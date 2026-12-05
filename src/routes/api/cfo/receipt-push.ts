// Push a confirmed physical receipt to Shopify inventory (explicit user action).
// Each receipt line is claimed once (pending -> adjusted), so a double click or a
// retry can never add the same quantity twice. Selling prices are never changed;
// the unit cost is updated only when the receipt says update_costs.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createFileRoute } from "@tanstack/react-router";
import { requireRoles } from "@/lib/route-auth.server";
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

export const Route = createFileRoute("/api/cfo/receipt-push")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireRoles(request, ["admin", "finance"]);
        if (!auth.ok) return auth.response;
        const db: any = auth.supabaseAdmin;
        const { receipt_id } = (await request.json().catch(() => ({}))) as { receipt_id?: string };
        if (!receipt_id) return Response.json({ error: "receipt_id required" }, { status: 400 });
        const cfg = getShopifyAdminConfig();
        if (!cfg.ok) return Response.json({ error: cfg.error }, { status: cfg.status });

        const { data: receipt } = await db
          .from("fin_inventory_receipts")
          .select("id,update_costs,status")
          .eq("id", receipt_id)
          .maybeSingle();
        if (!receipt || receipt.status === "cancelled")
          return Response.json({ error: "receipt not found" }, { status: 404 });
        const { data: loc } = await db
          .from("shopify_locations")
          .select("shopify_location_id")
          .eq("active", true)
          .limit(2);
        if (!loc?.length)
          return Response.json({ error: "no active Shopify location" }, { status: 400 });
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
              `mutation($input: InventoryAdjustQuantitiesInput!) { inventoryAdjustQuantities(input: $input) { userErrors { field message } } }`,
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
            results.push({ sku: line.sku, status: "adjusted", quantity: line.quantity });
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
        return Response.json({ receipt_id, results });
      },
    },
  },
});
