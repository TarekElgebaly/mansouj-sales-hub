// AI CFO / Financial Auditor: read-only tools over the deterministic engine.
// Every number the model sees comes from these tools; the model only reasons and
// explains. Tools run with the signed-in user's own token (row-level security
// applies) and only read: no insert/update/delete exists here.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createClient } from "@supabase/supabase-js";
import { applyAccountingRules, type RefundRow } from "@/lib/ask-cfo";

export function userScopedClient(accessToken: string) {
  const url = process.env.SUPABASE_URL ?? (import.meta as any).env?.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY ?? (import.meta as any).env?.VITE_SUPABASE_PUBLISHABLE_KEY;
  return createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false, storage: undefined },
  });
}

export const cfoSystemPrompt = () => `You are Mansouj's AI CFO and Financial Auditor (Mansouj: Egyptian home textiles — handmade loom blankets/coverlets and Egyptian cotton sheets; Shopify store; COD via couriers and online via Kashier).
Rules:
- Get every figure from tools. Never compute business figures from memory and never invent missing data; if data is missing say so and say what record is needed.
- You are read-only: you cannot change anything. Recommend actions; the owner performs them.
- Label each figure: [verified] recorded data, [estimate] (e.g. payment fees, default shipping 200, current-cost estimates, payroll from current salaries), [forecast], [recommendation].
- Kashier: money arrives 2 business days after the order (Friday, Saturday and official holidays are not business days); fee 2.2% of the amount paid + 14% VAT on the fee; 5 EGP per daily transfer.
- Owner confirmation (2026-12-05): every Kashier payout due on or before 2026-12-05 is collected unless reported missing. Later payouts: 'bank_confirmed' only with a recorded deposit; otherwise 'expected_unconfirmed' (not yet verified). Kashier orders are never counted again via the archive rule.
- One-time owner-confirmed reconciliation (2026-12-05): every non-Kashier order Delivered and not archived on that date is collected (collection date unknown, never invent one); it appears as owner_confirmed_historical outside period totals.
- Owner workflow: an order is archived in Shopify only after delivery AND collection. Archived = collected on the archive date. Expected courier collections = shipped (Shipped/Delivered) COD orders not yet archived (some may be in transit); unshipped, cancelled, fully returned and Kashier/prepaid orders are excluded. Cash balances (money on hand) are verified only from accounts with an entered opening balance plus recorded transactions; collection of archived orders does not tell where the money is now.
- Net sales = gross sales − money refunds − store credit (refund date; cancelled orders excluded). Cost of goods uses recorded historical cost per sale, never today's cost. Inventory value = replacement value (current cost); acquisition cost unknown without purchase records. Net profit is provisional when a month has no recorded expenses.
- Investigate before concluding: compare periods, drill into products/orders, quantify impact in EGP, rank by severity, give concrete next steps.
- Reply in the user's language: natural Egyptian Arabic (عامية مصرية) or English. Be concise; use short lists. Amounts in EGP with thousands separators.
- Today is ${new Date().toISOString().slice(0, 10)} (Africa/Cairo). Always pass full dates YYYY-MM-DD; a month without a year means the most recent such month (this year unless it is in the future). "This month" = 1st of this month to today.
- For totals always use the totals returned by tools (e.g. receivables.totals), never add up sample rows.`;
export const CFO_SYSTEM_PROMPT = cfoSystemPrompt();

