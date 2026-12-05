// Phase 02B: the ONLY way the app (and the future Financial Auditor agent)
// reads financial figures. Every number is computed by the database functions
// in migration 20261205120000_phase02b_financial_engine.sql; this file only
// calls them. Do not re-derive financial figures in components.

/* eslint-disable @typescript-eslint/no-explicit-any */

export type PeriodSummary = {
  period: { from: string; to: string; months: number };
  sales_by_order_date: {
    orders: number;
    cancelled_orders: number;
    gross_sales: number;
    shopify_current_total: number;
    note: string;
  };
  refunds_by_refund_date: {
    money_refunded: number;
    store_credit_issued: number;
    refunds_without_items: number;
    count: number;
  };
  costs_by_order_date: {
    cogs: number;
    shipping: number;
    packaging: number;
    gateway_fees_estimate: number;
  };
  gross_profit_shopify_basis: number;
  contribution_profit_shopify_basis: number;
  operating_expenses: {
    recorded_expenses: number;
    by_category: Record<string, number>;
    payroll_estimate: number;
    payroll_note: string;
  };
  net_business_profit_shopify_basis: number;
  data_quality: Record<string, number | string | boolean>;
};

export type InventoryValuation = {
  replacement_value: number;
  units_on_hand: number;
  variants: number;
  variants_without_cost: number;
  units_without_cost: number;
  negative_stock_variants: number;
  negative_stock_units: number;
  acquisition_cost: number | null;
  acquisition_cost_reason: string;
  basis: string;
};

export type AuditFinding = {
  check_code: string;
  severity: "high" | "medium" | "low";
  entity: string;
  entity_ref: string;
  amount: number | null;
  details: Record<string, unknown>;
};

/** Human labels for each deterministic check (English + Egyptian Arabic). */
export const AUDIT_CHECKS: Record<string, { en: string; ar: string }> = {
  missing_product_cost: { en: "Order line with no product cost", ar: "سطر أوردر من غير تكلفة" },
  cost_above_price: { en: "Unit cost above selling price", ar: "التكلفة أعلى من سعر البيع" },
  negative_contribution: { en: "Order with negative contribution profit", ar: "أوردر بيخسر" },
  refund_not_in_order_total: { en: "Money refunded but order total not reduced", ar: "فلوس رجعت للعميل والإجمالي متغيرش" },
  delivered_not_collected: { en: "Delivered with no collection record", ar: "اتسلّم ومفيش تسجيل تحصيل" },
  shipping_cost_default: { en: "Shipping cost still the 200 default", ar: "الشحن لسه ٢٠٠ افتراضي" },
  unmatched_order_line: { en: "Order line kept for review (not in Shopify)", ar: "سطر محتاج مراجعة" },
  duplicate_order_number: { en: "Duplicate order number", ar: "رقم أوردر متكرر" },
  duplicate_expense: { en: "Possible duplicate expense", ar: "مصروف متكرر غالباً" },
  month_without_expenses: { en: "Month with sales but no expenses recorded", ar: "شهر فيه مبيعات ومفيش مصروفات" },
  sync_failure_open: { en: "Order the sync could not save (retrying)", ar: "أوردر المزامنة لسه بتحاول فيه" },
  sync_failure_parked: { en: "Order the sync gave up on", ar: "أوردر المزامنة وقفت فيه" },
  sync_stale: { en: "Order sync has not run in the last hour", ar: "المزامنة مشتغلتش من ساعة" },
  stale_open_order: { en: "Open order older than 21 days", ar: "أوردر مفتوح أكتر من ٢١ يوم" },
  missing_payment_method: { en: "Order with no payment method", ar: "أوردر من غير طريقة دفع" },
};

function unwrap<T>(res: { data: unknown; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what} failed: ${res.error.message}`);
  return res.data as T;
}

export async function getPeriodSummary(client: any, from: string, to: string): Promise<PeriodSummary> {
  return unwrap<PeriodSummary>(await client.rpc("fin_period_summary", { p_from: from, p_to: to }), "fin_period_summary");
}

export async function getInventoryValuation(client: any): Promise<InventoryValuation> {
  return unwrap<InventoryValuation>(await client.rpc("fin_inventory_valuation"), "fin_inventory_valuation");
}

export async function getAuditFindings(client: any): Promise<AuditFinding[]> {
  return unwrap<AuditFinding[]>(await client.rpc("fin_audit_findings"), "fin_audit_findings") ?? [];
}

export async function getDataQuality(client: any): Promise<Record<string, { findings: number; severity: string }>> {
  return unwrap(await client.rpc("fin_data_quality"), "fin_data_quality") ?? {};
}

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;

/** Groups findings by check, most severe first. Pure: used by the UI and tests. */
export function groupFindings(findings: AuditFinding[]) {
  const groups = new Map<string, AuditFinding[]>();
  for (const f of findings) groups.set(f.check_code, [...(groups.get(f.check_code) ?? []), f]);
  return Array.from(groups.entries())
    .map(([code, rows]) => ({
      code,
      label: AUDIT_CHECKS[code] ?? { en: code, ar: code },
      severity: rows[0].severity,
      count: rows.length,
      total: rows.reduce((s, r) => s + (Number(r.amount) || 0), 0),
      rows,
    }))
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.count - a.count);
}
