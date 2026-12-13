// Pure helpers for the Bosta integration (no network, unit-tested).

export const BOSTA_STATES: Record<number, string> = {
  10: "طلب استلام",
  11: "مستني خط سير",
  20: "اتحدد خط السير",
  21: "اتاستلمت من منسوج",
  24: "في مخزن بوسطة",
  30: "بين الفروع",
  41: "خرجت للتوصيل",
  45: "اتسلمت للعميل",
  46: "رجعت لمنسوج",
  47: "استثناء",
  48: "اتلغت (فشل الاستلام)",
  49: "اتلغت",
  100: "ضايعة",
  101: "تالفة",
  102: "تحت التحقيق",
  103: "محتاجة إجراء منك",
  104: "أرشيف",
  105: "معلّقة",
};

/** Arabic/English place names → comparable key. */
export function normPlace(s: string | null | undefined): string {
  return String(s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[ً-ْـ]/g, "") // harakat, tatweel
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/^(ال)/, "")
    .replace(/\s(ال)/g, " ")
    .replace(/\b(city|governorate|gov|محافظه|مدينه)\b/g, "")
    .replace(/[^a-z0-9؀-ۿ]+/g, "");
}

export const locationKey = (province?: string | null, city?: string | null) =>
  `${normPlace(province)}|${normPlace(city)}`;

export type BostaLocation = {
  district_id: string;
  district_name: string | null;
  district_name_ar: string | null;
  city_id: string;
  city_name: string;
  city_name_ar: string | null;
  drop_off?: boolean | null;
};

/**
 * Picks the Bosta district for an order's province + city text. Returns a single match
 * only when it is unambiguous; otherwise the employee chooses (and the choice is saved).
 */
export function matchLocation(
  locs: BostaLocation[],
  province: string | null | undefined,
  city: string | null | undefined,
): { match: BostaLocation | null; candidates: BostaLocation[] } {
  const p = normPlace(province);
  const c = normPlace(city);
  const usable = locs.filter((l) => l.drop_off !== false);
  const cityHit = (l: BostaLocation) =>
    !!p && (normPlace(l.city_name) === p || normPlace(l.city_name_ar) === p);
  const distHit = (l: BostaLocation, k: string) =>
    !!k && (normPlace(l.district_name) === k || normPlace(l.district_name_ar) === k);
  let hits = usable.filter((l) => distHit(l, c));
  if (hits.length > 1) {
    const inProvince = hits.filter(cityHit);
    if (inProvince.length) hits = inProvince;
  }
  if (hits.length === 1) return { match: hits[0], candidates: hits };
  // Province only (e.g. city text "Cairo"): let the employee pick the district.
  const sameCity = usable.filter(cityHit);
  return { match: null, candidates: (hits.length ? hits : sameCity).slice(0, 300) };
}

