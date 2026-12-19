/* eslint-disable @typescript-eslint/no-explicit-any */
// Customer Growth: slim, read-only copy of the Shopify order history (cg_orders / cg_order_items),
// then cg_refresh(). The app's own order sync, orders table and finance are never touched.
//   * First runs walk the whole history oldest-updated first, saving the cursor after every page,
//     so a time-boxed run can stop anywhere and the next one continues.
//   * Afterwards only orders Shopify changed since the checkpoint (minus a 5-minute overlap) are read.
import {
  fetchShopifyWithRetry,
  getShopifyAdminConfig,
  shopifyHeaders,
} from "@/lib/shopify-sync.server";

const PAGE = 50;

const QUERY = `query CgOrders($first: Int!, $after: String, $query: String) {
  orders(first: $first, after: $after, sortKey: UPDATED_AT, query: $query) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt updatedAt cancelledAt test
      displayFinancialStatus displayFulfillmentStatus sourceName tags discountCodes
      phone email
      totalPriceSet { shopMoney { amount } }
      currentTotalPriceSet { shopMoney { amount } }
      totalRefundedSet { shopMoney { amount } }
      totalDiscountsSet { shopMoney { amount } }
      customer { id displayName defaultPhoneNumber { phoneNumber } defaultEmailAddress { emailAddress marketingState } }
      shippingAddress { name phone city province }
      lineItems(first: 50) {
        nodes {
          id title variantTitle sku quantity currentQuantity
          product { id productType }
          variant { id }
          originalUnitPriceSet { shopMoney { amount } }
        }
      }
    }
  }
}`;

const gidTail = (gid: unknown) => {
  const s = typeof gid === "string" ? gid : "";
  const tail = s.split("/").pop() ?? "";
  return tail.split("?")[0] || null;
};
const money = (v: any) => {
  const n = Number(v?.shopMoney?.amount);
  return Number.isFinite(n) ? n : 0;
};
const text = (v: unknown) => {
  const s = typeof v === "string" ? v.trim() : "";
  return s || null;
};

export function mapShopifyOrder(node: any) {
  const orderId = gidTail(node?.id);
  if (!orderId || !node?.createdAt) return null;
  const ship = node.shippingAddress ?? {};
  const cust = node.customer ?? {};
  const order = {
    shopify_order_id: orderId,
    order_number: text(node.name),
    shopify_created_at: node.createdAt,
    shopify_updated_at: node.updatedAt ?? null,
    shopify_customer_id: gidTail(cust.id),
    phone: text(ship.phone) ?? text(node.phone) ?? text(cust.defaultPhoneNumber?.phoneNumber),
    email:
      (text(node.email) ?? text(cust.defaultEmailAddress?.emailAddress))?.toLowerCase() ?? null,
    customer_name: text(ship.name) ?? text(cust.displayName),
    city: text(ship.city),
    province: text(ship.province),
    cancelled_at: node.cancelledAt ?? null,
    is_test: node.test === true,
    financial_status: text(node.displayFinancialStatus),
    fulfillment_status: text(node.displayFulfillmentStatus),
    total_price: money(node.totalPriceSet),
    current_total_price: money(node.currentTotalPriceSet),
    total_refunded: money(node.totalRefundedSet),
    total_discounts: money(node.totalDiscountsSet),
    discount_codes: Array.isArray(node.discountCodes) ? node.discountCodes.filter(Boolean) : [],
    source_name: text(node.sourceName),
    tags: Array.isArray(node.tags) ? node.tags : [],
    email_marketing_state: text(cust.defaultEmailAddress?.marketingState),
    synced_at: new Date().toISOString(),
  };
  const items = (node.lineItems?.nodes ?? [])
    .map((li: any) => {
      const id = gidTail(li?.id);
      if (!id) return null;
      return {
        shopify_line_item_id: id,
        shopify_order_id: orderId,
        shopify_product_id: gidTail(li.product?.id),
        shopify_variant_id: gidTail(li.variant?.id),
        sku: text(li.sku),
        title: text(li.title),
        variant_title: text(li.variantTitle),
        product_type: text(li.product?.productType),
        quantity: Number(li.quantity) || 0,
        current_quantity: typeof li.currentQuantity === "number" ? li.currentQuantity : null,
        unit_price: money(li.originalUnitPriceSet),
      };
    })
    .filter(Boolean);
  return { order, items };
}

