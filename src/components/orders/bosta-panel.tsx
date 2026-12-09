/* eslint-disable @typescript-eslint/no-explicit-any */
// Bosta controls inside the order and for bulk sending. Shows only what the team needs:
// reference, tracking, result, COD sent, and the shipping cost with its source.
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ExternalLink, Loader2, Truck } from "lucide-react";
import { toast } from "sonner";
import { egp, fmtDateTime } from "@/lib/format";
import { BOSTA_STATES } from "@/lib/bosta";

const trackingUrl = (t: string) =>
  `https://bosta.co/tracking-shipments?shipment-number=${encodeURIComponent(t)}`;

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
  if (!res.ok && !json?.results) throw new Error(json?.error ?? `HTTP ${res.status}`);
  return json;
}

export type SendResult = {
  order_id: string;
  ok: boolean;
  code?: string;
  error?: string;
  tracking_number?: string;
  cod?: number;
  candidates?: { district_id: string; label: string }[];
  location_key?: string;
};

export function useBostaInvalidate() {
  const qc = useQueryClient();
  return () => {
    for (const k of ["bosta-order", "ops-queue", "ops-order", "orders", "bosta-shipments"])
      qc.invalidateQueries({ queryKey: [k] });
  };
}

export async function sendToBosta(orderIds: string[]): Promise<SendResult[]> {
  const json = await api("/api/bosta/send", { order_ids: orderIds });
  return json.results ?? [];
}

/** Latest Bosta shipment per order for a list (Shipping tab badges). */
export function useBostaShipments(orderIds: string[]) {
  return useQuery({
    queryKey: ["bosta-shipments", orderIds.join(",")],
    enabled: orderIds.length > 0,
    queryFn: async () => {
      const { data } = await (supabase as any)
        .from("bosta_shipments")
        .select("order_id,status,tracking_number,last_state,cost_status")
        .in("order_id", orderIds)
        .order("submitted_at", { ascending: false });
      const m = new Map<string, any>();
      for (const r of (data ?? []) as any[]) if (!m.has(r.order_id)) m.set(r.order_id, r);
      return m;
    },
  });
}

