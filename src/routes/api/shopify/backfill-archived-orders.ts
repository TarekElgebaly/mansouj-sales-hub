import { createFileRoute } from "@tanstack/react-router";
import {
  fetchShopifyWithRetry,
  getShopifyAdminConfig,
  nextPageUrl,
  requireOpsUser,
  shopifyHeaders,
} from "@/lib/shopify-sync.server";
import { shopifyArchivedFields } from "@/lib/shopify-webhook.server";

// One-time catch-up: copies Shopify's archived (closed) state onto local
// orders. Read-only against Shopify; only touches is_shopify_archived and
// shopify_archived_at locally. Looks at orders changed in Shopify since the
// cut-off (default 2026-12-01), whenever they were created: archiving an order
// counts as a change, so older orders archived in the period are caught too.
const DEFAULT_SINCE = "2026-12-01T00:00:00Z";
const MAX_PAGES = 40;

type ShopifyOrderLite = {
  id: number | string;
  name?: string | null;
  closed_at?: string | null;
  status?: string | null;
};

export const Route = createFileRoute("/api/shopify/backfill-archived-orders")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireOpsUser(request);
        if (!auth.ok) return auth.response;
        const { supabaseAdmin } = auth;

        let since = DEFAULT_SINCE;
        try {
          const body = (await request.json()) as { since?: unknown };
          if (typeof body?.since === "string" && !Number.isNaN(Date.parse(body.since))) {
            since = new Date(body.since).toISOString();
          }
        } catch {
          // no body: use the default
        }

        const config = getShopifyAdminConfig();
        if (!config.ok) {
          return Response.json({ ok: false, error: config.error }, { status: config.status });
        }

        const headers = shopifyHeaders(config.accessToken);
        const first = new URL(
          `https://${config.domain}/admin/api/${config.apiVersion}/orders.json`,
        );
        first.searchParams.set("status", "any");
        first.searchParams.set("limit", "250");
        first.searchParams.set("updated_at_min", since);
        first.searchParams.set("fields", "id,name,closed_at,status");

        let url: string | null = first.toString();
        let pagesFetched = 0;
        let fetched = 0;
        let archived = 0;
        let updated = 0;
        let notFound = 0;
        const failures: string[] = [];

        try {
          while (url && pagesFetched < MAX_PAGES) {
            const res = await fetchShopifyWithRetry(url, headers);
            if (!res.ok) {
              return Response.json(
                { ok: false, error: `Shopify returned ${res.status}`, pages_fetched: pagesFetched },
                { status: 502 },
              );
            }
            pagesFetched++;
            const json = (await res.json()) as { orders?: ShopifyOrderLite[] };
            for (const order of json.orders ?? []) {
              fetched++;
              const fields = shopifyArchivedFields(order);
              if (fields.is_shopify_archived) archived++;
              const { data, error } = await supabaseAdmin
                .from("orders")
                .update(fields as never)
                .eq("shopify_order_id", String(order.id))
                .select("id");
              if (error) {
                if (failures.length < 10) failures.push(`${order.name ?? order.id}: ${error.message}`);
              } else if (!data?.length) {
                notFound++;
              } else {
                updated++;
              }
            }
            url = nextPageUrl(res.headers.get("link"));
          }
        } catch (e) {
          return Response.json(
            { ok: false, error: e instanceof Error ? e.message : "Backfill failed" },
            { status: 500 },
          );
        }

        return Response.json({
          ok: failures.length === 0,
          since,
          pages_fetched: pagesFetched,
          shopify_orders_fetched: fetched,
          shopify_orders_archived: archived,
          local_orders_updated: updated,
          local_orders_not_found: notFound,
          failures,
          shopify_write_calls: false,
        });
      },
    },
  },
});
