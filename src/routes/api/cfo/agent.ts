// AI CFO agent (tool-calling, finance users only). Read tools run automatically; every
// write is only PROPOSED (cfo_actions) and executed after the owner approves it in the
// chat via /api/cfo/actions. Called only when a user sends a message: no background AI.
import { createFileRoute } from "@tanstack/react-router";
import {
  generateChatCompletion,
  GatewayError,
  type GeminiChatMessage,
} from "@lovable.dev/ai-gateway";
import { requireRoles } from "@/lib/route-auth.server";
import {
  cfoSystemPrompt,
  CFO_TOOLS,
  runCfoTool,
  userScopedClient,
} from "@/lib/cfo-agent-tools.server";
import { ACTION_TOOLS, proposeAction, proposeReversal } from "@/lib/cfo-actions.server";

export const CFO_AI_URL = "https://ai.gateway.lovable.dev/v1/chat/completions";
export const CFO_AI_MODEL = "google/gemini-3.8-flash";
const MAX_TOOL_ROUNDS = 14;
const MAX_HISTORY = 16;

type Body = {
  conversation_id?: string;
  message?: string;
  attachments?: Array<{ name: string; text: string }>;
  messages?: Array<{ role: string; content: string }>;
};

export const Route = createFileRoute("/api/cfo/agent")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireRoles(request, ["admin", "finance"]);
        if (!auth.ok) return auth.response;
        const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const db: any = userScopedClient(token);
        const { data: who } = await db.auth.getUser(token);
        const userId: string | null = who?.user?.id ?? null;
        const body = (await request.json().catch(() => ({}))) as Body;

        // conversation + history (persisted). Legacy clients may still send `messages`.
        let conversationId = body.conversation_id ?? null;
        let text = (body.message ?? "").trim();
        if (!text && body.messages?.length)
          text = String(body.messages[body.messages.length - 1]?.content ?? "").trim();
        if (!text) return Response.json({ error: "No message" }, { status: 400 });
        const attach = (body.attachments ?? [])
          .map((f) => `\n\n[Attached file: ${f.name}]\n${String(f.text).slice(0, 20000)}`)
          .join("");
        if (!conversationId) {
          const { data, error } = await db
            .from("cfo_conversations")
            .insert({ title: text.slice(0, 80) })
            .select("id")
            .single();
          if (error) return Response.json({ error: error.message }, { status: 500 });
          conversationId = data.id;
        }
        const { data: past } = await db
          .from("cfo_messages")
          .select("role,content")
          .eq("conversation_id", conversationId)
          .order("created_at", { ascending: false })
          .limit(MAX_HISTORY);
        await db.from("cfo_messages").insert({
          conversation_id: conversationId,
          role: "user",
          content: text + attach,
          meta: attach ? { attachments: (body.attachments ?? []).map((f) => f.name) } : null,
        });
        await db
          .from("cfo_conversations")
          .update({ updated_at: new Date().toISOString() })
          .eq("id", conversationId);
        const history: GeminiChatMessage[] = (past ?? [])
          .reverse()
          .map((m: { role: string; content: string }) => ({
            role: m.role === "user" ? "user" : "assistant",
            content: String(m.content).slice(0, 6000),
          }));

        const { data: rules } = await db
          .from("cfo_knowledge")
          .select("id,topic,rule")
          .eq("active", true)
          .order("topic");
        const rulesText = (rules ?? [])
          .map(
            (r: { id: string; topic: string; rule: string }) =>
              `- [${r.topic}] ${r.rule} (rule id ${r.id})`,
          )
          .join("\n");
        const system = `${cfoSystemPrompt()}\n\nToday (Cairo): ${new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date())}.\nApproved business rules:\n${rulesText}`;
        const messages: GeminiChatMessage[] = [
          { role: "system", content: system },
          ...history,
          { role: "user", content: text + attach },
        ];
        const tools = [...CFO_TOOLS, ...ACTION_TOOLS].map((t) => ({
          type: "function" as const,
          function: t,
        }));
        const steps: Array<{ tool: string; ok: boolean }> = [];
        const actions: string[] = [];
        // purchase invoice drafts the agent looked at: the chat shows PDF/Excel buttons for them
        const docs: Array<{ purchase_id: string; label: string }> = [];
        const ctx = { db, admin: auth.supabaseAdmin, userId };
        let usage = { prompt_tokens: 0, completion_tokens: 0 };

        for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
          let json;
          try {
            json = await generateChatCompletion(
              {
                model: CFO_AI_MODEL,
                messages,
                tools,
                tool_choice: round === MAX_TOOL_ROUNDS ? "none" : "auto",
              },
              { maxRetries: 0 },
            );
          } catch (error) {
            if (error instanceof GatewayError) {
              if (error.code === "configuration_error")
                return Response.json(
                  { error: "AI is not configured", conversation_id: conversationId },
                  { status: 503 },
                );
              if (error.httpStatus === 402)
                return Response.json(
                  { error: "AI credits exhausted", conversation_id: conversationId },
                  { status: 402 },
                );
              if (error.httpStatus === 429)
                return Response.json(
                  { error: "AI rate limit, try again shortly", conversation_id: conversationId },
                  { status: 429 },
                );
              console.error("CFO gateway failure", {
                code: error.code,
                httpStatus: error.httpStatus,
                outcome: error.outcome,
                recovery: error.recovery,
                ids: error.ids,
              });
            }
            return Response.json(
              { error: "AI request failed", conversation_id: conversationId },
              { status: 502 },
            );
          }
          usage = {
            prompt_tokens: usage.prompt_tokens + (json.usage?.prompt_tokens ?? 0),
            completion_tokens: usage.completion_tokens + (json.usage?.completion_tokens ?? 0),
          };
          const msg = json.choices?.[0]?.message;
          if (!msg)
            return Response.json(
              { error: "Empty AI response", conversation_id: conversationId },
              { status: 502 },
            );
          const calls = (msg.tool_calls ?? []).filter((call) => call.type === "function");
          messages.push({ role: msg.role, content: msg.content, tool_calls: calls });
          // last round: answer with what we have instead of failing (proposals already made stay)
          if (!calls.length || round === MAX_TOOL_ROUNDS) {
            const reply =
              msg.content ||
              (actions.length
                ? `جهزت ${actions.length} اقتراح للموافقة تحت. راجعهم قبل ما توافق.`
                : "ما لحقتش أخلص كل الخطوات. قولّي تكمل منين أو قسّم الطلب.");
            await db.from("cfo_messages").insert({
              conversation_id: conversationId,
              role: "assistant",
              content: reply || "—",
              meta: { steps, actions, docs, model: CFO_AI_MODEL, usage },
            });
            return Response.json({
              reply,
              conversation_id: conversationId,
              steps,
              actions,
              docs,
              tools_used: steps.map((s) => s.tool),
              model: CFO_AI_MODEL,
              usage,
            });
          }
          for (const call of calls) {
            const name = call.function?.name ?? "";
            let result: unknown;
            let ok = true;
            try {
              const args = JSON.parse(call.function?.arguments || "{}");
              const used = steps.filter((x) => x.tool === name).length;
              if (!name.startsWith("propose_") && used >= 4)
                // the same read tool again and again is a loop: make the model answer instead
                result = {
                  error: `${name} was already called ${used} times in this reply. Do not call it again: answer the owner with what you have, propose what is clear, and ask one short question if something is missing.`,
                };
              else if (name === "propose_reversal")
                result = await proposeReversal(ctx, args.action_id, conversationId);
              else if (name.startsWith("propose_"))
                result = await proposeAction(
                  ctx,
                  name.slice("propose_".length),
                  args,
                  conversationId,
                );
              else result = await runCfoTool(db, name, args);
              const id = (result as { action_id?: string; status?: string })?.action_id;
              if (
                id &&
                (result as { status?: string }).status === "proposed" &&
                !actions.includes(id)
              )
                actions.push(id);
              for (const d of (result as { documents?: typeof docs })?.documents ?? [])
                if (d?.purchase_id && !docs.some((x) => x.purchase_id === d.purchase_id))
                  docs.push({ purchase_id: d.purchase_id, label: String(d.label ?? "") });
            } catch (e) {
              ok = false;
              result = { error: e instanceof Error ? e.message : String(e) };
            }
            steps.push({ tool: name, ok });
            messages.push({
              role: "tool",
              tool_call_id: call.id,
              content: JSON.stringify(result).slice(0, 30000),
            });
          }
        }
        return Response.json(
          { error: "Too many steps", conversation_id: conversationId },
          { status: 500 },
        );
      },
    },
  },
});
