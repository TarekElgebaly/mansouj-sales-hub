/* eslint-disable @typescript-eslint/no-explicit-any */
// Bosta API client and the server-side flows: send shipments, receive events, sync the
// verified shipping cost. The API key lives only in the BOSTA_API_KEY secret.
//
// Bosta never changes order status, collections, payments, cash income or inventory here.
import {
  buildDeliveryPayload,
  detailState,
  extractFees,
  feeFieldInventory,
  locationKey,
  matchLocation,
  normPhone,
  payloadProblems,
  type BostaLocation,
} from "@/lib/bosta";

const BASE = (process.env.BOSTA_BASE_URL || "https://app.bosta.co").replace(/\/+$/, "") + "/api/v2";
const EGYPT = "60e4482c7cb7d4bc4849c4d5";
const APP_URL = (
  process.env.BOSTA_WEBHOOK_BASE_URL || "https://mansouj-sales-hub.lovable.app"
).replace(/\/+$/, "");
export const WEBHOOK_PATH = "/api/public/bosta/webhook";
export const WEBHOOK_HEADER = "x-mansouj-token";

/** Bosta dates come as JS Date strings ("Mon Dec 07 2026 18:37:00 GMT+0000 (...)") or ISO. */
export function toIso(v: unknown): string | null {
  if (v == null || v === "") return null;
  const t = typeof v === "number" ? v : Date.parse(String(v).replace(/\s*\(.*\)\s*$/, ""));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

export const bostaConfigured = () => !!process.env.BOSTA_API_KEY;

type BostaResult = { ok: boolean; status: number; json: any; network?: boolean; error?: string };

async function bosta(
  path: string,
  init: RequestInit = {},
  timeoutMs = 20000,
): Promise<BostaResult> {
  const key = process.env.BOSTA_API_KEY;
  if (!key) return { ok: false, status: 0, json: null, error: "BOSTA_API_KEY is not set" };
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}${path}`, {
      ...init,
      signal: ctrl.signal,
      headers: { Authorization: key, "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
    const json = await res.json().catch(() => null);
    const ok = res.ok && json?.success !== false;
    return {
      ok,
      status: res.status,
      json,
      error: ok ? undefined : (bostaMessage(json) ?? `HTTP ${res.status}`),
    };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      json: null,
      network: true,
      error: e instanceof Error ? e.message : String(e),
    };
  } finally {
    clearTimeout(t);
  }
}

function bostaMessage(json: any): string | undefined {
  const m = json?.message ?? json?.error ?? json?.data?.message;
  if (!m) return undefined;
  return typeof m === "string" ? m : JSON.stringify(m).slice(0, 400);
}

/** Webhook secret derived from the API key (no extra secret to manage). */
export async function webhookToken(): Promise<string | null> {
  const key = process.env.BOSTA_API_KEY;
  if (!key) return null;
  const k = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    k,
    new TextEncoder().encode("mansouj-bosta-webhook-v1"),
  );
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export const trackingUrl = (tracking: string) =>
  `https://bosta.co/tracking-shipments?shipment-number=${encodeURIComponent(tracking)}`;

// ---------------------------------------------------------------- locations
export async function refreshLocations(db: any) {
  const r = await bosta(`/cities/getAllDistricts?countryId=${EGYPT}`);
  if (!r.ok) return { ok: false, error: r.error };
  const data = Array.isArray(r.json?.data) ? r.json.data : Array.isArray(r.json) ? r.json : [];
  const rows: any[] = [];
  for (const c of data) {
    const districts = Array.isArray(c?.districts) ? c.districts : [c];
    for (const d of districts) {
      const id = d?.districtId ?? d?._id;
      const cityId = c?.cityId ?? d?.cityId ?? c?._id;
      const cityName = c?.cityName ?? d?.cityName ?? c?.name;
      if (!id || !cityId || !cityName) continue;
      rows.push({
        district_id: String(id),
        district_name: d?.districtName ?? d?.name ?? null,
        district_name_ar: d?.districtOtherName ?? d?.nameAr ?? null,
        zone_id: d?.zoneId ?? null,
        zone_name: d?.zoneName ?? null,
        city_id: String(cityId),
        city_name: String(cityName),
        city_name_ar: c?.cityOtherName ?? d?.cityOtherName ?? c?.nameAr ?? null,
        drop_off: d?.dropOffAvailability ?? null,
        refreshed_at: new Date().toISOString(),
      });
    }
  }
  if (!rows.length) return { ok: false, error: "Bosta returned no districts" };
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db
      .from("bosta_locations")
      .upsert(rows.slice(i, i + 500), { onConflict: "district_id" });
    if (error) return { ok: false, error: error.message };
  }
  await db
    .from("bosta_settings")
    .update({ locations_refreshed_at: new Date().toISOString() })
    .eq("id", true);
  return { ok: true, districts: rows.length };
}

