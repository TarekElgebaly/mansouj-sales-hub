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
import { getPeriodSummary, groupFindings, type PeriodSummary } from "./finance-engine";

export type Lang = "ar" | "en";
export type Intent = "summary" | "sales" | "profit" | "refunds" | "costs" | "inventory" | "expenses" | "issues" | "cash" | "receivables" | "reorder" | "product" | "scenario" | "compare";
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
  ["scenario", /لو (اشتريت|جبت|دفعت|صرفت)|if i (buy|spend|pay)|what if/],
  ["reorder", /ازود|زود|اطلب|محتاج اشتري|replenish|reorder|restock|نواقص/],
  ["receivables", /متحصل|تحصيل|مستحق|لسه عند|receivable|collect|outstanding|cod/],
  ["compare", /قارن|مقارن|مقابل|compare|versus| vs /],
  ["issues", /تدخل|محتاج اتدخل|مشاكل|مشكله|ملاحظات|اخطاء|غلط|مراجعه|audit|issue|problem|error|finding/],
  ["inventory", /مخزون|بضاعه|stock|inventory/],
  ["cash", /سيوله|كاش|فلوس في البنك|بنك|cash|liquidity|bank/],
  ["refunds", /مرتجع|استرجاع|رجع|refund|return|store credit|رصيد/],
  ["expenses", /مصاريف|مصروف|expense|payroll|مرتبات/],
  ["costs", /تكلف|cogs|cost|شحن|shipping|تغليف|packaging/],
  ["profit", /ربح|كسب|خسر|خسار|profit|margin|loss/],
  ["sales", /مبيعات|بعنا|ايراد|sales|revenue|orders|اوردر/],
];

const PRODUCT_ALIASES: Array<[RegExp, string]> = [
  [/جيرس|jersey/, "jersey"], [/ساتان|sateen/, "sateen"], [/بيركال|percale/, "percale"],
  [/لحاف|دوفيه|duvet/, "duvet"], [/تاجي|taji/, "taji"], [/كوفرت|coverlet/, "coverlet"],
  [/بطاني|ثرو|throw|blanket/, "throw"], [/مخد|pillow/, "pillow"], [/اطلس|atlas/, "atlas"], [/كنار|kinar/, "kinar"],
];
export function detectProduct(text: string): string | null {
  const t = norm(text);
  for (const [re, key] of PRODUCT_ALIASES) if (re.test(t)) return key;
  return null;
}

export function parseIntent(text: string): Intent | null {
  const t = norm(text);
  let found: Intent | null = null;
  for (const [intent, re] of INTENTS) if (re.test(t)) { found = intent; break; }
  if (detectProduct(text) && (!found || ["profit", "sales", "summary", "compare", "costs"].includes(found))) return "product";
  return found;
}

/** "300 الف" / "300k" / "1.5 مليون" → EGP amount. */
export function parseAmount(text: string): number | null {
  const t = norm(text).replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/,/g, "");
  const m = t.match(/(\d+(?:\.\d+)?)\s*(الف|ألف|k|مليون|m\b|million)?/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] ?? "";
  return /مليون|million|^m$/.test(unit) ? n * 1e6 : /الف|ألف|k/.test(unit) ? n * 1e3 : n;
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

