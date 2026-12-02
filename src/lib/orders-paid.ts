import { isCancelledOrder } from "@/lib/order-finance";

// "Orders Paid" in Finance includes orders Shopify archived during the selected
// period that are not cancelled, regardless of payment gateway. The archive-date part is
// applied by the query (see archivedAtRangeUtc); the predicate covers the rest.
export const ORDERS_PAID_FILTER = "paid_or_archived";

export function isPaidOrder(order: {
  order_status?: string | null;
  payment_gateway?: string | null;
}): boolean {
  return !isCancelledOrder(order);
}

const BUSINESS_TIME_ZONE = "Africa/Cairo";

/** UTC instant at which the given calendar day (YYYY-MM-DD) starts in Cairo. */
function cairoDayStartUtc(day: string, addDays = 0): Date {
  const [y, m, d] = day.split("-").map(Number);
  const utcMidnight = Date.UTC(y, m - 1, d + addDays);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: BUSINESS_TIME_ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(utcMidnight));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const cairoWallClock = Date.UTC(
    get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"),
  );
  return new Date(utcMidnight - (cairoWallClock - utcMidnight));
}

/**
 * Half-open UTC range [gte, lt) covering the Cairo calendar days from..to
 * (both inclusive), for filtering shopify_archived_at.
 */
export function archivedAtRangeUtc(from: string, to: string) {
  return {
    gte: cairoDayStartUtc(from).toISOString(),
    lt: cairoDayStartUtc(to, 1).toISOString(),
  };
}
