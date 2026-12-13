// Cash · الكاش: money on hand, what's coming in/going out, recorded movements.
// Kashier · كاشير: payout schedule and holidays. Reconcile · المطابقة: bank import + matching.
// Finance users only (RLS). Forms open in dialogs to keep the screens calm.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useRef, useState } from "react";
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
import {
  getCashFlow,
  getCashPosition,
  getReconSuggestions,
  parseStatementCsv,
} from "@/lib/cfo-data";
import { Chip, Empty, Note, Section, Stat } from "./fin-ui";

const db = supabase as any;
const today = () => new Date().toISOString().slice(0, 10);
const sel = "h-9 w-full rounded-md border bg-background px-2 text-sm";
const CATS: Record<string, string> = {
  customer_collection: "تحصيل من عميل",
  courier_settlement: "تسوية شركة شحن",
  kashier_settlement: "تحويل كاشير",
  supplier_payment: "دفعة مورد",
  expense: "مصروف",
  salary: "مرتب",
  refund_payout: "مرتجع لعميل",
  owner: "صاحب الشغل",
  transfer: "تحويل بين حسابات",
  shipping: "مصاريف شحن",
  other: "أخرى",
};
const SRC: Record<string, string> = {
  opening: "رصيد افتتاحي",
  order_collection: "تحصيل COD",
  order_refund: "مرتجع لعميل",
  cancelled_shipping_loss: "شحن أوردر ملغي",
  shipping_cost_adjustment: "تعديل تكلفة شحن",
  prepaid_order_shipping: "شحن أوردر كاشير",
  bosta_fee_offset: "تسوية رسوم شحن اتخصمت قبل كده (تحويل بوسطة)",
  bosta_cod_already_collected: "تسوية تحصيل اتسجل بالأرشيف (تحويل بوسطة)",
};
const KINDS: Record<string, string> = {
  bank: "بنك",
  cash: "كاش",
  kashier: "كاشير",
  courier: "شركة شحن",
  other: "أخرى",
};

const KASHIER_DUPLICATE = "التحويل ده متسجل قبل كده";

async function run(p: PromiseLike<{ error: any }>, ok?: string) {
  const { error } = await p;
  if (error) {
    toast.error(
      error.code === "23505" && error.message?.includes("fin_cash_txn_kashier_day_key")
        ? KASHIER_DUPLICATE
        : error.message,
    );
    return false;
  }
  if (ok) toast.success(ok);
  return true;
}

function useCash() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["cfo-cash"] });
}

