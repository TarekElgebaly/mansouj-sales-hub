// Pure helpers that turn Shopify's `refunds` array (REST order payload) into
// refund records we can store once and report on separately from the order.
//
// Rules (Phase 02A):
// - A refund's money amount = sum of its refund transactions whose status is
//   "success". Pending/failed refund transactions are kept for audit but never
//   counted as money returned.
// - Refunded quantities come from refund_line_items, per Shopify line item id.
// - restock_type is kept as-is ("return", "cancel", "no_restock", "legacy_restock")
//   so a later phase can decide which returned units go back to stock (COGS
//   reversal) and which do not.
// - Shopify refund id is the identity: the same refund seen twice (webhook +
//   sync, or two syncs) is one record.

export type ShopifyRefundTransaction = {
  id?: number | string | null;
  kind?: string | null;
  status?: string | null;
  amount?: string | number | null;
  gateway?: string | null;
  processed_at?: string | null;
  created_at?: string | null;
};

export type ShopifyRefundLineItem = {
  id?: number | string | null;
  line_item_id?: number | string | null;
  quantity?: number | string | null;
  restock_type?: string | null;
  subtotal?: string | number | null;
  total_tax?: string | number | null;
};

export type ShopifyRefund = {
  id?: number | string | null;
  created_at?: string | null;
  processed_at?: string | null;
  note?: string | null;
  restock?: boolean | null;
  transactions?: ShopifyRefundTransaction[] | null;
  refund_line_items?: ShopifyRefundLineItem[] | null;
  order_adjustments?: Array<{ amount?: string | number | null; kind?: string | null }> | null;
};

export type NormalizedRefundLine = {
  shopify_line_item_id: string;
  quantity: number;
  restock_type: string | null;
  subtotal: number;
};

export type NormalizedRefund = {
  shopify_refund_id: string;
  shopify_order_id: string;
  refund_created_at: string | null;
  refund_processed_at: string | null;
  /** Money actually returned: successful refund transactions only. */
  amount_refunded: number;
  /** Refund transactions not (yet) successful — never counted as money. */
  amount_pending_or_failed: number;
  gateways: string[];
  transaction_ids: string[];
  transactions: Array<{
    id: string | null;
    kind: string | null;
    status: string | null;
    amount: number;
    gateway: string | null;
    processed_at: string | null;
  }>;
  line_items: NormalizedRefundLine[];
  refunded_quantity: number;
  restocked_quantity: number;
  note: string | null;
};

function num(value: unknown): number {
  if (value == null || value === "") return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

const RESTOCK_TYPES_BACK_TO_STOCK = new Set(["return", "cancel", "legacy_restock"]);

export function normalizeShopifyRefunds(
  shopifyOrderId: string,
  refunds: ShopifyRefund[] | null | undefined,
): NormalizedRefund[] {
  const byId = new Map<string, NormalizedRefund>();

  for (const refund of refunds ?? []) {
    if (refund?.id == null) continue;
    const refundId = String(refund.id);
    if (byId.has(refundId)) continue; // same refund listed twice: keep the first

    const transactions = (refund.transactions ?? [])
      .filter((t) => (t?.kind ?? "refund") === "refund")
      .map((t) => ({
        id: t.id == null ? null : String(t.id),
        kind: t.kind ?? null,
        status: t.status ?? null,
        amount: num(t.amount),
        gateway: t.gateway ?? null,
        processed_at: t.processed_at ?? t.created_at ?? null,
      }));

    const success = transactions.filter((t) => t.status === "success");
    const notSuccess = transactions.filter((t) => t.status !== "success");

    const lines: NormalizedRefundLine[] = [];
    for (const rli of refund.refund_line_items ?? []) {
      if (rli?.line_item_id == null) continue;
      const qty = Math.max(0, Math.trunc(num(rli.quantity)));
      lines.push({
        shopify_line_item_id: String(rli.line_item_id),
        quantity: qty,
        restock_type: rli.restock_type ? String(rli.restock_type).toLowerCase() : null,
        subtotal: round2(num(rli.subtotal)),
      });
    }

    byId.set(refundId, {
      shopify_refund_id: refundId,
      shopify_order_id: shopifyOrderId,
      refund_created_at: refund.created_at ?? null,
      refund_processed_at: refund.processed_at ?? refund.created_at ?? null,
      amount_refunded: round2(success.reduce((s, t) => s + t.amount, 0)),
      amount_pending_or_failed: round2(notSuccess.reduce((s, t) => s + t.amount, 0)),
      gateways: Array.from(new Set(success.map((t) => t.gateway).filter(Boolean) as string[])),
      transaction_ids: transactions.map((t) => t.id).filter(Boolean) as string[],
      transactions,
      line_items: lines,
      refunded_quantity: lines.reduce((s, l) => s + l.quantity, 0),
      restocked_quantity: lines
        .filter((l) => l.restock_type && RESTOCK_TYPES_BACK_TO_STOCK.has(l.restock_type))
        .reduce((s, l) => s + l.quantity, 0),
      note: refund.note ?? null,
    });
  }

  return Array.from(byId.values()).sort((a, b) =>
    String(a.refund_processed_at ?? "").localeCompare(String(b.refund_processed_at ?? "")),
  );
}

/** Units refunded per Shopify line item id, across every refund on the order. */
export function refundedQuantityByLine(refunds: NormalizedRefund[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const refund of refunds) {
    for (const line of refund.line_items) {
      map.set(line.shopify_line_item_id, (map.get(line.shopify_line_item_id) ?? 0) + line.quantity);
    }
  }
  return map;
}

/**
 * Units refunded with restock_type "no_restock", per Shopify line item id.
 * These goods did not come back, so their cost is not reversed out of COGS
 * until Phase 02B defines the accounting rule.
 */
export function noRestockQuantityByLine(refunds: NormalizedRefund[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const refund of refunds) {
    for (const line of refund.line_items) {
      if (line.restock_type !== "no_restock") continue;
      map.set(line.shopify_line_item_id, (map.get(line.shopify_line_item_id) ?? 0) + line.quantity);
    }
  }
  return map;
}

export type RefundSummary = {
  total_refunded: number;
  refund_count: number;
  /** none | partial | full — based on money refunded vs money originally charged. */
  refund_status: "none" | "partial" | "full";
};

export function summarizeRefunds(
  refunds: NormalizedRefund[],
  originalTotal: number,
  financialStatus?: string | null,
): RefundSummary {
  const total = round2(refunds.reduce((s, r) => s + r.amount_refunded, 0));
  const status = String(financialStatus ?? "").toLowerCase();
  let refundStatus: RefundSummary["refund_status"] = "none";
  if (status === "refunded") refundStatus = "full";
  else if (status === "partially_refunded") refundStatus = "partial";
  else if (total > 0)
    refundStatus = originalTotal > 0 && total >= originalTotal - 0.01 ? "full" : "partial";
  // A refund whose transactions are all pending/failed moves no money, so it
  // does not change refund_status on its own.
  return { total_refunded: total, refund_count: refunds.length, refund_status: refundStatus };
}
