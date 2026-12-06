// Phase 03: alerts, forecast + scenarios, and product / inventory intelligence.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { egp } from "@/lib/format";
import { getAlerts, getCashPosition, getForecast, getProductPerformance } from "@/lib/cfo-data";

const sev = { high: "destructive", medium: "default", low: "secondary" } as const;
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function InsightsTab({ part = "all" }: { part?: "all" | "alerts" | "products" } = {}) {
  const alerts = useQuery({ queryKey: ["cfo-alerts"], queryFn: () => getAlerts(supabase) });
  const fc = useQuery({ queryKey: ["cfo-forecast"], queryFn: () => getForecast(supabase, 3) });
  const pos = useQuery({ queryKey: ["cfo-cash", "pos"], queryFn: () => getCashPosition(supabase) });
  const [from, setFrom] = useState(iso(new Date(Date.now() - 90 * 864e5)));
  const [to, setTo] = useState(iso(new Date()));
  const pp = useQuery({
    queryKey: ["cfo-pp", from, to],
    queryFn: () => getProductPerformance(supabase, from, to),
  });
  const [group, setGroup] = useState<"sku" | "product" | "category" | "size" | "color">("product");
  const [buy, setBuy] = useState("");
  const [disc, setDisc] = useState("");

  const rows = useMemo(() => {
    const m = new Map<string, any>();
    for (const r of (pp.data ?? []) as any[]) {
      const k = (group === "sku" ? r.sku : r[group]) || "—";
      const a = m.get(k) ?? {
        key: k,
        units: 0,
        revenue: 0,
        cogs: 0,
        gross_profit: 0,
        contribution: 0,
        stock: 0,
        reorder: 0,
        units_90d: 0,
        on_hand: 0,
        q: new Set(),
      };
      a.units += +r.units;
      a.revenue += +r.revenue;
      a.cogs += +r.cogs;
      a.gross_profit += +r.gross_profit;
      a.contribution += +r.contribution;
      a.stock += +r.stock_value_replacement;
      a.reorder += +r.suggested_reorder;
      a.units_90d += +r.units_90d;
      a.on_hand += +(r.on_hand ?? 0);
      a.q.add(r.cost_quality);
      m.set(k, a);
    }
    return [...m.values()].sort((a, b) => b.contribution - a.contribution);
  }, [pp.data, group]);

  const F = fc.data as any;
  const P = pos.data as any;
  const buyNum = Number(buy) || 0;
  const cashAfter = P
    ? Number(P.verified_cash) -
      buyNum -
      Number(P.payables?.due_30_days ?? 0) -
      Number(P.monthly_commitments?.avg_recorded_expenses ?? 0) -
      Number(P.monthly_commitments?.payroll ?? 0)
    : null;
  const d = (Number(disc) || 0) / 100;
  const pm = F?.per_month;
  const discProfit = pm ? pm.sales * (1 - d) - pm.cogs : null; // same units, lower price (scenario)

  return (
    <div className="space-y-4">
      {part !== "products" ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Alerts · تنبيهات</CardTitle>
              <CardDescription>Computed on demand from recorded data. Read-only.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {(alerts.data ?? []).map((a: any) => (
                <div
                  key={a.code}
                  className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm"
                >
                  <Badge variant={sev[a.severity as keyof typeof sev] ?? "secondary"}>
                    {a.severity}
                  </Badge>
                  <span className="font-medium">{a.title_ar}</span>
                  <span className="text-muted-foreground">· {a.title_en}</span>
                  <span className="ml-auto">
                    {a.count}
                    {a.impact != null ? ` · ${egp(Number(a.impact))}` : ""}
                  </span>
                </div>
              ))}
              {alerts.isLoading ? <div className="text-sm text-muted-foreground">…</div> : null}
              {alerts.error ? (
                <div className="text-sm text-destructive">
                  {String((alerts.error as Error).message)}
                </div>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>
                Forecast · توقعات <Badge variant="secondary">forecast</Badge>
              </CardTitle>
              <CardDescription>
                {F?.method}. {(F?.warnings ?? []).filter(Boolean).join(" · ")}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
              {pm
                ? [
                    ["Sales / month · مبيعات", pm.sales],
                    ["Gross profit · مجمل الربح", pm.gross_profit],
                    ["Contribution · بعد الشحن والرسوم", pm.contribution],
                    ["Operating profit · ربح تشغيلي", pm.operating_profit],
                    ["Expected collections now · تحصيلات متوقعة", F.expected_collections_now],
                    ["Stock to buy (60 days) · مشتريات مطلوبة", F.inventory_needed_60_days],
                  ].map(([l, v]) => (
                    <div key={l as string} className="rounded-md border p-3">
                      <div className="text-xs text-muted-foreground">{l}</div>
                      <div className="font-semibold">{egp(Number(v))}</div>
                    </div>
                  ))
                : null}
              <div className="rounded-md border p-3 col-span-2 space-y-1">
                <div className="text-xs text-muted-foreground">
                  Purchase scenario · لو اشتريت بضاعة بـ
                </div>
                <Input
                  type="number"
                  placeholder="EGP"
                  value={buy}
                  onChange={(e) => setBuy(e.target.value)}
                />
                {buy ? (
                  <div>
                    {P?.accounts?.length ? (
                      <>
                        Cash left after 30-day obligations: <b>{egp(cashAfter ?? 0)}</b>{" "}
                        {cashAfter != null && cashAfter < 0 ? (
                          <Badge variant="destructive">shortage</Badge>
                        ) : null}
                      </>
                    ) : (
                      "Record your accounts' opening balances first: no verified cash yet."
                    )}
                  </div>
                ) : null}
              </div>
              <div className="rounded-md border p-3 col-span-2 space-y-1">
                <div className="text-xs text-muted-foreground">
                  Discount scenario · لو عملت خصم ٪ (same units)
                </div>
                <Input
                  type="number"
                  placeholder="%"
                  value={disc}
                  onChange={(e) => setDisc(e.target.value)}
                />
                {disc && pm ? (
                  <div>
                    Gross profit/month: <b>{egp(discProfit ?? 0)}</b> vs {egp(pm.gross_profit)} ·
                    break-even needs{" "}
                    {pm.gross_profit > 0 && discProfit != null && discProfit > 0
                      ? `${Math.round((pm.gross_profit / discProfit - 1) * 100)}% more units`
                      : "—"}
                  </div>
                ) : null}
              </div>
            </CardContent>
          </Card>
        </>
      ) : null}
      {part !== "alerts" ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Products & inventory · المنتجات والمخزون</CardTitle>
              <CardDescription>
                Cost = recorded historical cost per sale. Stock value = replacement value (current
                cost), not purchase cost. Reorder = 60 days of the last-90-day sales pace.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="flex flex-wrap gap-2 items-center">
                <Input
                  type="date"
                  className="w-40"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                />
                <Input
                  type="date"
                  className="w-40"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
                <select
                  className="h-9 rounded-md border px-2 text-sm"
                  value={group}
                  onChange={(e) => setGroup(e.target.value as any)}
                >
                  {["product", "sku", "category", "size", "color"].map((g) => (
                    <option key={g}>{g}</option>
                  ))}
                </select>
              </div>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      {[
                        "",
                        "Units",
                        "Revenue",
                        "Gross profit",
                        "Margin",
                        "Contribution",
                        "On hand",
                        "Stock value",
                        "Days cover",
                        "Reorder",
                      ].map((h) => (
                        <TableHead key={h}>{h}</TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((r) => (
                      <TableRow key={r.key}>
                        <TableCell className="max-w-[220px] truncate">
                          {r.key}
                          {r.q.has("missing") ? (
                            <Badge variant="destructive" className="ml-1">
                              cost missing
                            </Badge>
                          ) : r.q.has("estimated") ? (
                            <Badge variant="secondary" className="ml-1">
                              est.
                            </Badge>
                          ) : null}
                        </TableCell>
                        <TableCell>{r.units}</TableCell>
                        <TableCell>{egp(r.revenue)}</TableCell>
                        <TableCell>{egp(r.gross_profit)}</TableCell>
                        <TableCell>
                          {r.revenue
                            ? `${Math.round((r.gross_profit / r.revenue) * 1000) / 10}%`
                            : "—"}
                        </TableCell>
                        <TableCell>{egp(r.contribution)}</TableCell>
                        <TableCell>{r.on_hand}</TableCell>
                        <TableCell>{egp(r.stock)}</TableCell>
                        <TableCell>
                          {r.units_90d ? Math.round(r.on_hand / (r.units_90d / 90)) : "∞"}
                        </TableCell>
                        <TableCell>{r.reorder || ""}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}
