// Bosta · بوسطة: what Bosta owes Mansouj (delivered COD − actual Bosta fees), payouts,
// and the owner's receipt confirmation — the only event that adds Bosta money to cash.
// Finance users only (RLS + SECURITY DEFINER functions that check can_finance).
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMemo, useState } from "react";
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
import { egp } from "@/lib/format";
import { cn } from "@/lib/utils";
import { BOSTA_STATES } from "@/lib/bosta";
import { Chip, Empty, Note, Section, Stat } from "./fin-ui";

const db = supabase as any;
const cairoToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
const sel = "h-9 w-full rounded-md border bg-background px-2 text-sm";
const n = (v: any) => Number(v ?? 0);
const trackingUrl = (t: string) =>
  `https://bosta.co/tracking-shipments?shipment-number=${encodeURIComponent(t)}`;

const BOSTA_STATUS: Record<string, { t: string; tone: "default" | "warn" | "bad" | "good" }> = {
  estimated: { t: "تقديري", tone: "warn" },
  pending: { t: "في انتظار التحصيل", tone: "default" },
  received: { t: "تم التحصيل", tone: "good" },
  matched: { t: "مطابق", tone: "good" },
  discrepancy: { t: "يوجد فرق", tone: "bad" },
  partial: { t: "جزء منه اتأكد", tone: "warn" },
  in_transit: { t: "في الطريق", tone: "default" },
  unmatched: { t: "مش مربوطة بأوردر", tone: "warn" },
  previous: { t: "قبل 9 ديسمبر", tone: "default" },
};
const FILTERS = [
  { id: "all", t: "الكل" },
  { id: "open", t: "لسه ما اتحصلش" },
  { id: "estimated", t: "تقديري" },
  { id: "pending", t: "في انتظار التحصيل" },
  { id: "received", t: "تم التحصيل" },
  { id: "matched", t: "مطابق" },
  { id: "discrepancy", t: "يوجد فرق" },
];
const FEE_LABEL: Record<string, string> = {
  shipping_fees: "شحن",
  collection_fees: "تحصيل",
  cod_fees: "COD",
  vat: "ضريبة",
  insurance_fees: "تأمين",
  expedite_fees: "سرعة",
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

function useRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["cfo-cash"] });
}

type Target = { payout?: any; trackings?: string[]; label: string; expected: number };