async function loadLocations(db: any): Promise<BostaLocation[]> {
  const out: BostaLocation[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await db
      .from("bosta_locations")
      .select("*")
      .range(from, from + 999);
    out.push(...((data ?? []) as BostaLocation[]));
    if (!data || data.length < 1000) break;
  }
  return out;
}

// ---------------------------------------------------------------- send
export type SendOutcome = {
  order_id: string;
  ok: boolean;
  code?: string;
  error?: string;
  tracking_number?: string;
  shipment_id?: string;
  cod?: number;
  candidates?: { district_id: string; label: string }[];
  location_key?: string;
};

export async function sendOrderToBosta(
  db: any,
  orderId: string,
  user: { id: string; name: string },
): Promise<SendOutcome> {
  if (!bostaConfigured())
    return {
      order_id: orderId,
      ok: false,
      code: "not_configured",
      error: "مفتاح بوسطة مش متسجل في الباك إند",
    };
  const { data: claim, error } = await db.rpc("bosta_claim", {
    p_order: orderId,
    p_user: user.id,
    p_user_name: user.name,
  });
  if (error) return { order_id: orderId, ok: false, code: "error", error: error.message };
  if (!claim?.ok) return { order_id: orderId, ok: false, code: claim?.code, error: claim?.error };
  const shipmentId: string = claim.shipment_id;
  const order = claim.order;
  const cod = Number(claim.cod ?? 0);
  const fail = async (
    code: string,
    msg: string,
    extra: Partial<SendOutcome> = {},
    request?: unknown,
    response?: unknown,
  ) => {
    await db.rpc("bosta_mark_result", {
      p_id: shipmentId,
      p_status: "failed",
      p_delivery_id: null,
      p_tracking: null,
      p_error: msg,
      p_request: request ?? null,
      p_response: response ?? null,
    });
    return {
      order_id: orderId,
      ok: false,
      code,
      error: msg,
      shipment_id: shipmentId,
      cod,
      ...extra,
    };
  };

  const problems = payloadProblems(order, cod);
  if (problems.length) return fail("invalid", problems.join(" · "));

  // Location: saved employee choice first, then an unambiguous match.
  const key = locationKey(order.province, order.city);
  let locs = await loadLocations(db);
  if (!locs.length) {
    await refreshLocations(db);
    locs = await loadLocations(db);
  }
  if (!locs.length) return fail("locations", "قائمة مناطق بوسطة لسه متحمّلتش — جرّب كمان شوية");
  const { data: mapped } = await db
    .from("bosta_location_map")
    .select("district_id")
    .eq("match_key", key)
    .maybeSingle();
  let location = mapped ? (locs.find((l) => l.district_id === mapped.district_id) ?? null) : null;
  let candidates: BostaLocation[] = [];
  if (!location) {
    const m = matchLocation(locs, order.province, order.city);
    location = m.match;
    candidates = m.candidates;
  }
  if (!location)
    return fail(
      "location",
      `اختار منطقة بوسطة لـ "${order.city ?? "—"} / ${order.province ?? "—"}"`,
      {
        location_key: key,
        candidates: candidates.map((c) => ({
          district_id: c.district_id,
          label: `${c.district_name_ar || c.district_name} — ${c.city_name_ar || c.city_name}`,
        })),
      },
    );

  const { data: settings } = await db.from("bosta_settings").select("package_type").maybeSingle();
  const token = await webhookToken();
  const payload = buildDeliveryPayload({
    order,
    items: claim.items ?? [],
    cod,
    location,
    packageType: settings?.package_type ?? undefined,
    webhookUrl: `${APP_URL}${WEBHOOK_PATH}`,
    webhookHeaders: token ? { "X-Mansouj-Token": token } : undefined,
  });
  const safeRequest = { ...payload, webhookCustomHeaders: undefined, receiver: undefined };
  const r = await bosta(
    "/deliveries?apiVersion=1",
    { method: "POST", body: JSON.stringify(payload) },
    25000,
  );
  const data = r.json?.data ?? r.json;
  const deliveryId = data?._id ?? data?.deliveryId ?? null;
  const tracking = data?.trackingNumber != null ? String(data.trackingNumber) : null;
  if (r.ok && (deliveryId || tracking)) {
    await db.rpc("bosta_mark_result", {
      p_id: shipmentId,
      p_status: "created",
      p_delivery_id: deliveryId,
      p_tracking: tracking,
      p_error: null,
      p_request: safeRequest,
      p_response: {
        success: true,
        _id: deliveryId,
        trackingNumber: tracking,
        state: data?.state ?? null,
      },
    });
    return {
      order_id: orderId,
      ok: true,
      tracking_number: tracking ?? undefined,
      shipment_id: shipmentId,
      cod,
    };
  }
  if (r.network || r.status >= 500 || (r.ok && !deliveryId && !tracking)) {
    // We cannot know whether Bosta created it: block re-sending until someone checks.
    await db.rpc("bosta_mark_result", {
      p_id: shipmentId,
      p_status: "unknown",
      p_delivery_id: null,
      p_tracking: null,
      p_error: `نتيجة غير مؤكدة: ${r.error ?? "no tracking number returned"}`,
      p_request: safeRequest,
      p_response: r.json ? { status: r.status, message: bostaMessage(r.json) } : null,
    });
    return {
      order_id: orderId,
      ok: false,
      code: "unknown",
      error: "مش متأكدين الشحنة اتعملت ولا لأ — دوّر عليها في بوسطة برقم الأوردر قبل ما تعيد",
      shipment_id: shipmentId,
      cod,
    };
  }
  return fail("rejected", `بوسطة رفضت: ${r.error}`, {}, safeRequest, {
    status: r.status,
    message: bostaMessage(r.json),
    errorCode: r.json?.errorCode ?? null,
  });
}

