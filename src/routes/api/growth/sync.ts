// Customer Growth: read the Shopify order history into cg_orders (time-boxed, resumable) and refresh
// the customer metrics. Read-only towards Shopify, orders and finance.
import { createFileRoute } from "@tanstack/react-router";
import { requireRoles } from "@/lib/route-auth.server";
import { runWithJobLease } from "@/lib/job-lease.server";
import { runCustomerGrowthSync } from "@/lib/growth-sync.server";

export const Route = createFileRoute("/api/growth/sync")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireRoles(request, ["admin", "operations"]);
        if (!auth.ok) return auth.response;
        const run = await runWithJobLease(auth.supabaseAdmin, "customer_growth", 120, () =>
          runCustomerGrowthSync(auth.supabaseAdmin, { maxMs: 35_000 }),
        );
        if (!run.ran) return Response.json({ ok: false, skipped: run.reason }, { status: 409 });
        return Response.json(run.result, { status: run.result.ok ? 200 : 502 });
      },
    },
  },
});