export function composeAnswer(intent: Exclude<Intent, "cash" | "receivables" | "reorder" | "product" | "scenario" | "compare">, f: Figures, p: Period, lang: Lang, extra: { inventory?: any; issues?: ReturnType<typeof groupFindings> } = {}): string[] {
  const L = lang === "ar";
  const period = L ? p.label.ar : p.label.en;
  const notes: string[] = [];
  if (f.expensesIncomplete && ["profit", "expenses", "summary"].includes(intent))
    notes.push(L ? "⚠️ صافي الربح مبدئي: فيه شهر من غير مصروفات متسجلة." : "⚠️ Net profit is provisional: a month in this period has no recorded expenses.");
  if ((f.costMissingOrders || f.costEstimatedOrders) && ["profit", "costs", "summary"].includes(intent))
    notes.push(L
      ? `ℹ️ ${f.costMissingOrders} أوردر تكلفته ناقصة و${f.costEstimatedOrders} تكلفته تقديرية (بسعر النهارده).`
      : `ℹ️ ${f.costMissingOrders} orders have missing cost and ${f.costEstimatedOrders} use today's cost as an estimate.`);

  const lines: Record<typeof intent, () => string[]> = {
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

export type CfoContext = { intent: Intent; period: Period; product: string | null } | null;

const RECO: Record<string, { ar: string; en: string }> = {
  missing_cost: { ar: "سجّل تكلفة الأصناف دي في شوبيفاي (Cost per item).", en: "Enter the cost per item for these SKUs in Shopify." },
  negative_margin_product: { ar: "راجع سعر البيع أو الخصم أو التكلفة للأصناف دي.", en: "Review price, discount or cost for these SKUs." },
  low_margin_product: { ar: "فكّر ترفع السعر أو تقلل الخصم.", en: "Consider raising price or reducing discounts." },
  refund_discrepancy: { ar: "راجع الأوردرات دي في شوبيفاي: فلوس رجعت والإجمالي متغيرش.", en: "Check these orders in Shopify: money refunded but total unchanged." },
  uncollected_cod: { ar: "اطلب كشف تسوية من شركة الشحن وسجّله في تبويب الكاش.", en: "Get the courier settlement statement and record it in the Cash tab." },
  unreconciled_payments: { ar: "طابق الحركات دي بالأوردرات في تبويب الكاش.", en: "Match these transactions to orders in the Cash tab." },
  unusual_expense: { ar: "اتأكد إن المصروف ده مش متسجل مرتين.", en: "Check this expense is not recorded twice." },
  low_stock: { ar: "اطلب الكميات المقترحة قبل ما يخلص.", en: "Reorder the suggested quantities before stock runs out." },
  excess_inventory: { ar: "فكّر في عرض أو تقليل الشراء للأصناف دي.", en: "Consider a promotion or buying less of these." },
  sync_failure: { ar: "افتح صفحة مزامنة شوبيفاي وشوف الخطأ.", en: "Open Shopify Sync and check the error." },
  sync_failure_parked: { ar: "افتح صفحة مزامنة شوبيفاي وشوف الخطأ.", en: "Open Shopify Sync and check the error." },
  cash_shortage: { ar: "أجّل مشتريات أو حصّل فلوس الشحن قبل الالتزامات.", en: "Delay purchases or collect courier cash before obligations." },
  no_cash_records: { ar: "سجّل حساباتك (بنك/خزنة) برصيد افتتاحي عشان أحسب السيولة.", en: "Add your accounts with opening balances so cash can be calculated." },
};

const prevPeriod = (p: Period): Period => {
  const from = new Date(p.from + "T00:00:00Z"), to = new Date(p.to + "T00:00:00Z");
  const days = Math.round((to.getTime() - from.getTime()) / 864e5) + 1;
  const pto = new Date(from.getTime() - 864e5), pfrom = new Date(pto.getTime() - (days - 1) * 864e5);
  return { from: iso(pfrom), to: iso(pto), label: { ar: "الفترة اللي قبلها", en: "previous period" } };
};

async function figuresFor(client: any, period: Period): Promise<Figures> {
  const [summary, refundsRes] = await Promise.all([
    getPeriodSummary(client, period.from, period.to),
    client.from("order_refunds")
      .select("amount_refunded,gateways,refunded_quantity,refund_processed_at,orders!inner(order_status)")
      .gte("refund_processed_at", `${period.from}T00:00:00+02:00`).lte("refund_processed_at", `${period.to}T23:59:59+02:00`)
      .gt("amount_refunded", 0),
  ]);
  if (refundsRes.error) throw new Error(refundsRes.error.message);
  const refunds: RefundRow[] = (refundsRes.data ?? []).map((r: any) => ({ ...r, order_status: r.orders?.order_status ?? null }));
  return applyAccountingRules(summary, refunds);
}

const rpc = async (client: any, fn: string, args?: any) => {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
};

/** Reads the engine (read-only) and answers one question; `ctx` carries the previous turn. */
export async function askCfo(client: any, question: string, langOverride?: Lang, ctx: CfoContext = null) {
  const lang = langOverride ?? detectLang(question);
  const L = lang === "ar";
  const hasPeriod = /شهر|سنه|النهارده|اليوم|month|year|today|20\d\d/.test(norm(question)) || AR_MONTHS.some((m) => norm(question).includes(m)) || EN_MONTHS.some((m) => new RegExp(`\\b${m}`).test(norm(question)));
  const intent: Intent = parseIntent(question) ?? ctx?.intent ?? "summary";
  const period = hasPeriod || !ctx ? parsePeriod(question) : ctx.period;
  const product = detectProduct(question) ?? (intent === "product" ? ctx?.product ?? null : null);
  const out = (lines: string[], figures: Figures | null = null) => ({ lang, intent, period, product, figures, lines, context: { intent, period, product } as CfoContext });
  const pName = L ? period.label.ar : period.label.en;

  if (intent === "cash" || intent === "receivables" || intent === "scenario") {
    const cp = await rpc(client, "fin_cash_position");
    const r = cp.receivables, oblig = Number(cp.payables.due_30_days) + Number(cp.monthly_commitments.avg_recorded_expenses) + Number(cp.monthly_commitments.payroll);
    const verified = Number(cp.verified_cash), hasCash = (cp.accounts ?? []).some((a: any) => a.verified);
    const recLines = L
      ? [`لسه متحصلش (حسب السجلات): كاش عند شركات الشحن ${money(Number(r.cod_with_couriers))} (${r.cod_orders} أوردر)، كاشير ${money(Number(r.kashier_pending))}، وغيره ${money(Number(r.other))}.`, `وفيه ${money(Number(r.marked_paid_in_shopify_unverified ?? 0))} في أوردرات متعلّمة "مدفوعة" في شوبيفاي (أرشيف) لكن مفيش تحصيل متسجل يأكدها.`]
      : [`Not yet collected (per records): COD with couriers ${money(Number(r.cod_with_couriers))} (${r.cod_orders} orders), Kashier ${money(Number(r.kashier_pending))}, other ${money(Number(r.other))}.`, `Plus ${money(Number(r.marked_paid_in_shopify_unverified ?? 0))} on orders archived (marked paid) in Shopify with no recorded collection to verify it.`];
    if (intent === "receivables") return out(recLines);
    const cashLine = hasCash
      ? (L ? `الكاش المؤكد: ${money(verified)}. التزامات الـ٣٠ يوم: ${money(oblig)} (موردين + مصروفات + مرتبات).` : `Verified cash: ${money(verified)}. Next-30-day obligations: ${money(oblig)} (suppliers + expenses + payroll).`)
      : (L ? "مفيش رصيد كاش مؤكد متسجل: ضيف حساباتك برصيد افتتاحي في تبويب الكاش." : "No verified cash recorded: add your accounts with opening balances in the Cash tab.");
    if (intent === "cash") return out([cashLine, ...recLines]);
    const amt = parseAmount(question) ?? 0;
    if (!hasCash) return out([cashLine, L ? `لما تسجّل الرصيد أقدر أقولك لو ${money(amt)} هتكفي ولا لأ.` : `Once cash is recorded I can tell whether ${money(amt)} is affordable.`]);
    const left = verified - amt - oblig, withRec = left + Number(r.cod_with_couriers) + Number(r.kashier_pending);
    return out(L
      ? [cashLine, `بعد شراء بـ${money(amt)} والتزامات الشهر: يفضل ${money(left)}.`, left < 0 ? `⚠️ مش هتكفي من الكاش المؤكد. لو اتحصّل كاش الشحن وكاشير هيبقى ${money(withRec)} (مش مضمون).` : "✅ تكفي من الكاش المؤكد."]
      : [cashLine, `After a ${money(amt)} purchase and this month's obligations: ${money(left)} left.`, left < 0 ? `⚠️ Not covered by verified cash. If courier and Kashier money is collected: ${money(withRec)} (not guaranteed).` : "✅ Covered by verified cash."]);
  }

  if (intent === "reorder") {
    const pp: any[] = await rpc(client, "fin_product_performance", { p_from: iso(new Date(Date.now() - 90 * 864e5)), p_to: iso(new Date()) });
    const top = pp.filter((x) => Number(x.suggested_reorder) > 0).sort((a, b) => Number(b.units_90d) - Number(a.units_90d)).slice(0, 8);
    if (!top.length) return out([L ? "مفيش أصناف محتاجة طلب دلوقتي حسب مبيعات آخر ٩٠ يوم." : "Nothing needs reordering based on the last 90 days of sales."]);
    const cost = top.reduce((a, x) => a + Number(x.suggested_reorder) * Number(x.unit_cost_now ?? 0), 0);
    return out([L ? "أصناف محتاجة تزود (تكفي ٦٠ يوم بسرعة بيع آخر ٩٠ يوم):" : "Items to reorder (60 days at the last-90-day pace):",
      ...top.map((x) => `• ${x.product}${x.size ? ` ${x.size}` : ""}${x.color ? ` / ${x.color}` : ""}: ${x.suggested_reorder} (${L ? "عندك" : "on hand"} ${x.on_hand ?? 0})`),
      L ? `تكلفة تقريبية بسعر النهارده: ${money(cost)}.` : `Approx. cost at today's prices: ${money(cost)}.`]);
  }

  if (intent === "product" || intent === "compare") {
    const prev = prevPeriod(period);
    if (intent === "compare" && !product) {
      const [a, b] = await Promise.all([figuresFor(client, period), figuresFor(client, prev)]);
      const d = (x: number, y: number) => `${x >= y ? "+" : ""}${money(x - y)}`;
      return out(L
        ? [`${pName} مقابل الفترة اللي قبلها:`, `صافي المبيعات ${money(a.netSales)} (${d(a.netSales, b.netSales)})`, `مجمل الربح ${money(a.grossProfit)} (${d(a.grossProfit, b.grossProfit)})`, `بعد الشحن والرسوم ${money(a.contribution)} (${d(a.contribution, b.contribution)})`]
        : [`${pName} vs previous period:`, `Net sales ${money(a.netSales)} (${d(a.netSales, b.netSales)})`, `Gross profit ${money(a.grossProfit)} (${d(a.grossProfit, b.grossProfit)})`, `Contribution ${money(a.contribution)} (${d(a.contribution, b.contribution)})`], a);
    }
    const [cur, old]: any[][] = await Promise.all([rpc(client, "fin_product_performance", { p_from: period.from, p_to: period.to }), rpc(client, "fin_product_performance", { p_from: prev.from, p_to: prev.to })]);
    const pick = (rows: any[]) => rows.filter((x) => norm(`${x.product} ${x.sku}`).includes(product ?? ""));
    const sum = (rows: any[]) => rows.reduce((a, x) => ({ units: a.units + Number(x.units), rev: a.rev + Number(x.revenue), gp: a.gp + Number(x.gross_profit), cogs: a.cogs + Number(x.cogs) }), { units: 0, rev: 0, gp: 0, cogs: 0 });
    const A = sum(pick(cur)), B = sum(pick(old));
    if (!A.units && !B.units) return out([L ? `مفيش مبيعات لـ"${product}" في الفترتين.` : `No sales for "${product}" in either period.`]);
    const price = (x: typeof A) => (x.units ? x.rev / x.units : 0), unitCost = (x: typeof A) => (x.units ? x.cogs / x.units : 0), margin = (x: typeof A) => (x.rev ? (x.gp / x.rev) * 100 : 0);
    const why: string[] = [];
    if (A.units < B.units) why.push(L ? `الكمية قلت من ${B.units} لـ${A.units}` : `units fell from ${B.units} to ${A.units}`);
    if (price(A) < price(B) - 1) why.push(L ? `متوسط سعر البيع نزل من ${money(price(B))} لـ${money(price(A))} (خصومات؟)` : `average price fell from ${money(price(B))} to ${money(price(A))} (discounts?)`);
    if (unitCost(A) > unitCost(B) + 1) why.push(L ? `تكلفة القطعة زادت من ${money(unitCost(B))} لـ${money(unitCost(A))}` : `unit cost rose from ${money(unitCost(B))} to ${money(unitCost(A))}`);
    return out(L
      ? [`${product} — ${pName}: مجمل ربح ${money(A.gp)} (هامش ${margin(A).toFixed(1)}٪) من ${A.units} قطعة.`, `الفترة اللي قبلها: ${money(B.gp)} (هامش ${margin(B).toFixed(1)}٪) من ${B.units} قطعة.`, why.length ? `السبب: ${why.join("، ")}.` : "مفيش سبب واضح في الكمية أو السعر أو التكلفة."]
      : [`${product} — ${pName}: gross profit ${money(A.gp)} (${margin(A).toFixed(1)}% margin) on ${A.units} units.`, `Previous period: ${money(B.gp)} (${margin(B).toFixed(1)}%) on ${B.units} units.`, why.length ? `Drivers: ${why.join("; ")}.` : "No clear driver in units, price or cost."]);
  }

  if (intent === "issues") {
    const alerts: any[] = await rpc(client, "fin_alerts");
    const order = { high: 0, medium: 1, low: 2 } as Record<string, number>;
    const top = alerts.sort((a, b) => order[a.severity] - order[b.severity] || Number(b.impact ?? 0) - Number(a.impact ?? 0)).slice(0, 6);
    if (!top.length) return out([L ? "مفيش حاجة محتاجة تدخلك دلوقتي." : "Nothing needs your attention right now."]);
    return out([L ? "محتاج تدخلك (الأهم الأول):" : "Needs your attention (most important first):",
      ...top.map((a) => `• ${L ? a.title_ar : a.title_en}: ${a.count}${a.impact != null ? ` · ${money(Number(a.impact))}` : ""} → ${(RECO[a.code] ?? { ar: "", en: "" })[lang]}`)]);
  }

  const figures = await figuresFor(client, period);
  const extra: Parameters<typeof composeAnswer>[4] = {};
  if (intent === "inventory") extra.inventory = await rpc(client, "fin_inventory_valuation");
  return out(composeAnswer(intent as any, figures, period, lang, extra), figures);
}
