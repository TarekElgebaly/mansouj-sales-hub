// Short-lived link to an uploaded supplier invoice (private bucket, finance users only).
import { createFileRoute } from "@tanstack/react-router";
import { requireRoles } from "@/lib/route-auth.server";

export const Route = createFileRoute("/api/cfo/invoice-file")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireRoles(request, ["admin", "finance"]);
        if (!auth.ok) return auth.response;
        const { path } = (await request.json().catch(() => ({}))) as { path?: string };
        if (!path || path.includes(".."))
          return Response.json({ error: "path required" }, { status: 400 });
        const { data, error } = await auth.supabaseAdmin.storage
          .from("supplier-invoices")
          .createSignedUrl(path, 300);
        if (error) return Response.json({ error: error.message }, { status: 500 });
        return Response.json({ url: data.signedUrl });
      },
    },
  },
});
