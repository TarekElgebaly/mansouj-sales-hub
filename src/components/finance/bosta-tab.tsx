// Bosta · بوسطة (owner's final rules 2026-12-10):
//   A. المستحقات — delivered COD orders Bosta still owes (COD − actual fees), not cash yet
//   B. التحويلات — Bosta transfers with the full reconciliation; the owner confirms the ACTUAL
//      bank amount (one cash movement) and linked entries settle shipping already deducted /
//      COD already counted by the Shopify archive rule
//   C. أوردرات بدون تحصيل — zero-COD orders (paid to Mansouj directly): collected by archive as
//      before; only their Bosta fee is tracked until a transfer deducts it
//   D. مصاريف الشحن — every Bosta fee, once
// Finance users only (RLS + SECURITY DEFINER functions that check can_finance).
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { BOSTA_STATES } from "@/lib/bosta";
import { Chip, Empty, Note, Section, Stat } from "./fin-ui";
import { usePeriod } from "./period-filter";

const db = supabase as any;
// money here is reconciled to the piastre, so show it (the shared egp() rounds to pounds)
const egp = (v: number | null | undefined) =>
  new Intl.NumberFormat("en-EG", {
    style: "currency",
    currency: "EGP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(v ?? 0));
const cairoToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
const sel = "h-9 w-full rounded-md border bg-background px-2 text-sm";
const n = (v: any) => Number(v ?? 0);
const trackingUrl = (t: string) =>
  `https://bosta.co/tracking-shipments?shipment-number=${encodeURIComponent(t)}`;
type Tone = "default" | "warn" | "bad" | "good";

const COD_STATUS: Record<string, { t: string; tone: Tone }> = {
  estimated: { t: "تقديري", tone: "warn" },
  pending: { t: "في انتظار التحصيل", tone: "default" },
  received: { t: "تم التحصيل", tone: "good" },
  matched: { t: "مطابق", tone: "good" },
  discrepancy: { t: "يوجد فرق", tone: "bad" },
};
const TRANSFER_STATUS: Record<string, { t: string; tone: Tone }> = {
  pending: { t: "مستني تأكيد الاستلام", tone: "warn" },
  partial: { t: "جزء منه اتأكد", tone: "warn" },
  received: { t: "اتأكد (رسوم تقديرية)", tone: "good" },
  matched: { t: "مطابق", tone: "good" },
  discrepancy: { t: "يوجد فرق", tone: "bad" },
  closed_baseline: { t: "مقفول · رصيد افتتاحي", tone: "default" },
};
const EXPENSE_STATUS: Record<string, { t: string; tone: Tone }> = {
  awaiting: { t: "مستني التسوية", tone: "default" },
  recorded: { t: "متسجل · مستني التسوية", tone: "default" },
  settled: { t: "اتسوّى في تحويل", tone: "good" },
  reconciled: { t: "اتطابق", tone: "good" },
  investigate: { t: "محتاج مراجعة", tone: "bad" },
  closed_baseline: { t: "مقفول · رصيد افتتاحي", tone: "default" },
};
const SETTLE: Record<string, string> = {
  awaiting: "بوسطة لسه ما خصمتهاش",
  in_transfer: "في تحويل لسه ما اتأكدش",
  settled: "اتخصمت في تحويل متأكد",
};
const CAT: Record<string, string> = {
  cod: "بتحصيل",
  zero_cod: "بدون تحصيل",
  returned: "مرتجع/مرفوض",
};
const FEE_LABEL: Record<string, string> = {
  shipping_fees: "شحن",
  collection_fees: "تحصيل",
  cod_fees: "COD",
  vat: "ضريبة",
  insurance_fees: "تأمين",
  expedite_fees: "تحويل تاني يوم",
  opening_package_fees: "فتح الشحنة",
  testing_package_fees: "تجربة",
  fulfillment_fees: "تجهيز",
  flex_ship_fees: "Flex",
  pos_fees: "POS",
  zero_discount_fees: "Zero",
  promotion_discount_amount: "خصم",
  rto_discount: "خصم مرتجع",
  bundle_discount: "خصم باقة",
};
const payLabel = (g: string | null) =>
  !g ? "—" : /kashier/i.test(g) ? "كاشير" : /cash on delivery|cod/i.test(g) ? "COD / مباشر" : g;

async function api(path: string, body: unknown) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("سجّل دخول تاني");
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
  return json;
}

type Target = { payout?: any; trackings?: string[]; label: string; expected: number };
const SOURCE: Record<string, string> = {
  bosta_api: "من بوسطة تلقائي",
  bosta_dashboard_verified: "إيصال بوسطة متراجع",
  manual_from_bosta_receipt: "متكتب من إيصال بوسطة",
};

function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: any }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "rounded-full border px-3 py-1 text-xs",
        on && "border-primary bg-primary text-primary-foreground",
      )}
    >
      {children}
    </button>
  );
}

