// Owner decision on a proposed AI CFO action: approve (execute + verify) or reject.
// Runs with the approving user's token: row-level security is the permission check.
import { createFileRoute } from "@tanstack/react-router";
import { requireRoles } from "@/lib/route-auth.server";
import { userScopedClient } from "@/lib/cfo-agent-tools.server";
import { accountBalance, executeAction } from "@/lib/cfo-actions.server";

export const Route = createFileRoute("/api/cfo/actions")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireRoles(request, ["admin", "finance"]);
        if (!auth.ok) return auth.response;
        const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const db: any = userScopedClient(token);
        const { data: who } = await db.auth.getUser(token);
        const { action_id, decision } = (await request.json().catch(() => ({}))) as {
          action_id?: string;
          decision?: "approve" | "reject";
        };
        if (!action_id || !decision)
          return Response.json({ error: "action_id and decision required" }, { status: 400 });
        const { data: action } = await db
          .from("cfo_actions")
          .select("*")
          .eq("id", action_id)
          .maybeSingle();
        if (!action) return Response.json({ error: "Action not found" }, { status: 404 });

        if (decision === "reject") {
          const { data } = await db
            .from("cfo_actions")
            .update({
              status: "rejected",
              decided_by: who?.user?.id ?? null,
              decided_at: new Date().toISOString(),
            })
            .eq("id", action_id)
            .eq("status", "proposed")
            .select("id")
            .maybeSingle();
          if (action.conversation_id && data)
            await db.from("cfo_messages").insert({
              conversation_id: action.conversation_id,
              role: "assistant",
              content: `❌ اترفضت: ${action.preview?.title ?? action.kind}`,
              meta: { action_result: action_id },
            });
          return Response.json({ ok: !!data, status: "rejected" });
        }

        const res = await executeAction(
          { db, admin: auth.supabaseAdmin, userId: who?.user?.id ?? null },
          action_id,
        );
        // verify: re-read the affected balances after execution
        const verify: Array<{ label: string; now: number }> = [];
        if (res.ok) {
          for (const id of [action.params?.account_id, action.params?.payment?.account_id].filter(
            Boolean,
          )) {
            const { data: acc } = await db
              .from("fin_accounts")
              .select("name")
              .eq("id", id)
              .maybeSingle();
            verify.push({ label: `رصيد ${acc?.name ?? ""}`, now: await accountBalance(db, id) });
          }
          await db
            .from("cfo_actions")
            .update({ after: verify.length ? verify : undefined })
            .eq("id", action_id);
        }
        if (action.conversation_id) {
          await db.from("cfo_messages").insert({
            conversation_id: action.conversation_id,
            role: "assistant",
            content: res.ok
              ? `✅ اتنفذت: ${action.preview?.title ?? action.kind}${verify.map((v) => `\n${v.label} دلوقتي: ${Math.round(v.now).toLocaleString("en")} ج`).join("")}`
              : `⚠️ ما اتنفذتش: ${action.preview?.title ?? action.kind}\n${res.error}`,
            meta: { action_result: action_id },
          });
        }
        return Response.json({ ...res, verify }, { status: res.ok ? 200 : 409 });
      },
    },
  },
});
