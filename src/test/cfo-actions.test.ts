import { describe, expect, it } from "vitest";
import { executeAction, proposeAction, proposeReversal } from "@/lib/cfo-actions.server";

/* eslint-disable @typescript-eslint/no-explicit-any */
// Tiny in-memory stand-in for the Supabase query builder (only what the actions use).
function fakeDb(seed: Record<string, any[]>) {
  const t: Record<string, any[]> = JSON.parse(JSON.stringify(seed));
  let n = 0;
  const builder = (table: string) => {
    t[table] ??= [];
    let rows = () => t[table];
    const filters: Array<(r: any) => boolean> = [];
    let op: "select" | "insert" | "update" | "delete" = "select";
    let payload: any = null;
    let single = false, maybe = false, lim = Infinity;
    const run = () => {
      let res = rows().filter((r) => filters.every((f) => f(r)));
      if (op === "insert") {
        const items = (Array.isArray(payload) ? payload : [payload]).map((p: any) => ({ id: `id${++n}`, ...p }));
        if (table === "expenses") for (const it of items) if (it.paid_from_account_id) t.fin_cash_transactions.push({ id: `c${++n}`, account_id: it.paid_from_account_id, amount: -it.amount, expense_id: it.id, status: "matched" });
        t[table].push(...items);
        res = items;
      } else if (op === "update") res.forEach((r) => Object.assign(r, payload));
      else if (op === "delete") { t[table] = t[table].filter((r) => !res.includes(r)); }
      res = res.slice(0, lim);
      const data = single || maybe ? res[0] ?? null : res;
      if (single && !res.length) return { data: null, error: { message: "no rows" } };
      return { data, error: null };
    };
    const q: any = {
      select: () => q, order: () => q,
      eq: (k: string, v: any) => (filters.push((r) => r[k] === v), q),
      neq: (k: string, v: any) => (filters.push((r) => r[k] !== v), q),
      in: (k: string, v: any[]) => (filters.push((r) => v.includes(r[k])), q),
      ilike: (k: string, v: string) => (filters.push((r) => String(r[k] ?? "").toLowerCase() === v.replace(/%/g, "").toLowerCase()), q),
      limit: (l: number) => ((lim = l), q),
      insert: (p: any) => ((op = "insert"), (payload = p), q),
      update: (p: any) => ((op = "update"), (payload = p), q),
      delete: () => ((op = "delete"), q),
      single: () => ((single = true), q), maybeSingle: () => ((maybe = true), q),
      then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    void rows;
    return q;
  };
  return { db: { from: builder }, t };
}

const ledgerSeed = () => ({
  fin_accounts: [{ id: "A", name: "الكاش · Cash in hand", kind: "cash", active: true }],
  fin_cash_ledger: [{ account_id: "A", amount: 100000 }],
  fin_cash_transactions: [] as any[],
  expenses: [] as any[],
  cfo_actions: [] as any[],
});

describe("AI CFO actions", () => {
  it("previews an expense with before/after balance and executes it once", async () => {
    const { db, t } = fakeDb(ledgerSeed());
    const ctx = { db, admin: db, userId: "u1" };
    const p: any = await proposeAction(ctx, "record_expense", { date: "2026-12-06", category: "Advertising", amount: 5000, description: "Meta ads", paid_from_account: "الكاش" }, "conv1");
    expect(p.status).toBe("proposed");
    expect(p.preview.impact[0]).toMatchObject({ before: 100000, after: 95000, change: -5000 });
    expect(t.expenses).toHaveLength(0); // nothing written before approval

    const dup: any = await proposeAction(ctx, "record_expense", { date: "2026-12-06", category: "Advertising", amount: 5000, description: "Meta ads", paid_from_account: "الكاش" }, "conv1");
    expect(dup.duplicate).toBe(true);

    const r1 = await executeAction(ctx, p.action_id);
    const r2 = await executeAction(ctx, p.action_id); // double click
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(false);
    expect(t.expenses).toHaveLength(1);
    expect(t.expenses[0]).toMatchObject({ amount: 5000, cfo_action_id: p.action_id });
    expect(t.cfo_actions.find((a) => a.id === p.action_id).status).toBe("executed");
  });

  it("reversal is itself a proposal and undoes the effect", async () => {
    const { db, t } = fakeDb(ledgerSeed());
    const ctx = { db, admin: db, userId: "u1" };
    const p: any = await proposeAction(ctx, "cash_movement", { account: "الكاش", direction: "out", amount: 30000, category: "salary", counterparty: "Tarek", date: "2026-12-06" }, null);
    await executeAction(ctx, p.action_id);
    expect(t.fin_cash_transactions[0]).toMatchObject({ amount: -30000, status: "matched" });
    const rev: any = await proposeReversal(ctx, p.action_id, null);
    expect(t.fin_cash_transactions[0].status).toBe("matched"); // still needs approval
    await executeAction(ctx, rev.action_id);
    expect(t.fin_cash_transactions[0].status).toBe("ignored");
    expect(t.cfo_actions.find((a) => a.id === p.action_id).status).toBe("reversed");
  });

  it("rejects invalid proposals instead of guessing", async () => {
    const { db } = fakeDb(ledgerSeed());
    const ctx = { db, admin: db, userId: "u1" };
    await expect(proposeAction(ctx, "record_expense", { category: "Advertising", amount: -5 }, null)).rejects.toThrow(/amount/);
    await expect(proposeAction(ctx, "cash_movement", { account: "CIB", direction: "in", amount: 10, category: "other" }, null)).rejects.toThrow(/not found/);
    await expect(proposeAction(ctx, "unknown_kind" as any, {}, null)).rejects.toThrow(/Unknown action/);
  });
});
