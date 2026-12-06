// Push a confirmed physical receipt to Shopify inventory (explicit user action).
import { createFileRoute } from "@tanstack/react-router";
import { requireRoles } from "@/lib/route-auth.server";
import { pushReceiptToShopify } from "@/lib/receipt-push.server";

export const Route = createFileRoute("/api/cfo/receipt-push")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireRoles(request, ["admin", "finance"]);
        if (!auth.ok) return auth.response;
        const { receipt_id } = (await request.json().catch(() => ({}))) as { receipt_id?: string };
        if (!receipt_id) return Response.json({ error: "receipt_id required" }, { status: 400 });
        const r = await pushReceiptToShopify(auth.supabaseAdmin, receipt_id);
        if (!r.ok) return Response.json({ error: r.error }, { status: r.status ?? 500 });
        return Response.json({ receipt_id, results: r.results });
      },
    },
  },
});
