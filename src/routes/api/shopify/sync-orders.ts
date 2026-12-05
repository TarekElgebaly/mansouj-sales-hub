import { createFileRoute } from "@tanstack/react-router";
import { requireRoles } from "@/lib/route-auth.server";
import { timingSafeEqual } from "node:crypto";
import { runOrderSync } from "@/lib/order-sync.server";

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

export const Route = createFileRoute("/api/shopify/sync-orders")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const cronAuth = await authorizeCronRequest(request);
        const auth = cronAuth ?? (await requireRoles(request, ["admin", "operations"]));
        if (!auth.ok) return auth.response;
        const { supabaseAdmin, userId } = auth;
        return runOrderSync(request, {
          supabaseAdmin,
          userId,
          startedByCron: cronAuth != null,
        });
      },
    },
  },
});
