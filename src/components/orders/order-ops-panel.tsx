/* eslint-disable @typescript-eslint/no-explicit-any */
// Operations block shown at the top of an order: confirmation calls and history,
// assignment, follow-up cases with notes, cancellation record, returns and the
// operational audit trail.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PhoneCall, Plus } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { egp, fmtDateTime } from "@/lib/format";
import { useUser } from "@/hooks/use-user";
import {
  CANCEL_REASONS_AFTER,
  CANCEL_REASONS_BEFORE,
  FOLLOWUP_STATUSES,
  PRIORITIES,
  RETURN_KINDS,
  SHIPPING_CHARGED_REASONS,
  attemptDay,
  cancelReasonLabel,
  followupCategoryLabel,
  followupStatusLabel,
  outcomeLabel,
  priorityLabel,
  returnStatusLabel,
} from "@/lib/order-ops";
import {
  ContactButtons,
  FollowupDialog,
  RecordCallDialog,
  rpc,
  useOpsInvalidate,
  useStaff,
} from "./ops-workspace";
import { BostaBlock } from "./bosta-panel";

export function useOrderOps(orderId: string | null) {
  return useQuery({
    queryKey: ["ops-order", orderId],
    enabled: !!orderId,
    queryFn: async () => {
      const db = supabase as any;
      const [att, fu, can, ret, ops, audit, settings] = await Promise.all([
        db.from("order_contact_attempts").select("*").eq("order_id", orderId).order("attempt_no"),
        db
          .from("order_followups")
          .select("*, order_followup_notes(*)")
          .eq("order_id", orderId)
          .order("created_at", { ascending: false }),
        db
          .from("order_cancellations")
          .select("*")
          .eq("order_id", orderId)
          .order("created_at", { ascending: false }),
        db
          .from("order_returns")
          .select("*")
          .eq("order_id", orderId)
          .order("created_at", { ascending: false }),
        db.from("order_ops").select("*").eq("order_id", orderId).maybeSingle(),
        db
          .from("order_ops_audit")
          .select("*")
          .eq("order_id", orderId)
          .order("id", { ascending: false })
          .limit(60),
        db.from("order_ops_settings").select("*").maybeSingle(),
      ]);
      const missing = [att, fu, can].some((r: any) => r.error);
      return {
        available: !missing,
        attempts: (att.data ?? []) as any[],
        followups: (fu.data ?? []) as any[],
        cancellations: (can.data ?? []) as any[],
        returns: (ret.data ?? []) as any[],
        ops: ops.data as any,
        audit: (audit.data ?? []) as any[],
        settings: (settings.data ?? { attempts_per_day: 3, max_attempts: 12 }) as any,
      };
    },
  });
}

