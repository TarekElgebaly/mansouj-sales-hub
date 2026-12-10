// AI CFO Overview: executive dashboard. Every figure comes from the financial
// engine (database functions/views); no AI call is made here.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { egp } from "@/lib/format";
import { figuresFor } from "@/lib/ask-cfo";
import { usePeriod } from "./period-filter";

const db = supabase as any;
type Nav = (section: string, sub?: string) => void;

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) =>
  iso(new Date(new Date(s + "T00:00:00Z").getTime() + n * 864e5));
const daysBetween = (a: string, b: string) =>
  Math.round(
    (new Date(b + "T00:00:00Z").getTime() - new Date(a + "T00:00:00Z").getTime()) / 864e5,
  ) + 1;
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
const short = (n: number) =>
  Math.abs(n) >= 1e6
    ? `${(n / 1e6).toFixed(1)}M`
    : Math.abs(n) >= 1e3
      ? `${Math.round(n / 1e3)}K`
      : `${Math.round(n)}`;

async function rpc(fn: string, args?: any) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
}
async function rows(table: string, cols: string, dateCol: string, from: string, to: string) {
  const { data, error } = await db
    .from(table)
    .select(cols)
    .gte(dateCol, from)
    .lte(dateCol, to)
    .limit(5000);
  if (error) throw new Error(`${table}: ${error.message}`);
  return data ?? [];
}

function Delta({ cur, prev }: { cur: number | null | undefined; prev: number | null | undefined }) {
  if (cur == null || prev == null || !prev) return null;
  const d = ((cur - prev) / Math.abs(prev)) * 100;
  return (
    <span className={`text-[11px] ${d >= 0 ? "text-emerald-600" : "text-red-600"}`}>
      {d >= 0 ? "▲" : "▼"} {Math.abs(d).toFixed(1)}%
    </span>
  );
}

function Kpi({
  ar,
  en,
  value,
  note,
  cur,
  prev,
  badge,
  onClick,
  missing,
}: {
  ar: string;
  en: string;
  value: number | null | undefined;
  note?: string;
  cur?: number;
  prev?: number;
  badge?: { text: string; tone: "warn" | "info" | "ok" };
  onClick?: () => void;
  missing?: string;
}) {
  const tone = {
    warn: "bg-amber-100 text-amber-800",
    info: "bg-sky-100 text-sky-800",
    ok: "bg-emerald-100 text-emerald-800",
  };
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-start rounded-lg border bg-card p-3 hover:border-primary/50 hover:shadow-sm transition"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="text-xs text-muted-foreground leading-tight">
          {ar}
          <span className="block text-[10px]">{en}</span>
        </div>
        {badge ? (
          <span className={`rounded px-1.5 py-0.5 text-[10px] ${tone[badge.tone]}`}>
            {badge.text}
          </span>
        ) : null}
      </div>
      <div className="mt-1 text-lg font-semibold">
        {missing ? (
          <span className="text-sm text-muted-foreground">{missing}</span>
        ) : value == null ? (
          "…"
        ) : (
          egp(Number(value))
        )}
      </div>
      <div className="flex items-center gap-2">
        {note ? <span className="text-[11px] text-muted-foreground">{note}</span> : null}
        <Delta cur={cur} prev={prev} />
      </div>
    </button>
  );
}

