// Labels and pure rules for the order operations workspace (confirmation calls,
// follow-up cases, cancellations, returns). Server functions in the
// 20261208100000_order_operations migration enforce the same rules.

export const CALL_OUTCOMES = [
  { v: "no_answer", l: "مردش" },
  { v: "switched_off", l: "مقفول / غير متاح" },
  { v: "busy", l: "مشغول" },
  { v: "callback", l: "طلب نكلمه تاني" },
  { v: "confirmed", l: "أكّد" },
  { v: "cancel_requested", l: "طلب إلغاء" },
  { v: "wrong_number", l: "رقم غلط" },
  { v: "other", l: "أخرى" },
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number]["v"];
export const outcomeLabel = (v?: string | null) =>
  CALL_OUTCOMES.find((o) => o.v === v)?.l ?? (v ? v : "—");

export const FOLLOWUP_CATEGORIES = [
  { v: "no_response_after_confirm", l: "مش بيرد بعد التأكيد" },
  { v: "no_response_courier", l: "مش بيرد على المندوب" },
  { v: "delivery_delayed", l: "تأخير توصيل" },
  { v: "reschedule", l: "طلب تأجيل التوصيل" },
  { v: "bad_address", l: "عنوان غلط / ناقص" },
  { v: "courier_issue", l: "مشكلة شركة الشحن" },
  { v: "considering_cancel", l: "بيفكر يلغي" },
  { v: "complaint", l: "شكوى" },
  { v: "product_issue", l: "مشكلة في المنتج / الأوردر" },
  { v: "payment_issue", l: "مشكلة دفع" },
  { v: "exchange_return", l: "طلب استبدال / مرتجع" },
  { v: "other", l: "أخرى" },
] as const;
export const followupCategoryLabel = (v?: string | null) =>
  FOLLOWUP_CATEGORIES.find((o) => o.v === v)?.l ?? v ?? "—";

export const FOLLOWUP_STATUSES = [
  { v: "open", l: "مفتوحة" },
  { v: "in_progress", l: "جاري" },
  { v: "waiting_customer", l: "مستني العميل" },
  { v: "waiting_courier", l: "مستني الشحن" },
  { v: "resolved", l: "اتحلت" },
] as const;
export const followupStatusLabel = (v?: string | null) =>
  FOLLOWUP_STATUSES.find((o) => o.v === v)?.l ?? v ?? "—";

export const PRIORITIES = [
  { v: "normal", l: "عادي" },
  { v: "high", l: "مهم" },
  { v: "urgent", l: "عاجل" },
] as const;
export const priorityLabel = (v?: string | null) => PRIORITIES.find((o) => o.v === v)?.l ?? "—";

export const CANCEL_REASONS_BEFORE = [
  { v: "customer_cancelled_confirmation", l: "العميل طلب الإلغاء وقت التأكيد" },
  { v: "no_answer_max_attempts", l: "مردش بعد 12 محاولة" },
  { v: "confirmed_then_cancelled", l: "أكّد وبعدين لغى قبل الشحن" },
  { v: "product_unavailable", l: "المنتج مش متاح" },
  { v: "duplicate_order", l: "أوردر مكرر" },
  { v: "incorrect_info", l: "بيانات العميل غلط" },
  { v: "other_before", l: "سبب تاني (لازم ملاحظة)" },
] as const;
export const CANCEL_REASONS_AFTER = [
  { v: "cancelled_courier_on_way", l: "لغى والمندوب في الطريق" },
  { v: "refused_no_inspection", l: "رفض الاستلام من غير ما يعاين" },
  { v: "refused_after_inspection", l: "رفض الاستلام بعد المعاينة" },
  { v: "not_answering_courier", l: "مش بيرد على المندوب" },
  { v: "unavailable_at_address", l: "مش موجود على العنوان" },
  { v: "bad_address", l: "العنوان غلط / ناقص" },
  { v: "courier_failure", l: "فشل من شركة الشحن" },
  { v: "other_after", l: "سبب تاني (لازم ملاحظة)" },
] as const;
export const cancelReasonLabel = (v?: string | null) =>
  [...CANCEL_REASONS_BEFORE, ...CANCEL_REASONS_AFTER].find((o) => o.v === v)?.l ?? v ?? "غير مسجل";

/** Shipping must be recognised for these reasons once the order physically left. */
export const SHIPPING_CHARGED_REASONS = [
  "cancelled_courier_on_way",
  "refused_no_inspection",
  "refused_after_inspection",
] as const;
export const isAfterShippingReason = (r: string) => CANCEL_REASONS_AFTER.some((o) => o.v === r);

export const RETURN_STATUSES = [
  { v: "awaiting_return", l: "مستني يرجع" },
  { v: "returned", l: "وصل المخزن" },
  { v: "sellable", l: "اتفحص — صالح للبيع" },
  { v: "damaged", l: "تالف / مش صالح" },
  { v: "discrepancy", l: "فيه فرق" },
  { v: "not_applicable", l: "لا ينطبق" },
  { v: "closed", l: "رجع المخزون" },
] as const;
export const returnStatusLabel = (v?: string | null) =>
  RETURN_STATUSES.find((o) => o.v === v)?.l ?? v ?? "—";