export function OrderOpsPanel({ order, onChanged }: { order: any; onChanged?: () => void }) {
  const { canWrite, canAdmin } = useUser();
  const { data } = useOrderOps(order.id);
  const invalidate = useOpsInvalidate();
  const { data: staff } = useStaff();
  const [calling, setCalling] = useState(false);
  const [fuOpen, setFuOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [retKind, setRetKind] = useState<string | null>(null);
  const done = () => {
    invalidate();
    onChanged?.();
  };
  if (!data) return <div className="mt-4 h-24 animate-pulse rounded-xl bg-muted/40" />;
  if (!data.available) return null;

  const s = data.settings;
  const attempts = data.attempts;
  const last = attempts[attempts.length - 1];
  const confirmed =
    order.confirmation_status === "Confirmed" || attempts.some((a) => a.outcome === "confirmed");
  const activeCancel = data.cancellations.find((c) => !c.voided_at);
  const maxed = attempts.length >= s.max_attempts || data.ops?.needs_cancel_decision;
  const canCall =
    canWrite &&
    !confirmed &&
    !activeCancel &&
    !maxed &&
    !["Cancelled", "Delivered"].includes(order.order_status);

  const assign = async (v: string) => {
    try {
      await rpc("order_assign", { p_order: order.id, p_user: v === "none" ? null : v });
      done();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="mt-4 space-y-3" dir="rtl">
      <div className="flex items-center justify-between gap-2">
        <ContactButtons phone={order.phone} second={order.second_phone} />
        <div className="flex flex-wrap justify-end gap-1.5">
          {canWrite && (
            <Button size="sm" variant="outline" onClick={() => setFuOpen(true)}>
              <Plus className="h-4 w-4 me-1" />
              متابعة
            </Button>
          )}
          {canWrite && !activeCancel && order.order_status !== "Delivered" && (
            <Button
              size="sm"
              variant="outline"
              className="text-destructive"
              onClick={() => setCancelOpen(true)}
            >
              {order.order_status === "Cancelled" ? "سجّل سبب الإلغاء" : "إلغاء"}
            </Button>
          )}
          {canWrite && order.order_status === "Delivered" && (
            <Select value="" onValueChange={(v) => setRetKind(v)}>
              <SelectTrigger className="h-9 w-32">
                <SelectValue placeholder="مرتجع/استبدال" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="return">مرتجع</SelectItem>
                <SelectItem value="exchange">استبدال</SelectItem>
                <SelectItem value="additional_purchase">مشتريات إضافية</SelectItem>
              </SelectContent>
            </Select>
          )}
        </div>
      </div>

      {/* Confirmation */}
      <section className="rounded-xl border p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm font-semibold">التأكيد</div>
          {confirmed ? (
            <Badge>
              متأكد{data.ops?.confirmed_at ? ` · ${fmtDateTime(data.ops.confirmed_at)}` : ""}
            </Badge>
          ) : maxed && !activeCancel ? (
            <Badge variant="destructive">خلص المحاولات — محتاج قرار إلغاء</Badge>
          ) : (
            <span className="text-xs text-muted-foreground">
              {attempts.length}/{s.max_attempts} · باقي{" "}
              {Math.max(s.max_attempts - attempts.length, 0)}
            </span>
          )}
        </div>
        {last && (
          <div className="mt-1 text-xs text-muted-foreground">
            آخر مكالمة: {fmtDateTime(last.created_at)} · {last.user_name ?? "—"} ·{" "}
            <b>{outcomeLabel(last.outcome)}</b>
            {last.callback_at && <> · نكلمه {fmtDateTime(last.callback_at)}</>}
          </div>
        )}
        <div className="mt-2 flex items-center gap-2">
          {canCall && (
            <Button className="flex-1" onClick={() => setCalling(true)}>
              <PhoneCall className="h-4 w-4 me-1" />
              سجّل مكالمة {attempts.length + 1} · يوم{" "}
              {attemptDay(attempts.length + 1, s.attempts_per_day)}
            </Button>
          )}
          {canWrite && (
            <Select value={data.ops?.assigned_to ?? "none"} onValueChange={assign}>
              <SelectTrigger className="h-9 w-36">
                <SelectValue placeholder="المسؤول" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">مش متوزع</SelectItem>
                {(staff ?? []).map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        {attempts.length > 0 && (
          <details className="mt-2">
            <summary className="cursor-pointer text-xs text-muted-foreground">
              سجل المكالمات ({attempts.length})
            </summary>
            <div className="mt-1 space-y-1">
              {attempts.map((a) => (
                <div
                  key={a.id}
                  className="flex justify-between gap-2 border-b py-1 text-xs last:border-0"
                >
                  <span>
                    #{a.attempt_no} (يوم {a.day_no}) · <b>{outcomeLabel(a.outcome)}</b>
                    {a.notes && <span className="text-muted-foreground"> — {a.notes}</span>}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {fmtDateTime(a.created_at)} · {a.user_name ?? "—"}
                  </span>
                </div>
              ))}
            </div>
          </details>
        )}
      </section>

      <BostaBlock order={order} canWrite={canWrite} confirmed={confirmed} />

      {/* Follow-ups */}
      {data.followups.map((f) => (
        <FollowupCard key={f.id} f={f} canWrite={canWrite} onDone={done} />
      ))}

      {/* Cancellation */}
      {data.cancellations.map((c) => (
        <section
          key={c.id}
          className={cn(
            "rounded-xl border p-3 text-sm",
            c.voided_at ? "opacity-60" : "border-destructive/30",
          )}
        >
          <div className="flex items-center justify-between">
            <b>إلغاء — {cancelReasonLabel(c.reason)}</b>
            {c.voided_at ? (
              <Badge variant="outline">اتلغى التسجيل</Badge>
            ) : (
              <Badge variant="destructive">
                {c.stage === "after_shipping" ? "بعد الشحن" : "قبل الشحن"}
              </Badge>
            )}
          </div>
          <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <span>الحالة قبلها: {c.previous_status ?? "—"}</span>
            <span>كان متأكد: {c.previously_confirmed ? "أيوه" : "لأ"}</span>
            <span>خرج للشحن: {c.physically_shipped ? "أيوه" : "لأ"}</span>
            <span>
              عاين: {c.inspected === "yes" ? "أيوه" : c.inspected === "no" ? "لأ" : "مش معروف"}
            </span>
            <span>
              مصاريف شحن: {c.shipping_charge_applies ? egp(Number(c.shipping_charge)) : "لا"}
            </span>
            <span>شحن مرتجع: {egp(Number(c.return_charge ?? 0))}</span>
            <span>بواسطة: {c.user_name ?? "—"}</span>
            <span>{fmtDateTime(c.created_at)}</span>
          </div>
          {(c.reason_note || c.notes) && (
            <div className="mt-1 text-xs">
              {[c.reason_note, c.notes].filter(Boolean).join(" — ")}
            </div>
          )}
          {c.voided_at && <div className="mt-1 text-xs">سبب التصحيح: {c.void_reason}</div>}
          {!c.voided_at && canAdmin && <VoidCancel id={c.id} onDone={done} />}
        </section>
      ))}

      {/* Returns */}
      {data.returns.map((r) => (
        <ReturnCard key={r.id} r={r} canWrite={canWrite} onDone={done} />
      ))}

      {data.audit.length > 0 && (
        <details className="rounded-xl border p-3">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            سجل التعديلات التشغيلية ({data.audit.length})
          </summary>
          <div className="mt-2 space-y-1">
            {data.audit.map((a) => (
              <div
                key={a.id}
                className="text-[11px] text-muted-foreground border-b pb-1 last:border-0"
              >
                {fmtDateTime(a.created_at)} · {a.user_name ?? "system"} · {a.entity} · {a.action}
                {a.entity === "orders" && a.before && a.after && (
                  <span>
                    {" "}
                    · {JSON.stringify(a.before)} ← {JSON.stringify(a.after)}
                  </span>
                )}
              </div>
            ))}
          </div>
        </details>
      )}

      {calling && (
        <RecordCallDialog
          open={calling}
          onOpenChange={setCalling}
          orderId={order.id}
          orderNumber={order.order_number}
          nextAttempt={attempts.length + 1}
          perDay={s.attempts_per_day}
          onDone={done}
        />
      )}
      <FollowupDialog open={fuOpen} onOpenChange={setFuOpen} orderId={order.id} onDone={done} />
      <CancelDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        order={order}
        confirmed={confirmed}
        onDone={done}
      />
      <ReturnCreateDialog
        kind={retKind}
        onClose={() => setRetKind(null)}
        orderId={order.id}
        onDone={done}
      />
    </div>
  );
}

function FollowupCard({ f, canWrite, onDone }: { f: any; canWrite: boolean; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [status, setStatus] = useState(f.status);
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const notes = [...(f.order_followup_notes ?? [])].sort((a: any, b: any) =>
    a.created_at.localeCompare(b.created_at),
  );
  const save = async (extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      await rpc("order_followup_update", {
        p_id: f.id,
        p_status: status !== f.status ? status : null,
        p_priority: null,
        p_assigned_to: null,
        p_clear_assignee: false,
        p_next_at: next ? new Date(next).toISOString() : null,
        p_clear_next: false,
        p_note: note || null,
        ...extra,
      });
      setNote("");
      setNext("");
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className={cn(
        "rounded-xl border p-3",
        f.status === "resolved" ? "opacity-70" : f.priority === "urgent" && "border-destructive/40",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <b className="text-sm">متابعة — {followupCategoryLabel(f.category)}</b>
        <div className="flex gap-1">
          <Badge variant={f.priority === "urgent" ? "destructive" : "secondary"}>
            {priorityLabel(f.priority)}
          </Badge>
          <Badge variant="outline">{followupStatusLabel(f.status)}</Badge>
        </div>
      </div>
      <div className="text-xs text-muted-foreground">
        {f.created_by_name ?? "—"} · {fmtDateTime(f.created_at)} · المسؤول:{" "}
        {f.assigned_name ?? "مش متوزع"}
        {f.next_followup_at && <> · الجاية: {fmtDateTime(f.next_followup_at)}</>}
      </div>
      {f.description && <div className="mt-1 text-sm">{f.description}</div>}
      {notes.length > 0 && (
        <div className="mt-2 space-y-1 border-s-2 ps-2">
          {notes.map((n: any) => (
            <div key={n.id} className="text-xs">
              <span className="text-muted-foreground">
                {fmtDateTime(n.created_at)} · {n.user_name}:
              </span>{" "}
              {n.body}
            </div>
          ))}
        </div>
      )}
      {canWrite && f.status !== "resolved" && (
        <div className="mt-2 space-y-2">
          <Textarea
            rows={2}
            placeholder="ملاحظة جديدة"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="h-9 w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FOLLOWUP_STATUSES.map((s) => (
                  <SelectItem key={s.v} value={s.v}>
                    {s.l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              type="datetime-local"
              className="h-9 w-48"
              value={next}
              onChange={(e) => setNext(e.target.value)}
              title="المتابعة الجاية"
            />
            <Select value="" onValueChange={(v) => save({ p_priority: v })}>
              <SelectTrigger className="h-9 w-28">
                <SelectValue placeholder="الأولوية" />
              </SelectTrigger>
              <SelectContent>
                {PRIORITIES.map((p) => (
                  <SelectItem key={p.v} value={p.v}>
                    {p.l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              size="sm"
              disabled={busy || (!note && status === f.status && !next)}
              onClick={() => save()}
            >
              حفظ
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

function ReturnCard({ r, canWrite, onDone }: { r: any; canWrite: boolean; onDone: () => void }) {
  const [note, setNote] = useState("");
  const set = async (status: string) => {
    try {
      await rpc("order_return_update", { p_id: r.id, p_status: status, p_note: note || null });
      setNote("");
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const restocked = async () => {
    try {
      await rpc("order_return_mark_restocked", { p_id: r.id });
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const open = !["closed", "not_applicable", "damaged"].includes(r.status);
  return (
    <section className="rounded-xl border p-3 text-sm">
      <div className="flex items-center justify-between">
        <b>{RETURN_KINDS[r.kind] ?? r.kind}</b>
        <Badge variant="outline">{returnStatusLabel(r.status)}</Badge>
      </div>
      <div className="text-xs text-muted-foreground">
        {r.created_by_name ?? "—"} · {fmtDateTime(r.created_at)}
        {r.restocked_at && <> · رجع المخزون {fmtDateTime(r.restocked_at)}</>}
      </div>
      {r.notes && <div className="mt-1 whitespace-pre-line text-xs">{r.notes}</div>}
      {canWrite && open && (
        <div className="mt-2 space-y-2">
          <Input
            placeholder="ملاحظة (اختياري)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="h-9"
          />
          <div className="flex flex-wrap gap-1.5">
            {r.status === "awaiting_return" && (
              <Button size="sm" variant="outline" onClick={() => set("returned")}>
                وصل المخزن
              </Button>
            )}
            {["returned", "discrepancy"].includes(r.status) && (
              <>
                <Button size="sm" variant="outline" onClick={() => set("sellable")}>
                  صالح للبيع
                </Button>
                <Button size="sm" variant="outline" onClick={() => set("damaged")}>
                  تالف
                </Button>
              </>
            )}
            {r.status !== "discrepancy" && (
              <Button size="sm" variant="outline" onClick={() => set("discrepancy")}>
                فيه فرق
              </Button>
            )}
            {r.status === "sellable" && (
              <Button size="sm" onClick={restocked} title="بعد ما تعمل Restock في شوبيفاي">
                اتعمل Restock في شوبيفاي
              </Button>
            )}
          </div>
          {r.status === "sellable" && (
            <div className="text-[11px] text-muted-foreground">
              المخزون بيرجع من شوبيفاي بس (Refund/Return مع Restock) — الزرار بيسجل إنه حصل مرة
              واحدة عشان ميتكررش.
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function VoidCancel({ id, onDone }: { id: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <>
      <button
        type="button"
        className="mt-1 text-[11px] text-muted-foreground underline"
        onClick={() => setOpen(true)}
      >
        تصحيح: إلغاء التسجيل (أدمن)
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm" dir="rtl">
          <DialogHeader>
            <DialogTitle>إلغاء تسجيل الإلغاء</DialogTitle>
            <DialogDescription>
              السجل هيفضل محفوظ. حالة الأوردر هترجع لحالة شوبيفاي مع أول مزامنة.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            placeholder="سبب التصحيح"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <DialogFooter>
            <Button
              variant="destructive"
              onClick={async () => {
                try {
                  await rpc("order_cancel_void", { p_id: id, p_reason: reason });
                  setOpen(false);
                  onDone();
                } catch (e) {
                  toast.error((e as Error).message);
                }
              }}
            >
              تأكيد
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function ReturnCreateDialog({
  kind,
  onClose,
  orderId,
  onDone,
}: {
  kind: string | null;
  onClose: () => void;
  orderId: string;
  onDone: () => void;
}) {
  const [notes, setNotes] = useState("");
  useEffect(() => setNotes(""), [kind]);
  return (
    <Dialog open={!!kind} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-sm" dir="rtl">
        <DialogHeader>
          <DialogTitle>{kind ? RETURN_KINDS[kind] : ""}</DialogTitle>
          <DialogDescription>
            التحصيل الأصلي بيفضل في تاريخه. أي فلوس راجعة أو مدفوعة زيادة بتتسجل من شوبيفاي كحركة
            منفصلة بتاريخها.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          rows={3}
          placeholder="إيه اللي راجع / المستبدل / الملاحظات"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
        <DialogFooter>
          <Button
            onClick={async () => {
              try {
                await rpc("order_return_create", {
                  p_order: orderId,
                  p_kind: kind,
                  p_notes: notes || null,
                });
                onClose();
                onDone();
              } catch (e) {
                toast.error((e as Error).message);
              }
            }}
          >
            سجّل
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ cancellation form
export function CancelDialog({
  open,
  onOpenChange,
  order,
  confirmed,
  onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  order: any;
  confirmed: boolean;
  onDone?: () => void;
}) {
  const [shipped, setShipped] = useState(order.order_status === "Shipped");
  const [reason, setReason] = useState("");
  const [reasonNote, setReasonNote] = useState("");
  const [inspected, setInspected] = useState("unknown");
  const [attempted, setAttempted] = useState(true);
  const [applies, setApplies] = useState(false);
  const [charge, setCharge] = useState("");
  const [returnCharge, setReturnCharge] = useState("");
  const [paid, setPaid] = useState("");
  const [refund, setRefund] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setShipped(order.order_status === "Shipped");
    setReason("");
    setReasonNote("");
    setInspected("unknown");
    setAttempted(true);
    setApplies(false);
    setCharge(String(order.shipping_cost ?? ""));
    setReturnCharge("");
    setPaid("");
    setRefund("");
    setNotes("");
  }, [open, order.order_status, order.shipping_cost]);

  const reasons = shipped ? CANCEL_REASONS_AFTER : CANCEL_REASONS_BEFORE;
  const mustCharge = (SHIPPING_CHARGED_REASONS as readonly string[]).includes(reason);
  const chargeOn = shipped && (mustCharge || applies);
  const isRefusal = reason === "refused_no_inspection" || reason === "refused_after_inspection";

  const save = async () => {
    if (!reason) return toast.error("لازم تختار السبب");
    setBusy(true);
    try {
      await rpc("order_cancel", {
        p_order: order.id,
        p: {
          reason,
          reason_note: reasonNote,
          physically_shipped: shipped,
          courier_attempted: shipped ? attempted : null,
          inspected: isRefusal ? undefined : inspected,
          shipping_charge_applies: chargeOn,
          shipping_charge: chargeOn ? charge : "",
          return_charge: shipped ? returnCharge : "",
          customer_paid: paid,
          refund_info: refund,
          notes,
        },
      });
      toast.success("الإلغاء اتسجل");
      onOpenChange(false);
      onDone?.();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto" dir="rtl">
        <DialogHeader>
          <DialogTitle>إلغاء {order.order_number}</DialogTitle>
          <DialogDescription>
            الحالة دلوقتي: {order.order_status} · {confirmed ? "كان متأكد" : "مكانش متأكد"} ·{" "}
            {order.payment_gateway ?? "—"} · {egp(Number(order.total_selling_price ?? 0))}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="flex items-center justify-between rounded-lg border p-2">
            <span>الأوردر خرج فعلاً مع المندوب؟</span>
            <Switch
              checked={shipped}
              onCheckedChange={(v) => {
                setShipped(v);
                setReason("");
              }}
            />
          </div>
          <div>
            <Label>السبب</Label>
            <div className="mt-1 grid gap-1.5">
              {reasons.map((r) => (
                <button
                  key={r.v}
                  type="button"
                  onClick={() => setReason(r.v)}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-right",
                    reason === r.v
                      ? "border-primary bg-primary/10 font-medium"
                      : "hover:bg-muted/50",
                  )}
                >
                  {r.l}
                </button>
              ))}
            </div>
          </div>
          {(reason === "other_before" || reason === "other_after") && (
            <div>
              <Label>اكتب السبب</Label>
              <Textarea
                rows={2}
                value={reasonNote}
                onChange={(e) => setReasonNote(e.target.value)}
              />
            </div>
          )}
          {shipped && reason && (
            <>
              {!isRefusal && (
                <div>
                  <Label>العميل عاين المنتج؟</Label>
                  <Select value={inspected} onValueChange={setInspected}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unknown">مش معروف</SelectItem>
                      <SelectItem value="yes">أيوه</SelectItem>
                      <SelectItem value="no">لأ</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="flex items-center justify-between rounded-lg border p-2">
                <span>المندوب حاول يوصّل؟</span>
                <Switch checked={attempted} onCheckedChange={setAttempted} />
              </div>
              <div className="rounded-lg border p-2 space-y-2">
                <div className="flex items-center justify-between">
                  <span>مصاريف الشحن عليها</span>
                  {mustCharge ? (
                    <Badge>إجباري</Badge>
                  ) : (
                    <Switch checked={applies} onCheckedChange={setApplies} />
                  )}
                </div>
                {chargeOn && (
                  <div>
                    <Label className="text-xs">
                      مصاريف الشحن الفعلية (المتسجلة على الأوردر:{" "}
                      {egp(Number(order.shipping_cost ?? 0))})
                    </Label>
                    <Input
                      type="number"
                      min={0}
                      value={charge}
                      onChange={(e) => setCharge(e.target.value)}
                    />
                  </div>
                )}
                <div>
                  <Label className="text-xs">شحن مرتجع إضافي (لو فيه)</Label>
                  <Input
                    type="number"
                    min={0}
                    value={returnCharge}
                    onChange={(e) => setReturnCharge(e.target.value)}
                  />
                </div>
                <div className="text-[11px] text-muted-foreground">
                  دي مصاريف متحمّلة في الأرباح والخسائر — مش بتتخصم من الكاش إلا لما تتدفع فعلاً أو
                  تتخصم من تسوية شركة الشحن.
                </div>
              </div>
            </>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">العميل دفع (لو فيه)</Label>
              <Input type="number" min={0} value={paid} onChange={(e) => setPaid(e.target.value)} />
            </div>
            <div>
              <Label className="text-xs">بيانات الاسترداد</Label>
              <Input value={refund} onChange={(e) => setRefund(e.target.value)} />
            </div>
          </div>
          <div>
            <Label className="text-xs">ملاحظات</Label>
            <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          {shipped && (
            <div className="text-[11px] text-muted-foreground">
              المنتجات هتتسجل "مستنية ترجع" — المخزون مش بيزيد غير بعد ما توصل وتتفحص.
            </div>
          )}
        </div>
        <DialogFooter>
          <Button
            variant="destructive"
            className="w-full"
            disabled={busy || !reason}
            onClick={save}
          >
            سجّل الإلغاء
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
