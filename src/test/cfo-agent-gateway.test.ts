/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentRequiredError, RateLimitError } from "@lovable.dev/ai-gateway";

const mocks = vi.hoisted(() => {
  const route: { post?: (ctx: { request: Request }) => Promise<Response> } = {};
  return { route, generate: vi.fn(), auth: vi.fn(), runTool: vi.fn(), client: vi.fn() };
});
vi.mock("@lovable.dev/ai-gateway", async (original) => ({ ...await original<typeof import("@lovable.dev/ai-gateway")>(), generateChatCompletion: mocks.generate }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (options: { server: { handlers: { POST: (ctx: { request: Request }) => Promise<Response> } } }) => {
  mocks.route.post = options.server.handlers.POST;
  return { options };
} }));
vi.mock("@/lib/route-auth.server", () => ({ requireRoles: mocks.auth }));
vi.mock("@/lib/cfo-agent-tools.server", () => ({
  CFO_SYSTEM_PROMPT: "Read-only CFO", cfoSystemPrompt: () => "Read-only CFO", CFO_TOOLS: [{ name: "cash_position", parameters: { type: "object", properties: {} } }],
  runCfoTool: mocks.runTool, userScopedClient: mocks.client,
}));

import "@/routes/api/cfo/agent";

// Capture the route handler without starting a server or sending any AI request.
async function post() {
  const handler = mocks.route.post;
  if (typeof handler !== "function") throw new Error("Missing CFO POST handler");
  return handler({ request: new Request("http://localhost:8080/api/cfo/agent", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
    body: JSON.stringify({ messages: [{ role: "user", content: "What is my cash position?" }] }),
  }) });
}

describe("CFO gateway mapping (mocked, no AI calls)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue({ ok: true });
    // scoped client: conversation persistence is a no-op chain in these tests
    const chain: any = new Proxy({}, { get: (_t, k) => (k === "then" ? (res: any) => res({ data: k === "then" ? null : null, error: null }) : k === "single" || k === "maybeSingle" ? () => Promise.resolve({ data: { id: "conv-1" }, error: null }) : () => chain) });
    mocks.client.mockReturnValue({ auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) }, from: () => chain });
  });

  it("uses Flash Lite and retains the tool loop, scoped token, and cumulative usage", async () => {
    mocks.generate.mockResolvedValueOnce({ usage: { prompt_tokens: 4000, completion_tokens: 400 }, choices: [{ message: {
      role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "cash_position", arguments: "{}" } }],
    } }] }).mockResolvedValueOnce({ usage: { prompt_tokens: 4000, completion_tokens: 400 }, choices: [{ message: { role: "assistant", content: "Cash is verified." } }] });
    mocks.runTool.mockResolvedValue({ verified_cash: 123 });
    const response = await post();
    expect(await response.json()).toEqual(expect.objectContaining({ reply: "Cash is verified.", tools_used: ["cash_position"], model: "google/gemini-3.8-flash", usage: { prompt_tokens: 8000, completion_tokens: 800 } }));
    expect(mocks.auth).toHaveBeenCalledWith(expect.any(Request), ["admin", "finance"]);
    expect(mocks.client).toHaveBeenCalledWith("test-token");
    expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({ model: "google/gemini-3.8-flash", tool_choice: "auto", tools: expect.arrayContaining([{ type: "function", function: { name: "cash_position", parameters: { type: "object", properties: {} } } }]) }), { maxRetries: 0 });
    expect(mocks.generate.mock.calls[1]?.[0].messages).toContainEqual({ role: "tool", tool_call_id: "call-1", content: '{"verified_cash":123}' });
  });

  it("rejects unauthorized callers without contacting AI", async () => {
    mocks.auth.mockResolvedValue({ ok: false, response: new Response("Forbidden", { status: 403 }) });
    expect((await post()).status).toBe(403);
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it.each([402, 429])("preserves gateway error status %s without retrying", async (status) => {
    mocks.generate.mockRejectedValue(status === 402 ? new PaymentRequiredError("Blocked", { httpStatus: status }) : new RateLimitError("Blocked", { httpStatus: status }));
    expect((await post()).status).toBe(status);
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(mocks.runTool).not.toHaveBeenCalled();
  });
});