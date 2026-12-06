// المحصّل · Collected: money collected in the selected period.
// COD/other: each Shopify payment on its own date (refunds after payment on their date);
// Kashier: payout day (T+2 business days) net of fees.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { egp } from "@/lib/format";
import { cn } from "@/lib/utils";
import { usePeriod } from "./period-filter";
import { Chip, Empty, Note, Section, Stat } from "./fin-ui";

const db = supabase as any;
const CHANNELS = [
  { id: "all", label: "الكل" },
  { id: "cod", label: "COD" },
  { id: "kashier", label: "كاشير" },
  { id: "other", label: "تاني" },
];
const STATUS: Record<string, string> = {
  owner_confirmed: "بتأكيدك",
  bank_confirmed: "اتأكد من البنك",
  expected_unconfirmed: "متوقع",
  reported_missing: "ناقص",
};

export function OrdersPaidTab() {
  const period = usePeriod();
  const [channel, setChannel] = useState("all");
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(40);
  const sum = useQuery({
    queryKey: ["collections", period.from, period.to],
    queryFn: async () => {
      const { data, error } = await db.rpc("fin_collections_summary", {
        p_from: period.from,
        p_to: period.to,
      });
      if (error) throw new Error(error.message);
      return data;
    },
  });
  const rows = useQuery({
    queryKey: ["collections-rows", period.from, period.to],
    queryFn: async () => {
      const { data, error } = await db
        .from("fin_collections")
        .select("*")
        .gte("collected_date", period.from)
        .lte("collected_date", period.to)
        .order("collected_date", { ascending: false })
        .limit(2000);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const S = sum.data as any;
  const list = useMemo(
    () =>
      (rows.data ?? []).filter(
        (r: any) =>
          (channel === "all" || r.channel === channel) &&
          (!q || String(r.order_number).includes(q.trim())),
      ),
    [rows.data, channel, q],
  );

  const alerts = [
    Number(S?.kashier?.expected_unconfirmed?.net) > 0 && (
      <Chip key="u" tone="warn">
        كاشير متوقع ومش متأكد {egp(Number(S.kashier.expected_unconfirmed.net))} ·{" "}
        {S.kashier.expected_unconfirmed.orders} أوردر
      </Chip>
    ),
    Number(S?.kashier?.reported_missing?.net) > 0 && (
      <Chip key="m" tone="bad">
        كاشير ناقص {egp(Number(S.kashier.reported_missing.net))}
      </Chip>
    ),
    Number(S?.payments?.refunds_paid_out) > 0 && (
      <Chip key="r">مرتجعات اتدفعت {egp(Number(S.payments.refunds_paid_out))}</Chip>
    ),
    Number(S?.cod_orders_without_shipping_cost) > 0 && (
      <Chip key="s" tone="warn">
        {S.cod_orders_without_shipping_cost} أوردر COD من غير مصاريف شحن مسجلة
      </Chip>
    ),
    Number(S?.payments?.additional_payments_on_earlier_orders) > 0 && (
      <Chip key="a">
        {S.payments.additional_payments_on_earlier_orders} دفعة إضافية بعد تعديل أوردر
      </Chip>
    ),
  ].filter(Boolean);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <Stat
          big
          label="صافي المحصّل · Net collected"
          value={S?.total_collected}
          tone="good"
          hint={S ? `${S.orders} أوردر · ${period.from} → ${period.to}` : undefined}
        />
        <Stat label="إجمالي اللي اتدفع · Gross" value={S?.gross_collected} />
        <Stat
          label="مصاريف شحن اتخصمت"
          value={S?.shipping_deducted}
          hint="المسجلة على كل أوردر COD"
        />
        <Stat label="رسوم كاشير" value={S?.kashier_fees} hint="2.2٪ + ضريبة + 5 ج/تحويل" />
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Stat
          label="COD صافي"
          value={S?.cod?.amount}
          hint={S ? `${S.cod.orders} أوردر` : undefined}
        />
        <Stat
          label="كاشير صافي"
          value={S?.kashier?.net_received}
          hint={S ? `${S.kashier.orders} أوردر` : undefined}
        />
        <Stat
          label="طرق تانية"
          value={S?.other?.amount}
          hint={S ? `${S.other.orders} أوردر` : undefined}
        />
      </div>

      {alerts.length ? <div className="flex flex-wrap gap-2">{alerts}</div> : null}

      <Section
        title="الحركات · Collections"
        subtitle={`${list.length} حركة`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border p-0.5">
              {CHANNELS.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setChannel(c.id)}
                  className={cn(
                    "rounded-md px-3 py-1 text-xs",
                    channel === c.id
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <Input
              className="h-8 w-32"
              placeholder="رقم الأوردر"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
        }
      >
        {!list.length ? (
          <Empty>مفيش تحصيلات في الفترة دي</Empty>
        ) : (
          <div className="divide-y rounded-xl border">
            {list.slice(0, shown).map((r: any, i: number) => (
              <div
                key={`${r.basis}-${r.order_id}-${i}`}
                className="flex items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    {r.order_number}
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                      {r.channel === "kashier" ? "كاشير" : r.channel === "cod" ? "COD" : "تاني"}
                    </span>
                    {r.basis === "refund" ? (
                      <span className="text-[10px] text-destructive">مرتجع</span>
                    ) : null}
                    {STATUS[r.collection_status] ? (
                      <span className="text-[10px] text-muted-foreground">
                        {STATUS[r.collection_status]}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {r.collected_date} · أوردر {r.order_date}
                    {Number(r.gross) !== Number(r.net) ? ` · إجمالي ${egp(Number(r.gross))}` : ""}
                    {Number(r.shipping) ? ` − شحن ${egp(Number(r.shipping))}` : ""}
                    {Number(r.fees) ? ` − رسوم ${egp(Number(r.fees))}` : ""}
                  </div>
                </div>
                <div
                  className={cn(
                    "shrink-0 text-sm font-semibold tabular-nums",
                    Number(r.net) < 0 && "text-destructive",
                  )}
                >
                  {egp(Number(r.net))}
                </div>
              </div>
            ))}
          </div>
        )}
        {list.length > shown ? (
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            onClick={() => setShown(shown + 60)}
          >
            عرض المزيد
          </Button>
        ) : null}
      </Section>

      <Note>
        <p>
          • كاش عند الاستلام وغيره: كل دفعة بتتحسب في يوم ما اتسجلت في شوبيفاي. لو الأوردر اتعدل
          واتدفع فرق، الفرق بيتحسب في يومه، والمرتجع المدفوع بيتخصم في يومه.
        </p>
        <p>
          • إلغاء الأرشيف أو تعديل الأوردر مش بيغيّر تاريخ التحصيل الأصلي. الأوردر اللي ملهوش دفعة
          متسجلة بيتحسب في أول يوم اتأرشف فيه.
        </p>
        <p>
          • كاشير: يوم التحويل (بعد يومين شغل من الأوردر)، بعد خصم 2.2٪ + 14٪ ضريبة و5 ج لكل تحويل.
          لحد 5 ديسمبر 2026 بتأكيدك، وبعدها بالإيداع المتسجل.
        </p>
        {S?.historical_owner_confirmed_undated?.orders ? (
          <p>
            • متحصّل تاريخي من غير تاريخ (بتأكيدك):{" "}
            {egp(Number(S.historical_owner_confirmed_undated.amount))} ·{" "}
            {S.historical_owner_confirmed_undated.orders} أوردر — مش داخل في إجمالي أي فترة.
          </p>
        ) : null}
      </Note>
    </div>
  );
}