function LocationDialog({
  result,
  onClose,
  onSaved,
}: {
  result: SendResult | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (result?.candidates ?? [])
      .filter((c) => !s || c.label.toLowerCase().includes(s))
      .slice(0, 80);
  }, [result, q]);
  const pick = async (district_id: string) => {
    if (!result?.location_key) return;
    setBusy(true);
    try {
      await api("/api/bosta/manage", {
        action: "map_location",
        match_key: result.location_key,
        district_id,
      });
      toast.success("اتحفظت المنطقة — هتتستخدم تلقائي بعد كده");
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!result} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md" dir="rtl">
        <DialogHeader>
          <DialogTitle>اختار منطقة بوسطة</DialogTitle>
          <DialogDescription>{result?.error}</DialogDescription>
        </DialogHeader>
        <Input placeholder="دوّر على المنطقة" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="max-h-72 overflow-y-auto rounded-lg border">
          {list.length === 0 && (
            <div className="p-3 text-sm text-muted-foreground">مفيش نتايج — جرّب اسم تاني.</div>
          )}
          {list.map((c) => (
            <button
              key={c.district_id}
              type="button"
              disabled={busy}
              onClick={() => pick(c.district_id)}
              className="block w-full border-b px-3 py-2 text-right text-sm last:border-0 hover:bg-muted/50"
            >
              {c.label}
            </button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ResolveDialog({
  shipment,
  onClose,
  onDone,
}: {
  shipment: any | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [trk, setTrk] = useState("");
  const run = async (tracking: string | null) => {
    try {
      await api("/api/bosta/manage", {
        action: "resolve_unknown",
        shipment_id: shipment.id,
        tracking_number: tracking,
      });
      onDone();
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <Dialog open={!!shipment} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-sm" dir="rtl">
        <DialogHeader>
          <DialogTitle>نتيجة الإرسال مش مؤكدة</DialogTitle>
          <DialogDescription>
            دوّر في بوسطة على رقم الأوردر {shipment?.business_reference}. لو لقيتها اكتب رقم التتبع،
            ولو مش موجودة اختار "مش موجودة" عشان تقدر تبعت تاني.
          </DialogDescription>
        </DialogHeader>
        <Input placeholder="رقم التتبع" value={trk} onChange={(e) => setTrk(e.target.value)} />
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => run(null)}>
            مش موجودة في بوسطة
          </Button>
          <Button disabled={!trk.trim()} onClick={() => run(trk.trim())}>
            لقيتها
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Bosta + shipping cost block inside the order. */
export function BostaBlock({
  order,
  canWrite,
  confirmed,
}: {
  order: any;
  canWrite: boolean;
  confirmed: boolean;
}) {
  const invalidate = useBostaInvalidate();
  const [busy, setBusy] = useState(false);
  const [loc, setLoc] = useState<SendResult | null>(null);
  const [resolve, setResolve] = useState<any | null>(null);
  const { data } = useQuery({
    queryKey: ["bosta-order", order.id],
    queryFn: async () => {
      const db = supabase as any;
      const [s, cod, upd, loss, adj] = await Promise.all([
        db
          .from("bosta_shipments")
          .select("*")
          .eq("order_id", order.id)
          .order("submitted_at", { ascending: false }),
        db.rpc("bosta_order_cod", { p_order: order.id }),
        db
          .from("bosta_cost_updates")
          .select("*")
          .eq("order_id", order.id)
          .order("id", { ascending: false })
          .limit(5),
        db
          .from("fin_shipping_loss_entries")
          .select("amount,target_total,source,entry_date,note")
          .eq("order_id", order.id)
          .order("created_at"),
        db
          .from("fin_shipping_cost_adjustments")
          .select("amount,effective_total,entry_date")
          .eq("order_id", order.id)
          .order("created_at"),
      ]);
      if (s.error) return null; // migration not applied yet
      return {
        shipments: (s.data ?? []) as any[],
        cod: cod.data as number | null,
        updates: (upd.data ?? []) as any[],
        loss: (loss.data ?? []) as any[],
        adj: (adj.data ?? []) as any[],
      };
    },
  });
  if (!data) return null;
  const active = data.shipments.find((s) =>
    ["submitting", "created", "unknown"].includes(s.status),
  );
  const lastFailed = !active ? data.shipments.find((s) => s.status === "failed") : null;
  const canSend =
    canWrite && confirmed && !active && !["Cancelled", "Delivered"].includes(order.order_status);
  const lossTotal = data.loss.reduce((s, r) => s + Number(r.amount), 0);
  const latestUpd = data.updates[0];
  const costSource =
    active?.cost_status === "verified"
      ? "تكلفة بوسطة الفعلية"
      : active?.cost_status === "pending"
        ? "200 افتراضي — مستنيين تكلفة بوسطة الفعلية"
        : active?.cost_status === "conflict"
          ? "اتعدلت يدوي — تكلفة بوسطة متسجلة بس مش مطبقة"
          : "افتراضي / يدوي";

  const send = async () => {
    setBusy(true);
    try {
      const [r] = await sendToBosta([order.id]);
      if (r?.ok) toast.success(`اتعملت شحنة بوسطة — تتبع ${r.tracking_number ?? ""}`);
      else if (r?.code === "location") setLoc(r);
      else toast.error(r?.error ?? "فشل الإرسال");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
      invalidate();
    }
  };

  return (
    <section className="rounded-xl border p-3 text-sm" dir="rtl">
      <div className="flex items-center justify-between gap-2">
        <b className="flex items-center gap-1.5">
          <Truck className="h-4 w-4" />
          بوسطة والشحن
        </b>
        {canSend && (
          <Button size="sm" onClick={send} disabled={busy}>
            {busy && <Loader2 className="h-4 w-4 me-1 animate-spin" />}ابعت لبوسطة
          </Button>
        )}
      </div>
      {!active && canSend && (
        <div className="mt-1 text-xs text-muted-foreground">
          هيتحصّل من العميل: <b>{egp(Number(data.cod ?? 0))}</b> (إجمالي الأوردر ناقص المدفوع
          مقدماً). حالة الأوردر مش هتتغير.
        </div>
      )}
      {active && (
        <div className="mt-2 space-y-1 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge
              variant={
                active.status === "created"
                  ? "default"
                  : active.status === "unknown"
                    ? "destructive"
                    : "secondary"
              }
            >
              {active.status === "created"
                ? "اتعملت في بوسطة"
                : active.status === "unknown"
                  ? "نتيجة غير مؤكدة"
                  : "جاري الإرسال"}
            </Badge>
            {active.tracking_number && (
              <a
                className="inline-flex items-center gap-1 underline"
                href={trackingUrl(active.tracking_number)}
                target="_blank"
                rel="noreferrer"
              >
                تتبع {active.tracking_number} <ExternalLink className="h-3 w-3" />
              </a>
            )}
            {active.last_state != null && (
              <Badge variant="outline">
                بوسطة: {BOSTA_STATES[active.last_state] ?? active.last_state}
              </Badge>
            )}
          </div>
          <div className="text-muted-foreground">
            اتبعتت {fmtDateTime(active.created_in_bosta_at ?? active.submitted_at)} ·{" "}
            {active.submitted_by_name ?? "—"} · تحصيل {egp(Number(active.cod_amount ?? 0))}
          </div>
          {active.status === "unknown" && canWrite && (
            <Button size="sm" variant="outline" onClick={() => setResolve(active)}>
              راجع النتيجة
            </Button>
          )}
        </div>
      )}
      {!active && canWrite && <LinkExisting orderId={order.id} onDone={invalidate} />}
      {lastFailed && (
        <div className="mt-2 rounded-md bg-destructive/10 p-2 text-xs text-destructive">
          آخر محاولة ({fmtDateTime(lastFailed.submitted_at)}): {lastFailed.error ?? "فشلت"} — صلّح
          البيانات وابعت تاني.
        </div>
      )}
      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
        <span>
          مصاريف الشحن: <b>{egp(Number(order.shipping_cost ?? 0))}</b>
        </span>
        <span
          className={active?.cost_status === "pending" ? "text-amber-700" : "text-muted-foreground"}
        >
          المصدر: {costSource}
        </span>
        {latestUpd && (
          <span className="col-span-2 text-muted-foreground">
            آخر تحديث من بوسطة {fmtDateTime(latestUpd.created_at)}:{" "}
            {egp(Number(latestUpd.previous_cost ?? 0))} ← {egp(Number(latestUpd.actual_cost ?? 0))}
            {latestUpd.return_charge != null && (
              <> + مرتجع {egp(Number(latestUpd.return_charge))}</>
            )}
          </span>
        )}
        {data.adj.length > 0 && (
          <span className="col-span-2 text-muted-foreground">
            تسوية تكلفة شحن (بعد التحصيل — التحصيل نفسه متغيرش):{" "}
            {data.adj
              .map(
                (a: any) =>
                  `${a.entry_date}: ${Number(a.amount) > 0 ? "+" : ""}${egp(Number(a.amount))}`,
              )
              .join(" · ")}{" "}
            ← الفعلي {egp(Number(data.adj[data.adj.length - 1].effective_total))}
          </span>
        )}
        {lossTotal !== 0 && (
          <span className="col-span-2 text-destructive">
            خسارة شحن أوردر ملغي: {egp(lossTotal)} (اتخصمت من الكاش
            {data.loss.length > 1 ? ` على ${data.loss.length} تعديلات` : ""})
          </span>
        )}
      </div>
      <LocationDialog
        result={loc}
        onClose={() => setLoc(null)}
        onSaved={() => {
          setLoc(null);
          send();
        }}
      />
      <ResolveDialog shipment={resolve} onClose={() => setResolve(null)} onDone={invalidate} />
    </section>
  );
}

/** Bulk send: one request, results per order; location choices are asked one at a time. */
export function BulkBostaButton({ orderIds, onDone }: { orderIds: string[]; onDone?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [loc, setLoc] = useState<SendResult | null>(null);
  const invalidate = useBostaInvalidate();
  const run = async (ids: string[]) => {
    setBusy(true);
    try {
      const results = await sendToBosta(ids);
      const ok = results.filter((r) => r.ok).length;
      const failed = results.filter((r) => !r.ok);
      if (ok) toast.success(`اتبعت ${ok} أوردر لبوسطة`);
      for (const f of failed.filter((x) => x.code !== "location")) toast.error(`${f.error}`);
      const needLoc = failed.find((x) => x.code === "location");
      if (needLoc) setLoc(needLoc);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
      invalidate();
      onDone?.();
    }
  };
  return (
    <>
      <Button size="sm" disabled={busy || !orderIds.length} onClick={() => run(orderIds)}>
        {busy && <Loader2 className="h-4 w-4 me-1 animate-spin" />}
        <Truck className="h-4 w-4 me-1" />
        ابعت المحدد لبوسطة ({orderIds.length})
      </Button>
      <LocationDialog
        result={loc}
        onClose={() => setLoc(null)}
        onSaved={() => {
          const id = loc?.order_id;
          setLoc(null);
          if (id) run([id]);
        }}
      />
    </>
  );
}

/** Link a shipment created in Bosta's dashboard so its actual cost syncs. */
function LinkExisting({ orderId, onDone }: { orderId: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [trk, setTrk] = useState("");
  const [busy, setBusy] = useState(false);
  if (!open)
    return (
      <button
        type="button"
        className="mt-1 text-[11px] text-muted-foreground underline"
        onClick={() => setOpen(true)}
      >
        الشحنة معمولة من لوحة بوسطة؟ اربطها برقم التتبع
      </button>
    );
  const link = async () => {
    setBusy(true);
    try {
      const r = await api("/api/bosta/manage", {
        action: "link_existing",
        order_id: orderId,
        tracking_number: trk,
      });
      if (!r.ok) throw new Error(r.error ?? "فشل الربط");
      toast.success(
        r.cost?.applied
          ? `اتربطت، وتكلفة الشحن الفعلية اتسجلت: ${egp(Number(r.cost.actual))}`
          : "اتربطت — تكلفة الشحن هتتحدث أول ما بوسطة تأكدها",
      );
      setOpen(false);
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-2 flex items-center gap-2">
      <Input
        className="h-8"
        placeholder="رقم التتبع في بوسطة"
        value={trk}
        onChange={(e) => setTrk(e.target.value)}
      />
      <Button size="sm" disabled={busy || !trk.trim()} onClick={link}>
        {busy && <Loader2 className="h-4 w-4 me-1 animate-spin" />}اربط
      </Button>
    </div>
  );
}
