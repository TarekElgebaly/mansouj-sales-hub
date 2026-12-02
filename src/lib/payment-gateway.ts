// Single place that decides orders.payment_gateway from Shopify data.
// Shopify lists every ATTEMPTED method in payment_gateway_names (failed attempts
// first), so for orders with more than one method the transactions decide.

export type ShopifyTransactionLike = {
  gateway?: string | null;
  kind?: string | null;
  status?: string | null;
  amount?: string | number | null;
  created_at?: string | null;
};

/** Orders created before this day keep the gateway rule they were stored with. */
export const TRANSACTION_GATEWAY_FROM_DATE = "2026-12-01";

export function hasMultiplePaymentGateways(names: string[] | null | undefined): boolean {
  return Array.isArray(names) && names.filter((n) => typeof n === "string" && n.trim()).length > 1;
}

/** True when the order is in scope for transaction-based gateway derivation. */
export function usesTransactionGateway(order: {
  created_at?: string | null;
  processed_at?: string | null;
  payment_gateway_names?: string[] | null;
}): boolean {
  const created = order.created_at ?? order.processed_at ?? null;
  if (!created || created.slice(0, 10) < TRANSACTION_GATEWAY_FROM_DATE) return false;
  return hasMultiplePaymentGateways(order.payment_gateway_names);
}

/** Today's rule for single-method (and out-of-scope) orders. */
export function legacyPaymentGateway(order: {
  gateway?: string | null;
  payment_gateway_names?: string[] | null;
}): string | null {
  return order.gateway ?? order.payment_gateway_names?.[0] ?? null;
}

function lastGatewayName(names: string[] | null | undefined): string | null {
  const clean = (names ?? []).filter((n) => typeof n === "string" && n.trim());
  return clean[clean.length - 1] ?? null;
}

function amountOf(t: ShopifyTransactionLike): number {
  const n = Number(t.amount);
  return Number.isFinite(n) ? n : 0;
}

function timeOf(t: ShopifyTransactionLike): number {
  const ms = t.created_at ? Date.parse(t.created_at) : NaN;
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * (a) gateway with the largest successful sale/capture/authorization amount;
 * (b) else the latest pending sale's gateway;
 * (c) else the LAST entry of payment_gateway_names.
 * Pass transactions = null when they could not be fetched: falls back to (c).
 */
export function derivePaymentGateway(
  names: string[] | null | undefined,
  transactions: ShopifyTransactionLike[] | null | undefined,
): string | null {
  const txs = (transactions ?? []).filter((t) => typeof t.gateway === "string" && t.gateway.trim());

  // An authorization and its capture are the same money: count authorizations
  // only for gateways that have no successful sale/capture.
  const settled = new Map<string, { amount: number; latest: number }>();
  const authorized = new Map<string, { amount: number; latest: number }>();
  for (const t of txs) {
    if (t.status !== "success") continue;
    const bucket =
      t.kind === "sale" || t.kind === "capture"
        ? settled
        : t.kind === "authorization"
          ? authorized
          : null;
    if (!bucket) continue;
    const gateway = t.gateway as string;
    const entry = bucket.get(gateway) ?? { amount: 0, latest: 0 };
    entry.amount += amountOf(t);
    entry.latest = Math.max(entry.latest, timeOf(t));
    bucket.set(gateway, entry);
  }
  const totals = new Map(settled);
  for (const [gateway, entry] of authorized) if (!totals.has(gateway)) totals.set(gateway, entry);

  let best: { gateway: string; amount: number; latest: number } | null = null;
  for (const [gateway, entry] of totals) {
    if (
      !best ||
      entry.amount > best.amount ||
      (entry.amount === best.amount && entry.latest > best.latest)
    ) {
      best = { gateway, ...entry };
    }
  }
  if (best) return best.gateway;

  let pending: ShopifyTransactionLike | null = null;
  for (const t of txs) {
    if (t.status !== "pending" || t.kind !== "sale") continue;
    if (!pending || timeOf(t) >= timeOf(pending)) pending = t;
  }
  if (pending) return pending.gateway as string;

  return lastGatewayName(names);
}
