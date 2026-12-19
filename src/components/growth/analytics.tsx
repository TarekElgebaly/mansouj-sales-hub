/* eslint-disable @typescript-eslint/no-explicit-any */
// Customer Growth & Retention — Overview, Retention Analytics (KPI reports, windows, cohorts),
// Segments, Product Intelligence, Opportunities. All figures come from the cg_* database functions.
import { useContext, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { exportCsv } from "@/lib/export-table";
import { cleanFilters } from "@/lib/growth";
import {
  Bars,
  CoverageNote,
  Kpi,
  LangContext,
  LoadState,
  Panel,
  money,
  num,
  pct,
  useGrowthRpc,
  useT,
  type GrowthScope,
} from "./shared";

export type OpenList = (filters: Record<string, unknown>, title: string) => void;

function useRetention(scope: GrowthScope) {
  return useGrowthRpc("cg_retention", {
    p_from: scope.from,
    p_to: scope.to,
    p_basis: scope.basis,
    p_filters: cleanFilters(scope.filters),
  });
}

type Metric = {
  id: string;
  en: string;
  ar: string;
  defEn: string;
  defAr: string;
  formula: string;
  value: (p: any) => unknown;
  numerator?: (p: any) => unknown;
  denominator?: (p: any) => unknown;
  fmt: (v: unknown) => string;
  list?: (scope: GrowthScope) => Record<string, unknown>;
};

const METRICS: Metric[] = [
  {
    id: "returning_rate",
    en: "Returning customer rate",
    ar: "نسبة العملاء الراجعين",
    defEn:
      "Share of customers who bought in the period and had already completed a qualifying purchase before the period started. Uses the full history, never just the period.",
    defAr:
      "نسبة العملاء اللي اشتروا في الفترة وكان ليهم شراء ناجح قبل بداية الفترة. بيتحسب على التاريخ كله مش الفترة بس.",
    formula: "returning customers ÷ purchasing customers",
    value: (p) => p.returning_rate,
    numerator: (p) => p.returning_customers,
    denominator: (p) => p.customers,
    fmt: pct,
    list: (s) => ({ purchased_from: s.from, purchased_to: s.to, first_to: dayBefore(s.from) }),
  },
  {
    id: "shopify_style",
    en: "Returning rate (Shopify-style)",
    ar: "نسبة الراجعين (بطريقة Shopify)",
    defEn:
      "Customers in the period with at least one order that was not their first — a customer who buys twice inside the period counts as returning. Comparable with Shopify Analytics; a different definition from the one above.",
    defAr:
      "العملاء اللي عندهم في الفترة أوردر واحد على الأقل مش أول أوردر ليهم — اللي اشترى مرتين جوه الفترة بيتحسب راجع. للمقارنة مع Shopify Analytics، وتعريفه مختلف عن اللي فوق.",
    formula: "customers with a repeat order in period ÷ purchasing customers",
    value: (p) => p.shopify_style_returning_rate,
    numerator: (p) => p.shopify_style_returning_customers,
    denominator: (p) => p.customers,
    fmt: pct,
  },
  {
    id: "customers",
    en: "Purchasing customers",
    ar: "عملاء اشتروا",
    defEn: "Distinct identified customers with a qualifying purchase in the period.",
    defAr: "عدد العملاء المختلفين اللي ليهم شراء مؤهل في الفترة.",
    formula: "count(distinct customer)",
    value: (p) => p.customers,
    fmt: num,
    list: (s) => ({ purchased_from: s.from, purchased_to: s.to }),
  },
  {
    id: "new_customers",
    en: "New customers",
    ar: "عملاء جداد",
    defEn: "Customers whose first qualifying purchase ever falls inside the period.",
    defAr: "عملاء أول شراء ناجح ليهم على الإطلاق جوه الفترة.",
    formula: "count(customers with first purchase in period)",
    value: (p) => p.new_customers,
    fmt: num,
    list: (s) => ({ first_from: s.from, first_to: s.to }),
  },
  {
    id: "net_revenue",
    en: "Net sales",
    ar: "صافي المبيعات",
    defEn: "Order totals minus refunds for qualifying purchases in the period.",
    defAr: "إجمالي الأوردرات ناقص المرتجعات للمشتريات المؤهلة في الفترة.",
    formula: "Σ (order total − refunded)",
    value: (p) => p.net_revenue,
    fmt: money,
  },
  {
    id: "repeat_order_revenue",
    en: "Retention revenue",
    ar: "إيراد الاحتفاظ",
    defEn:
      "Net sales from repeat purchases only (second purchase occasion onwards). The first purchase is never counted.",
    defAr: "صافي مبيعات المشتريات المتكررة بس (من تاني مرة شراء). أول شراء عمره ما بيتحسب.",
    formula: "Σ net sales where purchase # > 1",
    value: (p) => p.repeat_order_revenue,
    numerator: (p) => p.repeat_order_revenue,
    denominator: (p) => p.net_revenue,
    fmt: money,
  },
  {
    id: "repeat_revenue_share",
    en: "Repeat revenue share",
    ar: "نسبة إيراد المتكرر",
    defEn: "Share of net sales that came from repeat purchases.",
    defAr: "نسبة صافي المبيعات اللي جاية من مشتريات متكررة.",
    formula: "retention revenue ÷ net sales",
    value: (p) => p.repeat_revenue_share,
    numerator: (p) => p.repeat_order_revenue,
    denominator: (p) => p.net_revenue,
    fmt: pct,
  },
  {
    id: "returning_customer_revenue",
    en: "Returning-customer revenue",
    ar: "إيراد العملاء الراجعين",
    defEn: "Net sales in the period from customers acquired before the period.",
    defAr: "صافي المبيعات في الفترة من عملاء اتكسبوا قبل الفترة.",
    formula: "Σ net sales of returning customers",
    value: (p) => p.returning_customer_revenue,
    fmt: money,
  },
  {
    id: "collected_revenue",
    en: "Collected revenue",
    ar: "الإيراد المحصّل",
    defEn:
      "Net sales of orders already archived in Shopify (owner rule: archive = delivered and paid). Orders older than the app's records have no archive date and are not counted.",
    defAr:
      "صافي مبيعات الأوردرات اللي اتأرشفت في Shopify (قاعدة المالك: الأرشفة = تسليم وتحصيل). الأوردرات الأقدم من سجلات السيستم مالهاش تاريخ أرشفة ومش محسوبة.",
    formula: "Σ net sales where first_archived_at is set",
    value: (p) => p.collected_revenue,
    fmt: money,
  },
  {
    id: "aov",
    en: "Average order value",
    ar: "متوسط قيمة الأوردر",
    defEn: "Net sales ÷ qualifying orders in the period.",
    defAr: "صافي المبيعات ÷ عدد الأوردرات المؤهلة.",
    formula: "net sales ÷ orders",
    value: (p) => p.aov,
    numerator: (p) => p.net_revenue,
    denominator: (p) => p.orders,
    fmt: money,
  },
  {
    id: "purchase_frequency",
    en: "Purchase frequency",
    ar: "تكرار الشراء",
    defEn:
      "Average number of purchase occasions per purchasing customer in the period. Several orders on one day are one occasion.",
    defAr: "متوسط عدد مرات الشراء لكل عميل في الفترة. أكتر من أوردر في نفس اليوم = مرة واحدة.",
    formula: "purchase occasions ÷ customers",
    value: (p) => p.purchase_frequency,
    numerator: (p) => p.occasions,
    denominator: (p) => p.customers,
    fmt: (v) => (v == null ? "—" : String(v)),
  },
];

function dayBefore(d: string) {
  const dt = new Date(`${d}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}

function MonthsChart({ months, dataKey, name }: { months: any[]; dataKey: string; name: string }) {
  return (
    <div className="h-56 w-full" dir="ltr">
      <ResponsiveContainer>
        <BarChart data={months ?? []} margin={{ left: 0, right: 8, top: 8 }}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="m" tick={{ fontSize: 10 }} />
          <YAxis tick={{ fontSize: 10 }} width={48} />
          <Tooltip formatter={(v: any) => num(v)} />
          <Bar dataKey={dataKey} name={name} fill="var(--primary)" radius={[3, 3, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function MetricDialog({
  metric,
  data,
  scope,
  onClose,
  openList,
}: {
  metric: Metric | null;
  data: any;
  scope: GrowthScope;
  onClose: () => void;
  openList: OpenList;
}) {
  const t = useT();
  const lang = useContext(LangContext);
  if (!metric || !data) return null;
  const p = data.period,
    prev = data.previous,
    ly = data.last_year;
  const trendKey =
    metric.id.includes("revenue") || metric.id === "aov"
      ? metric.id === "repeat_order_revenue" || metric.id === "repeat_revenue_share"
        ? "repeat_revenue"
        : "revenue"
      : metric.id === "new_customers"
        ? "new_customers"
        : metric.id.includes("return") || metric.id === "shopify_style"
          ? "returning_customers"
          : "customers";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-w-2xl max-h-[90vh] overflow-y-auto"
        dir={lang === "ar" ? "rtl" : "ltr"}
      >
        <DialogHeader>
          <DialogTitle>{t(metric.en, metric.ar)}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          <p className="text-muted-foreground">{t(metric.defEn, metric.defAr)}</p>
          <div className="rounded-lg bg-muted/50 px-3 py-2 font-mono text-xs" dir="ltr">
            {metric.formula}
          </div>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
            <Kpi label={t("Value", "القيمة")} value={metric.fmt(metric.value(p))} />
            {metric.numerator && (
              <Kpi label={t("Numerator", "البسط")} value={num(metric.numerator(p))} />
            )}
            {metric.denominator && (
              <Kpi label={t("Denominator", "المقام")} value={num(metric.denominator(p))} />
            )}
            <Kpi
              label={t("Previous period", "الفترة السابقة")}
              value={metric.fmt(metric.value(prev))}
              hint={`${prev.from} → ${prev.to}`}
            />
            <Kpi
              label={t("Same period last year", "نفس الفترة السنة اللي فاتت")}
              value={metric.fmt(metric.value(ly))}
              hint={`${ly.from} → ${ly.to}`}
            />
          </div>
          <div className="text-xs text-muted-foreground">
            {t("Scope", "النطاق")}: {scope.from} → {scope.to} ·{" "}
            {scope.basis === "shopify"
              ? t("Shopify recorded orders", "أوردرات Shopify المسجلة")
              : t("Operational successful purchases", "مشتريات ناجحة فعليًا")}
            {Object.keys(cleanFilters(scope.filters)).length > 0 && (
              <> · {JSON.stringify(cleanFilters(scope.filters))}</>
            )}
          </div>
          <div>
            <div className="mb-1 text-xs text-muted-foreground">
              {t(
                "Monthly trend (last 24 months, unfiltered)",
                "الاتجاه الشهري (آخر 24 شهر، من غير فلاتر)",
              )}
            </div>
            <MonthsChart months={data.months} dataKey={trendKey} name={trendKey} />
          </div>
          <CoverageNote coverage={data.coverage} />
          <div className="flex flex-wrap gap-2">
            {metric.list && (
              <Button
                size="sm"
                onClick={() => {
                  openList(metric.list!(scope), t(metric.en, metric.ar));
                  onClose();
                }}
              >
                {t("Open customer list", "افتح قائمة العملاء")}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                exportCsv((data.months ?? []) as any[], `growth-${metric.id}-months.csv`)
              }
            >
              {t("Export monthly data", "تصدير البيانات الشهرية")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function KpiGrid({ ids, data, onPick }: { ids: string[]; data: any; onPick: (m: Metric) => void }) {
  const t = useT();
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {ids.map((id) => {
        const m = METRICS.find((x) => x.id === id)!;
        return (
          <Kpi
            key={id}
            label={t(m.en, m.ar)}
            value={m.fmt(m.value(data.period))}
            cur={m.value(data.period)}
            prev={m.value(data.previous)}
            hint={t("vs previous period", "مقابل الفترة السابقة")}
            onClick={() => onPick(m)}
          />
        );
      })}
    </div>
  );
}

export function OverviewTab({
  scope,
  openList,
  goTo,
}: {
  scope: GrowthScope;
  openList: OpenList;
  goTo: (tab: string) => void;
}) {
  const t = useT();
  const q = useRetention(scope);
  const seg = useGrowthRpc("cg_segments", {});
  const [metric, setMetric] = useState<Metric | null>(null);
  const d: any = q.data;
  return (
    <LoadState q={q}>
      {d && (
        <div className="space-y-4">
          <CoverageNote coverage={d.coverage} />
          <KpiGrid
            ids={[
              "customers",
              "new_customers",
              "returning_rate",
              "net_revenue",
              "repeat_order_revenue",
              "repeat_revenue_share",
              "aov",
              "purchase_frequency",
            ]}
            data={d}
            onPick={setMetric}
          />
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title={t("New vs returning customers per month", "عملاء جداد وراجعين كل شهر")}>
              <div className="h-56 w-full" dir="ltr">
                <ResponsiveContainer>
                  <BarChart data={d.months ?? []}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="m" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} width={36} />
                    <Tooltip />
                    <Bar
                      dataKey="new_customers"
                      name={t("New", "جداد")}
                      stackId="a"
                      fill="var(--muted-foreground)"
                    />
                    <Bar
                      dataKey="returning_customers"
                      name={t("Returning", "راجعين")}
                      stackId="a"
                      fill="var(--primary)"
                      radius={[3, 3, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Panel>
            <Panel
              title={t("Lifetime picture", "الصورة الكاملة")}
              subtitle={t("All history, selected basis", "كل التاريخ، بالأساس المختار")}
            >
              <div className="grid grid-cols-2 gap-3">
                <Kpi label={t("Customers", "العملاء")} value={num(d.lifetime.customers)} />
                <Kpi
                  label={t("Repeat purchase rate", "نسبة تكرار الشراء")}
                  value={pct(d.lifetime.repeat_rate)}
                  hint={`${num(d.lifetime.repeat_customers)} ${t("bought 2+ times", "اشتروا مرتين أو أكتر")}`}
                />
                <Kpi
                  label={t("Observed lifetime revenue / customer", "متوسط إنفاق العميل الفعلي")}
                  value={money(d.lifetime.avg_revenue)}
                />
                <Kpi
                  label={t("Median days 1st → 2nd purchase", "وسيط الأيام بين أول وتاني شراء")}
                  value={d.intervals.first_to_second_median ?? "—"}
                />
              </div>
            </Panel>
          </div>
          <LoadState q={seg}>
            {seg.data && (
              <Panel
                title={t("Biggest opportunities", "أهم الفرص")}
                subtitle={t(
                  "Addressable value = customers × average price of the product they lack. Not a forecast.",
                  "القيمة المتاحة = عدد العملاء × متوسط سعر المنتج الناقص. مش توقع مبيعات.",
                )}
                action={
                  <Button size="sm" variant="outline" onClick={() => goTo("opportunities")}>
                    {t("All opportunities", "كل الفرص")}
                  </Button>
                }
              >
                <div className="grid gap-2 md:grid-cols-2">
                  {((seg.data as any).opportunities ?? []).slice(0, 4).map((o: any) => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => openList(o.filters, t(o.title, o.title_ar))}
                      className="rounded-lg border p-3 text-start hover:bg-muted/40"
                    >
                      <div className="text-sm font-medium">{t(o.title, o.title_ar)}</div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {num(o.customers)} {t("customers", "عميل")} · {money(o.addressable_value)}
                      </div>
                    </button>
                  ))}
                </div>
              </Panel>
            )}
          </LoadState>
          <MetricDialog
            metric={metric}
            data={d}
            scope={scope}
            onClose={() => setMetric(null)}
            openList={openList}
          />
        </div>
      )}
    </LoadState>
  );
}

function heat(v: number | null) {
  if (v == null) return undefined;
  const a = Math.min(0.85, v / 30);
  return {
    backgroundColor: `color-mix(in oklab, var(--primary) ${Math.round(a * 100)}%, transparent)`,
  };
}

function Cohorts({ scope, openList }: { scope: GrowthScope; openList: OpenList }) {
  const t = useT();
  const [mode, setMode] = useState<
    "cum_rate" | "active_rate" | "revenue_rate" | "cum_revenue_per_customer"
  >("cum_rate");
  const q = useGrowthRpc("cg_cohorts", { p_basis: scope.basis, p_months: 18 });
  const d: any = q.data;
  const maxK = useMemo(
    () => Math.max(0, ...((d?.cohorts ?? []) as any[]).map((c) => c.cells.length - 1)),
    [d],
  );
  const modes = [
    ["cum_rate", t("Cumulative repeat %", "تكرار تراكمي %")],
    ["active_rate", t("Active in month %", "نشاط الشهر %")],
    ["revenue_rate", t("Revenue vs first month %", "الإيراد مقابل أول شهر %")],
    ["cum_revenue_per_customer", t("Cumulative EGP / customer", "إنفاق تراكمي للعميل")],
  ] as const;
  return (
    <Panel
      title={t("Acquisition cohorts", "مجموعات اكتساب العملاء")}
      subtitle={t(
        "Rows: month of first purchase. Columns: months since. Empty cells are in the future (unavailable, not zero).",
        "الصف: شهر أول شراء. العمود: الشهور بعده. الخانات الفاضية لسه ما جتش (غير متاحة، مش صفر).",
      )}
      action={
        <div className="flex flex-wrap gap-1">
          {modes.map(([id, label]) => (
            <Button
              key={id}
              size="sm"
              variant={mode === id ? "default" : "outline"}
              onClick={() => setMode(id)}
            >
              {label}
            </Button>
          ))}
        </div>
      }
    >
      <LoadState q={q}>
        <div className="overflow-x-auto" dir="ltr">
          <table className="w-full border-separate border-spacing-0.5 text-xs tabular-nums">
            <thead>
              <tr>
                <th className="px-2 py-1 text-left">Cohort</th>
                <th className="px-2 py-1 text-right">Customers</th>
                {Array.from({ length: maxK + 1 }, (_, k) => (
                  <th key={k} className="px-2 py-1 text-right">
                    M{k}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {((d?.cohorts ?? []) as any[]).map((c) => (
                <tr key={c.cohort}>
                  <td className="px-2 py-1 font-medium">{c.cohort}</td>
                  <td className="px-2 py-1 text-right">
                    <button
                      type="button"
                      className="underline-offset-2 hover:underline"
                      onClick={() =>
                        openList(
                          { first_from: `${c.cohort}-01`, first_to: monthEnd(c.cohort) },
                          `${t("Cohort", "مجموعة")} ${c.cohort}`,
                        )
                      }
                    >
                      {num(c.customers)}
                    </button>
                  </td>
                  {Array.from({ length: maxK + 1 }, (_, k) => {
                    const cell = c.cells.find((x: any) => x.k === k);
                    if (!cell)
                      return (
                        <td key={k} className="px-2 py-1 text-right text-muted-foreground/40">
                          ·
                        </td>
                      );
                    const v = cell[mode];
                    const isPct = mode !== "cum_revenue_per_customer";
                    return (
                      <td
                        key={k}
                        className="rounded px-2 py-1 text-right"
                        style={
                          isPct && !(mode !== "cum_rate" && k === 0) ? heat(Number(v)) : undefined
                        }
                        title={`active ${cell.active} · cumulative repeaters ${cell.cum_repeaters} · revenue ${cell.revenue}`}
                      >
                        {isPct ? `${v ?? 0}%` : num(v)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </LoadState>
    </Panel>
  );
}

function monthEnd(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function RetentionTab({ scope, openList }: { scope: GrowthScope; openList: OpenList }) {
  const t = useT();
  const q = useRetention(scope);
  const [metric, setMetric] = useState<Metric | null>(null);
  const d: any = q.data;
  return (
    <LoadState q={q}>
      {d && (
        <div className="space-y-4">
          <CoverageNote coverage={d.coverage} />
          <KpiGrid ids={METRICS.map((m) => m.id)} data={d} onPick={setMetric} />
          {d.period.profit && (
            <Panel
              title={t("Retention profit", "ربح الاحتفاظ")}
              subtitle={t(
                "Contribution profit from the app's order records (same figure as Orders Profit). Orders without a recorded profit are listed, not estimated.",
                "ربح المساهمة من سجلات الأوردرات في السيستم (نفس رقم Orders Profit). الأوردرات اللي مالهاش ربح مسجل بتتعد ومش بتتقدّر.",
              )}
            >
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Kpi
                  label={t("Profit, repeat purchases", "ربح المشتريات المتكررة")}
                  value={money(d.period.profit.repeat)}
                  cur={d.period.profit.repeat}
                  prev={d.previous.profit?.repeat}
                />
                <Kpi
                  label={t("Profit, first purchases", "ربح أول شراء")}
                  value={money(d.period.profit.new)}
                />
                <Kpi
                  label={t("Total contribution profit", "إجمالي ربح المساهمة")}
                  value={money(d.period.profit.total)}
                />
                <Kpi
                  label={t("Orders without recorded profit", "أوردرات من غير ربح مسجل")}
                  value={num(d.period.profit.orders_without_profit)}
                  hint={t("before the app's records", "أقدم من سجلات السيستم")}
                />
              </div>
            </Panel>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel
              title={t("First → second purchase conversion", "التحويل من أول لتاني شراء")}
              subtitle={t(
                "Only customers whose first purchase is old enough for the window are counted.",
                "بيتحسب بس العملاء اللي عدّى على أول شراء ليهم مدة النافذة كاملة.",
              )}
            >
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Within", "خلال")}</TableHead>
                    <TableHead className="text-right">{t("All time", "كل الفترة")}</TableHead>
                    <TableHead className="text-right">
                      {t("Acquired in scope", "اتكسبوا في النطاق")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(d.first_to_second ?? []).map((w: any) => (
                    <TableRow key={w.days}>
                      <TableCell>
                        {w.days} {t("days", "يوم")}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {w.eligible
                          ? `${w.rate}% (${num(w.converted)}/${num(w.eligible)})`
                          : t("not matured", "لسه بدري")}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {w.eligible_scope
                          ? `${w.rate_scope}% (${num(w.converted_scope)}/${num(w.eligible_scope)})`
                          : t("not matured", "لسه بدري")}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Panel>
            <Panel
              title={t("Time between purchases", "الوقت بين المشتريات")}
              subtitle={`${num(d.intervals.count)} ${t("intervals observed", "فترة مرصودة")}`}
            >
              <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-4">
                <Kpi label={t("Median", "الوسيط")} value={d.intervals.median ?? "—"} />
                <Kpi label={t("Mean", "المتوسط")} value={d.intervals.mean ?? "—"} />
                <Kpi
                  label="1 → 2"
                  value={d.intervals.first_to_second_median ?? "—"}
                  hint={t("median days", "وسيط الأيام")}
                />
                <Kpi
                  label="2 → 3"
                  value={d.intervals.second_to_third_median ?? "—"}
                  hint={t("median days", "وسيط الأيام")}
                />
              </div>
              <Bars
                rows={Object.entries(d.intervals.buckets ?? {})
                  .map(([k, v]) => ({ label: `${k} ${t("days", "يوم")}`, value: Number(v) }))
                  .sort((a, b) => parseInt(a.label) - parseInt(b.label))}
              />
            </Panel>
            <Panel
              title={t("Customers by number of purchases", "العملاء حسب عدد مرات الشراء")}
              subtitle={t("Lifetime, purchase occasions", "كل التاريخ، مرات الشراء")}
            >
              <Bars
                rows={["1", "2", "3", "4", "5", "6-10", "10+"].map((k) => ({
                  label: k,
                  value: Number(d.lifetime.distribution?.[k] ?? 0),
                }))}
              />
            </Panel>
            <Panel title={t("Subsequent purchase conversion", "التحويل للمشتريات التالية")}>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Step", "الخطوة")}</TableHead>
                    <TableHead className="text-right">{t("Reached", "وصلوا")}</TableHead>
                    <TableHead className="text-right">{t("Converted", "كمّلوا")}</TableHead>
                    <TableHead className="text-right">%</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(d.subsequent ?? []).map((s: any) => (
                    <TableRow key={s.from}>
                      <TableCell>
                        {s.from} → {s.from + 1}
                        {s.from === 5 ? "+" : ""}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{num(s.reached)}</TableCell>
                      <TableCell className="text-right tabular-nums">{num(s.converted)}</TableCell>
                      <TableCell className="text-right tabular-nums">{pct(s.rate)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Kpi
                  label={t("Cross-category rate", "نسبة الشراء من فئة تانية")}
                  value={pct(d.cross_sell.rate)}
                  hint={`${num(d.cross_sell.cross_category)}/${num(d.cross_sell.repeaters)} ${t("repeat customers", "عميل متكرر")}`}
                />
                <Kpi
                  label={t("Win-back rate", "نسبة استرجاع المتوقفين")}
                  value={pct(d.win_back.rate)}
                  hint={`${num(d.win_back.reactivated)}/${num(d.win_back.eligible)} · >${d.win_back.inactive_days} ${t("days inactive", "يوم توقف")}`}
                />
              </div>
            </Panel>
          </div>
          <Cohorts scope={scope} openList={openList} />
          <MetricDialog
            metric={metric}
            data={d}
            scope={scope}
            onClose={() => setMetric(null)}
            openList={openList}
          />
        </div>
      )}
    </LoadState>
  );
}

export function SegmentsTab({ openList }: { openList: OpenList }) {
  const t = useT();
  const q = useGrowthRpc("cg_segments", {});
  const d: any = q.data;
  return (
    <LoadState q={q}>
      {d && (
        <div className="space-y-4">
          <Panel
            title={t("Dynamic segments", "شرائح العملاء")}
            subtitle={t(
              "Customers enter and leave automatically; thresholds are editable in Settings. Operational successful purchases.",
              "العميل بيدخل ويخرج تلقائيًا؛ الحدود بتتعدل من الإعدادات. على أساس المشتريات الناجحة فعليًا.",
            )}
          >
            <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {(d.segments ?? []).map((s: any) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => openList(s.filters, t(s.title, s.title_ar))}
                  className="rounded-lg border p-3 text-start hover:bg-muted/40"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-medium">{t(s.title, s.title_ar)}</span>
                    <span className="text-lg font-semibold tabular-nums">{num(s.customers)}</span>
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {money(s.revenue)} · {s.rule}
                  </div>
                </button>
              ))}
            </div>
          </Panel>
          <Panel
            title="RFM"
            subtitle={t(
              "Recency / Frequency / Monetary. Frequency uses fixed steps because most bedding customers buy once; inactivity uses the day limits from Settings, not a subscription-style churn rule.",
              "الحداثة / التكرار / القيمة. التكرار بدرجات ثابتة لأن أغلب عملاء المفروشات بيشتروا مرة؛ والتوقف بحدود الأيام في الإعدادات.",
            )}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("Segment", "الشريحة")}</TableHead>
                  <TableHead className="text-right">{t("Customers", "العملاء")}</TableHead>
                  <TableHead className="text-right">
                    {t("Lifetime net sales", "صافي مبيعاتهم")}
                  </TableHead>
                  <TableHead className="text-right">
                    {t("Avg days since last purchase", "متوسط الأيام من آخر شراء")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(d.rfm ?? []).map((r: any) => (
                  <TableRow
                    key={r.segment}
                    className="cursor-pointer"
                    onClick={() => openList({ segment: r.segment }, r.segment)}
                  >
                    <TableCell className="font-medium">{r.segment}</TableCell>
                    <TableCell className="text-right tabular-nums">{num(r.customers)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(r.revenue)}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.avg_days}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
        </div>
      )}
    </LoadState>
  );
}

export function OpportunitiesTab({ openList }: { openList: OpenList }) {
  const t = useT();
  const q = useGrowthRpc("cg_segments", {});
  const d: any = q.data;
  return (
    <LoadState q={q}>
      {d && (
        <Panel
          title={t("Revenue opportunities", "فرص المبيعات")}
          subtitle={t(
            "Addressable value = eligible customers × average selling price of the missing product. It is the size of the audience, not forecast revenue: not every customer will buy.",
            "القيمة المتاحة = العملاء المؤهلين × متوسط سعر المنتج الناقص. ده حجم الجمهور مش توقع إيراد: مش كل عميل هيشتري.",
          )}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Opportunity", "الفرصة")}</TableHead>
                <TableHead className="text-right">{t("Customers", "العملاء")}</TableHead>
                <TableHead className="text-right">{t("Avg price", "متوسط السعر")}</TableHead>
                <TableHead className="text-right">
                  {t("Addressable value", "القيمة المتاحة")}
                </TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {(d.opportunities ?? []).map((o: any) => (
                <TableRow key={o.id}>
                  <TableCell>
                    <div className="font-medium">{t(o.title, o.title_ar)}</div>
                    <div className="text-xs text-muted-foreground">{o.rule}</div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{num(o.customers)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(o.unit_value)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {money(o.addressable_value)}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openList(o.filters, t(o.title, o.title_ar))}
                    >
                      {t("Customer list", "قائمة العملاء")}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      )}
    </LoadState>
  );
}

export function ProductTab({ scope }: { scope: GrowthScope }) {
  const t = useT();
  const q = useGrowthRpc("cg_product_intel", { p_basis: scope.basis });
  const [dim, setDim] = useState<"category" | "fabric" | "product">("category");
  const d: any = q.data;
  const rows = ((d?.by_first ?? []) as any[]).filter((r) => r.dim === dim);
  const cats = useMemo(
    () =>
      Array.from(
        new Set(((d?.transitions ?? []) as any[]).flatMap((x) => [x.from_cat, x.to_cat])),
      ).sort(),
    [d],
  );
  const tr = (a: string, b: string) =>
    ((d?.transitions ?? []) as any[]).find((x) => x.from_cat === a && x.to_cat === b)?.customers ??
    0;
  return (
    <LoadState q={q}>
      {d && (
        <div className="space-y-4">
          <Panel
            title={t("Retention by first purchase", "الاحتفاظ حسب أول شراء")}
            subtitle={t(
              "Correlation, not cause. 90-day rate only counts customers acquired at least 90 days ago. Small samples are unreliable.",
              "علاقة مش سبب. نسبة الـ90 يوم بتحسب بس اللي اتكسبوا من 90 يوم أو أكتر. العينات الصغيرة مش موثوقة.",
            )}
            action={
              <div className="flex gap-1">
                {(["category", "fabric", "product"] as const).map((x) => (
                  <Button
                    key={x}
                    size="sm"
                    variant={dim === x ? "default" : "outline"}
                    onClick={() => setDim(x)}
                  >
                    {x === "category"
                      ? t("Category", "الفئة")
                      : x === "fabric"
                        ? t("Fabric", "الخامة")
                        : t("Product", "المنتج")}
                  </Button>
                ))}
              </div>
            }
          >
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("First purchase", "أول شراء")}</TableHead>
                    <TableHead className="text-right">{t("Customers", "العملاء")}</TableHead>
                    <TableHead className="text-right">{t("Repeat %", "تكرار %")}</TableHead>
                    <TableHead className="text-right">
                      {t("Repeat in 90d %", "تكرار خلال 90 يوم %")}
                    </TableHead>
                    <TableHead className="text-right">
                      {t("Avg observed LTV", "متوسط الإنفاق الفعلي")}
                    </TableHead>
                    {rows.some((r) => r.avg_profit != null) && (
                      <TableHead className="text-right">{t("Avg profit", "متوسط الربح")}</TableHead>
                    )}
                    <TableHead className="text-right">
                      {t("Median days to 2nd", "وسيط الأيام للتاني")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow
                      key={r.value}
                      className={cn(r.customers < 20 && "text-muted-foreground")}
                    >
                      <TableCell className="font-medium">{r.value}</TableCell>
                      <TableCell className="text-right tabular-nums">{num(r.customers)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {pct(r.repeat_rate)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {r.matured_90
                          ? `${r.repeat_90_rate}% (${r.repeat_90}/${r.matured_90})`
                          : "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{money(r.avg_ltv)}</TableCell>
                      {rows.some((x) => x.avg_profit != null) && (
                        <TableCell className="text-right tabular-nums">
                          {money(r.avg_profit)}
                        </TableCell>
                      )}
                      <TableCell className="text-right tabular-nums">
                        {r.median_days_to_second ?? "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </Panel>
          <Panel
            title={t("What do they buy next?", "بيشتروا إيه بعد كده؟")}
            subtitle={t(
              "Rows: category in the first purchase. Columns: category in the second purchase. Cells: customers.",
              "الصف: فئة أول شراء. العمود: فئة تاني شراء. الخانة: عدد العملاء.",
            )}
          >
            <div className="overflow-x-auto" dir="ltr">
              <table className="w-full border-separate border-spacing-0.5 text-xs tabular-nums">
                <thead>
                  <tr>
                    <th className="px-2 py-1 text-left">1st ↓ / 2nd →</th>
                    {cats.map((c) => (
                      <th key={c} className="px-2 py-1 text-right">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {cats.map((a) => (
                    <tr key={a}>
                      <td className="px-2 py-1 font-medium">{a}</td>
                      {cats.map((b) => {
                        const v = tr(a, b);
                        return (
                          <td
                            key={b}
                            className="rounded px-2 py-1 text-right"
                            style={v ? heat(v / 3) : undefined}
                          >
                            {v || "·"}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title={t("Bought together (same order)", "بيتشروا مع بعض (نفس الأوردر)")}>
              <Bars
                rows={((d.pairs ?? []) as any[])
                  .slice(0, 12)
                  .map((p) => ({ label: `${p.a} + ${p.b}`, value: p.orders }))}
              />
            </Panel>
            <Panel
              title={t("Fabric journeys (later purchases)", "رحلة الخامات (المشتريات التالية)")}
            >
              <Bars
                rows={((d.fabric_transitions ?? []) as any[])
                  .slice(0, 12)
                  .map((p) => ({ label: `${p.from_fabric} → ${p.to_fabric}`, value: p.customers }))}
              />
            </Panel>
          </div>
        </div>
      )}
    </LoadState>
  );
}