/**
 * Link a shipment that was created in Bosta's own dashboard to an order, so the
 * shipping-cost sync covers it. Verified against Bosta (same customer phone or the
 * order number as reference); never changes status, collections or cash. If the
 * shipment is already delivered or refused, the verified cost is fetched right away
 * (or stays pending until Bosta settles it).
 */
export async function linkExistingShipment(
  db: any,
  orderId: string,
  tracking: string,
  user: { id: string; name: string },
) {
  const trk = String(tracking).replace(/\D/g, "");
  if (!trk) return { ok: false, error: "اكتب رقم التتبع" };
  const { data: order } = await db
    .from("orders")
    .select("id,order_number,phone,second_phone")
    .eq("id", orderId)
    .maybeSingle();
  if (!order) return { ok: false, error: "الأوردر مش موجود" };
  const { data: active } = await db
    .from("bosta_shipments")
    .select("id,tracking_number,status")
    .eq("order_id", orderId)
    .in("status", ["submitting", "created", "unknown"])
    .maybeSingle();
  if (active)
    return { ok: false, error: `الأوردر مربوط بالفعل بشحنة ${active.tracking_number ?? ""}` };
  const { data: taken } = await db
    .from("bosta_shipments")
    .select("order_id")
    .eq("tracking_number", trk)
    .neq("status", "failed")
    .maybeSingle();
  if (taken) return { ok: false, error: "رقم التتبع ده مربوط بأوردر تاني" };
  const r = await bosta(`/deliveries/business/${encodeURIComponent(trk)}`);
  if (!r.ok) return { ok: false, error: `مش لاقيين الشحنة في بوسطة: ${r.error}` };
  const d = r.json?.data ?? r.json;
  const phones = [normPhone(order.phone), normPhone(order.second_phone)].filter(Boolean);
  const bostaPhones = [normPhone(d?.receiver?.phone), normPhone(d?.receiver?.secondPhone)].filter(
    Boolean,
  );
  const refOk =
    d?.businessReference &&
    String(d.businessReference).replace("#", "") === String(order.order_number).replace("#", "");
  const phoneOk = bostaPhones.some((p) => phones.includes(p));
  if (!refOk && !phoneOk)
    return { ok: false, error: "الشحنة دي لعميل تاني (رقم الموبايل مش مطابق)" };
  const { data: row, error } = await db
    .from("bosta_shipments")
    .insert({
      order_id: orderId,
      status: "created",
      bosta_delivery_id: d?._id ?? null,
      tracking_number: trk,
      business_reference: order.order_number,
      cod_amount: Number(d?.cod ?? 0),
      submitted_by: user.id,
      submitted_by_name: `${user.name} (linked)`,
      created_in_bosta_at: toIso(d?.createdAt),
      response: { linked_existing: true, matched_by: refOk ? "reference" : "phone" },
    })
    .select("id,tracking_number")
    .single();
  if (error) return { ok: false, error: error.message };
  const { state, exceptionCode } = detailState(d);
  const ts = Date.parse(toIso(d?.updatedAt) ?? "") || Date.now();
  if (state === 46 && exceptionCode === 8)
    await db.rpc("bosta_record_event", {
      p: { _id: d?._id, trackingNumber: trk, state: 47, exceptionCode: 8, timeStamp: ts - 1000 },
      p_source: "poll",
    });
  if (state != null)
    await db.rpc("bosta_record_event", {
      p: {
        _id: d?._id,
        trackingNumber: trk,
        state,
        exceptionCode: state === 47 ? exceptionCode : null,
        timeStamp: ts,
      },
      p_source: "poll",
    });
  const cost = await syncShipmentCost(db, row).catch(() => null);
  return { ok: true, tracking_number: trk, state, cost: (cost as any)?.result ?? null };
}