export const RETURN_KINDS: Record<string, string> = {
  failed_delivery: "شحنة مرفوضة / فاشلة",
  return: "مرتجع بعد التسليم",
  exchange: "استبدال بعد التسليم",
  additional_purchase: "مشتريات إضافية",
};

export type QueueRow = {
  order_id: string;
  order_number: string;
  order_date: string | null;
  customer_full_name: string;
  phone: string;
  second_phone: string | null;
  city: string | null;
  area: string | null;
  payment_gateway: string | null;
  shipping_company: string | null;
  order_status: string;
  confirmation_status: string;
  total_selling_price: number | null;
  attempts: number;
  attempts_today: number;
  last_at: string | null;
  last_outcome: string | null;
  last_by: string | null;
  last_notes: string | null;
  is_confirmed: boolean;
  assigned_to: string | null;
  assigned_name: string | null;
  callback_at: string | null;
  needs_cancel_decision: boolean;
  open_followups: number;
  urgent_followups: number;
  overdue_followups: number;
  cancel_reason: string | null;
  max_attempts: number;
  attempts_per_day: number;
  remaining_attempts: number;
  in_confirmation: boolean;
  in_shipping: boolean;
  next_contact_at: string | null;
};

export const CONFIRM_FILTERS = [
  { v: "all", l: "الكل" },
  { v: "due", l: "عليه الدور" },
  { v: "callback", l: "معاودة اتصال" },
  { v: "not_today", l: "متكلمش النهارده" },
  { v: "no_answer", l: "مردش" },
  { v: "max", l: "خلص المحاولات" },
  { v: "overdue", l: "متأخر" },
  { v: "mine", l: "بتوعي" },
  { v: "unassigned", l: "مش متوزع" },
] as const;
export type ConfirmFilter = (typeof CONFIRM_FILTERS)[number]["v"];

/** Start of the next Cairo day as a Date (used for "overdue"). */
export function cairoDayStart(now = new Date()) {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(now);
  // Use Cairo's actual UTC offset at `now` (handles summer time).
  const offsetMin = cairoOffsetMinutes(now);
  return new Date(Date.parse(`${ymd}T00:00:00Z`) - offsetMin * 60_000);
}
function cairoOffsetMinutes(d: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Cairo",
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") % 24,
    get("minute"),
  );
  return Math.round((asUtc - Math.floor(d.getTime() / 60_000) * 60_000) / 60_000);
}

export function matchesConfirmFilter(
  r: QueueRow,
  f: ConfirmFilter,
  userId: string | null,
  now = new Date(),
) {
  const next = r.next_contact_at ? Date.parse(r.next_contact_at) : null;
  const maxed = r.attempts >= r.max_attempts || r.needs_cancel_decision;
  switch (f) {
    case "all":
      return true;
    case "due":
      return next != null && next <= now.getTime();
    case "callback":
      return r.last_outcome === "callback";
    case "not_today":
      return r.attempts_today === 0 && !maxed;
    case "no_answer":
      return ["no_answer", "switched_off", "busy"].includes(r.last_outcome ?? "");
    case "max":
      return maxed;
    case "overdue":
      return next != null && next < cairoDayStart(now).getTime();
    case "mine":
      return !!userId && r.assigned_to === userId;
    case "unassigned":
      return !r.assigned_to;
  }
}

/** Order for the confirmation list: needs-decision first, then earliest due. */
export function sortQueue(a: QueueRow, b: QueueRow) {
  const ka = a.next_contact_at ? Date.parse(a.next_contact_at) : Number.MAX_SAFE_INTEGER;
  const kb = b.next_contact_at ? Date.parse(b.next_contact_at) : Number.MAX_SAFE_INTEGER;
  if (a.needs_cancel_decision !== b.needs_cancel_decision) return a.needs_cancel_decision ? -1 : 1;
  return ka - kb;
}

export const attemptDay = (attemptNo: number, perDay: number) =>
  Math.floor((attemptNo - 1) / perDay) + 1;

/**
 * Decides whether a finished touch gesture is a deliberate horizontal swipe.
 * Returns -1 (previous), 1 (next) or 0. Ignores gestures that start at the screen
 * edges (iOS back/forward gestures), short or mostly vertical movements.
 */
export function swipeDirection(
  start: { x: number; y: number },
  end: { x: number; y: number },
  viewportWidth: number,
  opts = { minDx: 70, edge: 24, ratio: 2 },
): -1 | 0 | 1 {
  if (start.x < opts.edge || start.x > viewportWidth - opts.edge) return 0;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.abs(dx) < opts.minDx || Math.abs(dx) < Math.abs(dy) * opts.ratio) return 0;
  // Swiping left (finger moves left) shows the next order, like Shopify.
  return dx < 0 ? 1 : -1;
}

export const telLink = (p?: string | null) => (p ? `tel:${p.replace(/\s+/g, "")}` : undefined);
export const waLink = (p?: string | null) => {
  if (!p) return undefined;
  let d = p.replace(/\D/g, "");
  if (d.startsWith("0")) d = "2" + d;
  return `https://wa.me/${d}`;
};
