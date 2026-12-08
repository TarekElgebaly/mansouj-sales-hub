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
