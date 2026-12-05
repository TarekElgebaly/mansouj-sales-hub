import { describe, expect, it } from "vitest";
import { getAuditFindings, getPeriodSummary, groupFindings, type AuditFinding } from "../lib/finance-engine";

describe("finance engine client", () => {
  it("calls the database functions and never computes figures itself", async () => {
    const calls: Array<[string, unknown]> = [];
    const client = {
      rpc: async (name: string, args?: unknown) => {
        calls.push([name, args]);
        return { data: name === "fin_audit_findings" ? [] : { ok: true }, error: null };
      },
    };
    await getPeriodSummary(client, "2026-11-01", "2026-11-30");
    await getAuditFindings(client);
    expect(calls).toEqual([
      ["fin_period_summary", { p_from: "2026-11-01", p_to: "2026-11-30" }],
      ["fin_audit_findings", undefined],
    ]);
  });

  it("surfaces database errors instead of showing a number", async () => {
    const client = { rpc: async () => ({ data: null, error: { message: "permission denied" } }) };
    await expect(getPeriodSummary(client, "2026-11-01", "2026-11-30")).rejects.toThrow(/permission denied/);
  });

  it("groups findings most severe first, with counts and totals", () => {
    const f = (check_code: string, severity: AuditFinding["severity"], amount: number | null): AuditFinding => ({
      check_code, severity, entity: "order", entity_ref: "#1", amount, details: {},
    });
    const groups = groupFindings([
      f("stale_open_order", "low", 100),
      f("missing_product_cost", "high", 500),
      f("missing_product_cost", "high", 250),
      f("negative_contribution", "medium", -340),
    ]);
    expect(groups.map((g) => [g.code, g.count, g.total])).toEqual([
      ["missing_product_cost", 2, 750],
      ["negative_contribution", 1, -340],
      ["stale_open_order", 1, 100],
    ]);
    expect(groups[0].label.ar).toBe("سطر أوردر من غير تكلفة");
  });
});