/** Resolve an "unknown" submission: verify a tracking number in Bosta, or confirm it was not created. */
export async function resolveUnknown(db: any, shipmentId: string, tracking: string | null) {
  const { data: s } = await db
    .from("bosta_shipments")
    .select("id,status,business_reference")
    .eq("id", shipmentId)
    .maybeSingle();
  if (!s || s.status !== "unknown") return { ok: false, error: "الشحنة مش في حالة غير مؤكدة" };
  if (!tracking) {
    await db.rpc("bosta_mark_result", {
      p_id: shipmentId,
      p_status: "failed",
      p_delivery_id: null,
      p_tracking: null,
      p_error: "اتأكدنا إنها مش موجودة في بوسطة",
      p_request: null,
      p_response: null,
    });
    return { ok: true, status: "failed" };
  }
  const r = await bosta(`/deliveries/business/${encodeURIComponent(tracking)}`);
  if (!r.ok) return { ok: false, error: `مش لاقيين رقم التتبع ده في بوسطة: ${r.error}` };
  const d = r.json?.data ?? r.json;
  const ref = d?.businessReference;
  if (ref && String(ref) !== String(s.business_reference))
    return { ok: false, error: `رقم التتبع ده لأوردر تاني (${ref})` };
  await db.rpc("bosta_mark_result", {
    p_id: shipmentId,
    p_status: "created",
    p_delivery_id: d?._id ?? null,
    p_tracking: String(tracking),
    p_error: null,
    p_request: null,
    p_response: { verified_manually: true },
  });
  return { ok: true, status: "created" };
}

// ---------------------------------------------------------------- cost sync
async function settings(db: any) {
  const { data } = await db.from("bosta_settings").select("*").maybeSingle();
  return data ?? { cost_fields: [], return_fields: [] };
}

/** Fetches details and applies the verified cost if the configured fields have it. */
export async function syncShipmentCost(
  db: any,
  shipment: { id: string; tracking_number: string | null },
  st?: any,
) {
  if (!shipment.tracking_number) return { ok: false, reason: "no tracking" };
  const conf = st ?? (await settings(db));
  const r = await bosta(`/deliveries/business/${encodeURIComponent(shipment.tracking_number)}`);
  if (!r.ok) return { ok: false, reason: r.error };
  const detail = r.json?.data ?? r.json;
  const fees = extractFees(detail, conf.cost_fields ?? [], conf.return_fields ?? []);
  const { data, error } = await db.rpc("bosta_apply_cost", {
    p_shipment: shipment.id,
    p_shipping: fees?.shipping ?? null,
    p_return: fees?.returnCharge ?? null,
    p_source: fees?.source ?? null,
  });
  if (error) return { ok: false, reason: error.message };
  return { ok: true, result: data, detail };
}

/**
 * Scheduled step (inside the existing App Workflow): refresh districts weekly, record the
 * fee-field inventory of a few recent deliveries (capability check, no personal data),
 * poll states of open shipments (fallback for missed webhooks) and retry pending costs.
 */
