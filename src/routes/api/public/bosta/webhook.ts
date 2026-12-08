// Bosta delivery state webhook. Authenticated by the X-Mansouj-Token header we attach to
// each delivery we create. Events are stored once and used ONLY for the shipping-cost sync.
import { createFileRoute } from "@tanstack/react-router";
import { safeEqual, syncShipmentCost, webhookToken, WEBHOOK_HEADER } from "@/lib/bosta.server";

export const Route = createFileRoute("/api/public/bosta/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const expected = await webhookToken();
        const got = request.headers.get(WEBHOOK_HEADER) ?? "";
        if (!expected || !got || !safeEqual(got, expected))
          return new Response("unauthorized", { status: 401 });
        const payload = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        if (!payload || typeof payload !== "object")
          return new Response("bad request", { status: 400 });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const db = supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
        const { data, error } = await db.rpc("bosta_record_event", {
          p: payload,
          p_source: "webhook",
        });
        if (error) {
          console.error("[bosta webhook] record failed", error.message);
          return new Response("error", { status: 500 }); // Bosta may retry; the event key dedupes.
        }
        if (data?.trigger && data?.shipment_id) {
          const { data: s } = await db
            .from("bosta_shipments")
            .select("id,tracking_number")
            .eq("id", data.shipment_id)
            .maybeSingle();
          if (s) await syncShipmentCost(db, s).catch(() => null); // stays pending; the workflow retries
        }
        return Response.json({ ok: true });
      },
    },
  },
});
