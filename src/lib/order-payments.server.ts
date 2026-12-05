// Fetch and store Shopify payment transactions and archive history (idempotent).
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  fetchShopifyWithRetry,
  getShopifyAdminConfig,
  shopifyHeaders,
} from "@/lib/shopify-sync.server";
import { normalizePaymentTransactions, type PaymentTxInput } from "@/lib/order-payments";

/** REST transactions of one order. Returns null when they could not be read. */
export async function fetchOrderTransactions(
  shopifyOrderId: string,
): Promise<PaymentTxInput[] | null> {
  try {
    const config = getShopifyAdminConfig();
    if (!config.ok) throw new Error(config.error);
    const url = `https://${config.domain}/admin/api/${config.apiVersion}/orders/${encodeURIComponent(shopifyOrderId)}/transactions.json`;
    const res = await fetchShopifyWithRetry(url, shopifyHeaders(config.accessToken));
    if (!res.ok) throw new Error(`status ${res.status}`);
    const json = (await res.json()) as { transactions?: PaymentTxInput[] | null };
    return Array.isArray(json.transactions) ? json.transactions : [];
  } catch (error) {
    console.warn(
      `Shopify transactions lookup failed for order ${shopifyOrderId}`,
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

/** Upsert by Shopify transaction id: repeated syncs/webhooks never duplicate a payment. */
export async function saveOrderPaymentTransactions(
  supabaseAdmin: any,
  orderId: string,
  shopifyOrderId: string,
  txs: PaymentTxInput[] | null,
) {
  if (txs == null) return { saved: 0, ok: false };
  const rows = normalizePaymentTransactions(orderId, shopifyOrderId, txs).map((r) => ({
    ...r,
    synced_at: new Date().toISOString(),
  }));
  if (rows.length) {
    const { error } = await supabaseAdmin
      .from("order_payment_transactions")
      .upsert(rows, { onConflict: "shopify_transaction_id" });
    if (error) {
      console.warn(
        `order_payment_transactions upsert failed for ${shopifyOrderId}: ${error.message}`,
      );
      return { saved: 0, ok: false };
    }
  }
  await supabaseAdmin
    .from("orders")
    .update({ payments_synced_at: new Date().toISOString() } as never)
    .eq("id", orderId);
  return { saved: rows.length, ok: true };
}

const BACKFILL_QUERY = `query($ids:[ID!]!) { nodes(ids:$ids) { ... on Order { id closedAt
  closedEv: events(first: 5, query: "action:closed", sortKey: CREATED_AT) { nodes { createdAt } }
  reopenEv: events(first: 5, query: "action:re_opened", sortKey: CREATED_AT) { nodes { createdAt } }
  transactions(first: 50) { id kind status gateway processedAt amountSet { shopMoney { amount } } parentTransaction { id } } } } }`;

/**
 * One-time history backfill for orders that were ever archived and whose payments
 * were never read: stores payment transactions and archive/unarchive events, and
 * sets first_archived_at to Shopify's first archive event (events are kept 1 year;
 * older orders keep their stored archive date and are flagged by the review view).
 */
export async function backfillOrderPayments(supabaseAdmin: any, limit = 300) {
  const config = getShopifyAdminConfig();
  if (!config.ok) return { ok: false, error: config.error, processed: 0 };
  const { data: orders, error } = await supabaseAdmin
    .from("orders")
    .select("id,shopify_order_id")
    .not("first_archived_at", "is", null)
    .is("payments_synced_at", null)
    .not("shopify_order_id", "is", null)
    .order("first_archived_at", { ascending: false })
    .limit(limit);
  if (error) return { ok: false, error: error.message, processed: 0 };
  let processed = 0;
  for (let i = 0; i < (orders ?? []).length; i += 25) {
    const batch = orders.slice(i, i + 25);
    const res = await fetchShopifyWithRetry(
      `https://${config.domain}/admin/api/${config.apiVersion}/graphql.json`,
      shopifyHeaders(config.accessToken),
      {
        method: "POST",
        body: JSON.stringify({
          query: BACKFILL_QUERY,
          variables: { ids: batch.map((o: any) => `gid://shopify/Order/${o.shopify_order_id}`) },
        }),
      },
    );
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok || json.errors)
      return {
        ok: false,
        error: JSON.stringify(json.errors ?? res.status).slice(0, 300),
        processed,
      };
    for (const node of json.data?.nodes ?? []) {
      if (!node?.id) continue;
      const sid = String(node.id).split("/").pop()!;
      const order = batch.find((o: any) => String(o.shopify_order_id) === sid);
      if (!order) continue;
      const archiveEvents = [
        ...(node.closedEv?.nodes ?? []).map((e: any) => ({
          order_id: order.id,
          event: "archived",
          happened_at: e.createdAt,
          source: "shopify_events",
        })),
        ...(node.reopenEv?.nodes ?? []).map((e: any) => ({
          order_id: order.id,
          event: "unarchived",
          happened_at: e.createdAt,
          source: "shopify_events",
        })),
      ];
      if (archiveEvents.length) {
        await supabaseAdmin.from("order_archive_events").upsert(archiveEvents, {
          onConflict: "order_id,event,happened_at",
          ignoreDuplicates: true,
        });
      }
      const firstClosed = (node.closedEv?.nodes ?? [])[0]?.createdAt ?? null;
      if (firstClosed) {
        // the orders trigger only ever moves first_archived_at earlier
        await supabaseAdmin
          .from("orders")
          .update({
            first_archived_at: firstClosed,
            first_archived_source: "shopify_events",
          } as never)
          .eq("id", order.id);
      }
      await saveOrderPaymentTransactions(supabaseAdmin, order.id, sid, node.transactions ?? []);
      processed++;
    }
    // orders Shopify no longer returns (deleted): mark read so they are not retried forever
    const returned = new Set(
      (json.data?.nodes ?? []).filter(Boolean).map((n: any) => String(n.id).split("/").pop()),
    );
    const missing = batch
      .filter((o: any) => !returned.has(String(o.shopify_order_id)))
      .map((o: any) => o.id);
    if (missing.length)
      await supabaseAdmin
        .from("orders")
        .update({ payments_synced_at: new Date().toISOString() } as never)
        .in("id", missing);
  }
  return { ok: true, processed };
}