export type GrowthSyncResult = {
  ok: boolean;
  error?: string;
  pages: number;
  orders: number;
  history_complete: boolean;
  refreshed: boolean;
};

export async function runCustomerGrowthSync(
  db: any,
  opts: { maxMs?: number; refresh?: boolean } = {},
): Promise<GrowthSyncResult> {
  const started = Date.now();
  const maxMs = opts.maxMs ?? 40_000;
  const out: GrowthSyncResult = {
    ok: true,
    pages: 0,
    orders: 0,
    history_complete: false,
    refreshed: false,
  };

  const cfg = getShopifyAdminConfig();
  if (!cfg.ok) return { ...out, ok: false, error: cfg.error };

  const { data: st, error: stErr } = await db
    .from("cg_settings")
    .select("history_checkpoint,history_cursor,history_complete_at,history_orders_seen")
    .eq("id", 1)
    .maybeSingle();
  if (stErr || !st) return { ...out, ok: false, error: stErr?.message ?? "cg_settings missing" };

  const backfilling = !st.history_complete_at;
  let cursor: string | null = backfilling ? (st.history_cursor ?? null) : null;
  let checkpoint: string | null = st.history_checkpoint ?? null;
  const query =
    !backfilling && checkpoint
      ? `updated_at:>='${new Date(new Date(checkpoint).getTime() - 5 * 60_000).toISOString()}'`
      : null;
  let seen = Number(st.history_orders_seen) || 0;
  let done = false;
  const endpoint = `https://${cfg.domain}/admin/api/${cfg.apiVersion}/graphql.json`;

  try {
    while (!done && Date.now() - started < maxMs) {
      const res = await fetchShopifyWithRetry(endpoint, shopifyHeaders(cfg.accessToken), {
        method: "POST",
        body: JSON.stringify({ query: QUERY, variables: { first: PAGE, after: cursor, query } }),
      });
      const body = (await res.json().catch(() => null)) as any;
      if (!res.ok || body?.errors?.length) {
        const msg = body?.errors?.[0]?.message ?? `Shopify HTTP ${res.status}`;
        throw new Error(msg);
      }
      const conn = body?.data?.orders;
      const mapped = (conn?.nodes ?? []).map(mapShopifyOrder).filter(Boolean) as Array<{
        order: Record<string, unknown>;
        items: Array<Record<string, unknown>>;
      }>;
      if (mapped.length) {
        const { error: oErr } = await db.from("cg_orders").upsert(
          mapped.map((m) => m.order),
          { onConflict: "shopify_order_id" },
        );
        if (oErr) throw new Error(oErr.message);
        const items = mapped.flatMap((m) => m.items);
        if (items.length) {
          const { error: iErr } = await db
            .from("cg_order_items")
            .upsert(items, { onConflict: "shopify_line_item_id" });
          if (iErr) throw new Error(iErr.message);
        }
        for (const m of mapped) {
          const u = m.order.shopify_updated_at as string | null;
          if (u && (!checkpoint || u > checkpoint)) checkpoint = u;
        }
      }
      out.pages += 1;
      out.orders += mapped.length;
      seen += backfilling ? mapped.length : 0;
      cursor = conn?.pageInfo?.endCursor ?? cursor;
      done = !conn?.pageInfo?.hasNextPage;
      // save progress after every page: a stopped run continues from here
      const patch: Record<string, unknown> = {
        history_checkpoint: checkpoint,
        history_orders_seen: seen,
        last_sync_at: new Date().toISOString(),
        last_sync_error: null,
      };
      if (backfilling) {
        patch.history_cursor = done ? null : cursor;
        if (done) patch.history_complete_at = new Date().toISOString();
      }
      const { error: sErr } = await db.from("cg_settings").update(patch).eq("id", 1);
      if (sErr) throw new Error(sErr.message);
    }
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await db
      .from("cg_settings")
      .update({ last_sync_error: error.slice(0, 500) })
      .eq("id", 1);
    return { ...out, ok: false, error };
  }

  out.history_complete = backfilling ? done : true;
  if (opts.refresh !== false && (out.orders > 0 || !backfilling)) {
    const { error } = await db.rpc("cg_refresh");
    if (error) return { ...out, ok: false, error: `refresh: ${error.message}` };
    out.refreshed = true;
  }
  return out;
}
