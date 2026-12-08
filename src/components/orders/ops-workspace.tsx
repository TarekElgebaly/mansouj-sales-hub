/* eslint-disable @typescript-eslint/no-explicit-any */
// Order operations workspace: dashboard, Confirmation, Follow-up, Shipping and
// Cancellation analytics lists. Every write goes through backend functions that
// check permissions and timestamps; nothing here computes money on its own.
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import { Download, MessageCircle, Phone, PhoneCall, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { egp, fmtDateTime } from "@/lib/format";
import { exportCsv, exportXlsx } from "@/lib/export-table";
import { BulkBostaButton, useBostaShipments } from "./bosta-panel";
import { BOSTA_STATES } from "@/lib/bosta";
import {
  CALL_OUTCOMES,
  CANCEL_REASONS_AFTER,
  CANCEL_REASONS_BEFORE,
  CONFIRM_FILTERS,
  FOLLOWUP_CATEGORIES,
  FOLLOWUP_STATUSES,
  PRIORITIES,
  attemptDay,
  cancelReasonLabel,
  followupCategoryLabel,
  followupStatusLabel,
  matchesConfirmFilter,
  outcomeLabel,
  priorityLabel,
  sortQueue,
  telLink,
  waLink,
  type ConfirmFilter,
  type QueueRow,
} from "@/lib/order-ops";

export const rpc = async (fn: string, args: Record<string, unknown>) => {
  const { data, error } = await (supabase as any).rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
};

export function useOpsInvalidate() {
  const qc = useQueryClient();
  return () => {
    for (const k of [
      "ops-queue",
      "ops-dashboard",
      "ops-followups",
      "ops-order",
      "orders",
      "ops-analytics",
    ])
      qc.invalidateQueries({ queryKey: [k] });
  };
}

export function useOpsQueue() {
  return useQuery({
    queryKey: ["ops-queue"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("order_ops_queue")
        .select("*")
        .in("order_status", ["New", "Ready", "Shipped"]);
      if (error) throw new Error(error.message);
      return (data ?? []) as QueueRow[];
    },
  });
}

export function useOpsDashboard() {
  return useQuery({
    queryKey: ["ops-dashboard"],
    refetchInterval: 60_000,
    queryFn: async () => (await rpc("order_ops_dashboard", {})) as Record<string, number>,
  });
}

export function useStaff() {
  return useQuery({
    queryKey: ["ops-staff"],
    staleTime: 10 * 60_000,
    queryFn: async () => ((await rpc("ops_staff", {})) ?? []) as { id: string; name: string }[],
  });
}

export function useFollowups() {
  return useQuery({
    queryKey: ["ops-followups"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("order_followups")
        .select(
          "*, orders(id, order_number, customer_full_name, phone, order_status, confirmation_status, shipping_company)",
        )
        .neq("status", "resolved")
        .order("created_at", { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []) as any[];
    },
  });
}

// ------------------------------------------------------------------ dashboard
export type WorkspaceTab = "all" | "confirm" | "followup" | "shipping" | "analytics";

const DASH: { k: string; l: string; tab: WorkspaceTab; f?: string; tone?: string }[] = [
  { k: "awaiting_confirmation", l: "مستني تأكيد", tab: "confirm", f: "all" },
  { k: "call_due_now", l: "عليه الدور دلوقتي", tab: "confirm", f: "due", tone: "warn" },
  { k: "overdue_callbacks", l: "معاودة اتصال متأخرة", tab: "confirm", f: "callback", tone: "bad" },
  { k: "max_attempts", l: "خلص 12 محاولة", tab: "confirm", f: "max", tone: "bad" },
  { k: "confirmed_awaiting_shipping", l: "متأكد ومستني شحن", tab: "shipping", f: "ready" },
  { k: "shipped", l: "اتشحن", tab: "shipping", f: "shipped" },
  { k: "open_followups", l: "متابعات مفتوحة", tab: "followup", f: "open" },
  { k: "urgent_followups", l: "متابعات عاجلة", tab: "followup", f: "urgent", tone: "bad" },
  { k: "overdue_followups", l: "متابعات متأخرة", tab: "followup", f: "overdue", tone: "warn" },
  { k: "awaiting_return", l: "مرتجعات لسه موصلتش", tab: "followup", f: "returns" },
];

export function OpsDashboard({ onPick }: { onPick: (tab: WorkspaceTab, filter?: string) => void }) {
  const { data } = useOpsDashboard();
  return (
    <div className="mb-3 flex gap-2 overflow-x-auto pb-1 -mx-1 px-1 snap-x" data-no-swipe>
      {DASH.map((d) => {
        const n = Number(data?.[d.k] ?? 0);
        return (
          <button
            key={d.k}
            type="button"
            onClick={() => onPick(d.tab, d.f)}
            className={cn(
              "snap-start shrink-0 rounded-xl border bg-card px-3 py-2 text-right min-w-[118px] hover:bg-muted/40",
              n > 0 && d.tone === "bad" && "border-destructive/40",
              n > 0 && d.tone === "warn" && "border-amber-500/50",
            )}
          >
            <div className="text-[11px] text-muted-foreground leading-tight">{d.l}</div>
            <div
              className={cn(
                "text-xl font-semibold tabular-nums",
                n > 0 && d.tone === "bad" && "text-destructive",
                n > 0 && d.tone === "warn" && "text-amber-600",
              )}
            >
              {data ? n : "…"}
            </div>
          </button>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ shared bits
function Chips<T extends string>({
  value,
  onChange,
  options,
  counts,
}: {
  value: T;
  onChange: (v: T) => void;
  options: readonly { v: T; l: string }[];
  counts?: Partial<Record<T, number>>;
}) {
  return (
    <div className="flex gap-1.5 overflow-x-auto pb-1" data-no-swipe>
      {options.map((o) => (
        <button
          key={o.v}
          type="button"
          onClick={() => onChange(o.v)}
          className={cn(
            "shrink-0 rounded-full border px-3 py-1 text-xs",
            value === o.v
              ? "bg-primary text-primary-foreground border-primary"
              : "bg-card hover:bg-muted/50",
          )}
        >
          {o.l}
          {counts?.[o.v] != null && <span className="ms-1 opacity-70">{counts[o.v]}</span>}
        </button>
      ))}
    </div>
  );
}

export function ContactButtons({
  phone,
  second,
}: {
  phone?: string | null;
  second?: string | null;
}) {
  return (
    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      {phone && (
        <a
          href={telLink(phone)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-md border hover:bg-muted"
          title={phone}
        >
          <Phone className="h-4 w-4" />
        </a>
      )}
      {phone && (
        <a
          href={waLink(phone)}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-8 w-8 items-center justify-center rounded-md border hover:bg-muted"
          title="WhatsApp"
        >
          <MessageCircle className="h-4 w-4" />
        </a>
      )}
      {second && (
        <a
          href={telLink(second)}
          className="inline-flex h-8 items-center justify-center rounded-md border px-2 text-[11px] hover:bg-muted"
          title={second}
        >
          رقم 2
        </a>
      )}
    </div>
  );
}

const relTime = (iso?: string | null) => {
  if (!iso) return "—";
  const diff = (Date.parse(iso) - Date.now()) / 60_000;
  const abs = Math.abs(diff);
  const s =
    abs < 60
      ? `${Math.round(abs)} د`
      : abs < 1440
        ? `${Math.round(abs / 60)} س`
        : `${Math.round(abs / 1440)} يوم`;
  return diff <= 0 ? `من ${s}` : `بعد ${s}`;
};

function AttemptDots({ attempts, max, perDay }: { attempts: number; max: number; perDay: number }) {
  return (
    <div className="flex items-center gap-0.5" title={`${attempts}/${max}`}>
      {Array.from({ length: max }, (_, i) => (
        <span
          key={i}
          className={cn(
            "h-1.5 w-2.5 rounded-sm",
            i < attempts ? "bg-primary" : "bg-muted",
            (i + 1) % perDay === 0 && i + 1 < max && "me-1",
          )}
        />
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ record a call
export function RecordCallDialog({
  open,
  onOpenChange,
  orderId,
  orderNumber,
  nextAttempt,
  perDay,
  onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  orderId: string;
  orderNumber: string;
  nextAttempt: number;
  perDay: number;
  onDone?: () => void;
}) {
  const [outcome, setOutcome] = useState<string>("");
  const [notes, setNotes] = useState("");
  const [callback, setCallback] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setOutcome("");
      setNotes("");
      setCallback("");
    }
  }, [open]);

  const save = async () => {
    if (!outcome) return toast.error("اختار نتيجة المكالمة");
    setBusy(true);
    try {
      await rpc("order_record_call", {
        p_order: orderId,
        p_expected_attempt: nextAttempt,
        p_outcome: outcome,
        p_notes: notes || null,
        p_callback_at: outcome === "callback" && callback ? new Date(callback).toISOString() : null,
      });
      toast.success(`اتسجلت مكالمة ${nextAttempt} — ${orderNumber}`);
      onOpenChange(false);
      onDone?.();
    } catch (e) {
      toast.error((e as Error).message);
      onDone?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" dir="rtl">
        <DialogHeader>
          <DialogTitle>
            مكالمة {nextAttempt} · يوم {attemptDay(nextAttempt, perDay)} — {orderNumber}
          </DialogTitle>
          <DialogDescription>الوقت واسمك بيتسجلوا تلقائي.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-2">
          {CALL_OUTCOMES.map((o) => (
            <button
              key={o.v}
              type="button"
              onClick={() => setOutcome(o.v)}
              className={cn(
                "rounded-lg border px-3 py-3 text-sm",
                outcome === o.v
                  ? "border-primary bg-primary/10 font-semibold"
                  : "hover:bg-muted/50",
                o.v === "confirmed" && "text-emerald-700",
                o.v === "cancel_requested" && "text-destructive",
              )}
            >
              {o.l}
            </button>
          ))}
        </div>
        {outcome === "callback" && (
          <div>
            <Label>نكلمه إمتى؟</Label>
            <Input
              type="datetime-local"
              value={callback}
              onChange={(e) => setCallback(e.target.value)}
            />
          </div>
        )}
        <div>
          <Label>ملاحظة {outcome === "other" ? "(مطلوبة)" : "(اختياري)"}</Label>
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        <DialogFooter>
          <Button className="w-full" onClick={save} disabled={busy || !outcome}>
            {busy && <Loader2 className="h-4 w-4 me-1 animate-spin" />}سجّل المكالمة
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ confirmation
export function ConfirmationTab({
  rows,
  userId,
  initialFilter,
  onOpen,
}: {
  rows: QueueRow[];
  userId: string | null;
  initialFilter?: string;
  onOpen: (id: string, list: string[]) => void;
}) {
  const [filter, setFilter] = useState<ConfirmFilter>((initialFilter as ConfirmFilter) ?? "all");
  const [emp, setEmp] = useState("all");
  const [q, setQ] = useState("");
  const [calling, setCalling] = useState<QueueRow | null>(null);
  const invalidate = useOpsInvalidate();
  const { data: staff } = useStaff();
  useEffect(() => {
    if (initialFilter) setFilter(initialFilter as ConfirmFilter);
  }, [initialFilter]);

  const base = useMemo(() => rows.filter((r) => r.in_confirmation), [rows]);
  const counts = useMemo(() => {
    const c: Partial<Record<ConfirmFilter, number>> = {};
    for (const f of CONFIRM_FILTERS)
      c[f.v] = base.filter((r) => matchesConfirmFilter(r, f.v, userId)).length;
    return c;
  }, [base, userId]);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return base
      .filter((r) => matchesConfirmFilter(r, filter, userId))
      .filter((r) => emp === "all" || r.assigned_to === emp)
      .filter(
        (r) =>
          !s ||
          [r.order_number, r.customer_full_name, r.phone].some((v) => v?.toLowerCase().includes(s)),
      )
      .sort(sortQueue);
  }, [base, filter, emp, q, userId]);
  const ids = list.map((r) => r.order_id);

  return (
    <div className="space-y-3" dir="rtl">
      <Chips value={filter} onChange={setFilter} options={CONFIRM_FILTERS} counts={counts} />
      <div className="flex gap-2">
        <Input
          placeholder="بحث برقم الأوردر / الاسم / الموبايل"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="h-9"
        />
        <Select value={emp} onValueChange={setEmp}>
          <SelectTrigger className="h-9 w-36">
            <SelectValue placeholder="الموظف" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">كل الموظفين</SelectItem>
            {(staff ?? []).map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {list.length === 0 && (
        <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          مفيش أوردرات هنا.
        </div>
      )}
      <div className="space-y-2">
        {list.map((r) => {
          const next = r.attempts + 1;
          const maxed = r.attempts >= r.max_attempts || r.needs_cancel_decision;
          const due = r.next_contact_at && Date.parse(r.next_contact_at) <= Date.now();
          return (
            <div
              key={r.order_id}
              onClick={() => onOpen(r.order_id, ids)}
              className={cn(
                "rounded-xl border bg-card p-3 cursor-pointer hover:bg-muted/30",
                maxed && "border-destructive/40",
                !maxed && due && "border-amber-500/50",
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <span>{r.order_number}</span>
                    <span className="truncate font-normal">{r.customer_full_name}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {r.city ?? "—"} · {egp(Number(r.total_selling_price ?? 0))} ·{" "}
                    {r.payment_gateway ?? "—"}
                  </div>
                </div>
                <ContactButtons phone={r.phone} second={r.second_phone} />
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <AttemptDots
                  attempts={r.attempts}
                  max={r.max_attempts}
                  perDay={r.attempts_per_day}
                />
                <span className="text-[11px] text-muted-foreground">
                  {r.attempts}/{r.max_attempts} · باقي {r.remaining_attempts}
                </span>
              </div>
              <div className="mt-1 text-xs text-muted-foreground">
                {r.attempts > 0 ? (
                  <>
                    آخر مكالمة {relTime(r.last_at)} · {r.last_by ?? "—"} ·{" "}
                    <b>{outcomeLabel(r.last_outcome)}</b>
                    {r.last_notes && <span> — {r.last_notes}</span>}
                  </>
                ) : (
                  "لسه محدش كلمه"
                )}
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <div className="text-xs">
                  {maxed ? (
                    <Badge variant="destructive">محتاج قرار إلغاء</Badge>
                  ) : (
                    <span
                      className={cn(due ? "text-amber-700 font-medium" : "text-muted-foreground")}
                    >
                      المكالمة الجاية: {r.next_contact_at ? fmtDateTime(r.next_contact_at) : "—"}
                    </span>
                  )}
                  {r.assigned_name && (
                    <span className="ms-2 text-muted-foreground">· {r.assigned_name}</span>
                  )}
                  {r.open_followups > 0 && (
                    <Badge variant="outline" className="ms-2">
                      متابعة {r.open_followups}
                    </Badge>
                  )}
                </div>
                {!maxed && (
                  <Button
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      setCalling(r);
                    }}
                  >
                    <PhoneCall className="h-4 w-4 me-1" />
                    مكالمة {next}
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {calling && (
        <RecordCallDialog
          open={!!calling}
          onOpenChange={(v) => !v && setCalling(null)}
          orderId={calling.order_id}
          orderNumber={calling.order_number}
          nextAttempt={calling.attempts + 1}
          perDay={calling.attempts_per_day}
          onDone={invalidate}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ follow-up
const FU_FILTERS = [
  { v: "open", l: "كل المفتوح" },
  { v: "urgent", l: "عاجل" },
  { v: "overdue", l: "متأخر" },
  { v: "unassigned", l: "مش متوزع" },
  { v: "mine", l: "بتوعي" },
  { v: "waiting", l: "مستني رد" },
  { v: "returns", l: "مرتجعات" },
] as const;

export function FollowupTab({
  userId,
  initialFilter,
  onOpen,
}: {
  userId: string | null;
  initialFilter?: string;
  onOpen: (id: string, list: string[]) => void;
}) {
  const [filter, setFilter] = useState<(typeof FU_FILTERS)[number]["v"]>(
    (initialFilter as any) ?? "open",
  );
  useEffect(() => {
    if (initialFilter) setFilter(initialFilter as any);
  }, [initialFilter]);
  const { data: rows = [] } = useFollowups();
  const { data: returns = [] } = useQuery({
    queryKey: ["ops-followups", "returns"],
    queryFn: async () => {
      const { data } = await (supabase as any)
        .from("order_returns")
        .select("*, orders(id, order_number, customer_full_name, phone, shipping_company)")
        .in("status", ["awaiting_return", "returned", "sellable", "discrepancy"])
        .order("created_at");
      return (data ?? []) as any[];
    },
  });
  const now = Date.now();
  const pick = (f: string, r: any) =>
    f === "open" ||
    (f === "urgent" && r.priority === "urgent") ||
    (f === "overdue" && r.next_followup_at && Date.parse(r.next_followup_at) < now) ||
    (f === "unassigned" && !r.assigned_to) ||
    (f === "mine" && r.assigned_to === userId) ||
    (f === "waiting" && (r.status === "waiting_customer" || r.status === "waiting_courier"));
  const counts: Record<string, number> = {};
  for (const f of FU_FILTERS)
    counts[f.v] = f.v === "returns" ? returns.length : rows.filter((r) => pick(f.v, r)).length;
  const rank = { urgent: 0, high: 1, normal: 2 } as Record<string, number>;
  const list = rows
    .filter((r) => pick(filter, r))
    .sort(
      (a, b) =>
        rank[a.priority] - rank[b.priority] ||
        (a.next_followup_at ?? "9").localeCompare(b.next_followup_at ?? "9"),
    );
  const ids = (filter === "returns" ? returns : list).map((r: any) => r.order_id);

  return (
    <div className="space-y-3" dir="rtl">
      <Chips value={filter} onChange={setFilter} options={FU_FILTERS} counts={counts} />
      {filter === "returns" ? (
        returns.length === 0 ? (
          <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            مفيش مرتجعات مفتوحة.
          </div>
        ) : (
          returns.map((r: any) => (
            <div
              key={r.id}
              onClick={() => onOpen(r.order_id, ids)}
              className="rounded-xl border bg-card p-3 cursor-pointer hover:bg-muted/30"
            >
              <div className="flex justify-between text-sm">
                <b>{r.orders?.order_number}</b>
                <Badge variant="outline">
                  {r.status === "awaiting_return"
                    ? "مستني يرجع"
                    : r.status === "returned"
                      ? "وصل المخزن"
                      : r.status === "sellable"
                        ? "صالح — لسه مرجعش المخزون"
                        : "فيه فرق"}
                </Badge>
              </div>
              <div className="text-xs text-muted-foreground">
                {r.orders?.customer_full_name} · من {relTime(r.created_at)}
              </div>
            </div>
          ))
        )
      ) : list.length === 0 ? (
        <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          مفيش حالات متابعة هنا.
        </div>
      ) : (
        list.map((r) => {
          const overdue = r.next_followup_at && Date.parse(r.next_followup_at) < now;
          return (
            <div
              key={r.id}
              onClick={() => onOpen(r.order_id, ids)}
              className={cn(
                "rounded-xl border bg-card p-3 cursor-pointer hover:bg-muted/30",
                r.priority === "urgent" && "border-destructive/40",
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold">
                    {r.orders?.order_number}{" "}
                    <span className="font-normal">{r.orders?.customer_full_name}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {r.orders?.order_status} · {r.orders?.confirmation_status} ·{" "}
                    {r.orders?.shipping_company ?? "شركة الشحن غير محددة"}
                  </div>
                </div>
                <ContactButtons phone={r.orders?.phone} />
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                <Badge
                  variant={
                    r.priority === "urgent"
                      ? "destructive"
                      : r.priority === "high"
                        ? "default"
                        : "secondary"
                  }
                >
                  {priorityLabel(r.priority)}
                </Badge>
                <Badge variant="outline">{followupCategoryLabel(r.category)}</Badge>
                <Badge variant="outline">{followupStatusLabel(r.status)}</Badge>
                {r.assigned_name ? (
                  <span className="text-muted-foreground">· {r.assigned_name}</span>
                ) : (
                  <span className="text-amber-700">· مش متوزع</span>
                )}
              </div>
              {r.description && <div className="mt-1 text-xs">{r.description}</div>}
              <div
                className={cn(
                  "mt-1 text-[11px]",
                  overdue ? "text-destructive" : "text-muted-foreground",
                )}
              >
                المتابعة الجاية: {r.next_followup_at ? fmtDateTime(r.next_followup_at) : "—"} ·
                اتفتحت {relTime(r.created_at)} · آخر تحديث {relTime(r.updated_at)}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

// ------------------------------------------------------------------ shipping
export function ShippingTab({
  rows,
  initialFilter,
  onOpen,
}: {
  rows: QueueRow[];
  initialFilter?: string;
  onOpen: (id: string, list: string[]) => void;
}) {
  const [f, setF] = useState<"ready" | "shipped">(
    (initialFilter as any) === "shipped" ? "shipped" : "ready",
  );
  const [sel, setSel] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (initialFilter === "shipped" || initialFilter === "ready") setF(initialFilter);
  }, [initialFilter]);
  const base = rows.filter((r) => r.in_shipping);
  const ready = base.filter((r) => r.order_status !== "Shipped");
  const shipped = base.filter((r) => r.order_status === "Shipped");
  const list = (f === "ready" ? ready : shipped).sort((a, b) =>
    a.order_number < b.order_number ? 1 : -1,
  );
  const ids = list.map((r) => r.order_id);
  const { data: bosta } = useBostaShipments(ids);
  const sendable = (id: string) => {
    const s = bosta?.get(id);
    return !s || s.status === "failed" || s.status === "voided";
  };
  const selected = [...sel].filter((id) => ids.includes(id) && sendable(id));
  const toggle = (id: string) =>
    setSel((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <div className="space-y-3" dir="rtl">
      <Chips
        value={f}
        onChange={setF}
        options={[
          { v: "ready", l: "جاهز للشحن" },
          { v: "shipped", l: "اتشحن" },
        ]}
        counts={{ ready: ready.length, shipped: shipped.length }}
      />
      {f === "ready" && list.length > 0 && (
        <div className="flex items-center justify-between gap-2" data-no-swipe>
          <button
            type="button"
            className="text-xs underline text-muted-foreground"
            onClick={() => setSel(new Set(ids.filter(sendable)))}
          >
            اختار كل اللي لسه متبعتش
          </button>
          <BulkBostaButton orderIds={selected} onDone={() => setSel(new Set())} />
        </div>
      )}
      {list.length === 0 && (
        <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          مفيش أوردرات هنا.
        </div>
      )}
      {list.map((r) => {
        const s = bosta?.get(r.order_id);
        return (
          <div
            key={r.order_id}
            onClick={() => onOpen(r.order_id, ids)}
            className="rounded-xl border bg-card p-3 cursor-pointer hover:bg-muted/30"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                {f === "ready" && (
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4"
                    disabled={!sendable(r.order_id)}
                    checked={sel.has(r.order_id)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggle(r.order_id)}
                  />
                )}
                <div>
                  <div className="text-sm font-semibold">
                    {r.order_number} <span className="font-normal">{r.customer_full_name}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {r.city ?? "—"} {r.area ? `· ${r.area}` : ""} ·{" "}
                    {egp(Number(r.total_selling_price ?? 0))} · {r.payment_gateway ?? "—"}
                  </div>
                </div>
              </div>
              <ContactButtons phone={r.phone} second={r.second_phone} />
            </div>
            <div className="mt-1 flex flex-wrap gap-1.5 text-xs">
              <Badge variant="secondary">{r.order_status}</Badge>
              {s?.status === "created" && (
                <Badge variant="outline">
                  بوسطة {s.tracking_number}
                  {s.last_state != null ? ` · ${BOSTA_STATES[s.last_state] ?? s.last_state}` : ""}
                </Badge>
              )}
              {s?.status === "unknown" && (
                <Badge variant="destructive">بوسطة: نتيجة غير مؤكدة</Badge>
              )}
              {s?.status === "failed" && (
                <Badge variant="destructive">بوسطة: فشل — افتح الأوردر</Badge>
              )}
              {s?.cost_status === "pending" && (
                <Badge variant="outline">تكلفة الشحن الفعلية لسه</Badge>
              )}
              {r.open_followups > 0 && (
                <Badge variant="outline">متابعة مفتوحة {r.open_followups}</Badge>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ analytics
const monthStart = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
};
const today = () => new Date().toISOString().slice(0, 10);

export function CancellationAnalytics() {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [city, setCity] = useState("");
  const [reason, setReason] = useState("all");
  const [emp, setEmp] = useState("all");
  const [company, setCompany] = useState("");
  const [sku, setSku] = useState("");
  const { data: staff } = useStaff();
  const { data, isLoading, error } = useQuery({
    queryKey: ["ops-analytics", from, to, city, reason, emp, company, sku],
    queryFn: async () =>
      (await rpc("order_cancellation_report", {
        p_from: from,
        p_to: to,
        p_city: city || null,
        p_reason: reason === "all" ? null : reason,
        p_user: emp === "all" ? null : emp,
        p_shipping_company: company || null,
        p_sku: sku || null,
      })) as any,
  });
  const pct = (v: any) => (v == null ? "—" : `${(Number(v) * 100).toFixed(1)}%`);
  const n = (v: any) => (v == null ? "—" : String(v));
  const stats: [string, string][] = data
    ? [
        ["إجمالي الإلغاءات", n(data.total_cancellations)],
        ["نسبة الإلغاء", pct(data.cancellation_rate)],
        ["قبل التأكيد", n(data.before_confirmation)],
        ["بعد التأكيد وقبل الشحن", n(data.after_confirmation_before_shipping)],
        ["بعد الشحن", n(data.after_shipping)],
        ["مردش بعد 12 محاولة", n(data.unreachable_max_attempts)],
        ["لغى والمندوب في الطريق", n(data.cancelled_courier_on_way)],
        ["رفض من غير معاينة", n(data.refused_no_inspection)],
        ["رفض بعد المعاينة", n(data.refused_after_inspection)],
        ["مرتجع بعد التسليم", n(data.returns_after_delivery)],
        ["استبدال بعد التسليم", n(data.exchanges_after_delivery)],
        ["خسارة شحن الإلغاءات", egp(Number(data.shipping_losses ?? 0))],
        ["شحن مرتجع إضافي", egp(Number(data.return_shipping_charges ?? 0))],
        ["نسبة نجاح التأكيد", pct(data.confirmation_success_rate)],
        ["متوسط المحاولات للتأكيد", n(data.avg_attempts_to_confirm)],
        ["متوسط الوقت للتأكيد (ساعة)", n(data.avg_hours_to_confirm)],
        ["إلغاءات سببها مسجل", n(data.cancellations_with_recorded_reason)],
        ["إلغاءات سببها غير معروف (قديمة)", n(data.cancellations_unknown_reason)],
      ]
    : [];

  const sheets = () => [
    { name: "Summary", rows: stats.map(([k, v]) => ({ metric: k, value: v })) },
    {
      name: "By reason",
      rows: Object.entries(data?.by_reason ?? {}).map(([k, v]) => ({
        reason: cancelReasonLabel(k),
        count: v,
      })),
    },
    { name: "By courier", rows: data?.delivery_failures_by_company ?? [] },
    { name: "Refused products", rows: data?.top_refused_after_inspection_products ?? [] },
    {
      name: "Repeat refusals",
      rows: (data?.repeat_refusal_customers ?? []).map((r: any) => ({
        ...r,
        orders: (r.orders ?? []).join(" "),
      })),
    },
    { name: "Employees", rows: data?.attempts_by_employee ?? [] },
  ];

  return (
    <div className="space-y-3" dir="rtl">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div>
          <Label className="text-xs">من</Label>
          <Input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="h-9"
          />
        </div>
        <div>
          <Label className="text-xs">إلى</Label>
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-9" />
        </div>
        <div>
          <Label className="text-xs">المدينة</Label>
          <Input value={city} onChange={(e) => setCity(e.target.value)} className="h-9" />
        </div>
        <div>
          <Label className="text-xs">SKU / منتج</Label>
          <Input value={sku} onChange={(e) => setSku(e.target.value)} className="h-9" />
        </div>
        <div>
          <Label className="text-xs">شركة الشحن</Label>
          <Input value={company} onChange={(e) => setCompany(e.target.value)} className="h-9" />
        </div>
        <div>
          <Label className="text-xs">السبب</Label>
          <Select value={reason} onValueChange={setReason}>
            <SelectTrigger className="h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">كل الأسباب</SelectItem>
              {[...CANCEL_REASONS_BEFORE, ...CANCEL_REASONS_AFTER].map((r) => (
                <SelectItem key={r.v} value={r.v}>
                  {r.l}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs">الموظف</Label>
          <Select value={emp} onValueChange={setEmp}>
            <SelectTrigger className="h-9">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">الكل</SelectItem>
              {(staff ?? []).map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-end gap-1">
          <Button
            size="sm"
            variant="outline"
            disabled={!data}
            onClick={() => exportXlsx(sheets(), `cancellations-${from}-${to}.xlsx`)}
          >
            <Download className="h-4 w-4 me-1" />
            Excel
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!data}
            onClick={() => exportCsv(sheets()[0].rows, `cancellations-${from}-${to}.csv`)}
          >
            CSV
          </Button>
        </div>
      </div>
      {isLoading && <div className="text-sm text-muted-foreground">بيحسب…</div>}
      {error && <div className="text-sm text-destructive">{(error as Error).message}</div>}
      {data && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {stats.map(([k, v]) => (
              <div key={k} className="rounded-xl border bg-card p-3">
                <div className="text-[11px] text-muted-foreground">{k}</div>
                <div className="text-lg font-semibold tabular-nums">{v}</div>
              </div>
            ))}
          </div>
          <div className="text-xs text-muted-foreground">
            النسب على عدد الأوردرات المعمولة في الفترة ({data.orders}). الإلغاءات القديمة اللي ملهاش
            استمارة بتظهر "سبب غير معروف" ومش بنخمّن سببها.
          </div>
          <Block
            title="خسارة شحن الأوردرات الملغية · Cancelled Orders Shipping Loss"
            rows={(data.shipping_loss_orders ?? []).map((r: any) => [
              `${r.order_number} · ${r.reason ? cancelReasonLabel(r.reason) : r.tracking ? "رفض (بوسطة)" : "—"}`,
              `${egp(Number(r.loss))} · ${r.source === "bosta_verified" ? "بوسطة فعلي" : r.source === "bosta_pending" ? "200 مستني بوسطة" : "استمارة"}`,
            ])}
          />
          <Block
            title="حسب السبب"
            rows={Object.entries(data.by_reason ?? {}).map(([k, v]) => [
              cancelReasonLabel(k),
              String(v),
            ])}
          />
          <Block
            title="فشل التوصيل حسب شركة الشحن"
            rows={(data.delivery_failures_by_company ?? []).map((r: any) => [
              r.company,
              `${r.failures} من ${r.shipped} · ${pct(r.rate)}`,
            ])}
          />
          <Block
            title="أكتر منتجات اترفضت بعد المعاينة"
            rows={(data.top_refused_after_inspection_products ?? []).map((r: any) => [
              `${r.product ?? ""} (${r.sku})`,
              `${r.qty} قطعة · ${r.orders} أوردر`,
            ])}
          />
          <Block
            title="عملاء رفضوا أكتر من مرة"
            rows={(data.repeat_refusal_customers ?? []).map((r: any) => [
              `${r.customer} ${r.phone}`,
              `${r.refusals} · ${(r.orders ?? []).join(" ")}`,
            ])}
          />
          <Block
            title="مكالمات الموظفين"
            rows={(data.attempts_by_employee ?? []).map((r: any) => [
              r.employee,
              `${r.attempts} مكالمة · ${r.confirmations} تأكيد · ${r.orders_touched} أوردر`,
            ])}
          />
        </>
      )}
    </div>
  );
}

function Block({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <div className="rounded-xl border bg-card">
      <div className="border-b px-3 py-2 text-sm font-semibold">{title}</div>
      {rows.length === 0 ? (
        <div className="px-3 py-3 text-xs text-muted-foreground">لا يوجد</div>
      ) : (
        rows.map(([k, v], i) => (
          <div
            key={i}
            className="flex justify-between gap-3 border-b last:border-0 px-3 py-2 text-sm"
          >
            <span>{k}</span>
            <span className="text-muted-foreground tabular-nums">{v}</span>
          </div>
        ))
      )}
    </div>
  );
}

// ------------------------------------------------------------------ follow-up create
export function FollowupDialog({
  open,
  onOpenChange,
  orderId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  orderId: string;
  onDone?: () => void;
}) {
  const { data: staff } = useStaff();
  const [category, setCategory] = useState("");
  const [desc, setDesc] = useState("");
  const [priority, setPriority] = useState("normal");
  const [assignee, setAssignee] = useState("none");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setCategory("");
      setDesc("");
      setPriority("normal");
      setAssignee("none");
      setNext("");
    }
  }, [open]);
  const save = async () => {
    if (!category) return toast.error("اختار نوع المشكلة");
    setBusy(true);
    try {
      await rpc("order_followup_create", {
        p_order: orderId,
        p_category: category,
        p_description: desc || null,
        p_priority: priority,
        p_assigned_to: assignee === "none" ? null : assignee,
        p_next_at: next ? new Date(next).toISOString() : null,
      });
      toast.success("اتفتحت حالة متابعة");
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
      <DialogContent className="max-w-md" dir="rtl">
        <DialogHeader>
          <DialogTitle>إضافة للمتابعة</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>المشكلة</Label>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger>
                <SelectValue placeholder="اختار" />
              </SelectTrigger>
              <SelectContent>
                {FOLLOWUP_CATEGORIES.map((c) => (
                  <SelectItem key={c.v} value={c.v}>
                    {c.l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>الوصف</Label>
            <Textarea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label>الأولوية</Label>
              <Select value={priority} onValueChange={setPriority}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PRIORITIES.map((p) => (
                    <SelectItem key={p.v} value={p.v}>
                      {p.l}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>المسؤول</Label>
              <Select value={assignee} onValueChange={setAssignee}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">مش متوزع</SelectItem>
                  {(staff ?? []).map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <Label>المتابعة الجاية</Label>
            <Input type="datetime-local" value={next} onChange={(e) => setNext(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button className="w-full" onClick={save} disabled={busy}>
            افتح حالة متابعة
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export { FOLLOWUP_STATUSES, PRIORITIES };
