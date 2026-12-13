/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  states: [] as any[], refs: [] as any[], stateIndex: 0, refIndex: 0,
  from: vi.fn(), error: vi.fn(), success: vi.fn(), refresh: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState: (initial: any) => {
    const i = h.stateIndex++;
    if (!(i in h.states)) h.states[i] = typeof initial === "function" ? initial() : initial;
    return [h.states[i], (v: any) => { h.states[i] = v; }];
  },
  useRef: (initial: any) => {
    const i = h.refIndex++;
    return h.refs[i] ??= { current: initial };
  },
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: h.refresh }),
  useQuery: ({ queryKey }: any) => ({ data: queryKey[1] === "kashier" ? [
    { payout_date: "2026-12-12", status: "not_recorded", expected_transfer: 100 },
    { payout_date: "2026-12-11", status: "not_recorded", expected_transfer: 200 },
  ] : queryKey[1] === "pos" ? undefined : [] }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: h.from } }));
vi.mock("sonner", () => ({ toast: { error: h.error, success: h.success } }));
import { CashTab, KashierTab } from "../components/finance/cash-tab";

function render(component: () => any) {
  h.stateIndex = h.refIndex = 0;
  return component();
}
function elements(node: any): any[] {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children)];
}
function button(tree: any, name: string) {
  return elements(tree).find((e) => e.props?.children === name && e.props?.onClick)?.props;
}
function deferred() {
  let resolve!: (v: any) => void;
  const promise = new Promise<any>((r) => { resolve = r; });
  return { promise, resolve };
}
function database(existing: any[] = [], insertResult: any = { error: null }) {
  const insert = vi.fn(() => Promise.resolve(insertResult));
  const filters: any[] = [];
  h.from.mockImplementation((table: string) => {
    const q: any = {
      select: () => q,
      eq: (...args: any[]) => { filters.push(args); return q; },
      neq: (...args: any[]) => { filters.push(args); return q; },
      maybeSingle: async () => ({ data: { id: "account" } }),
      limit: async () => ({ data: existing, error: null }),
      insert,
      upsert: async () => ({ error: null }),
    };
    return q;
  });
  return { insert, filters };
}

beforeEach(() => {
  h.states = []; h.refs = []; h.stateIndex = h.refIndex = 0;
  vi.clearAllMocks();
});

describe("Kashier cash safeguards", () => {
  it("checks the account and payout date excluding ignored rows before inserting", async () => {
    const { insert, filters } = database([{ id: "already-recorded" }]);
    await button(render(KashierTab), "وصلت للكاش").onClick();
    expect(filters).toEqual(expect.arrayContaining([
      ["category", "kashier_settlement"], ["account_id", "account"],
      ["txn_date", "2026-12-12"], ["status", "ignored"],
    ]));
    expect(insert).not.toHaveBeenCalled();
    expect(h.error).toHaveBeenCalledWith("التحويل ده متسجل قبل كده");
  });
  it("inserts once when no active transfer exists", async () => {
    const { insert } = database();
    await button(render(KashierTab), "وصلت للكاش").onClick();
    expect(insert).toHaveBeenCalledOnce();
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ account_id: "account", txn_date: "2026-12-12", amount: 100 }));
  });
  it("shows the friendly message when a concurrent insert hits the unique index", async () => {
    database([], { error: { code: "23505", message: 'duplicate key value violates unique constraint "fin_cash_txn_kashier_day_key"' } });
    await button(render(KashierTab), "وصلت للكاش").onClick();
    expect(h.error).toHaveBeenCalledWith("التحويل ده متسجل قبل كده");
    expect(h.refresh).not.toHaveBeenCalled();
  });
  it.each(["وصلت للكاش", "بلّغ ناقص"])("locks both row actions during %s, without locking another row", async (name) => {
    const pending = deferred();
    const { insert } = database();
    h.from.mockImplementation(() => {
      const q: any = { select: () => q, eq: () => q, maybeSingle: () => pending.promise, upsert: () => pending.promise };
      return q;
    });
    const tree = render(KashierTab);
    const action = button(tree, name);
    const request = action.onClick();
    await action.onClick();
    const during = render(KashierTab);
    expect(button(during, "وصلت للكاش").disabled).toBe(true);
    expect(button(during, "بلّغ ناقص").disabled).toBe(true);
    const received = elements(during).filter((e) => e.props?.children === "وصلت للكاش");
    expect(received[1].props.disabled).toBe(false);
    expect(h.from).toHaveBeenCalledOnce();
    pending.resolve({ data: null, error: null });
    await request;
    expect(button(render(KashierTab), name).disabled).toBe(false);
    expect(insert).not.toHaveBeenCalled();
  });
  it("MovementDialog disables Save and ignores a second call until the insert finishes", async () => {
    const dialog = elements(render(CashTab)).find((e) => e.type?.name === "MovementDialog");
    h.states = [{ account_id: "account", amount: "100", dir: "in", txn_date: "2026-12-12", category: "other", order_number: "", description: "" }];
    h.refs = [];
    const pending = deferred();
    const insert = vi.fn(() => pending.promise);
    h.from.mockReturnValue({ insert });
    const mount = () => dialog.type({ ...dialog.props, onSaved: vi.fn(), onClose: vi.fn() });
    const save = button(render(mount), "حفظ");
    const request = save.onClick();
    await save.onClick();
    expect(button(render(mount), "حفظ").disabled).toBe(true);
    expect(insert).toHaveBeenCalledOnce();
    pending.resolve({ error: { message: "temporary failure" } });
    await request;
    expect(button(render(mount), "حفظ").disabled).toBe(false);
  });
});
