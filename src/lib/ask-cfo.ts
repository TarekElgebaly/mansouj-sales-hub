// Ask CFO (read-only, deterministic). Understands short questions in Egyptian
// Arabic or English, reads the Phase 02B engine, applies the accounting rules
// below and answers. No AI service is called: every number comes from the
// database functions. An AI layer can later rephrase these answers only.
//
// Accounting rules:
// - Net sales = gross sales (order date, cancelled = 0) − money refunded − store
//   credit issued, both by refund date and only for orders not cancelled
//   (a cancelled order already counts 0 sales). Refunds without items count too.
// - Cost of goods = the recorded historical cost per line (never today's cost);
//   lines without a recorded cost are reported, not guessed.
// - Inventory = replacement value (on hand × current cost). Acquisition cost is
//   unknown until purchases are recorded.
// - A month with sales but no recorded expenses makes net profit provisional.

/* eslint-disable @typescript-eslint/no-explicit-any */
import { getAuditFindings, getInventoryValuation, getPeriodSummary, groupFindings, type PeriodSummary } from "./finance-engine";

export type Lang = "ar" | "en";
export type Intent = "summary" | "sales" | "profit" | "refunds" | "costs" | "inventory" | "expenses" | "issues";
export type Period = { from: string; to: string; label: { ar: string; en: string } };

const AR_MONTHS = ["يناير", "فبراير", "مارس", "ابريل", "مايو", "يونيو", "يوليو", "اغسطس", "سبتمبر", "اكتوبر", "نوفمبر", "ديسمبر"];
const EN_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const iso = (d: Date) => d.toISOString().slice(0, 10);
const monthPeriod = (y: number, m: number): Period => {
  const from = new Date(Date.UTC(y, m, 1));
  const to = new Date(Date.UTC(y, m + 1, 0));
  return { from: iso(from), to: iso(to), label: { ar: `${AR_MONTHS[m]} ${y}`, en: `${EN_MONTHS[m].toUpperCase()} ${y}` } };
};

export function detectLang(text: string): Lang {
  return /[؀-ۿ]/.test(text) ? "ar" : "en";
}

const norm = (t: string) =>
  t.toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/\s+/g, " ").trim();

export function parsePeriod(text: string, today = new Date()): Period {
  const t = norm(text);
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const yearMatch = t.match(/20\d\d/);
  if (/الشهر اللي فات|الشهر الماضي|last month|previous month/.test(t)) return monthPeriod(m === 0 ? y - 1 : y, (m + 11) % 12);
  if (/النهارده|اليوم|today/.test(t)) return { from: iso(today), to: iso(today), label: { ar: "النهارده", en: "Today" } };
  if (/السنه|this year|سنه|year/.test(t) && !AR_MONTHS.some((n) => t.includes(n))) {
    const yy = yearMatch ? Number(yearMatch[0]) : y;
    return { from: `${yy}-01-01`, to: yy === y ? iso(today) : `${yy}-12-31`, label: { ar: `سنة ${yy}`, en: `Year ${yy}` } };
  }
  for (let i = 0; i < 12; i++) {
    if (t.includes(AR_MONTHS[i]) || new RegExp(`\\b${EN_MONTHS[i]}`).test(t)) {
      const yy = yearMatch ? Number(yearMatch[0]) : i > m ? y - 1 : y;
      return monthPeriod(yy, i);
    }
  }
  return monthPeriod(y, m); // default: this month
}

const INTENTS: Array<[Intent, RegExp]> = [
  ["issues", /مشاكل|مشكله|ملاحظات|اخطاء|غلط|مراجعه|audit|issue|problem|error|finding/],
  ["inventory", /مخزون|بضاعه|stock|inventory/],
  ["refunds", /مرتجع|استرجاع|رجع|refund|return|store credit|رصيد/],
  ["expenses", /مصاريف|مصروف|expense|payroll|مرتبات/],
  ["costs", /تكلف|cogs|cost|شحن|shipping|تغليف|packaging/],
  ["profit", /ربح|كسب|خسر|خسار|profit|margin|loss/],
  ["sales", /مبيعات|بعنا|ايراد|sales|revenue|orders|اوردر/],
];

export function parseIntent(text: string): Intent {
  const t = norm(text);
  for (const [intent, re] of INTENTS) if (re.test(t)) return intent;
  return "summary";
}

