import { createFileRoute } from "@tanstack/react-router";
import {
  claimSyncLease,
  processShopifyOrder,
  releaseSyncLease,
  type ShopifyOrderPayload,
} from "@/lib/shopify-webhook.server";
import {
  getShopifyAdminAccessToken,
  getShopifyApiVersion,
  getShopifyDomainValidationError,
  normalizeShopDomain,
  validateShopDomain,
} from "@/lib/shopify-auth.server";
import { requireRoles } from "@/lib/route-auth.server";
import { timingSafeEqual } from "node:crypto";
import {
  MAX_ORDER_SYNC_ATTEMPTS,
  nextOrderSyncCursor,
  selectRetries,
  type SyncFailureRow,
} from "@/lib/order-sync-checkpoint";
import { applyPendingIntake, type PendingIntakeSummary } from "@/lib/order-intake.server";
import { repairMissingOrderLineItems } from "@/lib/repair-missing-order-line-items.server";
import {
  enqueueInventoryRefresh,
  processInventoryRefreshQueue,
} from "@/lib/inventory-refresh-queue.server";

type SyncMode = "incremental" | "full_backfill" | "date_range";
type SyncStatus = "success" | "partial" | "error";
type SyncSettings = {
  last_successful_orders_sync_at?: string | null;
  last_orders_sync_cursor?: string | null;
};

type ShopifyOrdersResponse = {
  orders?: ShopifyOrderPayload[];
};

type ImportedOrderSummary = {
  label: string | null;
  number: number | null;
  createdAt: string | null;
};

class ShopifyFetchError extends Error {
  status: number;
  body: string;

  constructor(status: number, body: string) {
    super(`Shopify ${status}: ${body.slice(0, 300)}`);
    this.status = status;
    this.body = body;
  }
}

