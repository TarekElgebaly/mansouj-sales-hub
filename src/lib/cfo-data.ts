// Phase 03 read/write helpers. All figures come from the database functions in
// migration 20261205150000_phase03_cfo.sql; nothing is re-derived here.
/* eslint-disable @typescript-eslint/no-explicit-any */

const rpc = async (client: any, fn: string, args?: Record<string, unknown>) => {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
};

export const getCashPosition = (c: any) => rpc(c, "fin_cash_position");
export const getCashFlow = (c: any, months = 12) => rpc(c, "fin_cash_flow_monthly", { p_months: months });
export const getReconSuggestions = (c: any) => rpc(c, "fin_recon_suggestions");
export const getProductPerformance = (c: any, from: string, to: string) =>
  rpc(c, "fin_product_performance", { p_from: from, p_to: to });
export const getAlerts = (c: any) => rpc(c, "fin_alerts");
export const getForecast = (c: any, months = 3) => rpc(c, "fin_forecast", { p_months: months });

/** Parses a bank statement CSV: needs date and amount columns (or debit/credit). */
export function parseStatementCsv(text: string) {
  const rows = text.split(/\r?\n/).filter((l) => l.trim());
  if (rows.length < 2) return [];
  const split = (l: string) => l.match(/("([^"]|"")*"|[^,;]*)/g)!.filter((_, i, a) => i % 2 === 0 || a[i - 1] !== "").map((v) => v.replace(/^"|"$/g, "").replace(/""/g, '"').trim());
  const head = split(rows[0]).map((h) => h.toLowerCase());
  const col = (...names: string[]) => head.findIndex((h) => names.some((n) => h.includes(n)));
  const di = col("date", "تاريخ"), ai = col("amount", "مبلغ", "value"), ci = col("credit", "دائن", "deposit"),
    bi = col("debit", "مدين", "withdraw"), desc = col("desc", "details", "narr", "بيان", "وصف"), ref = col("ref", "مرجع", "id");
  const num = (v?: string) => Number((v ?? "").replace(/[^\d.-]/g, "")) || 0;
  const toIso = (v: string) => {
    const m = v.match(/(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})/);
    if (!m) return null;
    const [a, b, c] = [m[1], m[2], m[3]];
    return a.length === 4 ? `${a}-${b.padStart(2, "0")}-${c.padStart(2, "0")}` : `${c.length === 2 ? "20" + c : c}-${b.padStart(2, "0")}-${a.padStart(2, "0")}`;
  };
  return rows.slice(1).map((l) => {
    const v = split(l);
    const amount = ai >= 0 ? num(v[ai]) : num(v[ci]) - num(v[bi]);
    return { txn_date: di >= 0 ? toIso(v[di]) : null, amount, description: desc >= 0 ? v[desc] : null, external_ref: ref >= 0 ? v[ref] || null : null };
  }).filter((r) => r.txn_date && r.amount !== 0);
}
