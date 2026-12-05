// Shopify payment transactions -> rows of order_payment_transactions.
// Cash collected = successful SALE/CAPTURE transactions on their own processed date.
// Order edits change the order value, never the collection history: a payment is
// keyed by its Shopify transaction id, so re-syncs/webhooks can never duplicate it.

export type PaymentTxInput = {
  id?: string | number | null;
  admin_graphql_api_id?: string | null;
  kind?: string | null;
  status?: string | null;
  gateway?: string | null;
  amount?: string | number | null;
  amountSet?: { shopMoney?: { amount?: string | number | null } | null } | null;
  currency?: string | null;
  processed_at?: string | null;
  processedAt?: string | null;
  created_at?: string | null;
  createdAt?: string | null;
  parent_id?: string | number | null;
  parentTransaction?: { id?: string | null } | null;
};

export type PaymentTxRow = {
  shopify_transaction_id: string;
  shopify_order_id: string;
  order_id: string;
  kind: string;
  status: string;
  gateway: string | null;
  amount: number;
  processed_at: string | null;
  parent_transaction_id: string | null;
};

const tail = (v: string | number | null | undefined) => {
  if (v == null || v === "") return null;
  const s = String(v);
  const m = s.match(/(\d+)$/);
  return m ? m[1] : s;
};

export function normalizePaymentTransactions(
  orderId: string,
  shopifyOrderId: string,
  txs: PaymentTxInput[] | null | undefined,
): PaymentTxRow[] {
  const out: PaymentTxRow[] = [];
  for (const t of txs ?? []) {
    const id = tail(t.id ?? t.admin_graphql_api_id);
    if (!id) continue;
    const amount = Number(t.amount ?? t.amountSet?.shopMoney?.amount ?? 0);
    out.push({
      shopify_transaction_id: id,
      shopify_order_id: shopifyOrderId,
      order_id: orderId,
      kind: String(t.kind ?? "").toLowerCase(),
      status: String(t.status ?? "").toLowerCase(),
      gateway: t.gateway ?? null,
      amount: Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0,
      processed_at: t.processed_at ?? t.processedAt ?? t.created_at ?? t.createdAt ?? null,
      parent_transaction_id: tail(t.parent_id ?? t.parentTransaction?.id ?? null),
    });
  }
  return out;
}

/** A transaction that moved money from the customer to us. */
export function isCollectedPayment(t: { kind: string; status: string; gateway?: string | null }) {
  return (t.kind === "sale" || t.kind === "capture") && t.status === "success";
}

/** Cairo calendar day of an instant. */
export function cairoDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

/**
 * Collection events for one order (pure mirror of the SQL view, for tests):
 * payments on their dates; money refunds made after the first payment on their
 * dates (negative). Refunds before any payment only reduced what was collected.
 */
export function collectionEvents(
  payments: Array<{
    kind: string;
    status: string;
    amount: number;
    processed_at: string | null;
    gateway?: string | null;
  }>,
  refunds: Array<{ amount: number; processed_at: string | null; store_credit?: boolean }>,
) {
  const paid = payments
    .filter((p) => isCollectedPayment(p) && p.processed_at)
    .sort((a, b) => a.processed_at!.localeCompare(b.processed_at!));
  if (!paid.length) return [];
  const first = paid[0].processed_at!;
  const ev: Array<{ date: string; amount: number; kind: "payment" | "refund" }> = paid.map((p) => ({
    date: cairoDate(p.processed_at!),
    amount: p.amount,
    kind: "payment",
  }));
  for (const r of refunds) {
    if (r.store_credit || !r.processed_at || r.amount <= 0 || r.processed_at < first) continue;
    ev.push({ date: cairoDate(r.processed_at), amount: -r.amount, kind: "refund" });
  }
  return ev;
}