function parseSyncMode(value: unknown): SyncMode | null {
  if (value == null || value === "") return "incremental";
  if (value === "incremental" || value === "full_backfill" || value === "date_range") return value;
  return null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function parseIsoDate(value: unknown): string | null {
  if (typeof value !== "string" || !DATE_RE.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : value;
}

function validDate(value?: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function minutesBefore(date: Date, minutes: number) {
  return new Date(date.getTime() - minutes * 60 * 1000);
}

function firstIncrementalWindow(settings?: SyncSettings | null, overrideSince?: string | null) {
  const override = validDate(overrideSince);
  if (override) return override.toISOString();

  // Phase 02A: the checkpoint (last_orders_sync_cursor) is the source of truth;
  // it advances on partial runs too, because failed orders are retried apart.
  const cursor =
    validDate(settings?.last_orders_sync_cursor) ??
    validDate(settings?.last_successful_orders_sync_at);
  if (cursor) return minutesBefore(cursor, 5).toISOString();

  const recent = new Date();
  recent.setDate(recent.getDate() - 30);
  return recent.toISOString();
}

function laterIso(current: string | null, candidate?: string | null) {
  const next = validDate(candidate);
  if (!next) return current;
  const existing = validDate(current);
  if (!existing || next.getTime() > existing.getTime()) return next.toISOString();
  return current;
}

function nextPageUrl(linkHeader: string | null) {
  if (!linkHeader) return null;
  const links = linkHeader.split(",");
  for (const link of links) {
    const match = link.match(/<([^>]+)>;\s*rel="next"/);
    if (match?.[1]) return match[1];
  }
  return null;
}

function extractPageInfo(value?: string | null) {
  if (!value) return null;
  try {
    return new URL(value).searchParams.get("page_info");
  } catch {
    return null;
  }
}

function safePageInfo(value?: string | null) {
  if (!value) return null;
  if (value.length <= 24) return value;
  return `${value.slice(0, 12)}...${value.slice(-12)}`;
}

function parseOrderNumber(order?: ShopifyOrderPayload | null) {
  if (!order) return null;
  if (typeof order.order_number === "number") return order.order_number;
  const raw = order.name ? String(order.name) : "";
  const match = raw.match(/\d+/);
  return match ? Number(match[0]) : null;
}

function summarizeOrder(order?: ShopifyOrderPayload | null): ImportedOrderSummary {
  const number = parseOrderNumber(order);
  return {
    label: order?.name ?? (number ? `#${number}` : null),
    number,
    createdAt: order?.created_at ?? order?.processed_at ?? null,
  };
}

function laterOrderNumber(current: number | null, candidate: number | null) {
  if (candidate == null) return current;
  return current == null || candidate > current ? candidate : current;
}

async function sleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchShopifyWithRetry(url: string, headers: Record<string, string>) {
  let lastResponse: Response | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, { headers });
    lastResponse = res;
    if (res.ok || (res.status !== 429 && res.status < 500)) return res;

    const retryAfter = Number(res.headers.get("retry-after"));
    const delay = Number.isFinite(retryAfter) && retryAfter > 0
      ? retryAfter * 1000
      : 500 * 2 ** attempt;
    await sleep(delay);
  }
  return lastResponse as Response;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
) {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

// Phase 02A: lets the scheduled reconciliation job (pg_cron) run an
// incremental sync without a user session. The shared secret is generated
// inside the database (Supabase Vault) and checked there through a function
// only the server can call, so no person ever types or sees it. An
// ORDER_SYNC_CRON_SECRET in Lovable Secrets, if set, is also accepted.
async function authorizeCronRequest(request: Request) {
  const supplied = request.headers.get("x-order-sync-secret") ?? "";
  if (!supplied || supplied.length > 512) return null;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  const envSecret = process.env.ORDER_SYNC_CRON_SECRET ?? "";
  if (envSecret) {
    const a = Buffer.from(supplied);
    const b = Buffer.from(envSecret);
    if (a.length === b.length && timingSafeEqual(a, b)) {
      return { ok: true as const, supabaseAdmin, userId: null as string | null };
    }
  }

  if (typeof (supabaseAdmin as any).rpc !== "function") return null;
  const { data, error } = await (supabaseAdmin as any).rpc("verify_order_sync_secret", { p_secret: supplied });
  if (error) {
    console.warn("[sync-orders] verify_order_sync_secret unavailable", error.message);
    return null;
  }
  return data === true ? { ok: true as const, supabaseAdmin, userId: null as string | null } : null;
}

async function loadDueSyncFailures(supabaseAdmin: any, now: string): Promise<SyncFailureRow[]> {
  const { data, error } = await (supabaseAdmin as any)
    .from("shopify_order_sync_failures")
    .select("shopify_order_id,attempts,last_failed_at,resolved_at")
    .is("resolved_at", null)
    .lt("attempts", MAX_ORDER_SYNC_ATTEMPTS)
    .limit(200);
  if (error) {
    console.warn("[sync-orders] failure table unavailable; retries skipped", error.message);
    return [];
  }
  return selectRetries((data ?? []) as SyncFailureRow[], now);
}

/** Record failed orders for retry and close the ones that now succeeded. Best effort. */
async function recordSyncOutcomes(
  supabaseAdmin: any,
  failures: Map<string, { orderNumber: string | null; error: string }>,
  successes: Set<string>,
): Promise<boolean> {
  const now = new Date().toISOString();
  let failuresRecorded = failures.size === 0;
  try {
    if (failures.size) {
      const ids = Array.from(failures.keys());
      const { data: existing } = await (supabaseAdmin as any)
        .from("shopify_order_sync_failures")
        .select("shopify_order_id,attempts,first_failed_at")
        .in("shopify_order_id", ids);
      const prev = new Map<string, { attempts: number; first_failed_at: string }>(
        (existing ?? []).map((r: any) => [String(r.shopify_order_id), r]),
      );
      const rows = ids.map((id) => ({
        shopify_order_id: id,
        order_number: failures.get(id)?.orderNumber ?? null,
        last_error: (failures.get(id)?.error ?? "").slice(0, 1000),
        attempts: (prev.get(id)?.attempts ?? 0) + 1,
        first_failed_at: prev.get(id)?.first_failed_at ?? now,
        last_failed_at: now,
        resolved_at: null,
      }));
      const { error } = await (supabaseAdmin as any)
        .from("shopify_order_sync_failures")
        .upsert(rows, { onConflict: "shopify_order_id" });
      if (error) console.warn("[sync-orders] could not record failures", error.message);
      else failuresRecorded = true;
    }
    if (successes.size) {
      const { error } = await (supabaseAdmin as any)
        .from("shopify_order_sync_failures")
        .update({ resolved_at: now })
        .in("shopify_order_id", Array.from(successes))
        .is("resolved_at", null);
      if (error) console.warn("[sync-orders] could not resolve failures", error.message);
    }
  } catch (e) {
    console.warn("[sync-orders] failure bookkeeping skipped", e);
  }
  return failuresRecorded;
}

export const Route = createFileRoute("/api/shopify/sync-orders")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const cronAuth = await authorizeCronRequest(request);
        const auth = cronAuth ?? (await requireRoles(request, ["admin", "operations"]));
        if (!auth.ok) return auth.response;
        const { supabaseAdmin, userId } = auth;
        const startedByCron = cronAuth != null;
        const syncFailures = new Map<string, { orderNumber: string | null; error: string }>();
        const syncSuccesses = new Set<string>();
        let retriedOk = 0;
        let retriedFailed = 0;
        // Phase 02A: one order sync at a time (scheduled, manual or retry).
        const runHolder = `${startedByCron ? "cron" : "manual"}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const runLease = await claimSyncLease(supabaseAdmin, "run:orders_sync", runHolder, 900);
        if (runLease === "busy") {
          return Response.json(
            { ok: false, skipped: true, error: "An order sync is already running. Try again in a few minutes." },
            { status: 409 },
          );
        }
        try {

        const startedAt = new Date().toISOString();
        let finishedAt = startedAt;
        let syncType = "orders_incremental";
        let mode: SyncMode = "incremental";
        let requestedMode: unknown = null;
        let apiVersion = "";
        let domain = "";
        let perPage = 250;
        let incrementalStart: string | null = null;
        let cursorBefore: string | null = null;
        let recordsProcessed = 0;
        let createdCount = 0;
        let updatedCount = 0;
        let failedCount = 0;
        let orderItemsProcessed = 0;
        let orderItemsInserted = 0;
        let orderItemsUpdated = 0;
        let staleOrderItemsRemoved = 0;
        let zeroQuantityItemsSkipped = 0;
        let orderItemsWithCost = 0;
        let orderItemsMissingCost = 0;
        let affectedOrdersRecalculated = 0;
        let customerFieldsPreserved = 0;
        let customerFieldsRepairedFromShopify = 0;
        let statusesUpdated = 0;
        let cancelledOrdersUpdated = 0;
        let fulfillmentUpdates = 0;
        let shopifyOrdersFound = 0;
        let missingOrderLineItemsChecked = 0;
        let missingOrderLineItemsRepaired = 0;
        let dateFrom: string | null = null;
        let dateTo: string | null = null;
        let pagesFetched = 0;
        let cursorAfter: string | null = null;
        let firstOrderNumberImported: string | null = null;
        let lastOrderNumberImported: string | null = null;
        let latestImportedOrderNumber: number | null = null;
        let latestImportedOrderLabel: string | null = null;
        let latestShopifyOrderNumber: number | null = null;
        let latestShopifyOrderLabel: string | null = null;
        let minCreatedAtImported: string | null = null;
        let maxCreatedAtImported: string | null = null;
        let stoppedReason = "not_started";
        let nextPageMissing = false;
        let lastShopifyPageInfo: string | null = null;
        let completionWarning: string | null = null;
        let completionCheckError: string | null = null;
        const staleOrderItemExamples: Array<{
          order_number: string;
          old_sku: string;
          old_product_title: string;
          reason: string;
        }> = [];
        const errors: string[] = [];
        const touchedVariantIds = new Set<string>();
        let inventoryItemsRefreshed = 0;
        let inventoryRefreshFailures = 0;
        let queueProcessingTimeMs = 0;

        const runMetadata = (extra: Record<string, unknown> = {}) => ({
          requested_mode: requestedMode ?? null,
          effective_mode: mode,
          used_updated_at_min: Boolean(incrementalStart),
          used_date_filter: Boolean(incrementalStart),
          date_filter_value: incrementalStart,
          pages_fetched: pagesFetched,
          first_order_number_imported: firstOrderNumberImported,
          last_order_number_imported: lastOrderNumberImported,
          min_created_at_imported: minCreatedAtImported,
          max_created_at_imported: maxCreatedAtImported,
          records_processed: recordsProcessed,
          orders_processed: recordsProcessed,
          created_count: createdCount,
          updated_count: updatedCount,
          failed_count: failedCount,
          order_items_processed: orderItemsProcessed,
          order_items_inserted: orderItemsInserted,
          order_items_updated: orderItemsUpdated,
          stale_order_items_removed: staleOrderItemsRemoved,
          zero_quantity_items_skipped: zeroQuantityItemsSkipped,
          order_items_with_cost: orderItemsWithCost,
          order_items_missing_cost: orderItemsMissingCost,
          affected_orders_recalculated: affectedOrdersRecalculated,
          stale_order_item_examples: staleOrderItemExamples,
          stopped_reason: stoppedReason,
          next_page_missing: nextPageMissing,
          last_shopify_page_info: lastShopifyPageInfo,
          latest_shopify_order_number: latestShopifyOrderLabel,
          latest_shopify_order_number_numeric: latestShopifyOrderNumber,
          latest_imported_order_number: latestImportedOrderLabel,
          latest_imported_order_number_numeric: latestImportedOrderNumber,
          completion_warning: completionWarning,
          completion_check_error: completionCheckError,
          shop_domain: domain || null,
          api_version: apiVersion || null,
          per_page: perPage,
          statuses_updated: statusesUpdated,
          cancelled_orders_updated: cancelledOrdersUpdated,
          fulfillment_updates: fulfillmentUpdates,
          customer_fields_preserved: customerFieldsPreserved,
          customer_fields_repaired_from_shopify: customerFieldsRepairedFromShopify,
          shopify_orders_found: shopifyOrdersFound,
          missing_order_line_items_checked: missingOrderLineItemsChecked,
          missing_order_line_items_repaired: missingOrderLineItemsRepaired,
          date_range_used: mode === "date_range" && dateFrom && dateTo ? { from: dateFrom, to: dateTo } : null,
          ...extra,
        });

        const saveRun = async (status: SyncStatus, errorMessage: string | null, metadata = {}) => {
          await (supabaseAdmin as any).from("shopify_sync_runs").insert({
            sync_type: syncType,
            status,
            started_at: startedAt,
            finished_at: finishedAt,
            records_processed: recordsProcessed,
            created_count: createdCount,
            updated_count: updatedCount,
            failed_count: failedCount,
            pages_fetched: pagesFetched,
            error_message: errorMessage,
            metadata: runMetadata(metadata as Record<string, unknown>),
          });
        };

        try {
          const body = (await request.json().catch(() => ({}))) as {
            mode?: unknown;
            limit?: unknown;
            since?: string;
            date_from?: unknown;
            date_to?: unknown;
          };
          requestedMode = body.mode ?? "incremental";
          const parsedMode = parseSyncMode(body.mode);
          if (!parsedMode) {
            return Response.json(
              { ok: false, error: "Invalid Shopify orders sync mode." },
              { status: 400 },
            );
          }
          mode = parsedMode;
          if (mode === "date_range") {
            const from = parseIsoDate(body.date_from);
            const to = parseIsoDate(body.date_to);
            if (!from || !to) {
              return Response.json(
                { ok: false, error: "date_from and date_to (YYYY-MM-DD) are required for date_range." },
                { status: 400 },
              );
            }
            if (from > to) {
              return Response.json(
                { ok: false, error: "date_from must be on or before date_to." },
                { status: 400 },
              );
            }
            dateFrom = from;
            dateTo = to;
          }
          syncType =
            mode === "full_backfill"
              ? "orders_full_backfill"
              : mode === "date_range"
                ? "orders_date_range"
                : "orders_incremental";

          apiVersion = getShopifyApiVersion();
          domain = normalizeShopDomain(process.env.SHOPIFY_SHOP_DOMAIN || "");
          if (!domain) {
            const msg = "Missing SHOPIFY_SHOP_DOMAIN in Lovable Secrets.";
            finishedAt = new Date().toISOString();
            stoppedReason = "missing_shop_domain";
            await saveRun("error", msg);
            await supabaseAdmin
              .from("shopify_sync_settings")
              .update({
                last_sync_at: finishedAt,
                last_sync_mode: syncType,
                last_sync_status: "error",
                last_error: msg,
                updated_at: finishedAt,
              } as never)
              .eq("id", 1);
            return Response.json({ ok: false, error: msg }, { status: 500 });
          }

          if (!validateShopDomain(domain)) {
            const msg = getShopifyDomainValidationError(domain);
            finishedAt = new Date().toISOString();
            stoppedReason = "invalid_shop_domain";
            await saveRun("error", msg);
            await supabaseAdmin
              .from("shopify_sync_settings")
              .update({
                last_sync_at: finishedAt,
                last_sync_mode: syncType,
                last_sync_status: "error",
                last_error: msg,
                updated_at: finishedAt,
              } as never)
              .eq("id", 1);
            return Response.json({ ok: false, error: msg }, { status: 400 });
          }

          const accessToken = getShopifyAdminAccessToken();
          if (!accessToken) {
            const msg =
              "Missing SHOPIFY_ADMIN_ACCESS_TOKEN in Lovable Secrets. SHOPIFY_ACCESS_TOKEN is supported only as a fallback.";
            finishedAt = new Date().toISOString();
            stoppedReason = "missing_shopify_token";
            await saveRun("error", msg);
            await supabaseAdmin
              .from("shopify_sync_settings")
              .update({
                install_status: "missing_manual_token",
                token_stored: false,
                last_sync_at: finishedAt,
                last_sync_mode: syncType,
                last_sync_status: "error",
                last_error: msg,
                updated_at: finishedAt,
              } as never)
              .eq("id", 1);
            return Response.json({ ok: false, error: msg }, { status: 400 });
          }

          const { data: settings } = await (supabaseAdmin as any)
            .from("shopify_sync_settings")
            .select("last_successful_orders_sync_at,last_orders_sync_cursor")
            .eq("id", 1)
            .maybeSingle();

          perPage = Math.min(Math.max(Number(body.limit) || 250, 1), 250);
          incrementalStart =
            mode === "incremental" ? firstIncrementalWindow(settings, body.since) : null;
          cursorBefore =
            settings?.last_orders_sync_cursor ?? settings?.last_successful_orders_sync_at ?? null;

          await supabaseAdmin
            .from("shopify_sync_settings")
            .update({
              shop_domain: domain,
              store_url: domain,
              token_stored: true,
              last_sync_mode: syncType,
              last_sync_status: "running",
              last_error: null,
              updated_at: startedAt,
            } as never)
            .eq("id", 1);

          const url = new URL(`https://${domain}/admin/api/${apiVersion}/orders.json`);
          url.searchParams.set("status", "any");
          url.searchParams.set("limit", String(perPage));
          url.searchParams.set("order", "updated_at asc");
          if (incrementalStart) url.searchParams.set("updated_at_min", incrementalStart);
          if (mode === "date_range" && dateFrom && dateTo) {
            url.searchParams.set("created_at_min", `${dateFrom}T00:00:00Z`);
            url.searchParams.set("created_at_max", `${dateTo}T23:59:59Z`);
          }

          const headers = {
            "X-Shopify-Access-Token": accessToken,
            "Content-Type": "application/json",
          };

          if (mode === "full_backfill") {
            const latestUrl = new URL(`https://${domain}/admin/api/${apiVersion}/orders.json`);
            latestUrl.searchParams.set("status", "any");
            latestUrl.searchParams.set("limit", "1");
            latestUrl.searchParams.set("order", "created_at desc");

            const latestRes = await fetchShopifyWithRetry(latestUrl.toString(), headers);
            if (latestRes.ok) {
              const latestJson = (await latestRes.json()) as ShopifyOrdersResponse;
              const latestSummary = summarizeOrder(latestJson.orders?.[0] ?? null);
              latestShopifyOrderNumber = latestSummary.number;
              latestShopifyOrderLabel = latestSummary.label;
            } else {
              const text = await latestRes.text();
              completionCheckError = `Could not fetch latest Shopify order for completion check: Shopify ${latestRes.status}: ${text.slice(0, 160)}`;
            }
          }

          // Phase 02A: retry orders that failed in earlier runs, separately from
          // the incremental window, so one bad order cannot pin the window.
          if (mode === "incremental") {
            const due = await loadDueSyncFailures(supabaseAdmin, new Date().toISOString());
            for (const row of due) {
              const orderUrl = `https://${domain}/admin/api/${apiVersion}/orders/${encodeURIComponent(row.shopify_order_id)}.json`;
              try {
                const orderRes = await fetchShopifyWithRetry(orderUrl, headers);
                if (!orderRes.ok) throw new Error(`Shopify ${orderRes.status}`);
                const orderJson = (await orderRes.json()) as { order?: ShopifyOrderPayload | null };
                if (!orderJson.order) throw new Error("order not found in Shopify");
                await processShopifyOrder(orderJson.order);
                syncSuccesses.add(row.shopify_order_id);
                updatedCount++;
                retriedOk++;
              } catch (e) {
                const message = e instanceof Error ? e.message : String(e);
                syncFailures.set(row.shopify_order_id, { orderNumber: null, error: message });
                failedCount++;
                retriedFailed++;
                errors.push(`retry order ${row.shopify_order_id}: ${message}`);
              }
            }
          }

          let pageUrl: string | null = url.toString();
          while (pageUrl) {
            stoppedReason = "fetching_shopify_page";
            lastShopifyPageInfo = safePageInfo(extractPageInfo(pageUrl)) ?? lastShopifyPageInfo;
            const res = await fetchShopifyWithRetry(pageUrl, headers);
            if (!res.ok) {
              const text = await res.text();
              if (res.status === 401) {
                const msg = `SHOPIFY_ADMIN_ACCESS_TOKEN was rejected by Shopify for ${domain}. Confirm the token belongs to this store and has Admin API access.`;
                finishedAt = new Date().toISOString();
                stoppedReason = "shopify_401";
                await saveRun("error", msg);
                await supabaseAdmin
                  .from("shopify_sync_settings")
                  .update({
                    install_status: "invalid_manual_token",
                    token_stored: false,
                    last_connection_test_status: "invalid_token",
                    last_connection_test_error: msg,
                    last_sync_at: finishedAt,
                    last_sync_mode: syncType,
                    last_sync_status: "error",
                    last_error: msg,
                    updated_at: finishedAt,
                  } as never)
                  .eq("id", 1);
                return Response.json({ ok: false, error: msg }, { status: 401 });
              }

              if (res.status === 403) {
                const msg = `SHOPIFY_ADMIN_ACCESS_TOKEN is valid but Shopify denied order access for ${domain}. Check read_orders/read_all_orders permissions.`;
                finishedAt = new Date().toISOString();
                stoppedReason = "shopify_403";
                await saveRun("error", msg);
                await supabaseAdmin
                  .from("shopify_sync_settings")
                  .update({
                    install_status: "connected_missing_scopes",
                    token_stored: true,
                    last_connection_test_status: "permission_denied",
                    last_connection_test_error: msg,
                    last_sync_at: finishedAt,
                    last_sync_mode: syncType,
                    last_sync_status: "error",
                    last_error: msg,
                    updated_at: finishedAt,
                  } as never)
                  .eq("id", 1);
                return Response.json({ ok: false, error: msg }, { status: 403 });
              }

              stoppedReason = `shopify_${res.status}`;
              throw new ShopifyFetchError(res.status, text);
            }

            pagesFetched++;
            const json = (await res.json()) as ShopifyOrdersResponse;
            const orders = json.orders ?? [];
            shopifyOrdersFound += orders.length;
            const shopifyIds = orders.map((order) => String(order.id));
            const existingSet = new Set<string>();

            if (shopifyIds.length) {
              const { data: existingRows } = await supabaseAdmin
                .from("orders")
                .select("shopify_order_id")
                .in("shopify_order_id", shopifyIds);
              for (const row of existingRows ?? []) {
                if (row.shopify_order_id) existingSet.add(row.shopify_order_id);
              }
            }

            const orderResults = await mapWithConcurrency(
              orders,
              mode === "full_backfill" || mode === "date_range" ? 8 : 4,
              async (order) => {
                const shopifyOrderId = String(order.id);
                try {
                  const processResult = await processShopifyOrder(order);
                  return {
                    ok: true as const,
                    order,
                    shopifyOrderId,
                    existed: existingSet.has(shopifyOrderId),
                    processResult,
                  };
                } catch (e) {
                  return {
                    ok: false as const,
                    order,
                    shopifyOrderId,
                    error: e instanceof Error ? e.message : String(e),
                  };
                }
              },
            );

            for (const result of orderResults) {
              recordsProcessed++;
              cursorAfter = laterIso(cursorAfter, result.order.updated_at ?? result.order.created_at);

              if (result.ok) {
                syncSuccesses.add(result.shopifyOrderId);
                if (result.existed) updatedCount++;
                else createdCount++;

                orderItemsProcessed += result.processResult.order_items_processed;
                orderItemsInserted += result.processResult.order_items_inserted;
                orderItemsUpdated += result.processResult.order_items_updated;
                staleOrderItemsRemoved += result.processResult.stale_order_items_removed;
                zeroQuantityItemsSkipped += result.processResult.zero_quantity_items_skipped;
                orderItemsWithCost += result.processResult.order_items_with_cost;
                orderItemsMissingCost += result.processResult.order_items_missing_cost;
                affectedOrdersRecalculated += result.processResult.affected_orders_recalculated;
                if (result.processResult.contact_fields_preserved) customerFieldsPreserved++;
                if (result.processResult.contact_fields_filled_from_shopify.length > 0) {
                  customerFieldsRepairedFromShopify++;
                }
                if (result.processResult.status_changed) statusesUpdated++;
                if (result.processResult.cancelled_now) cancelledOrdersUpdated++;
                if (result.processResult.fulfillment_changed) fulfillmentUpdates++;
                for (const li of (result.order.line_items ?? []) as { variant_id?: unknown }[]) {
                  if (li?.variant_id != null) touchedVariantIds.add(String(li.variant_id));
                }
                for (const example of result.processResult.stale_order_item_examples) {
                  if (staleOrderItemExamples.length >= 10) break;
                  staleOrderItemExamples.push(example);
                }

                const summary = summarizeOrder(result.order);
                if (!firstOrderNumberImported) firstOrderNumberImported = summary.label;
                lastOrderNumberImported = summary.label ?? lastOrderNumberImported;
                const previousLatest: number | null = latestImportedOrderNumber;
                latestImportedOrderNumber = laterOrderNumber(
                  latestImportedOrderNumber,
                  summary.number,
                );
                if (latestImportedOrderNumber !== previousLatest && summary.label) {
                  latestImportedOrderLabel = summary.label;
                }
                minCreatedAtImported =
                  validDate(summary.createdAt) && (!validDate(minCreatedAtImported) ||
                    validDate(summary.createdAt)!.getTime() <
                      validDate(minCreatedAtImported)!.getTime())
                    ? validDate(summary.createdAt)!.toISOString()
                    : minCreatedAtImported;
                maxCreatedAtImported =
                  validDate(summary.createdAt) && (!validDate(maxCreatedAtImported) ||
                    validDate(summary.createdAt)!.getTime() >
                      validDate(maxCreatedAtImported)!.getTime())
                    ? validDate(summary.createdAt)!.toISOString()
                    : maxCreatedAtImported;
              } else {
                failedCount++;
                errors.push(`order ${result.shopifyOrderId}: ${result.error}`);
                syncFailures.set(result.shopifyOrderId, {
                  orderNumber: (result.order as { name?: string | null }).name ?? null,
                  error: result.error,
                });
              }
            }

            const nextUrl = nextPageUrl(res.headers.get("link"));
            lastShopifyPageInfo =
              safePageInfo(extractPageInfo(nextUrl)) ??
              safePageInfo(extractPageInfo(pageUrl)) ??
              lastShopifyPageInfo;
            nextPageMissing = !nextUrl;
            stoppedReason = nextUrl ? "next_page_found" : "shopify_no_next_page";
            pageUrl = nextUrl;
          }

          // Fold "repair missing order line items" into incremental + date_range paths.
          if (mode === "incremental" || mode === "date_range") {
            try {
              const repairOpts: {
                limit?: number;
                createdAtMin?: string;
                createdAtMax?: string;
              } =
                mode === "date_range" && dateFrom && dateTo
                  ? {
                      createdAtMin: `${dateFrom}T00:00:00Z`,
                      createdAtMax: `${dateTo}T23:59:59Z`,
                    }
                  : { limit: 200 };
              const repairResult = await repairMissingOrderLineItems(
                supabaseAdmin,
                repairOpts,
              );
              missingOrderLineItemsChecked = repairResult.orders_checked;
              missingOrderLineItemsRepaired = repairResult.repaired_orders;
              orderItemsInserted += repairResult.line_items_inserted;
              orderItemsProcessed += repairResult.line_items_inserted;
              orderItemsWithCost += repairResult.line_items_with_cost;
              orderItemsMissingCost += repairResult.line_items_missing_cost;
              if (repairResult.failed_count > 0) {
                for (const err of repairResult.errors.slice(0, 3)) {
                  errors.push(`repair-missing-line-items: ${err}`);
                }
              }
            } catch (e) {
              console.error("[sync-orders] repairMissingOrderLineItems failed", e);
              errors.push(
                `repair-missing-line-items: ${e instanceof Error ? e.message : String(e)}`,
              );
            }
          }

          // Enqueue and unconditionally flush inventory refresh (self-healing).
          try {
            if (touchedVariantIds.size > 0) {
              await enqueueInventoryRefresh(supabaseAdmin, {
                variantIds: Array.from(touchedVariantIds),
                sourceEventType: `sync-orders:${mode}`,
              });
            }
            const flushResult = await processInventoryRefreshQueue(supabaseAdmin, {
              maxItems: mode === "incremental" ? 200 : 500,
            });
            inventoryItemsRefreshed = flushResult.inventory_items_refreshed;
            inventoryRefreshFailures = flushResult.failures;
            queueProcessingTimeMs = flushResult.duration_ms;
          } catch (e) {
            console.error("[sync-orders] inventory refresh queue failed", e);
            errors.push(
              `inventory-refresh-queue: ${e instanceof Error ? e.message : String(e)}`,
            );
          }


          finishedAt = new Date().toISOString();
          if (
            mode === "full_backfill" &&
            latestShopifyOrderNumber != null &&
            (latestImportedOrderNumber == null || latestImportedOrderNumber < latestShopifyOrderNumber)
          ) {
            completionWarning = `Full backfill may be incomplete. Latest imported order is ${latestImportedOrderLabel ?? "none"} but latest Shopify order is ${latestShopifyOrderLabel ?? `#${latestShopifyOrderNumber}`}.`;
            errors.push(completionWarning);
            stoppedReason =
              stoppedReason === "shopify_no_next_page"
                ? "shopify_no_next_page_incomplete_latest_check"
                : stoppedReason;
          }

          const status: SyncStatus = errors.length ? "partial" : "success";
          // Phase 02A: every page was fetched, and failed orders are recorded for
          // retry, so the checkpoint moves forward even on a partial run.
          for (const id of syncFailures.keys()) syncSuccesses.delete(id);
          const failuresRecorded = await recordSyncOutcomes(supabaseAdmin, syncFailures, syncSuccesses);
          // The checkpoint only moves past failed orders once they are safely
          // recorded for retry; otherwise the next run covers them again.
          const nextCursor =
            mode === "incremental" && failuresRecorded
              ? nextOrderSyncCursor({ cursorBefore, cursorAfter, completedAllPages: true })
              : cursorBefore;
          const errorMessage = errors.length ? errors.slice(0, 5).join(" | ") : null;

          await supabaseAdmin.from("migration_logs").insert({
            source: "shopify",
            entity: "orders",
            status,
            message: `${syncType}: created=${createdCount} updated=${updatedCount} failed=${failedCount} pages=${pagesFetched} item_inserted=${orderItemsInserted} item_updated=${orderItemsUpdated} stale_items_removed=${staleOrderItemsRemoved} zero_qty_skipped=${zeroQuantityItemsSkipped}${errorMessage ? " | " + errorMessage : ""}`,
            rows_processed: recordsProcessed,
          } as never);

          await saveRun(status, errorMessage, {
            cursor_before: cursorBefore,
            cursor_after: nextCursor,
            incremental_window_start: incrementalStart,
            overlap_minutes: mode === "incremental" && cursorBefore ? 5 : 0,
            first_run_recent_days: mode === "incremental" && !cursorBefore ? 30 : null,
            started_by: userId,
            trigger: startedByCron ? "scheduled_reconciliation" : "manual",
            retried_failed_orders_ok: retriedOk,
            retried_failed_orders_failed: retriedFailed,
          });

          await supabaseAdmin
            .from("shopify_sync_settings")
            .update({
              last_sync_at: finishedAt,
              last_sync_mode: syncType,
              last_sync_status: status,
              last_orders_imported: createdCount,
              last_orders_updated: updatedCount,
              last_error: errorMessage,
              ...(mode === "incremental" && nextCursor ? { last_orders_sync_cursor: nextCursor } : {}),
              ...(status === "success" ? { last_successful_orders_sync_at: finishedAt } : {}),
              updated_at: finishedAt,
            } as never)
            .eq("id", 1);

          let pendingIntake: PendingIntakeSummary | null = null;
          if (status === "success" || status === "partial") {
            try {
              pendingIntake = await applyPendingIntake(supabaseAdmin, { limit: 200 });
            } catch (e) {
              console.error("[sync-orders] applyPendingIntake failed", e);
            }
          }

          let stillUnknownCount: number | null = null;
          try {
            const { count } = await (supabaseAdmin as any)
              .from("orders")
              .select("id", { count: "exact", head: true })
              .or(
                "customer_full_name.is.null,customer_full_name.eq.,customer_full_name.ilike.unknown",
              );
            stillUnknownCount = typeof count === "number" ? count : null;
          } catch (e) {
            console.error("[sync-orders] still_unknown_count query failed", e);
          }

          const pendingRepaired = pendingIntake?.repaired ?? 0;

          return Response.json({
            ok: true,
            mode,
            sync_type: syncType,
            status,
            created: createdCount,
            updated: updatedCount,
            failed: failedCount,
            records_processed: recordsProcessed,
            orders_processed: recordsProcessed,
            orders_synced: recordsProcessed,
            customer_fields_preserved: customerFieldsPreserved,
            customer_fields_repaired_from_shopify: customerFieldsRepairedFromShopify,
            customer_fields_repaired_from_external_intake: pendingRepaired,
            pending_intake_rows_applied: pendingRepaired,
            still_unknown_count: stillUnknownCount,
            order_items_processed: orderItemsProcessed,
            order_items_inserted: orderItemsInserted,
            order_items_updated: orderItemsUpdated,
            stale_order_items_removed: staleOrderItemsRemoved,
            zero_quantity_items_skipped: zeroQuantityItemsSkipped,
            order_items_with_cost: orderItemsWithCost,
            order_items_missing_cost: orderItemsMissingCost,
            affected_orders_recalculated: affectedOrdersRecalculated,
            stale_order_item_examples: staleOrderItemExamples,
            pages_fetched: pagesFetched,
            cursor_before: cursorBefore,
            cursor_after: nextCursor,
            incremental_window_start: incrementalStart,
            completion_warning: completionWarning,
            latest_imported_order_number: latestImportedOrderLabel,
            latest_shopify_order_number: latestShopifyOrderLabel,
            stopped_reason: stoppedReason,
            statuses_updated: statusesUpdated,
            cancelled_orders_updated: cancelledOrdersUpdated,
            fulfillment_updates: fulfillmentUpdates,
            shopify_orders_found: shopifyOrdersFound,
            missing_order_line_items_checked: missingOrderLineItemsChecked,
            missing_order_line_items_repaired: missingOrderLineItemsRepaired,
            date_range_used: mode === "date_range" && dateFrom && dateTo ? { from: dateFrom, to: dateTo } : null,
            inventory_items_refreshed: inventoryItemsRefreshed,
            inventory_refresh_failures: inventoryRefreshFailures,
            queue_processing_time_ms: queueProcessingTimeMs,
            errors,
            pending_intake: pendingIntake,
          });
        } catch (outer) {
          finishedAt = new Date().toISOString();
          const msg = outer instanceof Error ? outer.message : String(outer);
          if (stoppedReason === "not_started" || stoppedReason === "next_page_found") {
            stoppedReason = outer instanceof ShopifyFetchError ? `shopify_${outer.status}` : "handler_exception";
          }
          await saveRun("error", msg);
          await supabaseAdmin
            .from("shopify_sync_settings")
            .update({
              last_sync_at: finishedAt,
              last_sync_mode: syncType,
              last_sync_status: "error",
              last_error: msg,
              updated_at: finishedAt,
            } as never)
            .eq("id", 1);
          return Response.json({ ok: false, error: msg }, { status: 500 });
        }
        } finally {
          if (runLease === "claimed") await releaseSyncLease(supabaseAdmin, "run:orders_sync", runHolder);
        }
      },
    },
  },
});