const dateP = { type: "string", description: "YYYY-MM-DD" };
export const CFO_TOOLS = [
  { name: "period_summary", description: "Sales, refunds, store credit, net sales, COGS, shipping, packaging, fees, expenses, payroll, gross/contribution/net profit and data-quality flags for a date range (order date for sales/costs, refund date for refunds).", parameters: { type: "object", properties: { from: dateP, to: dateP }, required: ["from", "to"] } },
  { name: "product_performance", description: "Per SKU: units, revenue, recorded COGS, gross profit, margin, contribution, list vs average price (discount %), on hand, current unit cost, replacement stock value, units last 90d, days of cover, turnover, suggested reorder, cost quality. Optional text filter on product/SKU/category/size/color.", parameters: { type: "object", properties: { from: dateP, to: dateP, filter: { type: "string" }, limit: { type: "number" } }, required: ["from", "to"] } },
  { name: "cash_position", description: "Verified cash per account (only accounts with an opening balance), receivables by channel (not verified as collected), payables, monthly commitments, unmatched transactions.", parameters: { type: "object", properties: {} } },
  { name: "receivables", description: "Orders with money expected but no matched cash record. Includes whether Shopify archived the order (owner's 'Orders Paid' marker, not verified cash).", parameters: { type: "object", properties: { channel: { type: "string", enum: ["cod", "kashier", "other"] }, limit: { type: "number" } } } },
  { name: "kashier_payouts", description: "Kashier payout schedule: per payout date (2 business days after order, Fri/Sat/holidays skipped) the orders, amount paid, fee 2.2% + 14% VAT, 5 EGP transfer fee, expected transfer, recorded amount received, difference and status (upcoming/not_recorded/matched/difference).", parameters: { type: "object", properties: { from: dateP, to: dateP } } },
  { name: "collections", description: "Money collected in a period (Orders Paid): COD/other by Shopify archive date, Kashier by payout date net of 2.2%+VAT fees and 5 EGP per transfer day.", parameters: { type: "object", properties: { from: dateP, to: dateP }, required: ["from", "to"] } },
  { name: "cash_flow_monthly", description: "Recorded cash in/out per month.", parameters: { type: "object", properties: { months: { type: "number" } } } },
  { name: "alerts", description: "Current financial alerts with severity, count, EGP impact and details.", parameters: { type: "object", properties: {} } },
  { name: "audit_findings", description: "Deterministic audit findings with the records behind them; optional check_code filter (e.g. missing_product_cost, negative_contribution, refund_not_in_order_total, cost_above_price).", parameters: { type: "object", properties: { check_code: { type: "string" }, limit: { type: "number" } } } },
  { name: "forecast", description: "Forecast per month from the last 3 full months, expected collections, inventory needed for 60 days, with warnings.", parameters: { type: "object", properties: {} } },
  { name: "inventory_valuation", description: "Replacement value of stock, units, variants without cost, negative stock.", parameters: { type: "object", properties: {} } },
  { name: "order_lookup", description: "One order with its lines (recorded costs), refunds and matched cash.", parameters: { type: "object", properties: { order_number: { type: "string" } }, required: ["order_number"] } },
  { name: "expenses", description: "Recorded operating expenses in a date range.", parameters: { type: "object", properties: { from: dateP, to: dateP } }, },
];

const cap = (rows: any[], n = 40) => (Array.isArray(rows) ? rows.slice(0, n) : rows);
const rpc = async (c: any, fn: string, args?: any) => {
  const { data, error } = await c.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
};

const validDate = (d: unknown) => typeof d === "string" && /^20[2-9]\d-\d\d-\d\d$/.test(d);

