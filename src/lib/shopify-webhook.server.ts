import { fetchOrderTransactions, saveOrderPaymentTransactions } from "@/lib/order-payments.server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { calculatePackagingCost } from "@/lib/packaging-cost";
import {
  derivePaymentGateway,
  legacyPaymentGateway,
  usesTransactionGateway,
  type ShopifyTransactionLike,
} from "@/lib/payment-gateway";
import { mediaFromVariant, type ShopifyVariantLike } from "@/lib/product-media";
import { planOrderLines, type ExistingLineRow, type PlannedLineInput } from "@/lib/order-line-plan";
import {
  noRestockQuantityByLine,
  normalizeShopifyRefunds,
  refundedQuantityByLine,
  summarizeRefunds,
  type ShopifyRefund,
} from "@/lib/shopify-refunds";
import {
  fetchShopifyWithRetry,
  getShopifyAdminConfig,
  shopifyHeaders,
} from "@/lib/shopify-sync.server";

export function verifyShopifyHmac(rawBody: string, hmacHeader: string | null): boolean {
  const secret = process.env.SHOPIFY_WEBHOOK_SECRET;
  if (!secret || !hmacHeader) return false;
  const digest = createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
  const a = Buffer.from(digest);
  const b = Buffer.from(hmacHeader);
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

type ShopifyAddress = {
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  province?: string | null;
  phone?: string | null;
  name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  company?: string | null;
};

type ShopifyLineItem = {
  id?: number | string | null;
  admin_graphql_api_id?: string | null;
  sku?: string | null;
  title?: string | null;
  name?: string | null;
  variant_title?: string | null;
  quantity?: number | null;
  current_quantity?: number | null;
  price?: string | null;
  discounted_price?: string | null;
  total_discount?: string | null;
  variant_id?: number | string | null;
  product_id?: number | string | null;
  image_url?: string | null;
  image?: { src?: string | null; url?: string | null } | string | null;
  properties?: Array<{ name: string; value: string }> | null;
};

type ShopifyCustomer = {
  id?: number | string | null;
  first_name?: string | null;
  last_name?: string | null;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  default_address?: ShopifyAddress | null;
};

export type ShopifyOrderPayload = {
  id: number | string;
  name?: string | null;
  order_number?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
  processed_at?: string | null;
  closed_at?: string | null;
  status?: string | null;
  current_total_price?: string | null;
  total_price?: string | null;
  current_subtotal_price?: string | null;
  subtotal_price?: string | null;
  total_shipping_price_set?: { shop_money?: { amount?: string } } | null;
  shipping_lines?: Array<{ price?: string | null }> | null;
  gateway?: string | null;
  payment_gateway_names?: string[] | null;
  financial_status?: string | null;
  fulfillment_status?: string | null;
  cancelled_at?: string | null;
  note?: string | null;
  tags?: string | null;
  email?: string | null;
  contact_email?: string | null;
  phone?: string | null;
  customer?: ShopifyCustomer | null;
  shipping_address?: ShopifyAddress | null;
  billing_address?: ShopifyAddress | null;
  line_items?: ShopifyLineItem[] | null;
  refunds?: ShopifyRefund[] | null;
};

type ShopifyOrderLookupResponse = {
  order?: ShopifyOrderPayload | null;
};

type ExistingOrderItem = {
  id: string;
  sku: string;
  product_name: string;
  variant: string | null;
  quantity: number;
  unit_cost: number;
  shopify_line_item_id?: string | null;
  cost_source?: string | null;
};

type PreparedLineItem = {
  line: ShopifyLineItem;
  stableKey: string;
  fallbackKey: string;
  sku: string;
  productName: string;
  variant: string | null;
  quantity: number;
  /** Quantity originally ordered (before edits and refunds). */
  originalQuantity: number;
  /** SKU as Shopify sent it on the order, before current-product enrichment. */
  originalSku: string;
  unitSellingPrice: number;
  lineItemId: string | null;
  adminGraphqlApiId: string | null;
  variantId: string | null;
  productId: string | null;
  inventoryItemId: string | null;
  barcode: string | null;
  productType: string | null;
  imageUrl: string | null;
  color: string | null;
  size: string | null;
};

type RemovedOrderItemDebug = {
  order_number: string;
  old_sku: string;
  old_product_title: string;
  reason: "removed_from_shopify_order" | "current_quantity_zero";
};

export type CustomerNameOutcome = "preserved_existing" | "repaired_from_shopify" | "still_unknown";

export type ShopifyOrderProcessResult = {
  orderId: string;
  shopifyOrderId: string;
  orderNumber: string;
  order_items_processed: number;
  order_items_inserted: number;
  order_items_updated: number;
  stale_order_items_removed: number;
  zero_quantity_items_skipped: number;
  order_items_with_cost: number;
  order_items_missing_cost: number;
  affected_orders_recalculated: number;
  stale_order_item_examples: RemovedOrderItemDebug[];
  customer_name_outcome: CustomerNameOutcome;
  contact_fields_preserved: boolean;
  contact_fields_filled_from_shopify: string[];
  status_changed: boolean;
  cancelled_now: boolean;
  fulfillment_changed: boolean;
  /** Phase 02A: true when an older payload was ignored because a newer state is saved. */
  skipped_stale?: boolean;
};

function fullName(parts: Array<string | null | undefined>): string {
  return parts.filter(Boolean).join(" ").trim();
}

function toNumber(value: unknown): number {
  if (value == null || value === "") return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function isSchemaError(error: { message?: string; code?: string } | null | undefined) {
  const message = error?.message ?? "";
  return (
    error?.code === "PGRST204" ||
    error?.code === "PGRST205" ||
    /column|schema cache|could not find/i.test(message)
  );
}

function shippingCost(p: ShopifyOrderPayload): number {
  const set = p.total_shipping_price_set?.shop_money?.amount;
  if (set) return Number(set) || 0;
  return (p.shipping_lines ?? []).reduce((s, l) => s + (Number(l.price) || 0), 0);
}

function defaultShippingCost(): number {
  return 200;
}

function normalizeStatus(value?: string | null): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function isShopifyClosedOrArchived(payload: ShopifyOrderPayload): boolean {
  const status = normalizeStatus(payload.status);
  return Boolean(payload.closed_at) || status === "closed" || status === "archived";
}

/** Shopify's archived (closed) state, as stored on the local orders row. */
export function shopifyArchivedFields(payload: {
  closed_at?: string | null;
  status?: string | null;
}) {
  const archived = isShopifyClosedOrArchived(payload as ShopifyOrderPayload);
  return {
    is_shopify_archived: archived,
    shopify_archived_at: archived ? (payload.closed_at ?? null) : null,
  };
}

function mapOrderStatus(payload: ShopifyOrderPayload): string {
  const fulfillmentStatus = normalizeStatus(payload.fulfillment_status);
  const financialStatus = normalizeStatus(payload.financial_status);
  if (payload.cancelled_at || fulfillmentStatus === "cancelled" || financialStatus === "voided") {
    return "Cancelled";
  }
  if (fulfillmentStatus === "fulfilled") {
    return financialStatus === "paid" && isShopifyClosedOrArchived(payload)
      ? "Delivered"
      : "Shipped";
  }
  if (fulfillmentStatus === "partially_fulfilled" || fulfillmentStatus === "partial")
    return "Ready";
  if (!fulfillmentStatus || fulfillmentStatus === "unfulfilled") return "New";
  return "New";
}

function normalizeSku(value?: string | null): string {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

function lineItemEffectiveQuantity(
  line: ShopifyLineItem,
  preserveOriginalQuantity = false,
): number {
  if (preserveOriginalQuantity) return Math.max(0, Math.trunc(toNumber(line.quantity)));
  if (line.current_quantity != null)
    return Math.max(0, Math.trunc(toNumber(line.current_quantity)));
  return Math.max(0, Math.trunc(toNumber(line.quantity)));
}

function lineItemSku(line: ShopifyLineItem): string {
  return line.sku || `shopify-variant-${line.variant_id ?? "unknown"}`;
}

function fallbackItemKey(
  sku: string,
  variant?: string | null,
  productName?: string | null,
): string {
  return [
    normalizeSku(sku),
    (variant ?? "").trim().toLowerCase(),
    (productName ?? "").trim().toLowerCase(),
  ].join("|");
}

function lineItemStableKey(line: ShopifyLineItem, sku: string): string {
  if (line.id != null) return `shopify-line:${line.id}`;
  if (line.admin_graphql_api_id) return `shopify-gid:${line.admin_graphql_api_id}`;
  if (line.variant_id != null || sku) {
    return `shopify-variant:${line.variant_id ?? "unknown"}:${normalizeSku(sku) || sku}`;
  }
  return `shopify-title:${fallbackItemKey(sku, line.variant_title, line.title ?? line.name)}`;
}

function lineItemUnitSellingPrice(line: ShopifyLineItem, quantity: number): number {
  const discounted = toNumber(line.discounted_price);
  if (discounted > 0) return discounted;

  const price = toNumber(line.price);
  const discount = toNumber(line.total_discount);
  if (price > 0 && discount > 0 && quantity > 0) {
    return Math.max(0, price - discount / quantity);
  }
  return price;
}

function lineItemImageUrl(line: ShopifyLineItem) {
  if (line.image_url) return line.image_url;
  if (typeof line.image === "string") return line.image;
  return line.image?.src ?? line.image?.url ?? null;
}

function prepareLineItems(
  payload: ShopifyOrderPayload,
  orderNumber: string,
  preserveOriginalQuantities = false,
): {
  currentItems: PreparedLineItem[];
  zeroSkipped: number;
  zeroExamples: RemovedOrderItemDebug[];
} {
  const currentItems: PreparedLineItem[] = [];
  const zeroExamples: RemovedOrderItemDebug[] = [];
  let zeroSkipped = 0;

  for (const line of payload.line_items ?? []) {
    const quantity = lineItemEffectiveQuantity(line, preserveOriginalQuantities);
    const sku = lineItemSku(line);
    const productName = line.title ?? line.name ?? "Unknown";
    const variant = line.variant_title ?? null;

    // Phase 02A: a line whose current quantity is 0 (refunded or edited out) is
    // kept with quantity 0 so the order's history and refunds stay attached to
    // real lines. It no longer disappears from the order.
    if (quantity <= 0) {
      zeroSkipped++;
      if (zeroExamples.length < 10) {
        zeroExamples.push({
          order_number: orderNumber,
          old_sku: sku,
          old_product_title: productName,
          reason: "current_quantity_zero",
        });
      }
    }

    const color = line.properties?.find((p) => p.name?.toLowerCase() === "color")?.value ?? null;
    const size = line.properties?.find((p) => p.name?.toLowerCase() === "size")?.value ?? null;

    currentItems.push({
      line,
      stableKey: lineItemStableKey(line, sku),
      fallbackKey: fallbackItemKey(sku, variant, productName),
      sku,
      productName,
      variant,
      quantity,
      originalQuantity: Math.max(0, Math.trunc(toNumber(line.quantity))),
      originalSku: sku,
      unitSellingPrice: lineItemUnitSellingPrice(line, Math.max(quantity, 1)),
      lineItemId: line.id == null ? null : String(line.id),
      adminGraphqlApiId: line.admin_graphql_api_id ?? null,
      variantId: line.variant_id == null ? null : String(line.variant_id),
      productId: line.product_id == null ? null : String(line.product_id),
      inventoryItemId: null,
      barcode: null,
      productType: null,
      imageUrl: lineItemImageUrl(line),
      color,
      size,
    });
  }

  return { currentItems, zeroSkipped, zeroExamples };
}

async function readExistingOrderItems(supabaseAdmin: any, orderId: string) {
  const full = await supabaseAdmin
    .from("order_items")
    .select("id,sku,product_name,variant,quantity,unit_cost,shopify_line_item_id,cost_source")
    .eq("order_id", orderId);
  if (!full.error) return (full.data ?? []) as ExistingOrderItem[];
  if (!isSchemaError(full.error))
    throw new Error(`order_items inspect failed: ${full.error.message}`);
  const { data, error } = await supabaseAdmin
    .from("order_items")
    .select("id,sku,product_name,variant,quantity,unit_cost")
    .eq("order_id", orderId);
  if (error) throw new Error(`order_items inspect failed: ${error.message}`);
  return (data ?? []) as ExistingOrderItem[];
}

function activityTouchesPackagingCost(action: string | null | undefined, details: unknown) {
  if (action !== "update_costs") return false;
  if (!details || typeof details !== "object" || Array.isArray(details)) return false;
  if ("old_packaging_cost" in details && "new_packaging_cost" in details) {
    const oldValue = toNumber((details as Record<string, unknown>).old_packaging_cost);
    const newValue = toNumber((details as Record<string, unknown>).new_packaging_cost);
    return Math.abs(oldValue - newValue) >= 0.005;
  }
  return "packaging_cost" in details || "new_packaging_cost" in details;
}

async function hasManualPackagingCostOverride(supabaseAdmin: any, orderId: string | null) {
  if (!orderId) return false;
  const { data, error } = await supabaseAdmin
    .from("order_activity")
    .select("action,details")
    .eq("order_id", orderId)
    .limit(200);
  if (error) throw new Error(`order_activity inspect failed: ${error.message}`);
  return (data ?? []).some((row: { action: string | null; details: unknown }) =>
    activityTouchesPackagingCost(row.action, row.details),
  );
}

async function safeReadTable<T>(
  query: PromiseLike<{ data: T[] | null; error: { message?: string; code?: string } | null }>,
): Promise<T[]> {
  const { data, error } = await query;
  if (!error) return data ?? [];

  const msg = error.message ?? "";
  if (
    error.code === "PGRST205" ||
    msg.includes("schema cache") ||
    msg.includes("Could not find the table")
  ) {
    return [];
  }
  throw new Error(msg || "database read failed");
}

function addCost(map: Map<string, number>, key: string | null | undefined, value: unknown) {
  const cost = toNumber(value);
  if (!key || cost <= 0) return;
  map.set(key, cost);
}

function productFromVariantRelation(row: ShopifyVariantLike) {
  const relation = row.shopify_products;
  return Array.isArray(relation) ? (relation[0] ?? null) : (relation ?? null);
}

function cleanVariantTitle(value: string | null | undefined) {
  const title = String(value ?? "").trim();
  if (!title || title.toLowerCase() === "default title") return null;
  return title;
}

async function enrichLineItemsWithCurrentShopifyProductData(
  supabaseAdmin: any,
  currentItems: PreparedLineItem[],
) {
  const variantIds = Array.from(
    new Set(currentItems.map((item) => item.variantId).filter(Boolean) as string[]),
  );
  if (!variantIds.length) return;

  const variantRows = await safeReadTable<ShopifyVariantLike>(
    supabaseAdmin
      .from("shopify_variants")
      .select(
        "shopify_variant_id,shopify_product_id,sku,barcode,title,inventory_item_id,option1,option2,option3,raw,shopify_products(title,product_type,image,raw)",
      )
      .in("shopify_variant_id", variantIds),
  );
  const variantById = new Map(variantRows.map((row) => [String(row.shopify_variant_id), row]));

  for (const item of currentItems) {
    const row = item.variantId ? variantById.get(item.variantId) : null;
    if (!row) continue;

    const media = mediaFromVariant(row);
    const product = productFromVariantRelation(row);
    const currentSku = row.sku?.trim();
    const variantTitle = cleanVariantTitle(media.variantTitle);

    item.sku = currentSku || item.sku;
    item.productName = media.productTitle || item.productName;
    item.variant = variantTitle ?? item.variant;
    item.productId = row.shopify_product_id ? String(row.shopify_product_id) : item.productId;
    item.inventoryItemId = row.inventory_item_id
      ? String(row.inventory_item_id)
      : item.inventoryItemId;
    item.barcode = row.barcode ?? item.barcode;
    item.productType = media.productType ?? product?.product_type ?? item.productType;
    item.imageUrl = media.imageUrl ?? item.imageUrl;
    item.color = item.color ?? row.option1 ?? null;
    item.size = item.size ?? row.option2 ?? row.option3 ?? null;
    item.fallbackKey = fallbackItemKey(item.sku, item.variant, item.productName);
  }
}

async function resolveLineItemCosts(
  supabaseAdmin: any,
  currentItems: PreparedLineItem[],
  existingItems: ExistingOrderItem[],
) {
  const variantIds = Array.from(
    new Set(currentItems.map((item) => item.variantId).filter(Boolean) as string[]),
  );
  const rawSkus = Array.from(new Set(currentItems.map((item) => item.sku).filter(Boolean)));
  const normalizedSkus = new Set(rawSkus.map(normalizeSku).filter(Boolean));

  const existingCostByFallback = new Map<string, number>();
  const existingCostBySku = new Map<string, number>();
  for (const item of existingItems) {
    const cost = toNumber(item.unit_cost);
    if (cost <= 0) continue;
    addCost(
      existingCostByFallback,
      fallbackItemKey(item.sku, item.variant, item.product_name),
      cost,
    );
    addCost(existingCostBySku, item.sku, cost);
    addCost(existingCostBySku, normalizeSku(item.sku), cost);
  }

  const variantRows = variantIds.length
    ? await safeReadTable<{
        shopify_variant_id: string;
        sku: string | null;
        inventory_item_id: string | null;
      }>(
        supabaseAdmin
          .from("shopify_variants")
          .select("shopify_variant_id,sku,inventory_item_id")
          .in("shopify_variant_id", variantIds),
      )
    : [];

  const variantById = new Map(variantRows.map((row) => [String(row.shopify_variant_id), row]));
  for (const item of currentItems) {
    const variantRow = item.variantId ? variantById.get(item.variantId) : null;
    if (variantRow?.inventory_item_id) item.inventoryItemId = String(variantRow.inventory_item_id);
  }

  const inventoryItemIds = Array.from(
    new Set(currentItems.map((item) => item.inventoryItemId).filter(Boolean) as string[]),
  );

  const shopifyCostByInventoryItemId = new Map<string, number>();
  const shopifyCostBySku = new Map<string, number>();
  const inventoryRows = inventoryItemIds.length
    ? await safeReadTable<{
        inventory_item_id: string;
        sku: string | null;
        unit_cost_amount: number | string | null;
      }>(
        supabaseAdmin
          .from("shopify_inventory_items")
          .select("inventory_item_id,sku,unit_cost_amount")
          .in("inventory_item_id", inventoryItemIds),
      )
    : [];

  for (const row of inventoryRows) {
    addCost(shopifyCostByInventoryItemId, String(row.inventory_item_id), row.unit_cost_amount);
    addCost(shopifyCostBySku, row.sku, row.unit_cost_amount);
    addCost(shopifyCostBySku, normalizeSku(row.sku), row.unit_cost_amount);
  }

  const shopifySkuRows = rawSkus.length
    ? await safeReadTable<{
        sku: string | null;
        unit_cost_amount: number | string | null;
      }>(
        supabaseAdmin
          .from("shopify_inventory_items")
          .select("sku,unit_cost_amount")
          .in("sku", rawSkus),
      )
    : [];
  for (const row of shopifySkuRows) {
    addCost(shopifyCostBySku, row.sku, row.unit_cost_amount);
    addCost(shopifyCostBySku, normalizeSku(row.sku), row.unit_cost_amount);
  }

  const localInventoryRows = rawSkus.length
    ? await safeReadTable<{ sku: string | null; cost_price: number | string | null }>(
        // Stale rows may share a SKU with a current row; current rows are read
        // last so their cost wins.
        supabaseAdmin
          .from("inventory")
          .select("sku,cost_price")
          .in("sku", rawSkus)
          .order("is_shopify_stale", { ascending: false }),
      )
    : [];
  const localInventoryCostBySku = new Map<string, number>();
  for (const row of localInventoryRows) {
    addCost(localInventoryCostBySku, row.sku, row.cost_price);
    addCost(localInventoryCostBySku, normalizeSku(row.sku), row.cost_price);
  }

  if (normalizedSkus.size && localInventoryRows.length !== rawSkus.length) {
    const { data } = await supabaseAdmin
      .from("inventory")
      .select("sku,cost_price")
      .order("is_shopify_stale", { ascending: false });
    for (const row of data ?? []) {
      if (!normalizedSkus.has(normalizeSku(row.sku))) continue;
      addCost(localInventoryCostBySku, row.sku, row.cost_price);
      addCost(localInventoryCostBySku, normalizeSku(row.sku), row.cost_price);
    }
  }

  return currentItems.map((item) => {
    const normalizedSku = normalizeSku(item.sku);
    return (
      (item.inventoryItemId && shopifyCostByInventoryItemId.get(item.inventoryItemId)) ||
      shopifyCostBySku.get(item.sku) ||
      shopifyCostBySku.get(normalizedSku) ||
      localInventoryCostBySku.get(item.sku) ||
      localInventoryCostBySku.get(normalizedSku) ||
      existingCostByFallback.get(item.fallbackKey) ||
      existingCostBySku.get(item.sku) ||
      existingCostBySku.get(normalizedSku) ||
      0
    );
  });
}

function hasValue(value: unknown) {
  return value !== null && value !== undefined && value !== "";
}

function currentOrderTotal(payload: ShopifyOrderPayload, currentItems: PreparedLineItem[]) {
  // Phase 02A: Shopify sends current_total_price = "0.00" for a fully refunded
  // order. That 0 is the real current total; it must not fall through to the
  // original total_price.
  if (hasValue(payload.current_total_price)) return toNumber(payload.current_total_price);
  return (
    toNumber(payload.total_price) ||
    toNumber(payload.current_subtotal_price) ||
    toNumber(payload.subtotal_price) ||
    currentItems.reduce((sum, item) => sum + item.unitSellingPrice * item.quantity, 0)
  );
}

async function fetchFullShopifyOrderPayload(shopifyOrderId: string) {
  const config = getShopifyAdminConfig();
  if (!config.ok) throw new Error(config.error);

  const url = `https://${config.domain}/admin/api/${config.apiVersion}/orders/${encodeURIComponent(shopifyOrderId)}.json`;
  const res = await fetchShopifyWithRetry(url, shopifyHeaders(config.accessToken));
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Shopify order line item lookup failed (${res.status}): ${text.slice(0, 240)}`);
  }

  let json: ShopifyOrderLookupResponse;
  try {
    json = JSON.parse(text) as ShopifyOrderLookupResponse;
  } catch {
    throw new Error("Shopify order line item lookup returned invalid JSON.");
  }

  return json.order ?? null;
}

/**
 * Read-only transactions lookup, made only for in-scope orders with more than
 * one payment method. Never throws: on failure the caller falls back to the
 * last listed method so the sync keeps going.
 */
async function resolvePaymentGateway(
  payload: ShopifyOrderPayload,
  prefetched?: ShopifyTransactionLike[] | null,
): Promise<string | null> {
  if (!usesTransactionGateway(payload)) return legacyPaymentGateway(payload);

  let transactions: ShopifyTransactionLike[] | null = prefetched ?? null;
  if (prefetched === undefined) {
    try {
      const config = getShopifyAdminConfig();
      if (!config.ok) throw new Error(config.error);
      const url = `https://${config.domain}/admin/api/${config.apiVersion}/orders/${encodeURIComponent(String(payload.id))}/transactions.json`;
      const res = await fetchShopifyWithRetry(url, shopifyHeaders(config.accessToken));
      if (!res.ok) throw new Error(`status ${res.status}`);
      const json = (await res.json()) as { transactions?: ShopifyTransactionLike[] | null };
      transactions = Array.isArray(json.transactions) ? json.transactions : [];
    } catch (error) {
      console.warn(
        `Shopify transactions lookup failed for order ${String(payload.id)}; using last listed payment method.`,
        error instanceof Error ? error.message : error,
      );
    }
  }
  return derivePaymentGateway(payload.payment_gateway_names, transactions);
}

async function ensureShopifyOrderLineItems(payload: ShopifyOrderPayload) {
  if (Array.isArray(payload.line_items) && payload.line_items.length > 0) return payload;

  const fullOrder = await fetchFullShopifyOrderPayload(String(payload.id));
  if (!fullOrder?.line_items?.length) return payload;

  return {
    ...payload,
    ...fullOrder,
    line_items: fullOrder.line_items,
  };
}

function baseOrderItemRow(row: Record<string, unknown>) {
  return {
    order_id: row.order_id,
    sku: row.sku,
    product_name: row.product_name,
    variant: row.variant,
    color: row.color,
    size: row.size,
    quantity: row.quantity,
    unit_selling_price: row.unit_selling_price,
    unit_cost: row.unit_cost,
  };
}

async function insertOrderItemRows(supabaseAdmin: any, rows: Record<string, unknown>[]) {
  if (!rows.length) return { schemaFallbackUsed: false };

  // Phase 02A: a line that another request inserted a moment ago is kept as is
  // (its cost included), never duplicated: unique (order_id, shopify_line_item_id).
  const withIds = rows.filter((r) => r.shopify_line_item_id != null);
  const withoutIds = rows.filter((r) => r.shopify_line_item_id == null);
  let error: { message?: string; code?: string } | null = null;
  if (withIds.length) {
    ({ error } = await supabaseAdmin.from("order_items").upsert(withIds as never, {
      onConflict: "order_id,shopify_line_item_id",
      ignoreDuplicates: true,
    }));
  }
  if (!error && withoutIds.length) {
    ({ error } = await supabaseAdmin.from("order_items").insert(withoutIds as never));
  }
  if (!error) return { schemaFallbackUsed: false };
  if (!isSchemaError(error)) throw new Error(`order_items insert failed: ${error.message}`);

  const fallbackRows = rows.map(baseOrderItemRow);
  const fallback = await supabaseAdmin.from("order_items").insert(fallbackRows as never);
  if (fallback.error) throw new Error(`order_items insert failed: ${fallback.error.message}`);
  return { schemaFallbackUsed: true };
}

const BASE_ORDER_ITEM_FIELDS = [
  "order_id",
  "sku",
  "product_name",
  "variant",
  "color",
  "size",
  "quantity",
  "unit_selling_price",
  "unit_cost",
];

async function updateOrderItemRow(supabaseAdmin: any, id: string, values: Record<string, unknown>) {
  const { order_id: _orderId, ...changes } = values;
  const { error } = await supabaseAdmin
    .from("order_items")
    .update(changes as never)
    .eq("id", id);
  if (!error) return;
  if (!isSchemaError(error)) throw new Error(`order_items update failed: ${error.message}`);
  const base: Record<string, unknown> = {};
  for (const key of BASE_ORDER_ITEM_FIELDS)
    if (key !== "order_id" && key in values) base[key] = values[key];
  const fallback = await supabaseAdmin
    .from("order_items")
    .update(base as never)
    .eq("id", id);
  if (fallback.error) throw new Error(`order_items update failed: ${fallback.error.message}`);
}

/**
 * Store each Shopify refund once (keyed by Shopify refund id) and keep the
 * order's refund summary. Tolerates the Phase 02A migration not being applied
 * yet: then it logs and returns without failing the order.
 */
async function saveOrderRefunds(
  supabaseAdmin: any,
  orderId: string,
  payload: ShopifyOrderPayload,
  refunds: ReturnType<typeof normalizeShopifyRefunds>,
) {
  const originalTotal = toNumber(payload.total_price);
  const summary = summarizeRefunds(refunds, originalTotal, payload.financial_status);

  if (refunds.length) {
    const rows = refunds.map((r) => ({
      order_id: orderId,
      shopify_refund_id: r.shopify_refund_id,
      shopify_order_id: r.shopify_order_id,
      refund_created_at: r.refund_created_at,
      refund_processed_at: r.refund_processed_at,
      amount_refunded: r.amount_refunded,
      amount_pending_or_failed: r.amount_pending_or_failed,
      gateways: r.gateways,
      transaction_ids: r.transaction_ids,
      transactions: r.transactions,
      line_items: r.line_items,
      refunded_quantity: r.refunded_quantity,
      restocked_quantity: r.restocked_quantity,
      note: r.note,
      synced_at: new Date().toISOString(),
    }));
    const { error } = await supabaseAdmin
      .from("order_refunds")
      .upsert(rows as never, { onConflict: "shopify_refund_id" });
    if (error) {
      if (isSchemaError(error) || error.code === "42P01") {
        console.warn(
          "[refunds] order_refunds table not available yet; refunds not stored",
          error.message,
        );
        return;
      }
      throw new Error(`order_refunds upsert failed: ${error.message}`);
    }
  }

  const { error: summaryErr } = await supabaseAdmin
    .from("orders")
    .update({
      original_total_price: originalTotal,
      total_refunded: summary.total_refunded,
      refund_status: summary.refund_status,
      // Written last: marks which Shopify update this saved state reflects.
      shopify_updated_at: payload.updated_at ?? null,
    } as never)
    .eq("id", orderId);
  if (summaryErr && !isSchemaError(summaryErr)) {
    throw new Error(`order refund summary update failed: ${summaryErr.message}`);
  }
}

export class OrderBusyError extends Error {
  constructor(orderId: string) {
    super(`Order ${orderId} is being processed by another request; will retry.`);
    this.name = "OrderBusyError";
  }
}

type LeaseResult = "claimed" | "busy" | "unavailable";

/** Short exclusive lease so a webhook and a sync never write the same order at once. */
export async function claimSyncLease(
  supabaseAdmin: any,
  key: string,
  holder: string,
  seconds: number,
): Promise<LeaseResult> {
  if (typeof supabaseAdmin.rpc !== "function") return "unavailable";
  const { data, error } = await supabaseAdmin.rpc("claim_sync_lease", {
    p_key: key,
    p_holder: holder,
    p_seconds: seconds,
  });
  if (error) {
    // Migration not applied yet: carry on without the lease (previous behaviour).
    console.warn("[lease] claim_sync_lease unavailable", error.message);
    return "unavailable";
  }
  return data === true ? "claimed" : "busy";
}

export async function releaseSyncLease(supabaseAdmin: any, key: string, holder: string) {
  if (typeof supabaseAdmin.rpc !== "function") return;
  const { error } = await supabaseAdmin.rpc("release_sync_lease", { p_key: key, p_holder: holder });
  if (error) console.warn("[lease] release_sync_lease failed", error.message);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function processShopifyOrder(payload: ShopifyOrderPayload) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const leaseKey = `order:${String(payload.id)}`;
  const holder = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let lease: LeaseResult = "busy";
  for (let attempt = 0; attempt < 5; attempt++) {
    lease = await claimSyncLease(supabaseAdmin, leaseKey, holder, 120);
    if (lease !== "busy") break;
    await sleep(400 * (attempt + 1));
  }
  if (lease === "busy") throw new OrderBusyError(String(payload.id));
  try {
    return await processShopifyOrderLocked(payload);
  } finally {
    if (lease === "claimed") await releaseSyncLease(supabaseAdmin, leaseKey, holder);
  }
}

function staleSkipResult(
  orderId: string,
  shopifyOrderId: string,
  orderNumber: string,
): ShopifyOrderProcessResult {
  return {
    orderId,
    shopifyOrderId,
    orderNumber,
    order_items_processed: 0,
    order_items_inserted: 0,
    order_items_updated: 0,
    stale_order_items_removed: 0,
    zero_quantity_items_skipped: 0,
    order_items_with_cost: 0,
    order_items_missing_cost: 0,
    affected_orders_recalculated: 0,
    stale_order_item_examples: [],
    customer_name_outcome: "preserved_existing",
    contact_fields_preserved: true,
    contact_fields_filled_from_shopify: [],
    status_changed: false,
    cancelled_now: false,
    fulfillment_changed: false,
    skipped_stale: true,
  };
}

async function readExistingOrder(supabaseAdmin: any, shopifyOrderId: string) {
  const base =
    "id,shipping_cost,packaging_cost,order_status,delivered,confirmation_status,internal_notes,customer_full_name,phone,city,area,full_address,second_phone";
  const full = await supabaseAdmin
    .from("orders")
    .select(`${base},shopify_updated_at,first_archived_at`)
    .eq("shopify_order_id", shopifyOrderId)
    .maybeSingle();
  if (!full.error) return full.data;
  if (!isSchemaError(full.error)) throw new Error(`order inspect failed: ${full.error.message}`);
  const fallback = await supabaseAdmin
    .from("orders")
    .select(base)
    .eq("shopify_order_id", shopifyOrderId)
    .maybeSingle();
  if (fallback.error) throw new Error(`order inspect failed: ${fallback.error.message}`);
  return fallback.data;
}

/**
 * True when the team cancelled this order through the app's cancellation form (and the
 * record was not voided). Such an order stays Cancelled even if Shopify still shows it
 * open or fulfilled; the app never cancels anything in Shopify itself.
 */
async function hasActiveAppCancellation(supabaseAdmin: any, orderId: string | null | undefined) {
  if (!orderId) return false;
  try {
    const { data, error } = await supabaseAdmin
      .from("order_cancellations")
      .select("id")
      .eq("order_id", orderId)
      .is("voided_at", null)
      .limit(1);
    if (error) return false;
    return (data ?? []).length > 0;
  } catch {
    return false;
  }
}

/** True when the stored order reflects a newer Shopify update than this payload. */
export function isStalePayload(
  payloadUpdatedAt: string | null | undefined,
  storedUpdatedAt: string | null | undefined,
) {
  if (!payloadUpdatedAt || !storedUpdatedAt) return false;
  const incoming = Date.parse(payloadUpdatedAt);
  const stored = Date.parse(storedUpdatedAt);
  return Number.isFinite(incoming) && Number.isFinite(stored) && incoming < stored;
}

async function processShopifyOrderLocked(payload: ShopifyOrderPayload) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  payload = await ensureShopifyOrderLineItems(payload);

  const shopifyOrderId = String(payload.id);
  const orderNumber =
    payload.name ?? (payload.order_number ? `#${payload.order_number}` : shopifyOrderId);
  const mappedOrderStatus = mapOrderStatus(payload);
  const shopifyDelivered = mappedOrderStatus === "Delivered";
  const ship = payload.shipping_address ?? null;
  const bill = payload.billing_address ?? null;
  const cust = payload.customer ?? null;
  const custDefault = cust?.default_address ?? null;
  const orderEmail = payload.email ?? payload.contact_email ?? cust?.email ?? null;

  // Resolve customer name using ordered fallbacks:
  //   Shopify customer > shipping address > billing address > customer default address > email > phone.
  const nonEmpty = (value: string | null | undefined) => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed.length ? trimmed : null;
  };
  const nameCandidates: (string | null | undefined)[] = [
    fullName([cust?.first_name, cust?.last_name]),
    cust?.name,
    fullName([ship?.first_name, ship?.last_name]),
    ship?.name,
    fullName([bill?.first_name, bill?.last_name]),
    bill?.name,
    fullName([custDefault?.first_name, custDefault?.last_name]),
    custDefault?.name,
    orderEmail,
    ship?.phone ?? bill?.phone ?? cust?.phone ?? payload.phone ?? null,
  ];
  const resolvedName = nameCandidates.map(nonEmpty).find((v) => v !== null) ?? null;

  const phone =
    nonEmpty(ship?.phone) ??
    nonEmpty(bill?.phone) ??
    nonEmpty(cust?.phone) ??
    nonEmpty(custDefault?.phone) ??
    nonEmpty(payload.phone) ??
    null;
  const city = nonEmpty(ship?.city) ?? nonEmpty(bill?.city) ?? nonEmpty(custDefault?.city) ?? null;
  const area =
    nonEmpty(ship?.province) ?? nonEmpty(bill?.province) ?? nonEmpty(custDefault?.province) ?? null;
  const address =
    nonEmpty(fullName([ship?.address1, ship?.address2])) ??
    nonEmpty(fullName([bill?.address1, bill?.address2])) ??
    nonEmpty(fullName([custDefault?.address1, custDefault?.address2])) ??
    null;

  const existingOrder = await readExistingOrder(supabaseAdmin, shopifyOrderId);

  // Phase 02A: never let an older Shopify payload overwrite a newer saved state
  // (e.g. a delayed webhook arriving after a sync already saved a later update).
  if (isStalePayload(payload.updated_at, existingOrder?.shopify_updated_at)) {
    return staleSkipResult(existingOrder.id, shopifyOrderId, orderNumber);
  }

  // Existing local data ALWAYS wins over Shopify-resolved data for the 5 contact
  // fields. Shopify's Admin API returns redacted/placeholder junk for protected
  // customer fields on this store, which used to overwrite MESA-repaired values.
  // We only use Shopify-resolved values to fill fields that are currently
  // null/empty/"Unknown" locally.
  const existingName = nonEmpty(existingOrder?.customer_full_name);
  const existingNameIsReal = !!existingName && existingName.toLowerCase() !== "unknown";
  const existingPhone = nonEmpty(existingOrder?.phone);
  const existingCity = nonEmpty(existingOrder?.city);
  const existingArea = nonEmpty(existingOrder?.area);
  const existingAddress = nonEmpty(existingOrder?.full_address);

  const contactFieldsFilledFromShopify: string[] = [];
  let contactFieldsPreserved = false;

  let customerName: string;
  let customerNameOutcome: CustomerNameOutcome;
  if (existingNameIsReal) {
    customerName = existingName as string;
    customerNameOutcome = "preserved_existing";
    contactFieldsPreserved = true;
  } else if (resolvedName) {
    customerName = resolvedName;
    customerNameOutcome = "repaired_from_shopify";
    contactFieldsFilledFromShopify.push("customer_full_name");
  } else {
    customerName = "Unknown";
    customerNameOutcome = "still_unknown";
  }

  let finalPhone: string | null;
  if (existingPhone) {
    finalPhone = existingPhone;
    contactFieldsPreserved = true;
  } else {
    finalPhone = phone ?? null;
    if (finalPhone) contactFieldsFilledFromShopify.push("phone");
  }

  let finalCity: string | null;
  if (existingCity) {
    finalCity = existingCity;
    contactFieldsPreserved = true;
  } else {
    finalCity = city ?? null;
    if (finalCity) contactFieldsFilledFromShopify.push("city");
  }

  let finalArea: string | null;
  if (existingArea) {
    finalArea = existingArea;
    contactFieldsPreserved = true;
  } else {
    finalArea = area ?? null;
    if (finalArea) contactFieldsFilledFromShopify.push("area");
  }

  let finalAddress: string | null;
  if (existingAddress) {
    finalAddress = existingAddress;
    contactFieldsPreserved = true;
  } else {
    finalAddress = address ?? null;
    if (finalAddress) contactFieldsFilledFromShopify.push("full_address");
  }

  // Upsert customer by phone (best-effort dedupe). Do not overwrite an
  // existing customer's real name with a placeholder.
  let customerId: string | null = null;
  if (finalPhone) {
    const { data: existing } = await supabaseAdmin
      .from("customers")
      .select("id, full_name, city, area, full_address")
      .eq("phone", finalPhone)
      .limit(1)
      .maybeSingle();
    if (existing?.id) {
      customerId = existing.id;
      const existingCustomerName = nonEmpty(existing.full_name);
      const existingCustomerNameIsReal =
        !!existingCustomerName && existingCustomerName.toLowerCase() !== "unknown";
      const nextCustomerName = existingCustomerNameIsReal
        ? (existingCustomerName as string)
        : (resolvedName ?? "Unknown");
      const nextCustomerCity = nonEmpty(existing.city) ?? finalCity;
      const nextCustomerArea = nonEmpty(existing.area) ?? finalArea;
      const nextCustomerAddress = nonEmpty(existing.full_address) ?? finalAddress;
      await supabaseAdmin
        .from("customers")
        .update({
          full_name: nextCustomerName,
          city: nextCustomerCity,
          area: nextCustomerArea,
          full_address: nextCustomerAddress,
        })
        .eq("id", customerId);
    } else {
      const { data: created } = await supabaseAdmin
        .from("customers")
        .insert({
          full_name: customerName,
          phone: finalPhone,
          city: finalCity,
          area: finalArea,
          full_address: finalAddress,
        })
        .select("id")
        .single();
      customerId = created?.id ?? null;
    }
  }

  const preserveManualDelivered =
    !shopifyDelivered && mappedOrderStatus !== "Cancelled" && existingOrder?.delivered === true;
  const appCancelled =
    mappedOrderStatus !== "Cancelled" &&
    existingOrder?.order_status === "Cancelled" &&
    (await hasActiveAppCancellation(supabaseAdmin, existingOrder?.id));
  const orderStatus = appCancelled
    ? "Cancelled"
    : preserveManualDelivered
      ? "Delivered"
      : mappedOrderStatus;
  const isCancelled = orderStatus === "Cancelled";

  const previousOrderStatus = existingOrder?.order_status ?? null;
  const previousDelivered = existingOrder?.delivered ?? null;
  const statusChanged = existingOrder != null && previousOrderStatus !== orderStatus;
  const cancelledNow =
    existingOrder != null && previousOrderStatus !== "Cancelled" && orderStatus === "Cancelled";
  const fulfillmentBucket = (s: string | null) =>
    s === "Shipped" || s === "Delivered" || s === "Ready" ? s : "Other";
  const fulfillmentChanged =
    existingOrder != null &&
    (fulfillmentBucket(previousOrderStatus) !== fulfillmentBucket(orderStatus) ||
      previousDelivered !== (orderStatus === "Delivered"));

  const { currentItems, zeroSkipped, zeroExamples } = prepareLineItems(
    payload,
    orderNumber,
    isCancelled,
  );
  await enrichLineItemsWithCurrentShopifyProductData(supabaseAdmin, currentItems);

  // Phase 02A: an incomplete payload (no lines at all) never overwrites an order
  // that already has saved lines, whatever its total says.
  let existingLineCount = 0;
  if (existingOrder?.id && currentItems.length === 0) {
    const { data: lineRows, error: lineErr } = await supabaseAdmin
      .from("order_items")
      .select("id")
      .eq("order_id", existingOrder.id)
      .limit(1);
    if (lineErr) throw new Error(`order_items inspect failed: ${lineErr.message}`);
    existingLineCount = (lineRows ?? []).length;
  }
  if (
    currentItems.length === 0 &&
    (currentOrderTotal(payload, currentItems) > 0 || existingLineCount > 0)
  ) {
    throw new Error(
      `Shopify order ${orderNumber} has no line_items in the Admin API response; refusing to save it without products.`,
    );
  }

  const totalSelling = isCancelled ? 0 : currentOrderTotal(payload, currentItems);
  const shipCost = existingOrder ? toNumber(existingOrder.shipping_cost) : defaultShippingCost();
  const packagingCostTouched = await hasManualPackagingCostOverride(
    supabaseAdmin,
    existingOrder?.id ?? null,
  );
  const calculatedPackagingCost = calculatePackagingCost(currentItems);
  const packagingCost =
    existingOrder && packagingCostTouched
      ? toNumber(existingOrder.packaging_cost)
      : calculatedPackagingCost;

  // Payment transactions are read for orders that are or were archived (collected),
  // and stored by transaction id so collections follow real payment dates.
  const needsPayments =
    isShopifyClosedOrArchived(payload) || Boolean(existingOrder?.first_archived_at);
  const paymentTxs = needsPayments ? await fetchOrderTransactions(shopifyOrderId) : undefined;
  const paymentGateway = await resolvePaymentGateway(
    payload,
    paymentTxs === undefined ? undefined : (paymentTxs as ShopifyTransactionLike[] | null),
  );

  const orderRow = {
    shopify_order_id: shopifyOrderId,
    order_number: orderNumber,
    shopify_created_at: payload.created_at ?? payload.processed_at ?? null,
    order_date: (payload.created_at ?? payload.processed_at ?? new Date().toISOString()).slice(
      0,
      10,
    ),
    customer_id: customerId,
    customer_full_name: customerName,
    phone: finalPhone ?? "",
    second_phone: existingOrder?.second_phone ?? null, // entered by the team; Shopify has no such field
    city: finalCity,
    area: finalArea,
    full_address: finalAddress,
    payment_gateway: paymentGateway,
    confirmation_status: existingOrder?.confirmation_status ?? "Fresh Calls",
    order_status: orderStatus,
    delivered: orderStatus === "Delivered",
    ...shopifyArchivedFields(payload),
    internal_notes: existingOrder ? existingOrder.internal_notes : (payload.note ?? null),
    total_selling_price: totalSelling,
    items_cost: 0,
    shipping_cost: shipCost,
    packaging_cost: packagingCost,
    tags: payload.tags
      ? payload.tags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
      : [],
  };

  const { data: upserted, error: upsertErr } = await supabaseAdmin
    .from("orders")
    .upsert(orderRow as never, { onConflict: "shopify_order_id" })
    .select("id")
    .single();

  if (upsertErr || !upserted) {
    throw new Error(`order upsert failed: ${upsertErr?.message ?? "unknown"}`);
  }
  const orderId = upserted.id;

  const existingItems = await readExistingOrderItems(supabaseAdmin, orderId);

  // Today's product cost for each line, looked up WITHOUT the stored costs.
  // planOrderLines uses it only for lines seen for the first time.
  const todayCosts = await resolveLineItemCosts(supabaseAdmin, currentItems, []);
  const todayCostByItem = new Map<PreparedLineItem, number>();
  currentItems.forEach((item, index) => todayCostByItem.set(item, todayCosts[index] ?? 0));

  const refunds = normalizeShopifyRefunds(shopifyOrderId, payload.refunds);
  const plannedInputs: Array<PlannedLineInput & { source: PreparedLineItem }> = currentItems.map(
    (item) => ({
      source: item,
      lineItemId: item.lineItemId,
      adminGraphqlApiId: item.adminGraphqlApiId,
      sku: item.sku,
      originalSku: item.originalSku,
      productName: item.productName,
      variant: item.variant,
      originalQuantity: item.originalQuantity,
      currentQuantity: item.quantity,
      unitSellingPrice: item.unitSellingPrice,
      variantId: item.variantId,
      productId: item.productId,
      barcode: item.barcode,
      productType: item.productType,
      imageUrl: item.imageUrl,
      color: item.color,
      size: item.size,
    }),
  );

  const plan = planOrderLines(plannedInputs, existingItems as ExistingLineRow[], {
    orderId,
    shopifyOrderId,
    now: new Date().toISOString(),
    currentCost: (line) =>
      todayCostByItem.get((line as PlannedLineInput & { source: PreparedLineItem }).source) ?? 0,
    refundedQtyByLine: refundedQuantityByLine(refunds),
    noRestockQtyByLine: noRestockQuantityByLine(refunds),
    isCancelled,
  });

  const staleExamples: RemovedOrderItemDebug[] = existingItems
    .filter((item) => plan.unmatchedIds.includes(item.id))
    .slice(0, 10)
    .map((item) => ({
      order_number: orderNumber,
      old_sku: item.sku,
      old_product_title: item.product_name,
      reason: "removed_from_shopify_order" as const,
    }));

  // Write order: insert new lines, update matched lines in place. Rows that
  // match no Shopify line are flagged for review and never deleted.
  const inserts = plan.rows.filter((row) => !row.existingId).map((row) => row.values);
  if (inserts.length) await insertOrderItemRows(supabaseAdmin, inserts);
  for (const row of plan.rows) {
    if (row.existingId) await updateOrderItemRow(supabaseAdmin, row.existingId, row.values);
  }
  if (plan.unmatchedIds.length) {
    const { error: flagErr } = await supabaseAdmin
      .from("order_items")
      .update({ line_status: "unmatched" } as never)
      .in("id", plan.unmatchedIds);
    if (flagErr && !isSchemaError(flagErr)) {
      throw new Error(`order_items unmatched flag failed: ${flagErr.message}`);
    }
  }

  const itemsCost = isCancelled ? 0 : plan.itemsCost;
  const { error: costUpdateErr } = await supabaseAdmin
    .from("orders")
    .update({ items_cost: itemsCost } as never)
    .eq("id", orderId);
  if (costUpdateErr) throw new Error(`order cost recalc failed: ${costUpdateErr.message}`);

  await saveOrderRefunds(supabaseAdmin, orderId, payload, refunds);
  if (paymentTxs !== undefined)
    await saveOrderPaymentTransactions(supabaseAdmin, orderId, shopifyOrderId, paymentTxs);

  const orderItemsUpdated = plan.updated;
  const orderItemsInserted = plan.inserted;
  const withCost = plan.withCost;
  const staleItems = plan.unmatchedIds;

  return {
    orderId,
    shopifyOrderId,
    orderNumber,
    order_items_processed: currentItems.length,
    order_items_inserted: orderItemsInserted,
    order_items_updated: orderItemsUpdated,
    stale_order_items_removed: staleItems.length,
    zero_quantity_items_skipped: zeroSkipped,
    order_items_with_cost: withCost,
    order_items_missing_cost: plan.missingCost,
    affected_orders_recalculated: 1,
    stale_order_item_examples: [...staleExamples, ...zeroExamples].slice(0, 10),
    customer_name_outcome: customerNameOutcome,
    contact_fields_preserved: contactFieldsPreserved,
    contact_fields_filled_from_shopify: contactFieldsFilledFromShopify,
    status_changed: statusChanged,
    cancelled_now: cancelledNow,
    fulfillment_changed: fulfillmentChanged,
  } satisfies ShopifyOrderProcessResult;
}