export async function runBostaSync(db: any) {
  if (!bostaConfigured()) return { ok: true, skipped: "BOSTA_API_KEY not set" };
  const out: Record<string, unknown> = {};
  const conf = await settings(db);
  const week = 7 * 24 * 3600 * 1000;
  if (!conf.locations_refreshed_at || Date.now() - Date.parse(conf.locations_refreshed_at) > week) {
    out.locations = await refreshLocations(db);
  }
  const requested: string[] = Array.isArray(conf.probe?.request_tracking)
    ? conf.probe.request_tracking
    : [];
  if (requested.length && !conf.probe?.request_done) {
    out.probe = await probeFeeFields(db, requested);
  } else if (!conf.probe_at || Date.now() - Date.parse(conf.probe_at) > week) {
    out.probe = await probeFeeFields(db);
  }
  // Open shipments: poll state (only when no webhook arrived in the last 6 hours).
  const { data: open } = await db
    .from("bosta_shipments")
    .select("id,tracking_number,bosta_delivery_id,last_state,last_state_at,cost_status")
    .eq("status", "created")
    .or("last_state.is.null,last_state.not.in.(45,46,48,49,100,101,104)")
    .limit(60);
  let polled = 0;
  for (const s of (open ?? []) as any[]) {
    if (s.last_state_at && Date.now() - Date.parse(s.last_state_at) < 6 * 3600 * 1000) continue;
    const r = await bosta(`/deliveries/business/${encodeURIComponent(s.tracking_number)}`);
    if (!r.ok) continue;
    const d = r.json?.data ?? r.json;
    const { state, exceptionCode } = detailState(d);
    if (state == null) continue;
    polled++;
    // A refusal is an exception (47, code 8) that can end as "returned" (46) before we look;
    // Bosta keeps it as state.lastExceptionCode, so record the refusal first.
    if (state === 46 && exceptionCode === 8) {
      await db.rpc("bosta_record_event", {
        p: {
          _id: s.bosta_delivery_id ?? d?._id,
          trackingNumber: s.tracking_number,
          state: 47,
          exceptionCode: 8,
          timeStamp: (Date.parse(toIso(d?.updatedAt) ?? "") || Date.now()) - 1000,
        },
        p_source: "poll",
      });
    }
    await db.rpc("bosta_record_event", {
      p: {
        _id: s.bosta_delivery_id ?? d?._id,
        trackingNumber: s.tracking_number,
        state,
        exceptionCode: state === 47 ? exceptionCode : null,
        timeStamp: Date.parse(toIso(d?.updatedAt) ?? "") || undefined,
      },
      p_source: "poll",
    });
  }
  out.polled = polled;
  const { data: pending } = await db
    .from("bosta_shipments")
    .select("id,tracking_number,cost_attempts,cost_checked_at")
    .eq("cost_status", "pending")
    .limit(60);
  let applied = 0;
  for (const s of (pending ?? []) as any[]) {
    const r = await syncShipmentCost(db, s, conf);
    if ((r as any)?.result?.applied) applied++;
  }
  out.pending_costs = (pending ?? []).length;
  out.costs_applied = applied;
  return { ok: true, ...out };
}

async function probeFeeFields(db: any, tracking: string[] = []) {
  // Tracking numbers to inspect: the ones requested (existing deliveries chosen by the
  // owner's team), else the most recent deliveries from the list endpoint.
  let list: BostaResult | null = null;
  let numbers = tracking.slice(0, 10);
  if (!numbers.length) {
    for (const [path, init] of [
      [
        "/deliveries/search",
        { method: "POST", body: JSON.stringify({ pageNumber: 1, pageSize: 5 }) },
      ],
      ["/deliveries?perPage=5&page=1", {}],
    ] as [string, RequestInit][]) {
      list = await bosta(path, init);
      if (list.ok) break;
    }
    const arr = list?.json?.data?.deliveries ?? list?.json?.data ?? list?.json?.deliveries ?? [];
    numbers = (Array.isArray(arr) ? arr : [])
      .map((d: any) => d?.trackingNumber)
      .filter(Boolean)
      .slice(0, 5);
  }
  const samples: any[] = [];
  for (const trk of numbers) {
    const r = await bosta(`/deliveries/business/${encodeURIComponent(String(trk))}`);
    if (!r.ok) {
      samples.push({ tracking: String(trk), error: r.error, status: r.status });
      continue;
    }
    const detail = r.json?.data ?? r.json;
    const st = detailState(detail);
    samples.push({
      tracking: String(trk),
      state: st.state,
      exception: st.exceptionCode,
      fields: feeFieldInventory(detail),
    });
  }
  const probe = {
    at: new Date().toISOString(),
    request_tracking: tracking.length ? tracking : undefined,
    request_done: tracking.length ? true : undefined,
    list_status: list?.status ?? null,
    list_error: list?.error ?? null,
    samples,
  };
  await db.from("bosta_settings").update({ probe, probe_at: probe.at }).eq("id", true);
  return { samples: samples.length, list_status: list?.status ?? null };
}
