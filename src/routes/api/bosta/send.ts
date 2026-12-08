// Send confirmed orders to Bosta (one or many). Never changes the order's status.
import { createFileRoute } from "@tanstack/react-router";
import { requireRoles } from "@/lib/route-auth.server";
import { sendOrderToBosta, type SendOutcome } from "@/lib/bosta.server";

export const Route = createFileRoute("/api/bosta/send")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireRoles(request, ["admin", "operations", "shipping"]);
        if (!auth.ok) return auth.response;
        const body = (await request.json().catch(() => ({}))) as { order_ids?: unknown };
        const ids = Array.isArray(body.order_ids)
          ? body.order_ids.filter((x): x is string => typeof x === "string")
          : [];
        if (!ids.length || ids.length > 50)
          return Response.json({ error: "order_ids: 1 to 50" }, { status: 400 });
        const db = auth.supabaseAdmin as any; // eslint-disable-line @typescript-eslint/no-explicit-any
        const { data: prof } = await db
          .from("profiles")
          .select("full_name,email")
          .eq("id", auth.userId)
          .maybeSingle();
        const user = { id: auth.userId, name: prof?.full_name || prof?.email || "user" };
        const results: SendOutcome[] = [];
        // One by one: each order is locked and claimed before Bosta is called.
        for (const id of [...new Set(ids)]) results.push(await sendOrderToBosta(db, id, user));
        return Response.json({ results });
      },
    },
  },
});