export type Figures = {
  grossSales: number;
  moneyRefunded: number;
  storeCredit: number;
  refundsWithoutItems: number;
  netSales: number;
  cogs: number;
  grossProfit: number;
  shipping: number;
  packaging: number;
  gatewayFees: number;
  contribution: number;
  expenses: number;
  payroll: number;
  netProfit: number;
  orders: number;
  cancelled: number;
  expensesIncomplete: boolean;
  costMissingOrders: number;
  costEstimatedOrders: number;
};

export type RefundRow = { amount_refunded: number; gateways: string[] | null; refunded_quantity: number; order_status: string | null };

/** Pure: applies the accounting rules to the engine summary and the period's refunds. */
export function applyAccountingRules(s: PeriodSummary, refunds: RefundRow[]): Figures {
  const live = refunds.filter((r) => r.order_status !== "Cancelled");
  const isCredit = (r: RefundRow) => (r.gateways ?? []).includes("shopify_store_credit");
  const money = live.filter((r) => !isCredit(r)).reduce((a, r) => a + Number(r.amount_refunded || 0), 0);
  const credit = live.filter(isCredit).reduce((a, r) => a + Number(r.amount_refunded || 0), 0);
  const withoutItems = live.filter((r) => Number(r.refunded_quantity) === 0).reduce((a, r) => a + Number(r.amount_refunded || 0), 0);
  const gross = Number(s.sales_by_order_date.gross_sales);
  const netSales = gross - money - credit;
  const c = s.costs_by_order_date;
  const grossProfit = netSales - Number(c.cogs);
  const contribution = grossProfit - Number(c.shipping) - Number(c.packaging) - Number(c.gateway_fees_estimate);
  const expenses = Number(s.operating_expenses.recorded_expenses);
  const payroll = Number(s.operating_expenses.payroll_estimate);
  const dq = s.data_quality as Record<string, any>;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    grossSales: r2(gross),
    moneyRefunded: r2(money),
    storeCredit: r2(credit),
    refundsWithoutItems: r2(withoutItems),
    netSales: r2(netSales),
    cogs: r2(Number(c.cogs)),
    grossProfit: r2(grossProfit),
    shipping: r2(Number(c.shipping)),
    packaging: r2(Number(c.packaging)),
    gatewayFees: r2(Number(c.gateway_fees_estimate)),
    contribution: r2(contribution),
    expenses: r2(expenses),
    payroll: r2(payroll),
    netProfit: r2(contribution - expenses - payroll),
    orders: Number(s.sales_by_order_date.orders),
    cancelled: Number(s.sales_by_order_date.cancelled_orders),
    expensesIncomplete: Number(dq.months_without_any_expense ?? 0) > 0,
    costMissingOrders: Number(dq.orders_cost_missing ?? 0),
    costEstimatedOrders: Number(dq.orders_cost_estimated ?? 0),
  };
}