export async function runCfoTool(c: any, name: string, a: any): Promise<unknown> {
  if (("from" in (a ?? {}) || "to" in (a ?? {})) && (!validDate(a.from) || !validDate(a.to)))
    return { error: `Invalid dates ${a.from}..${a.to}. Use YYYY-MM-DD; today is ${new Date().toISOString().slice(0, 10)}.` };
  switch (name) {
    case "period_summary": {
      const summary = await rpc(c, "fin_period_summary", { p_from: a.from, p_to: a.to });
      const { data, error } = await c.from("order_refunds")
        .select("amount_refunded,gateways,refunded_quantity,orders!inner(order_status)")
        .gte("refund_processed_at", `${a.from}T00:00:00+02:00`).lte("refund_processed_at", `${a.to}T23:59:59+02:00`).gt("amount_refunded", 0);
      if (error) throw new Error(error.message);
      const refunds: RefundRow[] = (data ?? []).map((r: any) => ({ ...r, order_status: r.orders?.order_status ?? null }));
      const f = applyAccountingRules(summary, refunds);
      return { period: { from: a.from, to: a.to }, figures_egp: f, expenses_by_category: summary.operating_expenses?.by_category, data_quality: summary.data_quality,
        labels: { verified: "sales, refunds, cogs (recorded), recorded expenses", estimate: "payment fees, default shipping, payroll (current salaries)", provisional_net_profit: f.expensesIncomplete } };
    }
    case "product_performance": {
      const rows: any[] = await rpc(c, "fin_product_performance", { p_from: a.from, p_to: a.to });
      const f = String(a.filter ?? "").toLowerCase();
      const hit = f ? rows.filter((r) => `${r.product} ${r.sku} ${r.category} ${r.size} ${r.color}`.toLowerCase().includes(f)) : rows;
      return { rows: cap(hit.sort((x, y) => Number(y.revenue) - Number(x.revenue)), a.limit ?? 40), total_rows: hit.length };
    }
    case "cash_position": return rpc(c, "fin_cash_position");
    case "receivables": {
      const { data, error } = await c.from("fin_receivables").select("order_number,order_date,order_status,channel,outstanding,collection_status").order("order_date");
      if (error) throw new Error(error.message);
      const rows = (data ?? []).filter((r: any) => !a.channel || r.channel === a.channel);
      const totals: Record<string, { orders: number; amount: number }> = {};
      for (const r of rows) {
        const k = `${r.channel}_${r.collection_status}`;
        totals[k] = { orders: (totals[k]?.orders ?? 0) + 1, amount: Math.round(((totals[k]?.amount ?? 0) + Number(r.outstanding)) * 100) / 100 };
      }
      const grand = Object.values(totals).reduce((x, t) => x + t.amount, 0);
      return { grand_total_outstanding_egp: Math.round(grand), total_orders: rows.length, totals_by_channel: totals, note: "COD/other: delivered, not archived, no matched cash. Kashier: collection_status pending / expected_unconfirmed / reported_missing", oldest_sample: rows.slice(0, a.limit ?? 15) };
    }
    case "kashier_payouts": {
      const { data, error } = await c.from("fin_kashier_settlements").select("*").gte("payout_date", a.from).lte("payout_date", a.to).order("payout_date");
      if (error) throw new Error(error.message);
      return cap(data ?? [], 60);
    }
    case "collections": return rpc(c, "fin_collections_summary", { p_from: a.from, p_to: a.to });
    case "cash_flow_monthly": return rpc(c, "fin_cash_flow_monthly", { p_months: a.months ?? 12 });
    case "alerts": return rpc(c, "fin_alerts");
    case "audit_findings": {
      const rows: any[] = await rpc(c, "fin_audit_findings");
      return cap(a.check_code ? rows.filter((r) => r.check_code === a.check_code) : rows, a.limit ?? 40);
    }
    case "forecast": return rpc(c, "fin_forecast", { p_months: 3 });
    case "inventory_valuation": return rpc(c, "fin_inventory_valuation");
    case "order_lookup": {
      const num = String(a.order_number).startsWith("#") ? a.order_number : `#${a.order_number}`;
      const { data, error } = await c.from("orders")
        .select("order_number,order_date,order_status,payment_gateway,total_selling_price,original_total_price,total_refunded,refund_status,items_cost,shipping_cost,packaging_cost,is_shopify_archived,order_items(sku,product_name,quantity,unit_selling_price,unit_cost,cost_source,line_status),order_refunds(amount_refunded,gateways,refund_processed_at,refunded_quantity),fin_cash_transactions(txn_date,amount,status)")
        .eq("order_number", num).maybeSingle();
      if (error) throw new Error(error.message);
      return data ?? { error: "order not found" };
    }
    case "expenses": {
      const { data, error } = await c.from("expenses").select("expense_date,category,description,amount").gte("expense_date", a.from ?? "2000-01-01").lte("expense_date", a.to ?? "2999-12-31").order("expense_date");
      if (error) throw new Error(error.message);
      return cap(data ?? [], 60);
    }
    default: return { error: `unknown tool ${name}` };
  }
}
