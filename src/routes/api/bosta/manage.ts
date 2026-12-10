// Small Bosta actions: save a district choice, resolve an uncertain submission.
import { createFileRoute } from "@tanstack/react-router";
import { requireRoles } from "@/lib/route-auth.server";
import {
  linkDeliveryToOrder,
  linkExistingShipment,
  refreshLocations,
  resolveUnknown,
  runBostaCollectionsSync,
} from "@/lib/bosta.server";

export const Route = createFileRoute("/api/bosta/manage")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireRoles(request, ["admin", "operations", "shipping"]);
        if (!auth.ok) return auth.response;
        const db = auth.supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
        const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        if (b.action === "map_location") {
          const key = String(b.match_key ?? "");
          const district = String(b.district_id ?? "");
          if (!key || !district)
            return Response.json({ error: "match_key and district_id required" }, { status: 400 });
          const { data: loc } = await db
            .from("bosta_locations")
            .select("district_id")
            .eq("district_id", district)
            .maybeSingle();
          if (!loc) return Response.json({ error: "unknown district" }, { status: 400 });
          const { data: prof } = await db
            .from("profiles")
            .select("full_name,email")
            .eq("id", auth.userId)
            .maybeSingle();
          const { error } = await db.from("bosta_location_map").upsert({
            match_key: key,
            district_id: district,
            set_by: auth.userId,
            set_by_name: prof?.full_name || prof?.email || null,
          });
          if (error) return Response.json({ error: error.message }, { status: 500 });
          return Response.json({ ok: true });
        }
        if (b.action === "resolve_unknown") {
          const r = await resolveUnknown(
            db,
            String(b.shipment_id ?? ""),
            b.tracking_number ? String(b.tracking_number).trim() : null,
          );
          return Response.json(r, { status: r.ok ? 200 : 400 });
        }
        if (b.action === "link_existing") {
          const { data: prof } = await db
            .from("profiles")
            .select("full_name,email")
            .eq("id", auth.userId)
            .maybeSingle();
          const r = await linkExistingShipment(
            db,
            String(b.order_id ?? ""),
            String(b.tracking_number ?? ""),
            {
              id: auth.userId,
              name: prof?.full_name || prof?.email || "user",
            },
          );
          return Response.json(r, { status: r.ok ? 200 : 400 });
        }
        if (b.action === "link_delivery") {
          const { data: prof } = await db
            .from("profiles")
            .select("full_name,email")
            .eq("id", auth.userId)
            .maybeSingle();
          const r = await linkDeliveryToOrder(
            db,
            String(b.tracking_number ?? ""),
            String(b.order_number ?? ""),
            { id: auth.userId, name: prof?.full_name || prof?.email || "user" },
          );
          return Response.json(r, { status: r.ok ? 200 : 400 });
        }
        if (b.action === "collections_sync") {
          if (!auth.roles.includes("admin"))
            return Response.json({ error: "admin only" }, { status: 403 });
          const { runWithJobLease } = await import("@/lib/job-lease.server");
          const run = await runWithJobLease(db, "bosta_collections", 300, () =>
            runBostaCollectionsSync(db),
          );
          if (!run.ran)
            return Response.json(
              {
                ok: false,
                skipped: run.reason,
                error:
                  run.reason === "already_running"
                    ? "Bosta sync is already running"
                    : "Database temporarily unavailable",
              },
              { status: run.reason === "already_running" ? 409 : 503 },
            );
          return Response.json(run.result);
        }
        if (b.action === "refresh_locations") {
          if (!auth.roles.includes("admin"))
            return Response.json({ error: "admin only" }, { status: 403 });
          return Response.json(await refreshLocations(db));
        }
        return Response.json({ error: "unknown action" }, { status: 400 });
      },
    },
  },
});