/** Splits a full name into Bosta's first/last name. */
export function splitName(full: string | null | undefined) {
  const parts = String(full ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return { firstName: "Customer", lastName: "-" };
  if (parts.length === 1) return { firstName: parts[0], lastName: "-" };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

/** Egyptian mobile to the 01xxxxxxxxx form Bosta expects. */
export function normPhone(p: string | null | undefined) {
  let d = String(p ?? "")
    .replace(/[٠-٩]/g, (x) => String("٠١٢٣٤٥٦٧٨٩".indexOf(x)))
    .replace(/\D/g, "");
  if (d.startsWith("0020")) d = d.slice(4);
  else if (d.startsWith("20") && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d.startsWith("1")) d = "0" + d;
  return d;
}

export type ClaimedOrder = {
  order_number: string;
  name: string | null;
  phone: string | null;
  second_phone: string | null;
  province: string | null;
  city: string | null;
  address: string | null;
  notes: string | null;
};

export function buildDeliveryPayload(input: {
  order: ClaimedOrder;
  items: { name: string | null; sku: string | null; qty: number | null }[];
  cod: number;
  location: BostaLocation;
  webhookUrl?: string;
  webhookHeaders?: Record<string, string>;
  packageType?: string;
}) {
  const { order, cod, location } = input;
  // Lines edited out of the order (quantity 0) are not shipped.
  const items = input.items.filter((i) => Number(i.qty ?? 0) > 0);
  const count = items.reduce((s, i) => s + Number(i.qty || 0), 0) || 1;
  const description = items
    .map((i) => `${Number(i.qty || 1)}× ${i.name ?? i.sku ?? "item"}`)
    .join(", ")
    .slice(0, 480);
  let firstLine = String(order.address ?? "").trim();
  if (firstLine.length <= 5)
    firstLine = [firstLine, order.city, order.province].filter(Boolean).join(" - ");
  const receiver = { ...splitName(order.name), phone: normPhone(order.phone) } as Record<
    string,
    string
  >;
  const second = normPhone(order.second_phone);
  if (second && second !== receiver.phone) receiver.secondPhone = second;
  const payload: Record<string, unknown> = {
    type: 10,
    specs: {
      packageType: input.packageType ?? "Small",
      packageDetails: { itemsCount: count, description: description || "Home textiles" },
    },
    cod: Math.round(cod * 100) / 100,
    dropOffAddress: {
      city: location.city_name,
      districtId: location.district_id,
      firstLine: firstLine.slice(0, 250),
    },
    receiver,
    businessReference: order.order_number,
    notes: (order.notes ?? "").slice(0, 300) || undefined,
    allowToOpenPackage: false,
  };
  if (input.webhookUrl) {
    payload.webhookUrl = input.webhookUrl;
    if (input.webhookHeaders) payload.webhookCustomHeaders = input.webhookHeaders;
  }
  return payload;
}

/** Validation the employee can fix before anything is sent. */
export function payloadProblems(order: ClaimedOrder, cod: number): string[] {
  const out: string[] = [];
  if (!order.name?.trim()) out.push("اسم العميل ناقص");
  if (!/^01[0125]\d{8}$/.test(normPhone(order.phone))) out.push("رقم الموبايل مش صحيح");
  if (!order.address?.trim()) out.push("العنوان ناقص");
  if (cod > 30000) out.push("مبلغ التحصيل أكبر من 30,000 (حد بوسطة)");
  return out;
}

/** Reads a dotted path (a.b.c) from an object. */
export function readPath(obj: unknown, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined),
      obj,
    );
}

/**
 * Fees from the delivery details, using ONLY field paths verified for this account.
 * Returns null when no verified field has a positive number (never zero, never a guess).
 */
export function extractFees(detail: unknown, costFields: string[], returnFields: string[]) {
  const num = (v: unknown) =>
    typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  let shipping: number | null = null;
  let source: string | null = null;
  for (const f of costFields) {
    const v = num(readPath(detail, f));
    if (Number.isFinite(v) && v > 0) {
      shipping = Math.round(v * 100) / 100;
      source = f;
      break;
    }
  }
  if (shipping == null) return null;
  let ret: number | null = null;
  for (const f of returnFields) {
    const v = num(readPath(detail, f));
    if (Number.isFinite(v) && v >= 0) {
      ret = Math.round(v * 100) / 100;
      break;
    }
  }
  return { shipping, returnCharge: ret, source: `bosta:${source}` };
}

// Non-personal enum-like values worth seeing during capability checks.
const SAFE_STRING_PATHS = new Set([
  "specs.packageType",
  "specs.size",
  "type.value",
  "state.value",
  "maskedState",
  "paymentMethod",
  "paymentInfo.method",
  "paymentInfo.paymentType",
  "paymentInfo.provider",
  "paymentInfo.capturedStatus",
  "creationSrc",
  "wallet.cashCycle.size",
  "wallet.cashCycle.deposited_at",
]);

/**
 * Field inventory of a delivery-details object for capability verification: every path
 * with its type; numeric values only for fee-like names. No names, phones or addresses.
 */
export function feeFieldInventory(
  obj: unknown,
  prefix = "",
  depth = 0,
  out: Record<string, unknown> = {},
) {
  if (depth > 4 || obj == null || typeof obj !== "object") return out;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (/receiver|address|phone|name|email|notes|description|consignee|image/i.test(k)) continue;
    if (v && typeof v === "object" && !Array.isArray(v)) feeFieldInventory(v, path, depth + 1, out);
    else if (Array.isArray(v)) {
      out[path] = `array(${v.length})`;
      if (
        v[0] &&
        typeof v[0] === "object" &&
        /fee|price|cost|charge|pricing|wallet|cycle/i.test(path)
      )
        feeFieldInventory(v[0], `${path}.0`, depth + 1, out);
    } else if (
      /fee|price|cost|amount|vat|charge|cod|total|wallet|pricing/i.test(path) &&
      typeof v === "number"
    )
      out[path] = v;
    else if (
      /^wallet\.cashCycle\./.test(path) &&
      /fee|vat|amount|cod|discount/i.test(k) &&
      typeof v === "string" &&
      /^-?\d+(\.\d+)?$/.test(v.trim())
    )
      out[path] = Number(v);
    else if (SAFE_STRING_PATHS.has(path) && typeof v === "string") out[path] = v;
    else out[path] = typeof v;
  }
  return out;
}