export function BostaTab() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["cfo-cash"] });
  const { from: pFrom, to: pTo, label: pLabel } = usePeriod();
  const summary = useQuery({
    queryKey: ["cfo-cash", "bosta", "summary", pFrom, pTo],
    queryFn: async () =>
      (await db.rpc("bosta_collections_summary", { p_from: pFrom, p_to: pTo })).data,
  });
  const lines = useQuery({
    queryKey: ["cfo-cash", "bosta", "lines"],
    queryFn: async () =>
      (
        await db
          .from("bosta_collection_lines")
          .select("*")
          .neq("scope", "not_picked")
          .or("scope.neq.previous,cashout_ref.not.is.null")
          .order("terminal_at", { ascending: false, nullsFirst: true })
          .limit(600)
      ).data ?? [],
  });
  const payouts = useQuery({
    queryKey: ["cfo-cash", "bosta", "payouts"],
    queryFn: async () =>
      (
        await db
          .from("bosta_payout_summary")
          .select("*")
          .order("payout_date", { ascending: false, nullsFirst: true })
          .limit(40)
      ).data ?? [],
  });
  const pickups = useQuery({
    queryKey: ["cfo-cash", "bosta", "pickups"],
    queryFn: async () =>
      (
        await db
          .from("expenses")
          .select("id,expense_date,amount,bosta_payout_ref,paid_from_account_id,description")
          .eq("subcategory", "Bosta Pickup Fees")
          .order("expense_date", { ascending: false })
          .limit(60)
      ).data ?? [],
  });
  const [recordingPickup, setRecordingPickup] = useState(false);
  const baseline = useQuery({
    queryKey: ["cfo-cash", "bosta", "baseline"],
    queryFn: async () =>
      ((await db.from("bosta_settings").select("baseline_at").maybeSingle()).data?.baseline_at ??
        null) as string | null,
  });
  const receipts = useQuery({
    queryKey: ["cfo-cash", "bosta", "receipts"],
    queryFn: async () =>
      (
        await db
          .from("bosta_receipt_summary")
          .select("*")
          .order("received_date", { ascending: false })
          .limit(40)
      ).data ?? [],
  });

  const [codFilter, setCodFilter] = useState("open");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState<Target | null>(null);
  const [voiding, setVoiding] = useState<any>(null);
  const [reporting, setReporting] = useState<any>(null);
  const [syncing, setSyncing] = useState(false);

  const S = summary.data as any;
  const C = S?.current;
  const P = S?.period;
  const all = (lines.data ?? []) as any[];
  const inDates = (l: any) =>
    (!from || (l.terminal_date ?? "") >= from) && (!to || (l.terminal_date ?? "") <= to);
  const codLines = all.filter(
    (l) =>
      l.scope === "workflow" &&
      l.category === "cod" &&
      inDates(l) &&
      (codFilter === "all" ||
        (codFilter === "open" ? !l.receipt_id : l.collection_status === codFilter)),
  );
  const zeroLines = all.filter(
    (l) => l.scope === "workflow" && l.category === "zero_cod" && inDates(l),
  );
  const expenseLines = all.filter(
    (l) =>
      l.in_window &&
      ["workflow", "collected_earlier"].includes(l.scope) &&
      ["cod", "zero_cod", "returned"].includes(l.category) &&
      inDates(l),
  );
  const unmatched = all.filter((l) => l.scope === "unmatched");
  const transit = all.filter((l) => l.scope === "in_transit");
  const pickedLines = all.filter((l) => picked.has(l.tracking_number));
  const pickedNet = pickedLines.reduce((s, l) => s + n(l.expected_net), 0);
  const toggle = (t: string) =>
    setPicked((x) => {
      const y = new Set(x);
      if (y.has(t)) y.delete(t);
      else y.add(t);
      return y;
    });
  const pickBox = (l: any) => (
    <input
      type="checkbox"
      aria-label={`اختار ${l.order_number}`}
      className="mt-3 h-5 w-5 shrink-0"
      disabled={!!l.receipt_id || !l.order_id}
      checked={picked.has(l.tracking_number)}
      onChange={() => toggle(l.tracking_number)}
    />
  );

  const sync = async () => {
    setSyncing(true);
    try {
      const r = await api("/api/bosta/manage", { action: "collections_sync" });
      toast.success(
        `اتحدّث: ${r.discovered ?? 0} شحنة · ${r.linked ?? 0} اتربطت · ${r.ambiguous ?? 0} محتاجة تحديد`,
      );
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSyncing(false);
    }
  };
  const lastSync = S?.last_sync;

  return (
    <div className="space-y-8 pb-24">
      <div className="space-y-2">
        <div className="text-xs font-medium text-muted-foreground">
          الأرصدة دلوقتي · Current balances
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat
            big
            label="مستحقات بوسطة · Bosta owes"
            value={C?.outstanding_cod_net}
            tone="good"
            hint={
              C
                ? `${C.outstanding_cod_orders} أوردر بتحصيل اتسلم · مش محسوب في الكاش${C.outstanding_cod_estimated_fees ? ` · ${C.outstanding_cod_estimated_fees} رسومها تقديرية` : ""}`
                : undefined
            }
          />
          <Stat
            label="أوردرات COD مستنية التحصيل"
            value={C?.outstanding_cod_gross}
            hint={C ? `${C.outstanding_cod_orders} أوردر · قيمة التحصيل` : undefined}
          />
          <Stat
            label="التحويلات المتأكدة"
            value={C?.confirmed_transfers_total}
            tone="good"
            hint={C ? `${C.confirmed_transfers} تحويل` : undefined}
          />
          <Stat
            label="رسوم شحن لسه هتتخصم"
            value={C?.outstanding_shipping_fees}
            tone="muted"
            hint={
              C
                ? `${C.outstanding_shipping_fee_orders} شحنة بدون تحصيل/مرتجع${n(C.outstanding_fees_already_deducted_in_cash) ? ` · منها ${egp(n(C.outstanding_fees_already_deducted_in_cash))} متسجلة في الكاش` : ""}`
                : undefined
            }
          />
          <Stat
            label="فروق تحويلات مفتوحة"
            value={C?.discrepancy_amount}
            tone={C?.discrepancies ? "bad" : "muted"}
            hint={C ? `${C.discrepancies} تحويل` : undefined}
          />
          <Stat
            label="COD في الطريق"
            value={C?.in_transit_cod}
            tone="muted"
            hint={C ? `${C.in_transit_orders} شحنة اتشالت ولسه ما اتسلمتش` : undefined}
          />
        </div>
        <div className="pt-2 text-xs font-medium text-muted-foreground">
          إحصائيات الفترة · {pLabel}
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat
            label="إجمالي مصاريف شحن بوسطة"
            value={P?.shipping_expenses}
            hint={
              P
                ? `${P.estimated_fee_shipments ? `${P.estimated_fee_shipments} تقديري · ` : ""}رسوم أخرى ${egp(n(P.other_bosta_charges))}`
                : undefined
            }
          />
          <Stat
            label="متوسط الشحن للأوردر المتسلم"
            value={P?.avg_shipping_per_delivered}
            hint={P ? `${P.delivered_orders} أوردر` : undefined}
          />
          <Stat
            label="مصاريف المرتجع والمرفوض"
            value={P?.returned_refused_expenses}
            tone="muted"
            hint={P ? `${P.returned_refused_shipments} شحنة` : undefined}
          />
          <Stat label="اتحوّل من بوسطة في الفترة" value={P?.received} tone="muted" />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {lastSync?.at
            ? `آخر تحديث من بوسطة: ${new Date(lastSync.at).toLocaleString("ar-EG", { timeZone: "Africa/Cairo" })}`
            : "لسه ما اتعملش تحديث من بوسطة"}
        </span>
        <Button size="sm" variant="outline" disabled={syncing} onClick={sync}>
          {syncing ? "بيحدّث…" : "حدّث من بوسطة"}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground">تاريخ التسليم من</span>
        <Input
          type="date"
          className="h-8 w-36"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <span className="text-muted-foreground">لحد</span>
        <Input
          type="date"
          className="h-8 w-36"
          value={to}
          onChange={(e) => setTo(e.target.value)}
        />
        {from || to ? (
          <Button
            size="sm"
            variant="ghost"
            className="h-8 text-xs"
            onClick={() => (setFrom(""), setTo(""))}
          >
            مسح
          </Button>
        ) : null}
      </div>

      {baseline.data ? (
        <div className="rounded-lg border border-sky-300 bg-sky-50 p-2 text-xs text-sky-900 dark:bg-sky-950 dark:text-sky-100">
          بداية جديدة لبوسطة من{" "}
          {new Date(baseline.data).toLocaleString("ar-EG", { timeZone: "Africa/Cairo" })}: كل
          العمليات اللي قبلها اتقفلت كرصيد افتتاحي بموافقة المالك (مش متسجلة كتحصيل أو دفع)،
          والشحنات اللي تتسلم بعدها بتمشي على القواعد الجديدة.
        </div>
      ) : null}

      {unmatched.length ? (
        <Section
          title="شحنات محتاجة تحديد الأوردر"
          subtitle="الأدلة مش كفاية (نفس العميل عنده كذا أوردر) — اكتب رقم الأوردر وهنتأكد من الموبايل قبل الربط"
        >
          <div className="divide-y rounded-xl border">
            {unmatched.map((l) => (
              <UnmatchedRow key={l.tracking_number} line={l} onDone={refresh} />
            ))}
          </div>
        </Section>
      ) : null}

      {/* A */}
      <Section
        title="أ · المستحقات · Outstanding collections"
        subtitle="أوردرات COD اتسلمت وبوسطة لسه ما حوّلتش فلوسها أو لسه ما أكدتش استلامها — مش كاش"
      >
        <div className="flex flex-wrap gap-2">
          {[
            ["open", "لسه ما اتحصلش"],
            ["estimated", "تقديري"],
            ["pending", "في انتظار التحصيل"],
            ["received", "تم التحصيل"],
            ["matched", "مطابق"],
            ["discrepancy", "يوجد فرق"],
            ["all", "الكل"],
          ].map(([id, t]) => (
            <Toggle key={id} on={codFilter === id} onClick={() => setCodFilter(id)}>
              {t}
            </Toggle>
          ))}
        </div>
        {C ? (
          <div className="text-xs text-muted-foreground">
            الإجمالي المستحق {egp(n(C.outstanding_cod_net))} · {C.outstanding_cod_orders} أوردر
          </div>
        ) : null}
        {!codLines.length ? (
          <Empty>مفيش أوردرات COD هنا</Empty>
        ) : (
          <div className="space-y-2">
            {codLines.map((l) => (
              <div key={l.tracking_number} className="flex items-start gap-2">
                {pickBox(l)}
                <div className="min-w-0 flex-1">
                  <LineCard l={l} />
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>

      {/* B */}
      <Section
        title="ب · التحويلات · Transfers"
        subtitle="زي ما بوسطة حوّلتها فعلاً. التأكيد بيسجل المبلغ اللي وصل البنك بالظبط + تسويات مربوطة بقيود موجودة"
      >
        {!(payouts.data ?? []).length ? (
          <Empty>
            لسه مفيش تحويلات فيها شحنات من 9 ديسمبر. ممكن تختار شحنات من الأقسام وتعمل تحويل يدوي.
          </Empty>
        ) : (
          <div className="divide-y rounded-xl border">
            {(payouts.data as any[]).map((p) => {
              const st = TRANSFER_STATUS[p.status] ?? { t: p.status, tone: "default" as Tone };
              const isOpen = open.has(p.reference);
              const items = all.filter((l) => l.cashout_ref === p.reference);
              const canConfirm = p.status === "pending" && !p.unmatched_lines;
              const hasReport = p.reported_amount != null;
              return (
                <div key={p.reference} className="px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <button
                      className="text-start"
                      onClick={() =>
                        setOpen((x) => {
                          const y = new Set(x);
                          if (y.has(p.reference)) y.delete(p.reference);
                          else y.add(p.reference);
                          return y;
                        })
                      }
                    >
                      <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        {isOpen ? "▾" : "▸"} <span className="font-mono">{p.reference}</span>
                        {p.payout_date ? (
                          <span className="text-xs text-muted-foreground">{p.payout_date}</span>
                        ) : null}
                        <Chip tone={st.tone}>{st.t}</Chip>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {p.cod_orders} أوردر بتحصيل · تحصيل {egp(n(p.gross_cod))} − رسومهم{" "}
                        {egp(n(p.fees_cod))} − رسوم أوردرات تانية {egp(n(p.fees_other))}
                        {p.unmatched_lines ? ` · ${p.unmatched_lines} شحنة محتاجة تحديد` : ""}
                      </div>
                      {p.status === "pending" ? (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {p.ready_to_confirm ? (
                            <Chip tone="good">جاهز للتأكيد · كل الأرقام من بوسطة</Chip>
                          ) : !hasReport ? (
                            <Chip tone="warn">مبلغ التحويل من بوسطة لسه مش متاح</Chip>
                          ) : (
                            <>
                              {!p.report_shipments_complete ? (
                                <Chip tone="warn">إيصال بوسطة فيه شحنات مش ظاهرة هنا</Chip>
                              ) : null}
                              {Math.abs(n(p.reported_gap)) >= 0.5 ? (
                                <Chip tone="bad">فرق مع إيصال بوسطة {egp(n(p.reported_gap))}</Chip>
                              ) : null}
                              {!p.fees_final ? <Chip tone="warn">فيه رسوم تقديرية</Chip> : null}
                            </>
                          )}
                        </div>
                      ) : null}
                    </button>
                    <div className="flex items-center gap-2">
                      <div className="text-end">
                        <div className="text-sm font-semibold tabular-nums">
                          {egp(n(hasReport ? p.reported_amount : p.expected_after_charges))}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {hasReport ? "بوسطة حوّلت" : "المتوقع (من الشحنات)"}
                        </div>
                      </div>
                      {canConfirm ? (
                        <Button
                          size="sm"
                          className="h-8 text-xs"
                          onClick={() =>
                            setTarget({
                              payout: p,
                              label: p.reference,
                              expected: n(hasReport ? p.reported_amount : p.expected_after_charges),
                            })
                          }
                        >
                          تأكيد استلام التحويل
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {p.status === "pending" && !hasReport ? (
                    <div className="mt-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={() => setReporting(p)}
                      >
                        إدخال أرقام إيصال بوسطة
                      </Button>
                    </div>
                  ) : null}
                  <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
                    {hasReport ? (
                      <>
                        <Mini k="بوسطة: تحويل" v={p.reported_amount} />
                        <Mini k="بوسطة: بيك أب ورسوم أخرى" v={p.reported_charges_net} />
                      </>
                    ) : null}
                    <Mini k="رسوم شحن الأوردرات" v={n(p.fees_cod) + n(p.fees_other)} />
                    <Mini k="رسوم متخصمة قبل كده" v={p.previously_deducted} />
                    <Mini k="تحصيل متسجل قبل كده" v={p.previously_collected} />
                    <Mini k="تسوية" v={p.reconciliation_adjustment} />
                    <Mini k="إنت أكدت" v={p.received_amount} />
                    {p.received_amount == null ? (
                      <Mini
                        k="الأثر المتوقع على الرصيد"
                        v={
                          n(hasReport ? p.reported_amount : p.expected_after_charges) +
                          n(p.reconciliation_adjustment)
                        }
                      />
                    ) : null}
                    {p.received_amount != null ? (
                      <>
                        <Mini k="رسوم أخرى" v={p.other_charges} />
                        <Mini k="أثر على الرصيد" v={p.balance_impact} />
                        <Mini k="فرق" v={p.difference} bad={Math.abs(n(p.difference)) >= 0.5} />
                      </>
                    ) : null}
                  </div>
                  {isOpen ? (
                    <div className="mt-3 space-y-2">
                      {items.map((l) => (
                        <LineCard key={l.tracking_number} l={l} compact />
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
        {(receipts.data ?? []).length ? (
          <details className="rounded-lg border px-3 py-2 text-sm">
            <summary className="cursor-pointer text-xs text-muted-foreground">
              سجل التأكيدات ({(receipts.data as any[]).length})
            </summary>
            <div className="mt-2 divide-y">
              {(receipts.data as any[]).map((r) => (
                <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className={cn("text-xs", r.voided_at && "opacity-60")}>
                    <div className="text-sm font-medium">
                      {r.received_date} · {egp(n(r.received_amount))} ·{" "}
                      {r.payout_ref ?? "تحويل يدوي"}
                    </div>
                    {r.orders} شحنة · {r.account_name} · تسوية رسوم +{egp(n(r.previously_deducted))}{" "}
                    · تحصيل متسجل −{egp(n(r.previously_collected))}
                    {n(r.other_charges) ? ` · رسوم أخرى ${egp(n(r.other_charges))}` : ""}
                    {Math.abs(n(r.difference)) >= 0.5 && !r.voided_at
                      ? ` · فرق ${egp(n(r.difference))}`
                      : ""}
                    {` · ${r.confirmed_by_name ?? ""}`}
                    {r.voided_at ? ` · اتلغى: ${r.void_reason}` : ""}
                  </div>
                  {!r.voided_at ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs"
                      onClick={() => setVoiding(r)}
                    >
                      إلغاء التأكيد
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          </details>
        ) : null}
      </Section>

      {/* C */}
      <Section
        title="ج · أوردرات بدون تحصيل · Zero COD"
        subtitle="العميل دفع لمنسوج مباشرة (InstaPay/كاشير). التحصيل بالأرشيف في شوبيفاي زي ما هو — مفيش تأكيد استلام. اللي بيتتابع هنا رسوم بوسطة بس"
      >
        {!zeroLines.length ? (
          <Empty>مفيش أوردرات بدون تحصيل</Empty>
        ) : (
          <div className="space-y-2">
            {zeroLines.map((l) => (
              <div key={l.tracking_number} className="flex items-start gap-2">
                {pickBox(l)}
                <div className="min-w-0 flex-1 rounded-lg border px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {l.order_number}
                      <span className="font-normal text-muted-foreground">
                        {l.customer_full_name}
                      </span>
                      <Chip tone={l.first_archived_at ? "good" : "warn"}>
                        {l.first_archived_at ? "متأرشف · متحصّل" : "لسه ما اتأرشفش"}
                      </Chip>
                    </div>
                    <div className="text-sm font-semibold tabular-nums">
                      {egp(n(l.total_selling_price) - n(l.fee))}
                    </div>
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    قيمة الأوردر {egp(n(l.total_selling_price))} · {payLabel(l.payment_gateway)} ·
                    اتسلم {l.terminal_date ?? "—"} · شحن {egp(n(l.fee))}
                    {l.fee_final ? "" : " (تقديري)"} · متسجل قبل كده{" "}
                    {egp(n(l.deducted_in_cash_earlier))} ·{" "}
                    {SETTLE[l.settlement_status] ?? l.settlement_status}
                    {l.cashout_ref ? ` · ${l.cashout_ref}` : ""}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>

      {/* D */}
      <Section
        title="د · مصاريف الشحن · Shipping expenses"
        subtitle="كل رسوم بوسطة، مرة واحدة بس"
        action={
          <Button size="sm" variant="outline" onClick={() => setRecordingPickup(true)}>
            تسجيل رسوم بيك أب
          </Button>
        }
      >
        {((pickups.data ?? []) as any[]).length ? (
          <div className="divide-y rounded-xl border text-sm">
            <div className="px-4 py-2 text-xs font-medium text-muted-foreground">
              رسوم بيك أب بوسطة · Bosta Pickup Fees (مش متوزعة على الأوردرات)
            </div>
            {((pickups.data ?? []) as any[]).map((x) => (
              <div
                key={x.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2"
              >
                <div className="min-w-0 text-xs text-muted-foreground">
                  {x.expense_date}
                  {x.bosta_payout_ref
                    ? ` · اتخصمت في تحويل ${x.bosta_payout_ref}`
                    : " · اتدفعت من حساب"}
                </div>
                <span className="tabular-nums">{egp(n(x.amount))}</span>
              </div>
            ))}
          </div>
        ) : null}
        {!expenseLines.length ? (
          <Empty>مفيش مصاريف شحن هنا</Empty>
        ) : (
          <div className="divide-y rounded-xl border text-sm">
            {expenseLines.map((l) => {
              const es = EXPENSE_STATUS[l.expense_status] ?? {
                t: l.expense_status,
                tone: "default" as Tone,
              };
              return (
                <div
                  key={l.tracking_number}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-2"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {l.order_number} <Chip>{CAT[l.category] ?? l.category}</Chip>
                      <Chip tone={l.fee_final ? "default" : "warn"}>
                        {l.fee_final ? "فعلي" : "تقديري"}
                      </Chip>
                      <Chip tone={es.tone}>{es.t}</Chip>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {l.terminal_date} · {l.tracking_number}
                      {n(l.deducted_in_cash_earlier)
                        ? ` · متسجل ${egp(n(l.deducted_in_cash_earlier))}`
                        : ""}
                      {l.cashout_ref ? ` · ${l.cashout_ref}` : ""}
                    </div>
                  </div>
                  <span className="tabular-nums">{egp(n(l.fee))}</span>
                </div>
              );
            })}
          </div>
        )}
      </Section>

      {transit.length ? (
        <Section title="في الطريق · In transit" subtitle="بوسطة شالتها ولسه ما اتسلمتش — مش مستحقة">
          <div className="divide-y rounded-xl border text-sm">
            {transit.map((l) => (
              <div
                key={l.tracking_number}
                className="flex flex-wrap justify-between gap-2 px-4 py-2"
              >
                <span>
                  {l.order_number} · {l.tracking_number} · {BOSTA_STATES[l.state] ?? l.state}
                </span>
                <span className="tabular-nums">{n(l.cod) ? egp(n(l.cod)) : "بدون تحصيل"}</span>
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <Note>
        <p>• شوبيفاي هو مصدر قيمة الأوردر. تحصيل بوسطة الصفر مش معناه إن الأوردر قيمته صفر.</p>
        <p>
          • بدون تحصيل: لما تأرشف الأوردر في شوبيفاي بيتسجل التحصيل ناقص تكلفة الشحن الفعلية (أو 200
          تقديري لحد ما بوسطة تأكد، وبعدها الفرق بس).
        </p>
        <p>
          • بتحصيل (COD): بعد التسليم يبقى مستحق على بوسطة. الأرشفة ما بتدخلش كاش — الكاش بيزيد لما
          تأكد استلام التحويل. أي جزء اتدفع مقدماً بيتحصل بالأرشيف عادي ومش بيتكرر.
        </p>
        <p>
          • تأكيد التحويل: بيتسجل المبلغ اللي وصل البنك بالظبط. رسوم شحن أوردرات اتخصمت قبل كده من
          الكاش بترجع مرة واحدة (لأن بوسطة خصمتها من التحويل)، وأي تحصيل اتسجل قبل كده بالأرشيف
          بيتشال مرة واحدة. ده مش إيراد ولا ربح.
        </p>
        <p>
          • رسوم بوسطة التانية في التحويل (زي رسوم البيك أب اليومية) بتتسجل مصروف شحن من غير حركة
          كاش تانية. الفروق بتفضل للمراجعة ومش بتتشطب.
        </p>
      </Note>

      {picked.size ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 p-3 backdrop-blur">
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
            <div className="text-sm">
              {picked.size} شحنة · صافي متوقع{" "}
              <span className="font-semibold tabular-nums">{egp(pickedNet)}</span>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>
                إلغاء
              </Button>
              <Button
                size="sm"
                onClick={() =>
                  setTarget({
                    trackings: [...picked],
                    label: `تحويل يدوي · ${picked.size} شحنة`,
                    expected: pickedNet,
                  })
                }
              >
                تأكيد استلام التحويل
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {target ? (
        <ConfirmDialog
          target={target}
          onClose={() => setTarget(null)}
          onDone={() => {
            setTarget(null);
            setPicked(new Set());
            refresh();
          }}
        />
      ) : null}
      {recordingPickup ? (
        <PickupDialog
          payouts={(payouts.data ?? []) as any[]}
          onClose={() => setRecordingPickup(false)}
          onDone={() => {
            setRecordingPickup(false);
            refresh();
            qc.invalidateQueries({ queryKey: ["expenses"] });
          }}
        />
      ) : null}
      {reporting ? (
        <ReportDialog
          payout={reporting}
          onClose={() => setReporting(null)}
          onDone={() => {
            setReporting(null);
            refresh();
          }}
        />
      ) : null}
      {voiding ? (
        <VoidDialog
          receipt={voiding}
          onClose={() => setVoiding(null)}
          onDone={() => {
            setVoiding(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function Mini({ k, v, bad }: { k: string; v: any; bad?: boolean }) {
  return (
    <div className="flex justify-between gap-2 rounded bg-muted/30 px-2 py-1">
      <span className="text-muted-foreground">{k}</span>
      <span className={cn("tabular-nums", bad && "text-destructive")}>
        {v == null ? "—" : egp(n(v))}
      </span>
    </div>
  );
}

function LineCard({ l, compact }: { l: any; compact?: boolean }) {
  const st =
    l.category === "cod" && l.scope === "workflow"
      ? (COD_STATUS[l.collection_status] ?? { t: l.collection_status, tone: "default" as Tone })
      : {
          t: l.scope === "previous" ? "قبل 9 ديسمبر" : (CAT[l.category] ?? l.category),
          tone: "default" as Tone,
        };
  const bd = l.fee_breakdown ? Object.entries(l.fee_breakdown as Record<string, number>) : [];
  return (
    <div className={cn("rounded-lg border px-3 py-2", compact && "bg-muted/30")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
          {l.order_number ?? "—"}
          {l.customer_full_name ? (
            <span className="font-normal text-muted-foreground">{l.customer_full_name}</span>
          ) : null}
          <Chip tone={st.tone}>{st.t}</Chip>
          {l.scope === "collected_earlier" ? <Chip tone="warn">التحصيل متسجل بالأرشيف</Chip> : null}
        </div>
        <div className="text-sm font-semibold tabular-nums">{egp(n(l.expected_net))}</div>
      </div>
      <div className="mt-1 text-xs text-muted-foreground">
        <a
          className="underline"
          href={trackingUrl(l.tracking_number)}
          target="_blank"
          rel="noreferrer"
        >
          {l.tracking_number}
        </a>
        {l.terminal_date
          ? ` · ${l.kind === "delivered" ? "اتسلم" : "انتهت"} ${l.terminal_date}`
          : ""}
        {l.total_selling_price != null ? ` · قيمة الأوردر ${egp(n(l.total_selling_price))}` : ""}
        {` · تحصيل بوسطة ${egp(n(l.cod_due))} − رسوم ${egp(n(l.fee))}${l.fee_final ? "" : " (تقديري)"}`}
        {l.cashout_ref ? ` · ${l.cashout_ref}` : ""}
        {l.received_date ? ` · اتأكد ${l.received_date}` : ""}
        {l.receipt_difference != null && Math.abs(n(l.receipt_difference)) >= 0.5
          ? ` · فرق التحويل ${egp(n(l.receipt_difference))}`
          : ""}
        {n(l.deducted_in_cash_earlier)
          ? ` · شحن متسجل قبل كده ${egp(n(l.deducted_in_cash_earlier))}`
          : ""}
        {n(l.collected_in_cash_earlier)
          ? ` · تحصيل متسجل قبل كده ${egp(n(l.collected_in_cash_earlier))}`
          : ""}
        {l.cod_differs_from_order ? " · ⚠ تحصيل بوسطة غير قيمة الأوردر (جزء مدفوع مقدماً؟)" : ""}
      </div>
      {bd.length ? (
        <div className="mt-1 text-[11px] text-muted-foreground">
          {bd.map(([k, v]) => `${FEE_LABEL[k] ?? k} ${v}`).join(" · ")}
        </div>
      ) : null}
    </div>
  );
}

function UnmatchedRow({ line, onDone }: { line: any; onDone: () => void }) {
  const [num, setNum] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
      <div className="text-sm">
        <a
          className="underline"
          href={trackingUrl(line.tracking_number)}
          target="_blank"
          rel="noreferrer"
        >
          {line.tracking_number}
        </a>{" "}
        · {BOSTA_STATES[line.state] ?? line.state} · {line.terminal_date ?? ""} · تحصيل{" "}
        {egp(n(line.cod))}
        {line.cashout_ref ? ` · ${line.cashout_ref}` : ""}
        <div className="text-xs text-muted-foreground">{line.match_note}</div>
      </div>
      <div className="flex gap-2">
        <Input
          className="h-8 w-28"
          placeholder="#6420"
          value={num}
          onChange={(e) => setNum(e.target.value)}
        />
        <Button
          size="sm"
          variant="outline"
          className="h-8 text-xs"
          disabled={!num.trim() || busy}
          onClick={async () => {
            setBusy(true);
            try {
              await api("/api/bosta/manage", {
                action: "link_delivery",
                tracking_number: line.tracking_number,
                order_number: num.trim(),
              });
              toast.success("اتربطت");
              onDone();
            } catch (e) {
              toast.error((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          اربط
        </Button>
      </div>
    </div>
  );
}

function ConfirmDialog({
  target,
  onClose,
  onDone,
}: {
  target: Target;
  onClose: () => void;
  onDone: () => void;
}) {
  const [idem] = useState(() =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`,
  );
  const [amount, setAmount] = useState(String(Math.round(target.expected * 100) / 100));
  const rep = target.payout?.reported_amount != null ? target.payout : null;
  // Pickup fees only when Bosta's receipt shows one (or one was recorded manually for this transfer);
  // never a fixed amount and never computed from the number of orders.
  const repPickup = rep ? n(rep.reported_pickup_fees) : 0;
  const [pickup, setPickup] = useState(repPickup > 0 ? String(repPickup) : "0");
  const [other, setOther] = useState(
    rep && n(rep.reported_charges_net) - repPickup > 0
      ? String(Math.round((n(rep.reported_charges_net) - repPickup) * 100) / 100)
      : "0",
  );
  const [otherNote, setOtherNote] = useState("");
  const manualPickup = useQuery({
    queryKey: ["cfo-cash", "bosta", "pickup-for", target.payout?.reference ?? null],
    enabled: !!target.payout?.reference,
    queryFn: async () =>
      (
        await db
          .from("expenses")
          .select("id,amount,expense_date,paid_from_account_id")
          .eq("subcategory", "Bosta Pickup Fees")
          .eq("bosta_payout_ref", target.payout!.reference)
          .maybeSingle()
      ).data as { id: string; amount: number; paid_from_account_id: string | null } | null,
  });
  const manualPick = manualPickup.data ?? null;
  useEffect(() => {
    if (manualPick && !manualPick.paid_from_account_id) setPickup(String(n(manualPick.amount)));
  }, [manualPick]);
  const [date, setDate] = useState(
    rep?.reported_date && rep.reported_date <= cairoToday() ? rep.reported_date : cairoToday(),
  );
  const [account, setAccount] = useState("");
  const [ref, setRef] = useState(target.payout?.reference ?? "");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const accounts = useQuery({
    queryKey: ["cfo-cash", "bosta", "accounts"],
    queryFn: async () =>
      (
        await db
          .from("fin_accounts")
          .select("id,name,receives_collections")
          .eq("active", true)
          .order("name")
      ).data ?? [],
  });
  const acc =
    account ||
    ((accounts.data ?? []) as any[]).find((a) => a.receives_collections)?.id ||
    ((accounts.data ?? []) as any[])[0]?.id ||
    "";
  const amt = amount.trim() === "" ? null : Number(amount);
  const pick = Number(pickup || 0);
  const oth = pick + Number(other || 0);
  const preview = useQuery({
    queryKey: [
      "cfo-cash",
      "bosta",
      "preview",
      target.payout?.reference,
      target.trackings,
      amt,
      oth,
      date,
      acc,
    ],
    enabled: !!acc,
    queryFn: async () => {
      const { data, error } = await db.rpc("bosta_receipt_preview", {
        p_trackings: target.payout ? null : target.trackings,
        p_payout_ref: target.payout?.reference ?? null,
        p_amount: amt,
        p_date: date || null,
        p_account: acc,
        p_other_charges: oth,
      });
      if (error) throw new Error(error.message);
      return data;
    },
  });
  const P = preview.data as any;
  const diff = n(P?.difference);
  const confirm = async () => {
    if (!P?.ok) return;
    setBusy(true);
    try {
      const { data, error } = await db.rpc("bosta_confirm_receipt", {
        p: {
          idem_key: idem,
          payout_ref: target.payout?.reference ?? null,
          trackings: target.payout ? null : target.trackings,
          amount: amt,
          other_charges: oth,
          pickup_fees: pick,
          other_charges_note: otherNote || null,
          date,
          account_id: acc,
          transfer_ref: ref || null,
          notes: notes || null,
          expected_total: P.expected_transfer,
          expected_adjustment: P.reconciliation_adjustment,
        },
      });
      if (error) throw new Error(error.message);
      toast.success(data?.duplicate ? "اتأكد قبل كده" : "اتأكد استلام التحويل");
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>تأكيد استلام التحويل · {target.label}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {rep ? (
            <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-2 text-xs text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100">
              الأرقام متعبية من إيصال بوسطة ({SOURCE[rep.report_source] ?? rep.report_source}):
              حوّلت {egp(n(rep.reported_amount))}
              {n(rep.reported_pickup_fees) ? ` · بيك أب ${egp(n(rep.reported_pickup_fees))}` : ""}
              {n(rep.reported_other_charges)
                ? ` · رسوم أخرى ${egp(n(rep.reported_other_charges))}`
                : ""}
              {rep.reported_date ? ` · ${rep.reported_date}` : ""}. اتأكد إن المبلغ وصل البنك وعدّل
              لو اللي وصل مختلف.
            </div>
          ) : (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-100">
              مبلغ التحويل من بوسطة مش متاح — المبلغ تحت محسوب من الشحنات. اكتب اللي وصل فعلاً.
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>المبلغ اللي وصل البنك فعلاً</Label>
              <Input
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>تاريخ الاستلام</Label>
              <Input
                type="date"
                value={date}
                max={cairoToday()}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label>رسوم بيك أب بوسطة · Bosta Pickup Fees</Label>
            <Input
              inputMode="decimal"
              value={pickup}
              disabled={!!manualPick}
              onChange={(e) => setPickup(e.target.value)}
            />
            <p className="text-[11px] text-muted-foreground">
              {manualPick
                ? manualPick.paid_from_account_id
                  ? "رسوم البيك أب للتحويل ده متسجلة إنها اتدفعت من حساب — مينفعش تتخصم تاني هنا."
                  : `متسجلة يدوي قبل كده (${egp(n(manualPick.amount))}) — هتتربط بالتحويل ومش هتتسجل مرتين.`
                : repPickup > 0
                  ? "من إيصال بوسطة."
                  : "إيصال بوسطة مفيهوش رسوم بيك أب — اكتب مبلغ بس لو اتخصم فعلاً."}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>رسوم بوسطة أخرى في التحويل</Label>
              <Input inputMode="decimal" value={other} onChange={(e) => setOther(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>نوعها</Label>
              <Input value={otherNote} onChange={(e) => setOtherNote(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <Label>الحساب اللي استلم</Label>
            <select className={sel} value={acc} onChange={(e) => setAccount(e.target.value)}>
              {((accounts.data ?? []) as any[]).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>مرجع التحويل</Label>
              <Input value={ref} onChange={(e) => setRef(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>ملاحظات (اختياري)</Label>
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          </div>

          {P ? (
            <div className="space-y-1 rounded-lg border bg-muted/30 p-3">
              <Row k="تحصيل أوردرات COD" v={egp(n(P.gross_cod))} />
              <Row k="رسوم بوسطة على أوردرات COD" v={`− ${egp(n(P.fees_cod_orders))}`} />
              <Row
                k="رسوم أوردرات تانية (بدون تحصيل/مرتجع)"
                v={`− ${egp(n(P.fees_other_orders))}`}
              />
              <Row k="المتوقع من الشحنات (قبل البيك أب)" v={egp(n(P.expected_transfer))} />
              {rep ? <Row k="بوسطة بتقول حوّلت" v={egp(n(rep.reported_amount))} /> : null}
              <Row k="إنت بتأكد إنه وصل (حركة البنك)" v={amt == null ? "—" : egp(amt)} strong />
              {pick ? <Row k="رسوم بيك أب بوسطة (مصروف شحن)" v={egp(pick)} /> : null}
              {oth - pick ? <Row k="رسوم أخرى (مصروف شحن)" v={egp(oth - pick)} /> : null}
              <Row k="الفرق" v={egp(diff)} tone={Math.abs(diff) >= 0.5 ? "bad" : "good"} />
              <div className="my-1 border-t" />
              <Row
                k="+ رسوم شحن اتخصمت من الكاش قبل كده"
                v={egp(n(P.previously_deducted_shipping))}
              />
              <Row k="− تحصيل اتسجل قبل كده بالأرشيف" v={egp(n(P.previously_collected_cod))} />
              <Row k="تسوية (مش إيراد)" v={egp(n(P.reconciliation_adjustment))} />
              <Row k="الأثر على الرصيد" v={egp(n(P.balance_impact))} strong />
              <Row k="رصيد الحساب دلوقتي" v={egp(n(P.balance_before))} />
              <Row k="الرصيد بعد التأكيد" v={egp(n(P.balance_after))} strong />
              {P.adjustments_account_note ? (
                <p className="pt-1 text-xs text-muted-foreground">
                  التسويات بتتسجل على حساب الكاش.
                </p>
              ) : null}
              {!P.all_fees_final ? (
                <p className="pt-1 text-xs text-amber-700">
                  فيه رسوم لسه تقديرية — لما بوسطة تأكدها الفرق هيتحدث (المبلغ المستلم مش هيتغير).
                </p>
              ) : null}
              {Math.abs(diff) >= 0.5 ? (
                <p className="pt-1 text-xs text-destructive">الفرق هيتسجل للمراجعة ومش هيتشطب.</p>
              ) : null}
              {(P.errors ?? []).map((e: string) => (
                <p key={e} className="text-xs text-destructive">
                  • {e}
                </p>
              ))}
              <details className="pt-1 text-xs">
                <summary className="cursor-pointer">الشحنات ({(P.items ?? []).length})</summary>
                <div className="mt-1 space-y-0.5">
                  {(P.items ?? []).map((i: any) => (
                    <div key={i.tracking} className="flex justify-between gap-2">
                      <span>
                        {i.order_number} · {CAT[i.category] ?? i.category} · {egp(n(i.cod))} −{" "}
                        {egp(n(i.fee))}
                        {i.fee_final ? "" : " (تقديري)"}
                        {n(i.deducted_in_cash_earlier)
                          ? ` · متسجل ${egp(n(i.deducted_in_cash_earlier))}`
                          : ""}
                        {n(i.collected_in_cash_earlier)
                          ? ` · متحصّل قبل كده ${egp(n(i.collected_in_cash_earlier))}`
                          : ""}
                      </span>
                      <span className="tabular-nums">{egp(n(i.expected_net))}</span>
                    </div>
                  ))}
                </div>
              </details>
            </div>
          ) : preview.error ? (
            <p className="text-xs text-destructive">{(preview.error as Error).message}</p>
          ) : (
            <p className="text-xs text-muted-foreground">بيحسب…</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            رجوع
          </Button>
          <Button disabled={busy || !P?.ok || preview.isFetching} onClick={confirm}>
            {busy ? "بيسجل…" : "تأكيد استلام التحويل"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Row({
  k,
  v,
  tone,
  strong,
}: {
  k: string;
  v: string;
  tone?: "good" | "bad";
  strong?: boolean;
}) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-muted-foreground">{k}</span>
      <span
        className={cn(
          "tabular-nums",
          strong && "font-semibold",
          tone === "bad" && "text-destructive",
          tone === "good" && "text-emerald-600",
        )}
      >
        {v}
      </span>
    </div>
  );
}

function VoidDialog({
  receipt,
  onClose,
  onDone,
}: {
  receipt: any;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>إلغاء تأكيد تحويل {egp(n(receipt.received_amount))}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          حركة البنك والتسويات المربوطة بيها هتتلغي (الحركة مش هتتمسح)، والشحنات هترجع مستنية. السجل
          بيفضل محفوظ.
        </p>
        <div className="space-y-1">
          <Label>السبب</Label>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            رجوع
          </Button>
          <Button
            variant="destructive"
            disabled={busy || !reason.trim()}
            onClick={async () => {
              setBusy(true);
              const { error } = await db.rpc("bosta_void_receipt", {
                p_id: receipt.id,
                p_reason: reason.trim(),
              });
              setBusy(false);
              if (error) return toast.error(error.message);
              toast.success("اتلغى التأكيد");
              onDone();
            }}
          >
            ألغِ التأكيد
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReportDialog({
  payout,
  onClose,
  onDone,
}: {
  payout: any;
  onClose: () => void;
  onDone: () => void;
}) {
  const [f, setF] = useState({
    amount: "",
    date: payout.payout_date ?? cairoToday(),
    collected: String(n(payout.gross_cod)),
    bosta_fees: String(Math.round((n(payout.fees_cod) + n(payout.fees_other)) * 100) / 100),
    pickup_fees: "0",
    other_charges: "0",
  });
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>أرقام إيصال بوسطة · {payout.reference}</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          افتح بوسطة ← المحفظة ← التحويل ← «View Receipt» وانقل الأرقام. التحصيل والرسوم متعبيين من
          الشحنات اللي عندنا — لو الإيصال مختلف عدّلهم.
        </p>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div className="space-y-1">
            <Label>Transfer Amount</Label>
            <Input inputMode="decimal" value={f.amount} onChange={set("amount")} />
          </div>
          <div className="space-y-1">
            <Label>التاريخ</Label>
            <Input type="date" value={f.date} onChange={set("date")} />
          </div>
          <div className="space-y-1">
            <Label>Collected Amount</Label>
            <Input inputMode="decimal" value={f.collected} onChange={set("collected")} />
          </div>
          <div className="space-y-1">
            <Label>Bosta Fees</Label>
            <Input inputMode="decimal" value={f.bosta_fees} onChange={set("bosta_fees")} />
          </div>
          <div className="space-y-1">
            <Label>Pickup Fees</Label>
            <Input inputMode="decimal" value={f.pickup_fees} onChange={set("pickup_fees")} />
          </div>
          <div className="space-y-1">
            <Label>رسوم أخرى</Label>
            <Input inputMode="decimal" value={f.other_charges} onChange={set("other_charges")} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            رجوع
          </Button>
          <Button
            disabled={busy || !f.amount}
            onClick={async () => {
              setBusy(true);
              const { error } = await db.rpc("bosta_record_transfer_report", {
                p: { reference: payout.reference, ...f },
              });
              setBusy(false);
              if (error) return toast.error(error.message);
              toast.success("اتسجلت أرقام بوسطة — راجع التحويل وأكّد");
              onDone();
            }}
          >
            حفظ
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Manual Bosta pickup fee (owner rule 2026-12-10): only an actual charge. Either deducted inside a Bosta
 * transfer (no cash movement; that transfer's confirmation reuses it) or paid separately from an account.
 */
function PickupDialog({
  payouts,
  onClose,
  onDone,
}: {
  payouts: any[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(cairoToday());
  const [how, setHow] = useState<"transfer" | "account">("transfer");
  const [ref, setRef] = useState(
    payouts.find((p) => p.status !== "matched" && !p.receipt_id)?.reference ?? "",
  );
  const [account, setAccount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const accounts = useQuery({
    queryKey: ["cfo-cash", "bosta", "accounts"],
    queryFn: async () =>
      (
        await db
          .from("fin_accounts")
          .select("id,name,receives_collections")
          .eq("active", true)
          .order("name")
      ).data ?? [],
  });
  const acc = account || ((accounts.data ?? []) as any[])[0]?.id || "";
  const save = async () => {
    setBusy(true);
    try {
      const { error } = await db.rpc("bosta_record_pickup_fee", {
        p: {
          amount: Number(amount),
          date,
          payout_ref: how === "transfer" ? ref : null,
          paid_from_account_id: how === "account" ? acc : null,
          note: note || null,
        },
      });
      if (error) throw new Error(error.message);
      toast.success("اتسجلت رسوم البيك أب");
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>رسوم بيك أب بوسطة · Bosta Pickup Fees</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          سجّل بس رسوم اتخصمت فعلاً (البيك أب مش ثابت ومش بيتحسب بعدد الأوردرات). بتتسجل مصروف شحن
          ومش بتتوزع على الأوردرات، ومرة واحدة بس لكل تحويل.
        </p>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div className="space-y-1">
            <Label>المبلغ</Label>
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label>التاريخ</Label>
            <Input
              type="date"
              value={date}
              max={cairoToday()}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
        </div>
        <div className="flex gap-2 text-xs">
          <Toggle on={how === "transfer"} onClick={() => setHow("transfer")}>
            اتخصمت من تحويل بوسطة
          </Toggle>
          <Toggle on={how === "account"} onClick={() => setHow("account")}>
            اتدفعت من حساب
          </Toggle>
        </div>
        {how === "transfer" ? (
          <div className="space-y-1 text-sm">
            <Label>مرجع التحويل</Label>
            <select className={sel} value={ref} onChange={(e) => setRef(e.target.value)}>
              <option value="">— اختار —</option>
              {payouts.map((p) => (
                <option key={p.reference} value={p.reference}>
                  {p.reference} {p.payout_date ? `· ${p.payout_date}` : ""}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-muted-foreground">
              مفيش حركة كاش — التحويل وصل بعد خصمها. لما تأكد التحويل هتتربط بيه ومش هتتخصم مرتين.
            </p>
          </div>
        ) : (
          <div className="space-y-1 text-sm">
            <Label>الحساب</Label>
            <select className={sel} value={acc} onChange={(e) => setAccount(e.target.value)}>
              {((accounts.data ?? []) as any[]).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="space-y-1 text-sm">
          <Label>ملاحظة (اختياري)</Label>
          <Input value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button
            onClick={save}
            disabled={busy || !(Number(amount) > 0) || !date || (how === "transfer" ? !ref : !acc)}
          >
            تسجيل
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