// ---------------------------------------------------------------- Cash
export function CashTab() {
  const refresh = useCash();
  const pos = useQuery({ queryKey: ["cfo-cash", "pos"], queryFn: () => getCashPosition(supabase) });
  const flow = useQuery({
    queryKey: ["cfo-cash", "flow"],
    queryFn: () => getCashFlow(supabase, 6),
  });
  const coll = useQuery({
    queryKey: ["cfo-cash", "coll"],
    queryFn: async () => (await db.rpc("fin_collections_monthly", { p_months: 6 })).data ?? [],
  });
  const accounts = useQuery({
    queryKey: ["cfo-cash", "acc"],
    queryFn: async () => (await db.from("fin_accounts").select("*").order("name")).data ?? [],
  });
  const txns = useQuery({
    queryKey: ["cfo-cash", "txn"],
    queryFn: async () =>
      (
        await db
          .from("fin_cash_transactions")
          .select("*, fin_accounts(name), orders(order_number)")
          .neq("status", "ignored")
          .order("txn_date", { ascending: false })
          .limit(60)
      ).data ?? [],
  });
  const ledger = useQuery({
    queryKey: ["cfo-cash", "ledger"],
    queryFn: async () =>
      (
        await db
          .from("fin_cash_ledger")
          .select("*")
          .order("entry_date", { ascending: false })
          .order("seq", { ascending: false })
          .limit(300)
      ).data ?? [],
  });
  const [shown, setShown] = useState(20);
  const [dlg, setDlg] = useState<null | "movement" | "account">(null);
  const P = pos.data as any;
  const accs = (P?.accounts ?? []) as any[];
  const months = (coll.data ?? []).slice().reverse();

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat
          big
          label="الكاش المتاح · Cash on hand"
          value={P?.verified_cash}
          tone="good"
          hint={
            P?.accounts_without_opening_balance
              ? `${P.accounts_without_opening_balance} حساب من غير رصيد افتتاحي`
              : `${accs.length} حساب`
          }
        />
        <Stat
          label="مستحقات بوسطة (اتسلمت ولسه ما اتحصلتش)"
          value={P?.bosta?.current?.outstanding_cod_net}
          hint={
            P?.bosta?.current
              ? `${P.bosta.current.outstanding_cod_orders} أوردر COD · مش في الكاش`
              : undefined
          }
        />
        <Stat
          label="بوسطة: COD في الطريق"
          value={P?.bosta?.current?.in_transit_cod}
          tone="muted"
          hint={P?.bosta?.current ? `${P.bosta.current.in_transit_orders} شحنة` : undefined}
        />
        <Stat
          label="شركات شحن تانية (قديم)"
          value={P?.receivables?.cod_with_couriers}
          hint={P ? `${P.receivables.cod_orders} أوردر اتشحن` : undefined}
        />
        <Stat label="كاشير جاي" value={P?.receivables?.kashier_pending} hint="بعد الرسوم" />
      </div>

      <ShippingLossSection position={P} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat
          label="مستحق للموردين خلال 30 يوم"
          value={P?.payables?.due_30_days}
          tone="warn"
          hint={P ? `الإجمالي ${egp(Number(P.payables.total))}` : undefined}
        />
        <Stat label="مرتبات الشهر" value={P?.monthly_commitments?.payroll} />
        <Stat
          label="متوسط المصروفات الشهرية"
          value={P?.monthly_commitments?.avg_recorded_expenses}
        />
        <Stat
          label="حركات محتاجة مطابقة"
          value={P?.unmatched_transactions}
          money={false}
          tone={P?.unmatched_transactions ? "warn" : "muted"}
        />
      </div>

      <Section
        title="الحسابات · Accounts"
        action={
          <Button size="sm" variant="outline" onClick={() => setDlg("account")}>
            + حساب
          </Button>
        }
      >
        {!accs.length ? (
          <Empty>مفيش حسابات. ضيف حساب بنك أو كاش برصيده الافتتاحي.</Empty>
        ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            {accs.map((a: any) => (
              <div key={a.name} className="rounded-xl border p-4">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>{a.name}</span>
                  <span>{KINDS[a.kind] ?? a.kind}</span>
                </div>
                <div className="mt-1 text-xl font-semibold tabular-nums">
                  {egp(Number(a.balance ?? 0))}
                </div>
                {!a.verified ? (
                  <div className="mt-1 text-xs text-amber-600">رصيد افتتاحي ناقص</div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section
        title="دفتر الكاش · Ledger"
        subtitle="كل حركة ومصدرها والرصيد بعدها — تحصيل COD بيدخل لوحده (صافي الشحن)"
        action={
          <Button size="sm" onClick={() => setDlg("movement")}>
            + حركة
          </Button>
        }
      >
        {!(ledger.data ?? []).length ? (
          <Empty>مفيش حركات</Empty>
        ) : (
          <div className="divide-y rounded-xl border">
            {(ledger.data ?? []).slice(0, shown).map((t: any, i: number) => (
              <div
                key={`${t.ref}-${i}`}
                className="flex items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm">
                    {t.description || SRC[t.source] || t.source}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {t.entry_date} · {SRC[t.source] ?? CATS[t.source] ?? t.source} · {t.account}
                  </div>
                </div>
                <div className="shrink-0 text-end">
                  <div
                    className={cn(
                      "text-sm font-semibold tabular-nums",
                      Number(t.amount) < 0 ? "text-destructive" : "text-emerald-600",
                    )}
                  >
                    {Number(t.amount) > 0 ? "+" : ""}
                    {egp(Number(t.amount))}
                  </div>
                  <div className="text-[11px] tabular-nums text-muted-foreground">
                    رصيد {egp(Number(t.balance_after))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        {(ledger.data ?? []).length > shown ? (
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            onClick={() => setShown(shown + 40)}
          >
            عرض المزيد
          </Button>
        ) : null}
      </Section>

      <Section
        title="التدفق الشهري · Monthly"
        subtitle="المحصّل من الأوردرات مقابل الحركات المتسجلة في الحسابات"
      >
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-2 text-start font-normal">الشهر</th>
                <th className="px-4 py-2 text-end font-normal">المحصّل</th>
                <th className="px-4 py-2 text-end font-normal">دخل الحسابات</th>
                <th className="px-4 py-2 text-end font-normal">خرج من الحسابات</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {months.map((r: any) => {
                const f = (flow.data ?? []).find((x: any) => x.month === r.month) as any;
                return (
                  <tr key={r.month}>
                    <td className="px-4 py-2">{r.month}</td>
                    <td className="px-4 py-2 text-end font-medium tabular-nums">
                      {egp(Number(r.collected))}
                      {Number(r.kashier_unconfirmed) ? (
                        <div className="text-[11px] font-normal text-amber-600">
                          + كاشير متوقع {egp(Number(r.kashier_unconfirmed))}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-4 py-2 text-end tabular-nums">
                      {f ? egp(Number(f.inflow)) : "—"}
                    </td>
                    <td className="px-4 py-2 text-end tabular-nums">
                      {f ? egp(Number(f.outflow)) : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>

      <Note>
        <p>
          • الكاش المتاح = الرصيد الافتتاحي بتاريخه + تحصيل COD بعد التاريخ ده (صافي الشحن، بيدخل
          لوحده في حساب التحصيل) + كل الحركات المتسجلة: مصروفات اتدفعت، دفعات موردين، شيكات اتصرفت،
          مرتبات، مرتجعات، تحويلات.
        </p>
        <p>
          • تحصيل يوم الرصيد الافتتاحي أو قبله محسوب جواه، والتحصيل التاريخي اللي من غير تاريخ مش
          بيدخل أي رصيد. كاشير بيدخل بالإيداع المتسجل بس.
        </p>
        <p>• متوقع من شركات الشحن = أوردرات كاش عند الاستلام اتشحنت ولسه متأرشفتش.</p>
        <p>• فواتير الموردين والشيكات من تبويب «الموردين».</p>
      </Note>

      <MovementDialog
        open={dlg === "movement"}
        onClose={() => setDlg(null)}
        accounts={accounts.data ?? []}
        onSaved={refresh}
      />
      <AccountDialog open={dlg === "account"} onClose={() => setDlg(null)} onSaved={refresh} />
    </div>
  );
}

function MovementDialog({
  open,
  onClose,
  accounts,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  accounts: any[];
  onSaved: () => void;
}) {
  const blank = {
    account_id: "",
    txn_date: today(),
    dir: "out",
    amount: "",
    category: "expense",
    description: "",
    order_number: "",
  };
  const [f, setF] = useState(blank);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      let order_id = null;
      if (f.order_number) {
        const n = f.order_number.startsWith("#") ? f.order_number : `#${f.order_number}`;
        const { data } = await db.from("orders").select("id").eq("order_number", n).maybeSingle();
        if (!data) return toast.error("الأوردر مش موجود");
        order_id = data.id;
      }
      const amt = Math.abs(Number(f.amount)) * (f.dir === "out" ? -1 : 1);
      if (
        await run(
          db.from("fin_cash_transactions").insert({
            account_id: f.account_id,
            txn_date: f.txn_date,
            amount: amt,
            category: f.category,
            description: f.description || null,
            order_id,
            status:
              order_id ||
              !["customer_collection", "courier_settlement", "other"].includes(f.category)
                ? "matched"
                : "unmatched",
          }),
          "اتسجلت",
        )
      ) {
        setF(blank);
        onSaved();
        onClose();
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>حركة جديدة</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {(["in", "out"] as const).map((d) => (
              <button
                key={d}
                onClick={() => setF({ ...f, dir: d })}
                className={cn(
                  "rounded-lg border py-2 text-sm",
                  f.dir === d &&
                    (d === "in"
                      ? "border-emerald-500 bg-emerald-50 text-emerald-700 dark:bg-emerald-950"
                      : "border-destructive bg-destructive/10 text-destructive"),
                )}
              >
                {d === "in" ? "دخل ↓" : "خرج ↑"}
              </button>
            ))}
          </div>
          <div>
            <Label>الحساب</Label>
            <select
              className={sel}
              value={f.account_id}
              onChange={(e) => setF({ ...f, account_id: e.target.value })}
            >
              <option value="">اختار…</option>
              {accounts.map((a: any) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label>المبلغ</Label>
              <Input
                inputMode="decimal"
                value={f.amount}
                onChange={(e) => setF({ ...f, amount: e.target.value })}
              />
            </div>
            <div>
              <Label>التاريخ</Label>
              <Input
                type="date"
                value={f.txn_date}
                onChange={(e) => setF({ ...f, txn_date: e.target.value })}
              />
            </div>
          </div>
          <div>
            <Label>النوع</Label>
            <select
              className={sel}
              value={f.category}
              onChange={(e) => setF({ ...f, category: e.target.value })}
            >
              {Object.entries(CATS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label>وصف</Label>
            <Input
              value={f.description}
              onChange={(e) => setF({ ...f, description: e.target.value })}
            />
          </div>
          <div>
            <Label>رقم أوردر (اختياري)</Label>
            <Input
              value={f.order_number}
              onChange={(e) => setF({ ...f, order_number: e.target.value })}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            إلغاء
          </Button>
          <Button disabled={saving || !f.account_id || !f.amount} onClick={save}>
            حفظ
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AccountDialog({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState({
    name: "",
    kind: "bank",
    opening_balance: "",
    opening_date: today(),
  });
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>حساب جديد</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>الاسم</Label>
            <Input
              placeholder="CIB, Bosta, الخزنة…"
              value={f.name}
              onChange={(e) => setF({ ...f, name: e.target.value })}
            />
          </div>
          <div>
            <Label>النوع</Label>
            <select
              className={sel}
              value={f.kind}
              onChange={(e) => setF({ ...f, kind: e.target.value })}
            >
              {Object.entries(KINDS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label>الرصيد الافتتاحي</Label>
              <Input
                inputMode="decimal"
                value={f.opening_balance}
                onChange={(e) => setF({ ...f, opening_balance: e.target.value })}
              />
            </div>
            <div>
              <Label>بتاريخ</Label>
              <Input
                type="date"
                value={f.opening_date}
                onChange={(e) => setF({ ...f, opening_date: e.target.value })}
              />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            إلغاء
          </Button>
          <Button
            disabled={!f.name}
            onClick={async () => {
              if (
                await run(
                  db.from("fin_accounts").insert({
                    name: f.name,
                    kind: f.kind,
                    opening_balance: f.opening_balance === "" ? null : Number(f.opening_balance),
                    opening_date: f.opening_date || null,
                  }),
                  "اتضاف",
                )
              ) {
                onSaved();
                onClose();
              }
            }}
          >
            حفظ
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Kashier
const KSTATUS: Record<string, { t: string; tone: "default" | "warn" | "bad" | "good" }> = {
  upcoming: { t: "جاي", tone: "default" },
  not_recorded: { t: "مش متسجل", tone: "warn" },
  matched: { t: "مطابق", tone: "good" },
  difference: { t: "فيه فرق", tone: "bad" },
  owner_confirmed: { t: "بتأكيدك", tone: "good" },
  reported_missing: { t: "ناقص", tone: "bad" },
};

export function KashierTab() {
  const refresh = useCash();
  const [saving, setSaving] = useState<Set<string>>(() => new Set());
  const savingRef = useRef(new Set<string>());
  const saveRow = async (date: string, request: () => Promise<void>) => {
    if (savingRef.current.has(date)) return;
    savingRef.current.add(date);
    setSaving(new Set(savingRef.current));
    try {
      await request();
    } finally {
      savingRef.current.delete(date);
      setSaving(new Set(savingRef.current));
    }
  };
  const [hol, setHol] = useState({ date: "", name: "" });
  const kashier = useQuery({
    queryKey: ["cfo-cash", "kashier"],
    queryFn: async () =>
      (
        await db
          .from("fin_kashier_settlements")
          .select("*")
          .gte("payout_date", new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10))
          .lte("payout_date", new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10))
          .order("payout_date", { ascending: false })
      ).data ?? [],
  });
  const holidays = useQuery({
    queryKey: ["cfo-cash", "hol"],
    queryFn: async () =>
      (await db.from("fin_holidays").select("*").gte("holiday_date", today()).order("holiday_date"))
        .data ?? [],
  });
  const rows = kashier.data ?? [];
  const upcoming = rows
    .filter((k: any) => k.payout_date > today())
    .reduce((s: number, k: any) => s + Number(k.expected_transfer), 0);
  const late = rows.filter((k: any) =>
    ["not_recorded", "difference", "reported_missing"].includes(k.status),
  );

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Stat label="تحويلات جاية · Upcoming" value={upcoming} hint="خلال 10 أيام" />
        <Stat
          label="محتاجة متابعة"
          value={late.length}
          money={false}
          tone={late.length ? "warn" : "muted"}
          hint="مش متسجلة أو فيها فرق"
        />
      </div>

      <Section title="تحويلات كاشير · Payouts" subtitle="آخر 30 يوم وال10 أيام الجاية">
        {!rows.length ? (
          <Empty>مفيش تحويلات في الفترة دي</Empty>
        ) : (
          <div className="divide-y rounded-xl border">
            {rows.map((k: any) => {
              const st = KSTATUS[k.status] ?? { t: k.status, tone: "default" as const };
              const past = k.payout_date <= today();
              return (
                <div
                  key={k.payout_date}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div>
                    <div className="flex items-center gap-2 text-sm font-medium">
                      {k.payout_date} <Chip tone={st.tone}>{st.t}</Chip>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {k.orders} أوردر · دفعوا {egp(Number(k.gross))} · رسوم{" "}
                      {egp(Number(k.fees) + Number(k.fee_vat) + Number(k.transfer_fee))}
                      {k.received != null ? ` · وصل ${egp(Number(k.received))}` : ""}
                      {k.difference != null && Number(k.difference) !== 0
                        ? ` · فرق ${egp(Number(k.difference))}`
                        : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="text-sm font-semibold tabular-nums">
                      {egp(Number(k.expected_transfer))}
                    </div>
                    {past && k.status !== "reported_missing" && k.status !== "matched" ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 text-xs"
                        disabled={saving.has(k.payout_date)}
                        onClick={() =>
                          saveRow(k.payout_date, async () => {
                            if (
                              await run(
                                db.from("fin_kashier_issues").upsert({
                                  payout_date: k.payout_date,
                                  note: "reported missing/delayed",
                                  resolved: false,
                                }),
                              )
                            )
                              refresh();
                          })
                        }
                      >
                        بلّغ ناقص
                      </Button>
                    ) : null}
                    {past && ["not_recorded", "reported_missing"].includes(k.status) ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        disabled={saving.has(k.payout_date)}
                        onClick={() =>
                          saveRow(k.payout_date, async () => {
                            const { data: acc } = await db
                              .from("fin_accounts")
                              .select("id")
                              .eq("receives_collections", true)
                              .eq("active", true)
                              .maybeSingle();
                            if (!acc) {
                              toast.error("مفيش حساب كاش مستلم التحصيل");
                              return;
                            }
                            const { data: existing, error } = await db
                              .from("fin_cash_transactions")
                              .select("id")
                              .eq("category", "kashier_settlement")
                              .eq("account_id", acc.id)
                              .eq("txn_date", k.payout_date)
                              .neq("status", "ignored")
                              .limit(1);
                            if (error) {
                              toast.error(error.message);
                              return;
                            }
                            if (existing?.length) {
                              toast.error(KASHIER_DUPLICATE);
                              return;
                            }
                            if (
                              await run(
                                db.from("fin_cash_transactions").insert({
                                  account_id: acc.id,
                                  txn_date: k.payout_date,
                                  amount: Number(k.expected_transfer),
                                  category: "kashier_settlement",
                                  description: `تحويل كاشير ${k.payout_date}`,
                                  counterparty: "Kashier",
                                  source: "manual",
                                  status: "matched",
                                }),
                                "اتسجل في الكاش",
                              )
                            ) {
                              if (k.status === "reported_missing")
                                await db
                                  .from("fin_kashier_issues")
                                  .update({ resolved: true })
                                  .eq("payout_date", k.payout_date);
                              refresh();
                            }
                          })
                        }
                      >
                        وصلت للكاش
                      </Button>
                    ) : null}
                    {k.status === "reported_missing" ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 text-xs"
                        onClick={async () => {
                          if (
                            await run(
                              db
                                .from("fin_kashier_issues")
                                .update({ resolved: true })
                                .eq("payout_date", k.payout_date),
                            )
                          )
                            refresh();
                        }}
                      >
                        اتحلّت
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Section>

      <Section title="الأجازات الرسمية · Holidays" subtitle="كاشير مش بيحوّل فيها">
        <div className="flex flex-wrap items-center gap-2">
          {(holidays.data ?? []).map((h: any) => (
            <Chip key={h.holiday_date}>
              {h.holiday_date}
              {h.name ? ` · ${h.name}` : ""}
            </Chip>
          ))}
          {!(holidays.data ?? []).length ? (
            <span className="text-xs text-muted-foreground">مفيش أجازات متسجلة</span>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Input
            type="date"
            className="w-40"
            value={hol.date}
            onChange={(e) => setHol({ ...hol, date: e.target.value })}
          />
          <Input
            className="w-40"
            placeholder="اسم الأجازة"
            value={hol.name}
            onChange={(e) => setHol({ ...hol, name: e.target.value })}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!hol.date}
            onClick={async () => {
              if (
                await run(
                  db
                    .from("fin_holidays")
                    .upsert({ holiday_date: hol.date, name: hol.name || null }),
                  "اتضافت",
                )
              ) {
                setHol({ date: "", name: "" });
                refresh();
              }
            }}
          >
            + أجازة
          </Button>
        </div>
      </Section>

      <Note>
        <p>• التحويل بعد يومين شغل من الأوردر (الجمعة والسبت والأجازات مش بتتحسب).</p>
        <p>• الرسوم 2.2٪ من المبلغ + 14٪ ضريبة على الرسوم، و10 ج مرة واحدة على تحويل اليوم.</p>
        <p>
          • لما التحويل يوصل دوس «وصلت للكاش»: بيدخل الكاش بالمبلغ المتوقع في يوم التحويل ويتأكد. لو
          وصل مبلغ مختلف سجّله كحركة «تحويل كاشير» بالمبلغ الفعلي.
        </p>
      </Note>
    </div>
  );
}

// ---------------------------------------------------------------- Reconcile
export function ReconcileTab() {
  const refresh = useCash();
  const [acc, setAcc] = useState("");
  const accounts = useQuery({
    queryKey: ["cfo-cash", "acc"],
    queryFn: async () => (await db.from("fin_accounts").select("*").order("name")).data ?? [],
  });
  const txns = useQuery({
    queryKey: ["cfo-cash", "unmatched"],
    queryFn: async () =>
      (
        await db
          .from("fin_cash_transactions")
          .select("*, fin_accounts(name)")
          .eq("status", "unmatched")
          .order("txn_date", { ascending: false })
          .limit(200)
      ).data ?? [],
  });
  const sugg = useQuery({
    queryKey: ["cfo-cash", "sugg"],
    queryFn: () => getReconSuggestions(supabase),
  });

  const importCsv = async (file: File) => {
    if (!acc) return toast.error("اختار الحساب الأول");
    const rows = parseStatementCsv(await file.text());
    if (!rows.length) return toast.error("مفيش صفوف فيها تاريخ ومبلغ");
    const batch = `${file.name}-${new Date().toISOString()}`;
    if (
      await run(
        db.from("fin_cash_transactions").upsert(
          rows.map((r) => ({
            ...r,
            account_id: acc,
            source: "bank_import",
            import_batch: batch,
            category: "other",
          })),
          { onConflict: "account_id,external_ref", ignoreDuplicates: true },
        ),
        `اتسحب ${rows.length} صف (المكرر اتجاهل)`,
      )
    )
      refresh();
  };
  const list = txns.data ?? [];

  return (
    <div className="space-y-8">
      <Section
        title="استيراد كشف حساب · Import"
        subtitle="ملف CSV من البنك؛ الصفوف المكررة بتتجاهل"
      >
        <div className="flex flex-wrap items-center gap-2 rounded-xl border p-4">
          <select
            className="h-9 rounded-md border bg-background px-2 text-sm"
            value={acc}
            onChange={(e) => setAcc(e.target.value)}
          >
            <option value="">الحساب…</option>
            {(accounts.data ?? []).map((a: any) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <Input
            type="file"
            accept=".csv"
            className="max-w-xs"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void importCsv(f);
            }}
          />
        </div>
      </Section>

      <Section
        title="محتاجة مطابقة · To match"
        subtitle="اقتراحات بالمبلغ أو رقم الأوردر؛ مفيش حاجة بتتطابق لوحدها"
      >
        {!list.length ? (
          <Empty>مفيش حاجة محتاجة مطابقة ✓</Empty>
        ) : (
          <div className="divide-y rounded-xl border">
            {list.map((t: any) => {
              const s = (sugg.data ?? []).filter((x: any) => x.transaction_id === t.id).slice(0, 3);
              return (
                <div key={t.id} className="space-y-2 px-4 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-sm">{t.description || "—"}</div>
                      <div className="text-xs text-muted-foreground">
                        {t.txn_date} · {t.fin_accounts?.name}
                      </div>
                    </div>
                    <div className="shrink-0 text-sm font-semibold tabular-nums">
                      {egp(Number(t.amount))}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {s.map((x: any) => (
                      <Button
                        key={x.order_id}
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        onClick={async () => {
                          if (
                            await run(
                              db
                                .from("fin_cash_transactions")
                                .update({
                                  order_id: x.order_id,
                                  status: "matched",
                                  category: "customer_collection",
                                })
                                .eq("id", t.id),
                            )
                          )
                            refresh();
                        }}
                      >
                        {x.order_number} · {egp(Number(x.outstanding))}
                      </Button>
                    ))}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs"
                      onClick={async () => {
                        if (
                          await run(
                            db
                              .from("fin_cash_transactions")
                              .update({ status: "ignored" })
                              .eq("id", t.id),
                          )
                        )
                          refresh();
                      }}
                    >
                      تجاهل
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Section>
    </div>
  );
}

const LOSS_SOURCE: Record<string, string> = {
  bosta_verified: "تكلفة بوسطة الفعلية",
  bosta_pending: "200 — مستنيين بوسطة",
  cancellation_form: "استمارة الإلغاء",
  reversal: "اتلغت",
};

/** Cancelled Orders Shipping Loss: total, what the courier has not deducted yet, drill-down. */
function ShippingLossSection({ position }: { position: any }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const L = position?.cancelled_shipping_loss;
  const rows = useQuery({
    queryKey: ["cfo-cash", "shipping-loss"],
    enabled: open,
    queryFn: async () =>
      ((
        await db
          .from("fin_cancelled_shipping_loss_orders")
          .select("*")
          .order("last_change", { ascending: false })
      ).data ?? []) as any[],
  });
  if (!L || !Number(L.orders)) return null;
  const settle = async () => {
    const { error } = await db.rpc("fin_shipping_loss_settle", {
      p_orders: [...sel],
      p_date: null,
      p_note: "deducted in courier settlement",
    });
    if (error) return toast.error(error.message);
    toast.success("اتعلّمت إنها اتخصمت في التسوية — من غير أي خصم تاني");
    setSel(new Set());
    qc.invalidateQueries({ queryKey: ["cfo-cash"] });
  };
  return (
    <Section title="خسارة شحن الأوردرات الملغية · Cancelled Orders Shipping Loss">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat
          label="الكاش قبل خصم الشحن"
          value={L.recorded_cash_before_shipping_loss}
          tone="muted"
        />
        <Stat
          label="خسارة الشحن (اتخصمت من الكاش)"
          value={L.total}
          tone="warn"
          hint={`${L.orders} أوردر`}
        />
        <Stat
          label="لسه شركة الشحن مخصمتهاش"
          value={L.outstanding_not_yet_deducted_by_courier}
          hint={
            L.orders_waiting_actual_bosta_cost
              ? `${L.orders_waiting_actual_bosta_cost} مستني تكلفة بوسطة`
              : undefined
          }
        />
        <Stat label="الكاش المتاح بعد الخصم" value={position?.verified_cash} tone="good" />
      </div>
      <button
        type="button"
        className="mt-2 text-xs underline text-muted-foreground"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "اخفي الأوردرات" : "اعرض الأوردرات"}
      </button>
      {open && (
        <div className="mt-2 rounded-xl border">
          {(rows.data ?? []).map((r) => (
            <label
              key={r.order_id}
              className="flex items-center justify-between gap-2 border-b px-3 py-2 text-sm last:border-0"
            >
              <span className="flex items-center gap-2">
                {!r.settled_on && (
                  <input
                    type="checkbox"
                    checked={sel.has(r.order_id)}
                    onChange={() =>
                      setSel((p) => {
                        const n = new Set(p);
                        if (n.has(r.order_id)) n.delete(r.order_id);
                        else n.add(r.order_id);
                        return n;
                      })
                    }
                  />
                )}
                <b>{r.order_number}</b>
                <span className="text-xs text-muted-foreground">
                  {r.cancellation_reason ?? (r.tracking_number ? "رفض الاستلام (بوسطة)" : "—")} ·{" "}
                  {LOSS_SOURCE[r.cost_source] ?? r.cost_source}
                  {r.tracking_number ? ` · ${r.tracking_number}` : ""}
                </span>
              </span>
              <span className="text-xs tabular-nums">
                {egp(Number(r.loss))}
                {r.settled_on ? (
                  <span className="ms-2 text-muted-foreground">اتخصمت {r.settled_on}</span>
                ) : null}
              </span>
            </label>
          ))}
          {sel.size > 0 && (
            <div className="flex items-center justify-between gap-2 p-3">
              <span className="text-xs text-muted-foreground">
                علّم المختار إن شركة الشحن خصمته في تسوية — مش هيتخصم تاني.
              </span>
              <Button size="sm" onClick={settle}>
                اتخصمت في تسوية ({sel.size})
              </Button>
            </div>
          )}
        </div>
      )}
      <Note>
        الشحن على الأوردرات اللي خرجت واترفضت أو اتلغت بيتخصم من الكاش مرة واحدة. لو بوسطة أكدت
        تكلفة مختلفة بيتعدل الفرق بس. لما بوسطة تخصمه من التسوية علّمه "اتخصمت" — متسجلوش مصروف تاني
        ومتخصموش من حركة التسوية.
      </Note>
    </Section>
  );
}
