import { createFileRoute } from "@tanstack/react-router";
import { verifyShopifyHmac } from "@/lib/shopify-webhook.server";
import {
  enqueueInventoryRefresh,
  isDuplicateWebhookDelivery,
  recordWebhookDelivery,
  scheduleOpportunisticFlush,
} from "@/lib/inventory-refresh-queue.server";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Shopify-Hmac-Sha256, X-Shopify-Topic, X-Shopify-Shop-Domain, X-Shopify-Webhook-Id",
};

type FulfillmentPayload = {
  id?: number | string | null;
  order_id?: number | string | null;
  status?: string | null;
  tracking_number?: string | null;
  tracking_url?: string | null;
  tracking_company?: string | null;
  line_items?: { variant_id?: unknown }[] | null;
};

function collectVariantIds(payload: FulfillmentPayload): string[] {
  const items = payload.line_items ?? [];
  const out: string[] = [];
  for (const li of items) {
    if (li?.variant_id != null) out.push(String(li.variant_id));
  }
  return out;
}

export const Route = createFileRoute("/api/public/shopify/webhooks/fulfillments-create")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: CORS }),
      POST: async ({ request }) => {
        const raw = await request.text();
        const hmac = request.headers.get("x-shopify-hmac-sha256");
        if (!verifyShopifyHmac(raw, hmac)) {
          return new Response(JSON.stringify({ error: "invalid signature" }), {
            status: 401,
            headers: { "Content-Type": "application/json", ...CORS },
          });
        }
        try {
          const payload = JSON.parse(raw) as FulfillmentPayload;
          const webhookId = request.headers.get("x-shopify-webhook-id");
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

          const shopifyOrderId = payload.order_id != null ? String(payload.order_id) : null;
          if (await isDuplicateWebhookDelivery(supabaseAdmin, webhookId, "fulfillments/create", shopifyOrderId)) {
            return new Response(JSON.stringify({ ok: true, duplicate: true }), {
              status: 200,
              headers: { "Content-Type": "application/json", ...CORS },
            });
          }

          const variantIds = collectVariantIds(payload);
          const enqRes = await enqueueInventoryRefresh(supabaseAdmin, {
            variantIds,
            sourceEventType: "fulfillments/create",
            sourceOrderId: shopifyOrderId,
          });
          scheduleOpportunisticFlush(supabaseAdmin);

          // Phase 02A: recorded only after success, so a failed delivery is retried.
          await recordWebhookDelivery(supabaseAdmin, webhookId, "fulfillments/create", shopifyOrderId);
          return new Response(JSON.stringify({ ok: true, inventory_queue: enqRes }), {
            status: 200,
            headers: { "Content-Type": "application/json", ...CORS },
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          console.error("[shopify webhook fulfillments/create]", msg);
          return new Response(JSON.stringify({ error: msg }), {
            status: 500,
            headers: { "Content-Type": "application/json", ...CORS },
          });
        }
      },
    },
  },
});