/** State code and refusal flag from a delivery details object (defensive). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function detailState(detail: any): { state: number | null; exceptionCode: number | null } {
  const raw = detail?.state;
  const state = typeof raw === "number" ? raw : Number(raw?.code ?? NaN);
  const exc =
    detail?.state?.lastExceptionCode ??
    detail?.state?.exception?.[detail?.state?.exception?.length - 1]?.code ??
    detail?.exceptionCode;
  return {
    state: Number.isFinite(state) ? state : null,
    exceptionCode: exc != null && Number.isFinite(Number(exc)) ? Number(exc) : null,
  };
}

// ---------------------------------------------------------------- collections
/** States after which nothing more moves: delivered, or ended without delivery. */
export const TERMINAL_STATES = new Set([45, 46, 48, 49, 100, 101]);

const toNum = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};
const isoOf = (v: unknown): string | null => {
  if (v == null || v === "") return null;
  const t = typeof v === "number" ? v : Date.parse(String(v).replace(/\s*\(.*\)\s*$/, ""));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/** When a delivery finished (delivered / returned / cancelled), or null while it moves. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function terminalAt(d: any): string | null {
  const { state } = detailState(d);
  if (state == null || !TERMINAL_STATES.has(state)) return null;
  if (state === 45) return isoOf(d?.state?.deliveryTime) ?? isoOf(d?.updatedAt);
  if (state === 46) return isoOf(d?.state?.returnedToBusiness) ?? isoOf(d?.updatedAt);
  return isoOf(d?.updatedAt);
}

const FEE_PARTS = [
  "shipping_fees",
  "collection_fees",
  "cod_fees",
  "vat",
  "insurance_fees",
  "expedite_fees",
  "opening_package_fees",
  "testing_package_fees",
  "fulfillment_fees",
  "flex_ship_fees",
  "pos_fees",
  "zero_discount_fees",
  "promotion_discount_amount",
  "rto_discount",
  "bundle_discount",
];

/**
 * What Bosta's wallet says about one delivery: COD actually collected, actual total fees
 * (bosta_fees — null until Bosta settles it), Bosta's own net, and the cashout it was paid in.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function walletInfo(d: any) {
  const cc = d?.wallet?.cashCycle ?? null;
  const co = d?.wallet?.cashout ?? null;
  const fees = toNum(cc?.bosta_fees);
  const breakdown: Record<string, number> = {};
  for (const k of FEE_PARTS) {
    const v = toNum(cc?.[k]);
    if (v != null && v !== 0) breakdown[k] = v;
  }
  const ref =
    co?.transaction_id != null && co.transaction_id !== "" ? String(co.transaction_id) : null;
  const coDate = isoOf(co?.transaction_date);
  return {
    cod: toNum(cc?.cod) ?? toNum(d?.cod) ?? 0,
    fees: fees != null && fees > 0 ? fees : null,
    fee_breakdown: Object.keys(breakdown).length ? breakdown : null,
    wallet_net: cc ? toNum(cc.deposited_amt) : null,
    deposited_at: isoOf(cc?.deposited_at),
    cashout_ref: ref,
    cashout_date: ref && coDate ? coDate.slice(0, 10) : null,
    cashout_amount: ref ? toNum(co?.amount) : null,
  };
}

const CASH_METHODS = new Set(["cod", "cash", "cashondelivery"]);

/**
 * How the customer paid, as Bosta's delivery details report it. Fields seen in the data (2026-12-13):
 * `paymentMethod` ("COD" on normal deliveries) and, for a customer who paid Bosta online,
 * `paymentInfo.{method, capturedStatus, amount}` (method "flash", capturedStatus "SUCCEEDED") with
 * cod / wallet.cashCycle.cod = 0. Online-paid = a captured payment, or (no status given) a method
 * that is not COD/cash. The amount is kept only when Bosta gives one; never guessed.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function paymentInfo(d: any) {
  const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
  const pi = d?.paymentInfo ?? null;
  const method = str(d?.paymentMethod) ?? str(pi?.method);
  const status = str(pi?.capturedStatus);
  const online = status
    ? status.toUpperCase() === "SUCCEEDED"
    : !!method && !CASH_METHODS.has(method.toLowerCase().replace(/[^a-z]/g, ""));
  const amount = toNum(pi?.amount);
  return {
    payment_method: method,
    payment_status: status,
    online_paid: online,
    online_amount: online && amount != null && amount > 0 ? amount : null,
  };
}

/**
 * What Bosta owes (gross) for a shipment, and whether the owner must review it. The database view
 * bosta_line_core applies the same rule (keep both in step):
 *  - not delivered, Bosta reports a COD, or the owner said "paid to me directly" → Bosta's COD;
 *  - Bosta COD 0 and paid online → the online amount, else the COD the shipment was sent with;
 *  - Bosta COD 0, no online payment, but sent with a COD → that COD, flagged for review.
 * Nothing owed → zero_cod (paid directly to Mansouj), as before.
 */
export function bostaExpected(i: {
  delivered: boolean;
  bostaCod: number | null;
  sentCod: number | null;
  onlinePaid?: boolean | null;
  onlineAmount?: number | null;
  paidDirect?: boolean;
}): {
  expected: number;
  source: "bosta" | "online" | "sent_cod" | "paid_direct";
  needsReview: boolean;
  category: "cod" | "zero_cod" | null;
} {
  const cod = Number(i.bostaCod ?? 0);
  const sent = Number(i.sentCod ?? 0);
  let expected = cod;
  let source: "bosta" | "online" | "sent_cod" | "paid_direct" = i.paidDirect
    ? "paid_direct"
    : "bosta";
  let needsReview = false;
  if (i.delivered && !i.paidDirect && !(cod > 0)) {
    if (i.onlinePaid) {
      expected = Number(i.onlineAmount ?? 0) > 0 ? Number(i.onlineAmount) : sent;
      if (expected > 0) source = "online";
    } else if (sent > 0) {
      expected = sent;
      source = "sent_cod";
      needsReview = true;
    }
  }
  return {
    expected,
    source,
    needsReview,
    category: i.delivered ? (expected > 0 ? "cod" : "zero_cod") : null,
  };
}

export type MatchOrder = {
  id: string;
  order_number: string;
  phone: string | null;
  second_phone: string | null;
  order_date: string;
};

/**
 * Which order a Bosta delivery belongs to. Only certain answers: the business reference
 * (order number) or exactly one order of that customer's phone created in the 21 days
 * before the shipment (orders already tied to another shipment excluded). Never guesses.
 */
export function matchDelivery(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  d: any,
  orders: MatchOrder[],
  taken: Set<string>,
): {
  status: "linked" | "unmatched" | "ambiguous";
  order?: MatchOrder;
  by?: string;
  note: string;
  candidates?: MatchOrder[];
} {
  const ref = String(d?.businessReference ?? "")
    .replace("#", "")
    .trim();
  if (ref) {
    const o = orders.find((x) => x.order_number.replace("#", "") === ref);
    if (o) return { status: "linked", order: o, by: "reference", note: "business reference" };
  }
  const phones = [normPhone(d?.receiver?.phone), normPhone(d?.receiver?.secondPhone)].filter(
    (p) => p.length >= 10,
  );
  if (!phones.length) return { status: "unmatched", note: "no phone in Bosta" };
  const created = Date.parse(isoOf(d?.createdAt) ?? "");
  const from = Number.isFinite(created) ? created - 21 * 864e5 : -Infinity;
  const to = Number.isFinite(created) ? created + 864e5 : Infinity;
  const cands = orders.filter((o) => {
    const t = Date.parse(o.order_date);
    if (!(t >= from && t <= to)) return false;
    if (taken.has(o.id)) return false;
    return [normPhone(o.phone), normPhone(o.second_phone)].some((p) => p && phones.includes(p));
  });
  if (cands.length === 1) return { status: "linked", order: cands[0], by: "phone", note: "phone" };
  if (cands.length > 1)
    return {
      status: "ambiguous",
      note: `phone matches ${cands.length} orders: ${cands.map((c) => c.order_number).join(", ")}`,
      candidates: cands,
    };
  return {
    status: "unmatched",
    note: "no order with this phone in the 21 days before the shipment",
  };
}

const skuKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Tie-break between orders of the same customer using the products Bosta was told it carries
 * (packageDetails.description, e.g. "JER-GR120*2, DUVET-220"). An order qualifies only if every
 * product on it (quantity > 0) appears in the description; exactly one qualifying order is a
 * certain match, otherwise it stays for the owner.
 */
export function pickBySkus(
  description: string | null | undefined,
  candidates: MatchOrder[],
  skusByOrder: Record<string, Array<{ sku: string | null; quantity: number | null }>>,
): MatchOrder | null {
  const desc = skuKey(String(description ?? "").replace(/\*\s*\d+/g, ""));
  if (desc.length < 3) return null;
  const ok = candidates.filter((c) => {
    const skus = (skusByOrder[c.id] ?? [])
      .filter((i) => i.sku && Number(i.quantity ?? 0) > 0)
      .map((i) => skuKey(String(i.sku)));
    return skus.length > 0 && skus.every((k) => k.length >= 3 && desc.includes(k));
  });
  return ok.length === 1 ? ok[0] : null;
}

// ---------------------------------------------------------------- transfer receipts
/** Receipt categories that ADD to the transfer. */
const RECEIPT_CREDITS = new Set([
  "cash_collection_cycle",
  "compensation",
  "promotion",
  "packing_materials_refunded",
  "borrow",
]);
/** Receipt categories verified as deductions. Any other category is UNKNOWN: never assumed either way. */
const RECEIPT_DEDUCTIONS = new Set(["bosta_fees_cycle", "pickup_fees"]);

/** Categories on a stored receipt (`bosta_payouts.parts`) that we have never seen: shown to the owner. */
export function receiptUnknownParts(
  parts: Record<string, { amount?: number | null }> | null | undefined,
): Array<{ category: string; amount: number }> {
  return Object.entries(parts ?? {})
    .filter(([k]) => !RECEIPT_CREDITS.has(k) && !RECEIPT_DEDUCTIONS.has(k))
    .map(([k, v]) => ({ category: k, amount: Number(v?.amount ?? 0) }));
}

/**
 * Bosta's transfer (cash-out) receipt → the figures we need, nothing else (no bank account,
 * no beneficiary name). Shape verified 2026-12-10 on THUCOD10DEC26:
 * data.{transaction_id, transactionDate, amount, openingBalance, receiptData.{<category>: {amount, number_of_orders}}}
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseTransferReceipt(json: any) {
  const d = json?.data ?? json;
  if (!d || d.amount == null) return null;
  const parts: Record<string, { amount: number; orders: number | null }> = {};
  for (const [k, v] of Object.entries(
    (d.receiptData ?? {}) as Record<string, { amount?: unknown; number_of_orders?: unknown }>,
  )) {
    const amt = toNum(v?.amount);
    if (amt == null || amt === 0) continue;
    parts[k] = {
      amount: Math.abs(amt),
      orders: v?.number_of_orders != null ? Number(v.number_of_orders) : null,
    };
  }
  const get = (k: string) => parts[k]?.amount ?? 0;
  const otherCharges = Object.entries(parts)
    .filter(([k]) => RECEIPT_DEDUCTIONS.has(k) && k !== "bosta_fees_cycle")
    .reduce((s, [, v]) => s + v.amount, 0);
  // e.g. money a customer paid Bosta online may come under a category we have not seen: it is
  // neither added nor deducted here, so the receipt stops adding up and the owner is asked.
  const unknown = receiptUnknownParts(parts);
  const otherCredits = Object.entries(parts)
    .filter(([k]) => RECEIPT_CREDITS.has(k) && k !== "cash_collection_cycle")
    .reduce((s, [, v]) => s + v.amount, 0);
  const amount = toNum(d.amount) ?? 0;
  const computed =
    Math.round(
      (get("cash_collection_cycle") + otherCredits - get("bosta_fees_cycle") - otherCharges) * 100,
    ) / 100;
  return {
    reference: String(d.transaction_id ?? ""),
    date: isoOf(d.transactionDate)?.slice(0, 10) ?? null,
    amount,
    collected: get("cash_collection_cycle"),
    bosta_fees: get("bosta_fees_cycle"),
    pickup_fees: get("pickup_fees"),
    other_charges: Math.round((otherCharges - get("pickup_fees")) * 100) / 100,
    other_credits: Math.round(otherCredits * 100) / 100,
    parts,
    unknown,
    // the receipt must add up; if Bosta's own lines don't explain the amount we say so
    consistent: Math.abs(computed - amount) < 0.01,
  };
}