export function OverviewTab({ onNavigate }: { onNavigate: Nav }) {
  const period = usePeriod();
  const len = daysBetween(period.from, period.to);
  const prev = { from: addDays(period.from, -len), to: addDays(period.from, -1) };
  const P = (from: string, to: string) => ({ from, to, label: { ar: "", en: "" } });

  const fig = useQuery({
    queryKey: ["ov-fig", period.from, period.to],
    queryFn: () => figuresFor(supabase, P(period.from, period.to)),
  });
  const figPrev = useQuery({
    queryKey: ["ov-fig", prev.from, prev.to],
    queryFn: () => figuresFor(supabase, P(prev.from, prev.to)),
  });
  const col = useQuery({
    queryKey: ["ov-col", period.from, period.to],
    queryFn: () => rpc("fin_collections_summary", { p_from: period.from, p_to: period.to }),
  });
  const colPrev = useQuery({
    queryKey: ["ov-col", prev.from, prev.to],
    queryFn: () => rpc("fin_collections_summary", { p_from: prev.from, p_to: prev.to }),
  });
  const cash = useQuery({ queryKey: ["ov-cash"], queryFn: () => rpc("fin_cash_position") });
  const inv = useQuery({ queryKey: ["ov-inv"], queryFn: () => rpc("fin_inventory_valuation") });
  const alerts = useQuery({ queryKey: ["ov-alerts"], queryFn: () => rpc("fin_alerts") });
  const kashier = useQuery({
    queryKey: ["ov-kashier"],
    queryFn: async () => {
      const today = iso(new Date());
      const { data, error } = await db
        .from("fin_kashier_settlements")
        .select("payout_date,expected_transfer,status")
        .gte("payout_date", addDays(today, -60));
      if (error) throw new Error(error.message);
      const r = (data ?? []) as any[];
      const sum = (f: (x: any) => boolean) =>
        r.filter(f).reduce((a, x) => a + Number(x.expected_transfer), 0);
      return {
        upcoming: sum((x) => x.status === "upcoming"),
        upcomingDays: r.filter((x) => x.status === "upcoming").length,
        overdue: sum((x) => x.status === "not_recorded" || x.status === "reported_missing"),
        overdueDays: r.filter((x) => x.status === "not_recorded" || x.status === "reported_missing")
          .length,
      };
    },
  });
  const series = useQuery({
    queryKey: ["ov-series", period.from, period.to],
    queryFn: async () => {
      const [ofCur, ofPrev, cCur, cPrev, tx] = await Promise.all([
        rows(
          "fin_order_facts",
          "order_date,is_cancelled,gross_sales,shopify_current_total,cogs",
          "order_date",
          period.from,
          period.to,
        ),
        rows(
          "fin_order_facts",
          "order_date,is_cancelled,gross_sales,shopify_current_total,cogs",
          "order_date",
          prev.from,
          prev.to,
        ),
        rows(
          "fin_collections",
          "collected_date,net,collection_status",
          "collected_date",
          period.from,
          period.to,
        ),
        rows(
          "fin_collections",
          "collected_date,net,collection_status",
          "collected_date",
          prev.from,
          prev.to,
        ),
        rows("fin_cash_transactions", "txn_date,amount,status", "txn_date", period.from, period.to),
      ]);
      return { ofCur, ofPrev, cCur, cPrev, tx };
    },
  });

  const charts = useMemo(() => {
    const s = series.data;
    if (!s) return null;
    const monthly = len > 62;
    const bucketCount = monthly ? Math.ceil(len / 30.44) : len;
    const idx = (date: string, start: string) => {
      const d = daysBetween(start, date) - 1;
      return monthly ? Math.min(bucketCount - 1, Math.floor(d / 30.44)) : d;
    };
    const label = (i: number) =>
      monthly
        ? addDays(period.from, Math.round(i * 30.44)).slice(0, 7)
        : addDays(period.from, i).slice(5);
    const out = Array.from({ length: bucketCount }, (_, i) => ({
      k: label(i),
      sales: 0,
      salesPrev: 0,
      gp: 0,
      gpPrev: 0,
      col: 0,
      colPrev: 0,
      colExpected: 0,
      cashIn: 0,
      cashOut: 0,
    }));
    const ok = (st: string) => ["collected", "owner_confirmed", "bank_confirmed"].includes(st);
    for (const r of s.ofCur as any[])
      if (!r.is_cancelled) {
        const b = out[idx(r.order_date, period.from)];
        if (b) {
          b.sales += +r.shopify_current_total;
          b.gp += +r.shopify_current_total - +r.cogs;
        }
      }
    for (const r of s.ofPrev as any[])
      if (!r.is_cancelled) {
        const b = out[idx(r.order_date, prev.from)];
        if (b) {
          b.salesPrev += +r.shopify_current_total;
          b.gpPrev += +r.shopify_current_total - +r.cogs;
        }
      }
    for (const r of s.cCur as any[]) {
      const b = out[idx(r.collected_date, period.from)];
      if (b) {
        if (ok(r.collection_status)) b.col += +r.net;
        else if (r.collection_status === "expected_unconfirmed") b.colExpected += +r.net;
      }
    }
    for (const r of s.cPrev as any[]) {
      const b = out[idx(r.collected_date, prev.from)];
      if (b && ok(r.collection_status)) b.colPrev += +r.net;
    }
    for (const r of s.tx as any[])
      if (r.status !== "ignored") {
        const b = out[idx(r.txn_date, period.from)];
        if (b) {
          if (+r.amount > 0) b.cashIn += +r.amount;
          else b.cashOut += -r.amount;
        }
      }
    return { data: out, hasTx: (s.tx as any[]).length > 0 };
  }, [series.data, len, period.from, prev.from]);

  const F = fig.data,
    FP = figPrev.data,
    C = col.data as any,
    CP = colPrev.data as any,
    K = cash.data as any,
    I = inv.data as any;
  const hasCashAccounts = (K?.accounts ?? []).some((a: any) => a.verified);
  const alertList = ((alerts.data ?? []) as any[])
    .sort(
      (a, b) =>
        (({ high: 0, medium: 1, low: 2 }) as any)[a.severity] -
        ({ high: 0, medium: 1, low: 2 } as any)[b.severity],
    )
    .slice(0, 6);
  const err = [fig, col, cash, inv, alerts, kashier, series].find((q) => q.error)?.error as
    | Error
    | undefined;

  return (
    <div className="space-y-5">
      {err ? (
        <div className="rounded border border-destructive p-2 text-sm text-destructive">
          {err.message}
        </div>
      ) : null}

      <div>
        <div className="mb-2 flex items-baseline justify-between">
          <h3 className="font-semibold">
            الفترة · Period{" "}
            <span className="text-xs font-normal text-muted-foreground">
              {period.from} → {period.to} · vs {prev.from} → {prev.to}
            </span>
          </h3>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Kpi
            ar="إجمالي المبيعات"
            en="Gross sales"
            value={F?.grossSales}
            cur={F?.grossSales}
            prev={FP?.grossSales}
            note={F ? `${F.orders} orders` : undefined}
            onClick={() => onNavigate("profit", "pl")}
          />
          <Kpi
            ar="صافي المبيعات"
            en="Net sales"
            value={F?.netSales}
            cur={F?.netSales}
            prev={FP?.netSales}
            note="بعد المرتجعات ورصيد المتجر"
            onClick={() => onNavigate("profit", "pl")}
          />
          <Kpi
            ar="مجمل الربح"
            en="Gross profit"
            value={F?.grossProfit}
            cur={F?.grossProfit}
            prev={FP?.grossProfit}
            note={F ? `margin ${pct(F.grossProfit, F.netSales) ?? "—"}%` : undefined}
            badge={
              F && (F.costMissingOrders || F.costEstimatedOrders)
                ? { text: "تكلفة ناقصة/تقديرية", tone: "warn" }
                : undefined
            }
            onClick={() => onNavigate("profit", "orders")}
          />
          <Kpi
            ar="صافي الربح"
            en="Net profit"
            value={F?.netProfit}
            cur={F?.netProfit}
            prev={FP?.netProfit}
            note={F ? `margin ${pct(F.netProfit, F.netSales) ?? "—"}%` : undefined}
            badge={
              F?.expensesIncomplete ? { text: "مبدئي · provisional", tone: "warn" } : undefined
            }
            onClick={() => onNavigate("profit", "pl")}
          />
          <Kpi
            ar="المحصّل في الفترة"
            en="Collections"
            value={C?.total_collected}
            cur={C?.total_collected}
            prev={CP?.total_collected}
            note={C ? `${C.orders} orders` : undefined}
            onClick={() => onNavigate("cash", "paid")}
          />
          <Kpi
            ar="المصروفات التشغيلية"
            en="Operating expenses"
            value={F ? F.expenses + F.payroll : undefined}
            note={F ? `مصروفات ${egp(F.expenses)} + مرتبات ${egp(F.payroll)} (تقدير)` : undefined}
            badge={
              F?.expensesIncomplete ? { text: "غير مكتملة · incomplete", tone: "warn" } : undefined
            }
            onClick={() => onNavigate("expenses", "expenses")}
          />
          <Kpi
            ar="المرتجعات"
            en="Refunds + store credit"
            value={F ? F.moneyRefunded + F.storeCredit : undefined}
            note={F ? `رصيد متجر ${egp(F.storeCredit)}` : undefined}
            onClick={() => onNavigate("profit", "orders")}
          />
          <Kpi
            ar="الإلغاءات"
            en="Cancelled orders"
            value={null}
            missing={F ? `${F.cancelled} أوردر` : "…"}
            onClick={() => onNavigate("profit", "orders")}
          />
        </div>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            التحصيل حسب طريقة الدفع · Collections by method
          </CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Kpi
            ar="كاش (صافي الشحن)"
            en="Cash, net of shipping"
            value={C?.cod?.amount}
            note={C ? `${C.cod.orders} orders` : undefined}
            badge={{ text: "متحصّل", tone: "ok" }}
            onClick={() => onNavigate("cash", "paid")}
          />
          <Kpi
            ar="كاشير صافي"
            en="Kashier net"
            value={C?.kashier?.net_received}
            note={
              C
                ? `تأكيدك ${egp(C.kashier.owner_confirmed_net)} · بنك ${egp(C.kashier.bank_confirmed_net)}`
                : undefined
            }
            badge={{ text: "متحصّل", tone: "ok" }}
            onClick={() => onNavigate("cash", "paid")}
          />
          <Kpi
            ar="كاشير متوقع ومش متأكد"
            en="Kashier expected, unconfirmed"
            value={C?.kashier?.expected_unconfirmed?.net}
            note={C ? `${C.kashier.expected_unconfirmed.orders} orders · مش محسوب` : undefined}
            badge={{ text: "متوقع", tone: "info" }}
            onClick={() => onNavigate("cash", "kashier")}
          />
          <Kpi
            ar="متحصّل تاريخي (من غير تاريخ)"
            en="Owner-confirmed historical (undated)"
            value={C?.historical_owner_confirmed_undated?.amount}
            note={
              C
                ? `${C.historical_owner_confirmed_undated.orders} orders · برّه إجمالي الفترة`
                : undefined
            }
            badge={{ text: "تأكيدك", tone: "ok" }}
            onClick={() => onNavigate("cash", "paid")}
          />
        </CardContent>
      </Card>

      <div>
        <h3 className="mb-2 font-semibold">
          الأرصدة الحالية · Current balances{" "}
          <span className="text-xs font-normal text-muted-foreground">
            (as of today, not period totals)
          </span>
        </h3>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Kpi
            ar="الكاش والبنك المتاح"
            en="Available cash & bank"
            value={K?.verified_cash}
            missing={K && !hasCashAccounts ? "مش متسجل · not recorded" : undefined}
            onClick={() => onNavigate("cash", "cash")}
          />
          {Number(K?.cancelled_shipping_loss?.orders ?? 0) > 0 && (
            <Kpi
              ar="خسارة شحن الأوردرات الملغية"
              en="Cancelled Orders Shipping Loss"
              value={K?.cancelled_shipping_loss?.total}
              note={`${K.cancelled_shipping_loss.orders} orders · اتخصمت من الكاش`}
              onClick={() => onNavigate("cash", "cash")}
            />
          )}
          <Kpi
            ar="مستحقات بوسطة"
            en="Bosta owes (not cash yet)"
            value={K?.bosta?.bosta_owes_net}
            note={
              K?.bosta
                ? `${K.bosta.delivered_awaiting_orders} اتسلم ولسه ما اتحصلش · في الطريق ${Math.round(Number(K.bosta.in_transit_cod))}`
                : undefined
            }
            onClick={() => onNavigate("cash", "bosta")}
          />
          <Kpi
            ar="متوقع من شركات الشحن"
            en="Expected courier collections"
            value={K?.receivables?.cod_with_couriers}
            note={K ? `${K.receivables.cod_orders} orders · اتشحن ولسه متأرشفش` : undefined}
            onClick={() => onNavigate("cash", "cash")}
          />
          <Kpi
            ar="تحويلات كاشير جاية"
            en="Upcoming Kashier"
            value={kashier.data?.upcoming}
            note={kashier.data ? `${kashier.data.upcomingDays} payout day(s)` : undefined}
            badge={{ text: "متوقع", tone: "info" }}
            onClick={() => onNavigate("cash", "kashier")}
          />
          <Kpi
            ar="تحويلات كاشير متأخرة"
            en="Overdue Kashier"
            value={kashier.data?.overdue}
            note={kashier.data ? `${kashier.data.overdueDays} day(s) بعد 5 ديسمبر` : undefined}
            badge={kashier.data?.overdue ? { text: "متأخر", tone: "warn" } : undefined}
            onClick={() => onNavigate("cash", "kashier")}
          />
          <Kpi
            ar="قيمة المخزون (سعر الاستبدال)"
            en="Inventory, replacement cost"
            value={I?.replacement_value}
            note={I ? `${I.units_on_hand} units` : undefined}
            onClick={() => onNavigate("profit", "products")}
          />
          <Kpi
            ar="مستحق للموردين"
            en="Supplier balances"
            value={K?.payables?.total}
            missing={K && Number(K.payables.total) === 0 ? "مفيش مشتريات متسجلة" : undefined}
            onClick={() => onNavigate("cash", "cash")}
          />
        </div>
      </div>

      {charts ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {[
            { t: "المبيعات · Sales", a: "sales", b: "salesPrev" },
            { t: "مجمل الربح · Gross profit", a: "gp", b: "gpPrev" },
            { t: "التحصيل · Collections", a: "col", b: "colPrev" },
          ].map((c) => (
            <Card key={c.a}>
              <CardHeader className="pb-1">
                <CardTitle className="text-sm">
                  {c.t}{" "}
                  <span className="text-xs font-normal text-muted-foreground">
                    — current vs previous period
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={charts.data} margin={{ left: 0, right: 8, top: 4, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="k" fontSize={10} />
                    <YAxis fontSize={10} tickFormatter={short} width={40} />
                    <Tooltip formatter={(v: any) => egp(Number(v))} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Area
                      type="monotone"
                      dataKey={c.a}
                      name="Current"
                      stroke="hsl(var(--primary))"
                      fill="hsl(var(--primary))"
                      fillOpacity={0.15}
                    />
                    <Area
                      type="monotone"
                      dataKey={c.b}
                      name="Previous"
                      stroke="#94a3b8"
                      fill="#94a3b8"
                      fillOpacity={0.05}
                      strokeDasharray="4 3"
                    />
                    {c.a === "col" ? (
                      <Area
                        type="monotone"
                        dataKey="colExpected"
                        name="Kashier expected (unconfirmed)"
                        stroke="#0ea5e9"
                        fill="#0ea5e9"
                        fillOpacity={0.1}
                      />
                    ) : null}
                  </AreaChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          ))}
          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="text-sm">التدفق النقدي المسجل · Recorded cash flow</CardTitle>
            </CardHeader>
            <CardContent className="h-56">
              {charts.hasTx ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts.data}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="k" fontSize={10} />
                    <YAxis fontSize={10} tickFormatter={short} width={40} />
                    <Tooltip formatter={(v: any) => egp(Number(v))} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="cashIn" name="In" fill="#10b981" />
                    <Bar dataKey="cashOut" name="Out" fill="#ef4444" />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className="flex h-full items-center justify-center text-center text-sm text-muted-foreground">
                  مفيش حركات بنك/خزنة متسجلة في الفترة دي
                  <br />
                  No recorded bank/cash movements in this period
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      ) : (
        <div className="text-sm text-muted-foreground">…</div>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">أهم التنبيهات · Key alerts</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {alertList.map((a) => (
            <button
              key={a.code}
              type="button"
              onClick={() => onNavigate("audit", "alerts")}
              className="flex w-full flex-wrap items-center gap-2 rounded-md border p-2 text-start text-sm hover:bg-muted/50"
            >
              <Badge
                variant={
                  a.severity === "high"
                    ? "destructive"
                    : a.severity === "medium"
                      ? "default"
                      : "secondary"
                }
              >
                {a.severity}
              </Badge>
              <span className="font-medium">{a.title_ar}</span>
              <span className="text-xs text-muted-foreground">{a.title_en}</span>
              <span className="ms-auto text-xs">
                {a.count}
                {a.impact != null ? ` · ${egp(Number(a.impact))}` : ""}
              </span>
            </button>
          ))}
          {!alerts.isLoading && !alertList.length ? (
            <div className="text-sm text-muted-foreground">مفيش تنبيهات · No alerts</div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