const money = (n: number) => `${Math.round(n).toLocaleString("en-US")} EGP`;
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 1000) / 10}%` : "—");

export function composeAnswer(intent: Intent, f: Figures, p: Period, lang: Lang, extra: { inventory?: any; issues?: ReturnType<typeof groupFindings> } = {}): string[] {
  const L = lang === "ar";
  const period = L ? p.label.ar : p.label.en;
  const notes: string[] = [];
  if (f.expensesIncomplete && ["profit", "expenses", "summary"].includes(intent))
    notes.push(L ? "⚠️ صافي الربح مبدئي: فيه شهر من غير مصروفات متسجلة." : "⚠️ Net profit is provisional: a month in this period has no recorded expenses.");
  if ((f.costMissingOrders || f.costEstimatedOrders) && ["profit", "costs", "summary"].includes(intent))
    notes.push(L
      ? `ℹ️ ${f.costMissingOrders} أوردر تكلفته ناقصة و${f.costEstimatedOrders} تكلفته تقديرية (بسعر النهارده).`
      : `ℹ️ ${f.costMissingOrders} orders have missing cost and ${f.costEstimatedOrders} use today's cost as an estimate.`);

  const lines: Record<Intent, () => string[]> = {
    sales: () => L
      ? [`مبيعات ${period}: ${money(f.grossSales)} من ${f.orders} أوردر (و${f.cancelled} ملغي).`, `بعد المرتجعات ورصيد المتجر: صافي المبيعات ${money(f.netSales)}.`]
      : [`Sales for ${period}: ${money(f.grossSales)} from ${f.orders} orders (${f.cancelled} cancelled).`, `After refunds and store credit, net sales are ${money(f.netSales)}.`],
    refunds: () => L
      ? [`مرتجعات ${period}: ${money(f.moneyRefunded)} فلوس رجعت للعملاء، و${money(f.storeCredit)} رصيد متجر.`, `منهم ${money(f.refundsWithoutItems)} من غير ما منتج يرجع.`]
      : [`Refunds for ${period}: ${money(f.moneyRefunded)} paid back and ${money(f.storeCredit)} as store credit.`, `${money(f.refundsWithoutItems)} of it had no product returned.`],
    costs: () => L
      ? [`تكلفة البضاعة ${period}: ${money(f.cogs)} (بالتكلفة التاريخية المسجلة).`, `شحن ${money(f.shipping)}، تغليف ${money(f.packaging)}، رسوم دفع تقديرية ${money(f.gatewayFees)}.`]
      : [`Cost of goods for ${period}: ${money(f.cogs)} (recorded historical cost).`, `Shipping ${money(f.shipping)}, packaging ${money(f.packaging)}, estimated payment fees ${money(f.gatewayFees)}.`],
    profit: () => L
      ? [`${period}: صافي المبيعات ${money(f.netSales)}.`, `مجمل الربح ${money(f.grossProfit)} (${pct(f.grossProfit, f.netSales)}).`, `بعد الشحن والتغليف والرسوم: ${money(f.contribution)}.`, `صافي الربح بعد المصروفات (${money(f.expenses)}) والمرتبات (${money(f.payroll)}): ${money(f.netProfit)}.`]
      : [`${period}: net sales ${money(f.netSales)}.`, `Gross profit ${money(f.grossProfit)} (${pct(f.grossProfit, f.netSales)}).`, `After shipping, packaging and fees: ${money(f.contribution)}.`, `Net profit after expenses (${money(f.expenses)}) and payroll (${money(f.payroll)}): ${money(f.netProfit)}.`],
    expenses: () => L
      ? [`مصروفات ${period} المسجلة: ${money(f.expenses)}، ومرتبات تقديرية ${money(f.payroll)}.`]
      : [`Recorded expenses for ${period}: ${money(f.expenses)}, payroll estimate ${money(f.payroll)}.`],
    inventory: () => {
      const v = extra.inventory ?? {};
      return L
        ? [`قيمة المخزون بسعر الاستبدال: ${money(Number(v.replacement_value ?? 0))} (${v.units_on_hand ?? 0} قطعة).`, `تكلفة الشراء الأصلية مش معروفة لأن مفيش فواتير شراء متسجلة.`, `${v.negative_stock_variants ?? 0} صنف رصيده بالسالب.`]
        : [`Inventory at replacement value: ${money(Number(v.replacement_value ?? 0))} (${v.units_on_hand ?? 0} units).`, `Original purchase cost is unknown: no purchase records yet.`, `${v.negative_stock_variants ?? 0} variants have negative stock.`];
    },
    issues: () => {
      const g = (extra.issues ?? []).slice(0, 6);
      if (!g.length) return [L ? "مفيش ملاحظات دلوقتي." : "No findings right now."];
      return [L ? "أهم ملاحظات المراجعة:" : "Top audit findings:", ...g.map((x) => `• ${L ? x.label.ar : x.label.en}: ${x.count}`)];
    },
    summary: () => [...lines.sales(), ...lines.profit().slice(1)],
  };
  return [...lines[intent](), ...notes];
}

/** Reads the engine (read-only) and answers one question. */
export async function askCfo(client: any, question: string, langOverride?: Lang) {
  const lang = langOverride ?? detectLang(question);
  const intent = parseIntent(question);
  const period = parsePeriod(question);
  const [summary, refundsRes] = await Promise.all([
    getPeriodSummary(client, period.from, period.to),
    client
      .from("order_refunds")
      .select("amount_refunded,gateways,refunded_quantity,refund_processed_at,orders!inner(order_status)")
      .gte("refund_processed_at", `${period.from}T00:00:00+02:00`)
      .lte("refund_processed_at", `${period.to}T23:59:59+02:00`)
      .gt("amount_refunded", 0),
  ]);
  if (refundsRes.error) throw new Error(refundsRes.error.message);
  const refunds: RefundRow[] = (refundsRes.data ?? []).map((r: any) => ({ ...r, order_status: r.orders?.order_status ?? null }));
  const figures = applyAccountingRules(summary, refunds);
  const extra: Parameters<typeof composeAnswer>[4] = {};
  if (intent === "inventory") extra.inventory = await getInventoryValuation(client);
  if (intent === "issues") extra.issues = groupFindings(await getAuditFindings(client));
  return { lang, intent, period, figures, lines: composeAnswer(intent, figures, period, lang, extra) };
}
