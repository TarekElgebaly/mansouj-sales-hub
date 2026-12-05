// AI CFO / Financial Auditor agent (read-only, tool-calling, finance users only).
// Called only when a user sends a message: no background or scheduled AI calls.
import { createFileRoute } from "@tanstack/react-router";
import { generateChatCompletion, GatewayError, type GeminiChatMessage } from "@lovable.dev/ai-gateway";
import { requireRoles } from "@/lib/route-auth.server";
import { CFO_SYSTEM_PROMPT, CFO_TOOLS, runCfoTool, userScopedClient } from "@/lib/cfo-agent-tools.server";

// Lovable AI gateway (OpenAI-compatible chat completions). Efficient model with tool calling.
export const CFO_AI_URL = "https://ai.gateway.lovable.dev/v1/chat/completions";
export const CFO_AI_MODEL = "google/gemini-3.1-flash-lite";
const MAX_TOOL_ROUNDS = 6;
const MAX_HISTORY = 12;

export const Route = createFileRoute("/api/cfo/agent")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireRoles(request, ["admin", "finance"]);
        if (!auth.ok) return auth.response;
        const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
        const db = userScopedClient(token);

        const body = (await request.json().catch(() => ({}))) as { messages?: Array<{ role: string; content: string }> };
        const history = (body.messages ?? [])
          .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
          .slice(-MAX_HISTORY)
          .map((m): GeminiChatMessage => ({ role: m.role === "user" ? "user" : "assistant", content: m.content.slice(0, 4000) }));
        if (!history.length) return Response.json({ error: "No message" }, { status: 400 });

        const messages: GeminiChatMessage[] = [{ role: "system", content: CFO_SYSTEM_PROMPT }, ...history];
        const tools = CFO_TOOLS.map((t) => ({ type: "function" as const, function: t }));
        const used: string[] = [];
        let usage = { prompt_tokens: 0, completion_tokens: 0 };

        for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
          let json;
          try {
            json = await generateChatCompletion({ model: CFO_AI_MODEL, messages, tools, tool_choice: round === MAX_TOOL_ROUNDS ? "none" : "auto" }, { maxRetries: 0 });
          } catch (error) {
            if (error instanceof GatewayError) {
              if (error.code === "configuration_error") return Response.json({ error: "AI is not configured" }, { status: 503 });
              if (error.httpStatus === 402) return Response.json({ error: "AI credits exhausted" }, { status: 402 });
              if (error.httpStatus === 429) return Response.json({ error: "AI rate limit, try again shortly" }, { status: 429 });
              console.error("CFO gateway failure", { code: error.code, httpStatus: error.httpStatus, outcome: error.outcome, recovery: error.recovery, ids: error.ids });
            }
            return Response.json({ error: "AI request failed" }, { status: 502 });
          }
          usage = {
            prompt_tokens: usage.prompt_tokens + (json.usage?.prompt_tokens ?? 0),
            completion_tokens: usage.completion_tokens + (json.usage?.completion_tokens ?? 0),
          };
          const msg = json.choices?.[0]?.message;
          if (!msg) return Response.json({ error: "Empty AI response" }, { status: 502 });
          const calls = (msg.tool_calls ?? []).filter((call) => call.type === "function");
          messages.push({ role: msg.role, content: msg.content, tool_calls: calls });
          if (!calls.length) return Response.json({ reply: msg.content ?? "", tools_used: used, model: CFO_AI_MODEL, usage });
          for (const call of calls) {
            let result: unknown;
            try {
              result = await runCfoTool(db, call.function?.name, JSON.parse(call.function?.arguments || "{}"));
            } catch (e) {
              result = { error: e instanceof Error ? e.message : String(e) };
            }
            used.push(call.function?.name);
            messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result).slice(0, 30000) });
          }
        }
        return Response.json({ error: "Too many steps" }, { status: 500 });
      },
    },
  },
});
