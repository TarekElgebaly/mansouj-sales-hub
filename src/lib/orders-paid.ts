import { isCancelledOrder } from "@/lib/order-finance";

// "Orders Paid" rule for Finance: an order counts as paid when it was paid
// online through Kashier (i.e. not Cash on Delivery), Shopify archived it, or
// its cash was collected (collected_at is set).
// Cancelled orders never count, whatever their gateway or archived state.
export const ORDERS_PAID_FILTER = "paid_or_archived";

export function isPaidOrArchivedOrder(order: {
  order_status?: string | null;
  payment_gateway?: string | null;
  is_shopify_archived?: boolean | null;
  collected_at?: string | null;
}): boolean {
  if (isCancelledOrder(order)) return false;
  return (
    String(order.payment_gateway ?? "").toLowerCase().includes("kashier") ||
    order.is_shopify_archived === true ||
    order.collected_at != null
  );
}

/** Newest first by Shopify creation time; orders without one go last. */
export function byShopifyCreatedDesc(
  a: { shopify_created_at?: string | null },
  b: { shopify_created_at?: string | null },
): number {
  const ta = a.shopify_created_at ? Date.parse(a.shopify_created_at) : NaN;
  const tb = b.shopify_created_at ? Date.parse(b.shopify_created_at) : NaN;
  return (Number.isFinite(tb) ? tb : -Infinity) - (Number.isFinite(ta) ? ta : -Infinity) || 0;
}