export function BostaTab() {
  const refresh = useRefresh();
  const summary = useQuery({
    queryKey: ["cfo-cash", "bosta", "summary"],
    queryFn: async () => (await db.rpc("bosta_collections_summary")).data,
  });
  const lines = useQuery({
    queryKey: ["cfo-cash", "bosta", "lines"],
    queryFn: async () =>
      (
        await db
          .from("bosta_collection_lines")
          .select("*")
          .or("scope.in.(workflow,unmatched,in_transit),cashout_ref.not.is.null")
          .order("terminal_at", { ascending: false, nullsFirst: true })
          .limit(500)
      ).data ?? [],
  });
  const payouts = useQuery({
    queryKey: ["cfo-cash", "bosta", "payouts"],
    queryFn: async () =>
      (
        await db
          .from("bosta_payout_summary")
          .select("*")
          .order("payout_date", { ascending: false })
          .limit(40)
      ).data ?? [],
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

  const [filter, setFilter] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState<Target | null>(null);
  const [voiding, setVoiding] = useState<any>(null);
  const [syncing, setSyncing] = useState(false);

  const S = summary.data as any;
  const all = (lines.data ?? []) as any[];
  const work = all.filter((l) => l.scope === "workflow");
  const unmatched = all.filter(
    (l) => l.scope === "unmatched" && (l.kind === "in_transit" || l.terminal_date >= "2026-12-09"),
  );
  const transit = all.filter((l) => l.scope === "in_transit");
  const shown = useMemo(
    () =>
      work.filter((l) => {
        if (filter === "open" && !["estimated", "pending"].includes(l.collection_status))
          return false;
        if (!["all", "open"].includes(filter) && l.collection_status !== filter) return false;
        if (from && (l.terminal_date ?? "") < from) return false;
        if (to && (l.terminal_date ?? "") > to) return false;
        return true;
      }),
    [work, filter, from, to],
  );
  const pickedLines = work.filter((l) => picked.has(l.tracking_number));
  const pickedNet = pickedLines.reduce((s, l) => s + n(l.expected_net), 0);
  const toggle = (t: string) =>
    setPicked((x) => {
      const y = new Set(x);
      if (y.has(t)) y.delete(t);
      else y.add(t);
      return y;
    });

  const sync = async () => {
    setSyncing(true);
    try {
      const r = await api("/api/bosta/manage", { action: "collections_sync" });
      toast.success(
        `اتحدّث: ${r.discovered ?? 0} شحنة · ${r.linked ?? 0} اتربطت · ${r.unmatched ?? 0} مش مربوطة`,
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
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat
          big
          label="مستحقات بوسطة · Bosta owes"
          value={S?.bosta_owes_net}
          tone="good"
          hint={
            S
              ? `${S.open_orders} شحنة لسه ما اتحصلتش · مش محسوبة في الكاش${S.estimated_fee_orders ? ` · ${S.estimated_fee_orders} رسومها تقديرية` : ""}`
              : undefined
          }
        />
        <Stat
          label="اتسلمت ولسه ما اتحصلتش"
          value={S?.delivered_awaiting_cod}
          hint={
            S
              ? `${S.delivered_awaiting_orders} أوردر · صافي ${egp(n(S.delivered_awaiting_net))}`
              : undefined
          }
          onClick={() => setFilter("open")}
        />
        <Stat
          label="التحويلات المستلمة"
          value={S?.received_total}
          hint={
            S ? `${S.receipts} تأكيد · آخر 30 يوم ${egp(n(S.received_last_30_days))}` : undefined
          }
          onClick={() => setFilter("received")}
        />
        <Stat
          label="فروق التحصيل"
          value={S?.discrepancy_amount}
          tone={S?.discrepancies ? "bad" : "muted"}
          hint={S ? `${S.discrepancies} تحويل فيه فرق` : undefined}
          onClick={() => setFilter("discrepancy")}
        />
        <Stat
          label="COD في الطريق"
          value={S?.in_transit_cod}
          tone="muted"
          hint={S ? `${S.in_transit_orders} شحنة لسه ما اتسلمتش` : undefined}
        />
        <Stat
          label="رسوم بوسطة هتتخصم"
          value={S?.fees_to_be_deducted}
          tone="muted"
          hint={
            S && n(S.fees_already_deducted_in_cash)
              ? `منها ${egp(n(S.fees_already_deducted_in_cash))} اتخصمت من الكاش قبل كده`
              : "من التحويلات الجاية"
          }
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {lastSync?.at
            ? `آخر تحديث من بوسطة: ${new Date(lastSync.at).toLocaleString("ar-EG", { timeZone: "Africa/Cairo" })}`
            : "لسه ما اتعملش تحديث من بوسطة"}
          {lastSync?.list_error ? ` · قائمة الشحنات: ${lastSync.list_error}` : ""}
        </span>
        <Button size="sm" variant="outline" disabled={syncing} onClick={sync}>
          {syncing ? "بيحدّث…" : "حدّث من بوسطة"}
        </Button>
      </div>

      {unmatched.length ? (
        <Section
          title="شحنات مش مربوطة بأوردر"
          subtitle="مش هنخمّن: اكتب رقم الأوردر وهنتأكد من موبايل العميل قبل الربط"
        >
          <div className="divide-y rounded-xl border">
            {unmatched.map((l) => (
              <UnmatchedRow key={l.tracking_number} line={l} onDone={refresh} />
            ))}
          </div>
        </Section>
      ) : null}

      <Section title="تحويلات بوسطة · Payouts" subtitle="مجمّعة زي ما بوسطة حوّلتها فعلاً">
        {!(payouts.data ?? []).length ? (
          <Empty>
            لسه مفيش تحويل من بوسطة فيه أوردرات من 9 ديسمبر. لو بوسطة مش بتدي بيانات التحويل، اختار
            الأوردرات تحت وأكّد استلامها كدفعة.
          </Empty>
        ) : (
          <div className="divide-y rounded-xl border">
            {(payouts.data as any[]).map((p) => {
              const st = BOSTA_STATUS[p.status] ?? { t: p.status, tone: "default" as const };
              const isOpen = open.has(p.reference);
              const items = all.filter((l) => l.cashout_ref === p.reference);
              const canConfirm = p.status === "pending" && !p.unmatched_lines;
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
                        {isOpen ? "▾" : "▸"} {p.payout_date ?? "—"} ·{" "}
                        <span className="font-mono text-xs">{p.description ?? p.reference}</span>
                        <Chip tone={st.tone}>{st.t}</Chip>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {p.workflow_lines} أوردر · تحصيل {egp(n(p.cod))} · رسوم {egp(n(p.fees))}
                        {n(p.previous_lines)
                          ? ` · + ${p.previous_lines} شحنة قبل 9 ديسمبر ${egp(n(p.previous_portion))}`
                          : ""}
                        {p.bosta_amount != null ? ` · بوسطة حوّلت ${egp(n(p.bosta_amount))}` : ""}
                        {p.received_amount != null ? ` · وصل ${egp(n(p.received_amount))}` : ""}
                        {p.difference != null && Math.abs(n(p.difference)) >= 0.5
                          ? ` · فرق ${egp(n(p.difference))}`
                          : ""}
                        {p.unmatched_lines ? ` · ${p.unmatched_lines} شحنة مش مربوطة` : ""}
                      </div>
                    </button>
                    <div className="flex items-center gap-2">
                      <div className="text-sm font-semibold tabular-nums">
                        {egp(n(p.expected_net) + n(p.previous_portion))}
                      </div>
                      {canConfirm ? (
                        <Button
                          size="sm"
                          className="h-8 text-xs"
                          onClick={() =>
                            setTarget({
                              payout: p,
                              label: `تحويل بوسطة ${p.description ?? p.reference}`,
                              expected: n(
                                p.bosta_amount ?? n(p.expected_net) + n(p.previous_portion),
                              ),
                            })
                          }
                        >
                          تأكيد الاستلام
                        </Button>
                      ) : null}
                    </div>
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
      </Section>

      <Section
        title="أوردرات بوسطة · Orders"
        subtitle="من 9 ديسمبر: التحصيل − رسوم بوسطة الفعلية = الصافي المتوقع"
      >
        <div className="flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className={cn(
                "rounded-full border px-3 py-1 text-xs",
                filter === f.id && "border-primary bg-primary text-primary-foreground",
              )}
            >
              {f.t}
            </button>
          ))}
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
        {!shown.length ? (
          <Empty>مفيش أوردرات هنا</Empty>
        ) : (
          <div className="space-y-2">
            {shown.map((l) => {
              const selectable = !l.receipt_id;
              return (
                <div key={l.tracking_number} className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    aria-label={`اختار ${l.order_number}`}
                    className="mt-4 h-5 w-5 shrink-0"
                    disabled={!selectable}
                    checked={picked.has(l.tracking_number)}
                    onChange={() => toggle(l.tracking_number)}
                  />
                  <div className="min-w-0 flex-1">
                    <LineCard l={l} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Section>

      {transit.length ? (
        <Section title="في الطريق · In transit" subtitle="لسه ما اتسلمتش — مش مستحقة ولا محسوبة">
          <div className="divide-y rounded-xl border text-sm">
            {transit.map((l) => (
              <div
                key={l.tracking_number}
                className="flex flex-wrap justify-between gap-2 px-4 py-2"
              >
                <span>
                  {l.order_number} ·{" "}
                  <a
                    className="underline"
                    href={trackingUrl(l.tracking_number)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {l.tracking_number}
                  </a>{" "}
                  · {BOSTA_STATES[l.state] ?? l.state}
                </span>
                <span className="tabular-nums">{n(l.cod) ? egp(n(l.cod)) : "بدون تحصيل"}</span>
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <Section title="تأكيدات الاستلام · Receipts" subtitle="كل تأكيد = حركة واحدة في الكاش">
        {!(receipts.data ?? []).length ? (
          <Empty>لسه ما اتأكدش أي استلام من بوسطة</Empty>
        ) : (
          <div className="divide-y rounded-xl border">
            {(receipts.data as any[]).map((r) => {
              const diff = n(r.difference);
              const status = r.voided_at
                ? { t: "اتلغى", tone: "default" as const }
                : !r.fees_final
                  ? BOSTA_STATUS.received
                  : Math.abs(diff) < 0.5
                    ? BOSTA_STATUS.matched
                    : BOSTA_STATUS.discrepancy;
              return (
                <div
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className={cn(r.voided_at && "opacity-60")}>
                    <div className="flex items-center gap-2 text-sm font-medium">
                      {r.received_date} · {egp(n(r.received_amount))}{" "}
                      <Chip tone={status.tone}>{status.t}</Chip>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {r.orders} أوردر · {r.account_name}
                      {r.payout_ref ? ` · تحويل ${r.payout_ref}` : " · دفعة يدوية"}
                      {r.transfer_ref ? ` · مرجع ${r.transfer_ref}` : ""}
                      {Math.abs(diff) >= 0.5 && !r.voided_at ? ` · فرق ${egp(diff)}` : ""}
                      {` · ${r.confirmed_by_name ?? ""}`}
                      {r.voided_at ? ` · اتلغى: ${r.void_reason}` : ""}
                      {r.notes ? ` · ${r.notes}` : ""}
                    </div>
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
              );
            })}
          </div>
        )}
      </Section>

      <Note>
        <p>
          • من 9 ديسمبر: أي شحنة بوسطة اتسلمت = فلوس بوسطة مديونة بيها (التحصيل − إجمالي رسوم بوسطة
          الفعلية).
        </p>
        <p>
          • الرسوم تقديرية 200 ج لحد ما بوسطة تسوّي الشحنة، وبعدها بتتحط الرسوم الفعلية تلقائي (شحن
          + تحصيل + ضريبة + تأمين + أي رسوم تانية).
        </p>
        <p>
          • التسليم ولا الأرشفة في شوبيفاي مش بيدخلوا كاش لأوردرات بوسطة دي — الكاش بيزيد بس لما
          تأكد الاستلام بالمبلغ الفعلي.
        </p>
        <p>
          • الشحنات المرتجعة/المرفوضة والمدفوعة مقدماً مالهاش تحصيل، ورسومها بتتخصم من التحويل. لو
          الرسوم دي اتخصمت من الكاش قبل كده، بترجع مرة واحدة لما تأكد التحويل — عشان الرسوم متتخصمش
          مرتين.
        </p>
        <p>
          • أي فرق بيتسجل للمراجعة ومش بيتشطب. الأوردرات اللي اتسلمت قبل 9 ديسمبر وشركات الشحن
          التانية على النظام القديم.
        </p>
      </Note>

      {picked.size ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 p-3 backdrop-blur">
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
            <div className="text-sm">
              {picked.size} أوردر · صافي متوقع{" "}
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
                    label: `${picked.size} أوردر`,
                    expected: pickedNet,
                  })
                }
              >
                تأكيد الاستلام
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

function LineCard({ l, compact }: { l: any; compact?: boolean }) {
  const st = BOSTA_STATUS[l.collection_status] ?? {
    t: l.collection_status,
    tone: "default" as const,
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
          {l.kind === "unsuccessful" ? <Chip tone="warn">مرتجع/مرفوض</Chip> : null}
          {l.kind === "delivered" && !n(l.cod_due) ? <Chip>بدون تحصيل</Chip> : null}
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
        {` · تحصيل ${egp(n(l.cod_due))} − رسوم ${egp(n(l.fee))}${l.fee_final ? "" : " (تقديري)"}`}
        {l.wallet_net != null && Math.abs(n(l.wallet_net) - n(l.expected_net)) >= 0.5
          ? ` · صافي بوسطة ${egp(n(l.wallet_net))}`
          : ""}
        {l.received_date ? ` · اتحصّل ${l.received_date}` : ""}
        {l.received_amount != null ? ` · ${egp(n(l.received_amount))}` : ""}
        {l.receipt_difference != null && Math.abs(n(l.receipt_difference)) >= 0.5
          ? ` · فرق التحويل ${egp(n(l.receipt_difference))}`
          : ""}
        {n(l.deducted_in_cash_earlier) && !l.receipt_id
          ? ` · ${egp(n(l.deducted_in_cash_earlier))} اتخصمت من الكاش قبل كده`
          : ""}
        {l.cod_differs_from_order
          ? ` · ⚠ تحصيل بوسطة مختلف عن قيمة الأوردر ${egp(n(l.total_selling_price))}`
          : ""}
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
        · {BOSTA_STATES[line.state] ?? line.state} · تحصيل {egp(n(line.cod))}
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
  const [date, setDate] = useState(cairoToday());
  const [account, setAccount] = useState("");
  const [ref, setRef] = useState("");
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
  const preview = useQuery({
    queryKey: [
      "cfo-cash",
      "bosta",
      "preview",
      target.payout?.reference,
      target.trackings,
      amt,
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
          date,
          account_id: acc,
          transfer_ref: ref || null,
          notes: notes || null,
          expected_total: P.expected_total,
        },
      });
      if (error) throw new Error(error.message);
      toast.success(data?.duplicate ? "اتأكد قبل كده" : "اتأكد الاستلام واتسجل في الكاش");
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
          <DialogTitle>تأكيد الاستلام · {target.label}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label>المبلغ اللي وصل فعلاً</Label>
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
              <Label>مرجع التحويل (اختياري)</Label>
              <Input value={ref} onChange={(e) => setRef(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>ملاحظات (اختياري)</Label>
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          </div>

          {P ? (
            <div className="space-y-1 rounded-lg border bg-muted/30 p-3">
              <Row k="المتوقع" v={egp(n(P.expected_total))} />
              {n(P.previous_portion) ? (
                <Row
                  k="منه أوردرات قبل 9 ديسمبر (في الكاش قبل كده)"
                  v={egp(n(P.previous_portion))}
                />
              ) : null}
              <Row k="الفعلي" v={amt == null ? "—" : egp(amt)} />
              <Row k="الفرق" v={egp(diff)} tone={Math.abs(diff) >= 0.5 ? "bad" : "good"} />
              {n(P.fees_deducted_earlier_returned) ? (
                <Row
                  k="رسوم اتخصمت من الكاش قبل كده وهترجع"
                  v={egp(n(P.fees_deducted_earlier_returned))}
                />
              ) : null}
              <Row k="رصيد الحساب دلوقتي" v={egp(n(P.balance_before))} />
              <Row k="الرصيد بعد التأكيد" v={egp(n(P.balance_after))} strong />
              {!P.all_fees_final ? (
                <p className="pt-1 text-xs text-amber-700">
                  فيه رسوم لسه تقديرية — لما بوسطة تأكدها الفرق هيتحدث (الكاش مش هيتغير).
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
                <summary className="cursor-pointer">الأوردرات ({(P.items ?? []).length})</summary>
                <div className="mt-1 space-y-0.5">
                  {(P.items ?? []).map((i: any) => (
                    <div key={i.tracking} className="flex justify-between gap-2">
                      <span>
                        {i.order_number} · {egp(n(i.cod))} − {egp(n(i.fee))}
                        {i.fee_final ? "" : " (تقديري)"}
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
            {busy ? "بيسجل…" : "أكّد الاستلام"}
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
          <DialogTitle>إلغاء تأكيد استلام {egp(n(receipt.received_amount))}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          حركة الكاش بتاعته هتتلغي (مش هتتمسح) والأوردرات هترجع «في انتظار التحصيل». السجل الأصلي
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
