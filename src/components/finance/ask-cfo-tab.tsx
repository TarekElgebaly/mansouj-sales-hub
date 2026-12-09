// AI CFO workspace: persistent conversations, daily briefing + task inbox, file
// attachments, and in-chat approval of proposed actions (nothing changes until approved).
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { egp } from "@/lib/format";
import { cn } from "@/lib/utils";
import { askCfo } from "@/lib/ask-cfo";
import {
  docFromAction,
  docFromPurchase,
  downloadPurchase,
  type PurchaseDoc,
} from "@/lib/purchase-docs";
import { Chip, Stat } from "./fin-ui";

const db = supabase as any;
const SUGGESTIONS = [
  "إيه اللي محتاج تدخلي النهارده؟",
  "الكاش هيكفي شيكات الشهر ده؟",
  "سجّل مصروف إعلانات 5000 اتدفع من الكاش",
  "عليا كام للبدراوي؟",
  "المحصّل امبارح كام؟",
  "قارن الشهر ده باللي فات",
];
const STEP_AR: Record<string, string> = {
  daily_briefing: "الملخص اليومي",
  cash_ledger: "دفتر الكاش",
  cash_position: "السيولة",
  collections: "التحصيلات",
  receivables: "المستحقات",
  suppliers: "الموردين",
  supplier_obligations: "التزامات الموردين",
  supplier_invoices: "فواتير الموردين",
  period_summary: "الأرقام",
  order_lookup: "الأوردر",
  order_financial_history: "تاريخ الأوردر",
  list_tasks: "المهام",
  create_task: "إنشاء مهمة",
  recent_actions: "العمليات",
};
const stepLabel = (t: string) =>
  t.startsWith("propose_") ? "تجهيز عملية للموافقة" : (STEP_AR[t] ?? t);
const isAr = (s: string) => /[؀-ۿ]/.test(s);

async function authed(path: string, body: any) {
  const { data: sess } = await supabase.auth.getSession();
  const r = await fetch(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${sess.session?.access_token ?? ""}`,
    },
    body: JSON.stringify(body),
  });
  return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
}

async function fileToAttachment(file: File): Promise<{
  kind: "text" | "invoice";
  name: string;
  text?: string;
  base64?: string;
  mime?: string;
}> {
  const n = file.name.toLowerCase();
  if (n.endsWith(".csv") || n.endsWith(".txt"))
    return { kind: "text", name: file.name, text: await file.text() };
  if (n.endsWith(".xlsx")) {
    const { default: readXlsxFile } = await import("read-excel-file/browser");
    const sheets = await readXlsxFile(file);
    return {
      kind: "text",
      name: file.name,
      text: sheets
        .map(
          (s: any) =>
            `# ${s.sheet}\n` +
            s.data
              .map((r: any[]) =>
                r
                  .map((c) =>
                    c == null ? "" : c instanceof Date ? c.toISOString().slice(0, 10) : String(c),
                  )
                  .join("\t"),
              )
              .join("\n"),
        )
        .join("\n\n"),
    };
  }
  if (file.size > 10_000_000) throw new Error("الملف أكبر من 10 ميجا");
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000)
    bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return {
    kind: "invoice",
    name: file.name,
    base64: btoa(bin),
    mime: file.type || "application/octet-stream",
  };
}

export function AskCfoTab() {
  const qc = useQueryClient();
  const [convId, setConvId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [showList, setShowList] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const convs = useQuery({
    queryKey: ["cfo-convs"],
    queryFn: async () =>
      (
        await db
          .from("cfo_conversations")
          .select("id,title,updated_at")
          .order("updated_at", { ascending: false })
          .limit(50)
      ).data ?? [],
  });
  const msgs = useQuery({
    queryKey: ["cfo-msgs", convId],
    enabled: !!convId,
    queryFn: async () =>
      (
        await db
          .from("cfo_messages")
          .select("id,role,content,meta,created_at")
          .eq("conversation_id", convId)
          .order("created_at")
      ).data ?? [],
  });
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs.data, busy]);

  const send = async (raw: string) => {
    const message = raw.trim();
    if ((!message && !files.length) || busy) return;
    setText("");
    const attachments: Array<{ name: string; text: string }> = [];
    try {
      for (const f of files) {
        setBusy(`بقرأ ${f.name}…`);
        const a = await fileToAttachment(f);
        if (a.kind === "text" && looksLikeInvoice(`${a.name}\n${message}\n${a.text}`)) {
          // spreadsheet / CSV purchase invoice: same draft flow as an image or PDF
          const r = await authed("/api/cfo/invoice-extract", {
            text: a.text,
            filename: a.name,
            hint: message,
          });
          attachments.push({
            name: a.name,
            text:
              r.ok || r.status === 409
                ? describeDrafts(r.data)
                : `Could not read the invoice (${r.data.error ?? r.status}). File content:\n${a.text!.slice(0, 20000)}`,
          });
        } else if (a.kind === "text") attachments.push({ name: a.name, text: a.text! });
        else {
          const r = await authed("/api/cfo/invoice-extract", {
            file_base64: a.base64,
            mime: a.mime,
            filename: a.name,
            hint: message,
          });
          attachments.push({
            name: a.name,
            text:
              r.ok || r.status === 409
                ? describeDrafts(r.data)
                : `Could not read the file: ${r.data.error ?? r.status}`,
          });
        }
      }
      setFiles([]);
      setBusy("بفكر وبجيب الأرقام…");
      const r = await authed("/api/cfo/agent", {
        conversation_id: convId,
        message: message || "راجع الملف المرفق",
        attachments,
      });
      if (r.data.conversation_id && r.data.conversation_id !== convId)
        setConvId(r.data.conversation_id);
      if (!r.ok) {
        // Only when the AI itself is unavailable does the rules engine answer; any other
        // failure is said plainly instead of replying with unrelated figures.
        const aiDown = r.status === 402 || r.status === 503 || r.status === 429;
        const content = aiDown
          ? (await askCfo(supabase, message, isAr(message) ? "ar" : "en", null)).lines.join("\n")
          : `⚠️ ما قدرتش أكمل الطلب ده (${r.data.error ?? r.status}). مفيش أي حاجة اتسجلت. ابعته تاني أو قسّمه لخطوات أصغر.`;
        toast.error(`AI: ${r.data.error ?? r.status}`);
        if (r.data.conversation_id)
          await db.from("cfo_messages").insert({
            conversation_id: r.data.conversation_id,
            role: "assistant",
            content,
            meta: { engine: aiDown ? "rules" : "error", ai_error: r.data.error ?? r.status },
          });
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      qc.invalidateQueries({ queryKey: ["cfo-msgs"] });
      qc.invalidateQueries({ queryKey: ["cfo-convs"] });
    }
  };

  const list = msgs.data ?? [];
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[240px_minmax(0,1fr)]">
      <aside className={cn("min-w-0 space-y-2", !showList && "hidden lg:block")}>
        <Button
          className="w-full"
          variant="outline"
          onClick={() => {
            setConvId(null);
            setShowList(false);
          }}
        >
          + محادثة جديدة
        </Button>
        <div className="max-h-[60vh] space-y-1 overflow-y-auto">
          {(convs.data ?? []).map((c: any) => (
            <button
              key={c.id}
              onClick={() => {
                setConvId(c.id);
                setShowList(false);
              }}
              className={cn(
                "w-full truncate rounded-lg px-3 py-2 text-start text-sm hover:bg-muted",
                convId === c.id && "bg-muted font-medium",
              )}
            >
              {c.title || "محادثة"}
            </button>
          ))}
        </div>
      </aside>

      <div className="flex min-h-[70vh] min-w-0 flex-col overflow-hidden rounded-xl border">
        <div className="flex items-center justify-between border-b px-4 py-2">
          <button
            className="text-sm text-muted-foreground lg:hidden"
            onClick={() => setShowList(!showList)}
          >
            ☰ المحادثات
          </button>
          <div className="truncate text-sm font-medium">
            {convId
              ? ((convs.data ?? []).find((c: any) => c.id === convId)?.title ?? "محادثة")
              : "AI CFO"}
          </div>
          <Button size="sm" variant="ghost" onClick={() => setConvId(null)}>
            جديدة
          </Button>
        </div>

        <div
          className="min-w-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden p-3 sm:p-4"
          dir="auto"
        >
          {!convId ? <Briefing onAsk={send} /> : null}
          {list.map((m: any) => (
            <Message key={m.id} m={m} onReverse={(id) => send(`اقترح إلغاء العملية ${id}`)} />
          ))}
          {busy ? (
            <div className="animate-pulse text-sm text-muted-foreground">⏳ {busy}</div>
          ) : null}
          <div ref={endRef} />
        </div>

        <div className="space-y-2 border-t p-3">
          {!list.length && !busy ? (
            <div className="flex gap-2 overflow-x-auto pb-1" dir="rtl">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  onClick={() => send(s)}
                  className="shrink-0 rounded-full border px-3 py-1 text-xs text-muted-foreground hover:bg-muted"
                >
                  {s}
                </button>
              ))}
            </div>
          ) : null}
          {files.length ? (
            <div className="flex flex-wrap gap-1">
              {files.map((f, i) => (
                <Chip key={i}>
                  {f.name}{" "}
                  <button onClick={() => setFiles(files.filter((_, j) => j !== i))}>✕</button>
                </Chip>
              ))}
            </div>
          ) : null}
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send(text);
            }}
          >
            <label
              className="shrink-0 cursor-pointer rounded-md border px-3 py-2 text-sm text-muted-foreground hover:bg-muted"
              title="صورة/PDF فاتورة مورد، أو Excel/CSV"
            >
              📎
              <input
                type="file"
                multiple
                className="hidden"
                accept="image/*,application/pdf,.xlsx,.csv,.txt"
                onChange={(e) => {
                  setFiles([...files, ...Array.from(e.target.files ?? [])]);
                  e.target.value = "";
                }}
              />
            </label>
            <Textarea
              dir="auto"
              rows={1}
              className="min-h-[40px] min-w-0 flex-1 resize-none"
              value={text}
              placeholder="اكتب طلبك… مثلاً: سجّل شيك للبدراوي 125 ألف يستحق 15/1"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(text);
                }
              }}
            />
            <Button
              type="submit"
              className="shrink-0"
              disabled={!!busy || (!text.trim() && !files.length)}
            >
              إرسال
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
}

/** A spreadsheet the owner sends is treated as a supplier invoice only when it says so. */
const looksLikeInvoice = (s: string) =>
  /فاتور|invoice|مورد|supplier|purchase|مشتريات|كلاودي|cloudy|بدراوي|حجازي/i.test(s);

/** What the agent is told about the drafts created from an uploaded invoice file. */
function describeDrafts(data: any) {
  const drafts: any[] = data.drafts ?? [data];
  return (
    (data.reused
      ? `This file was already read: its ${drafts.length} open draft(s) are reused (no new drafts). `
      : `The file held ${drafts.length} invoice(s). `) +
    drafts
      .map((d) =>
        d.duplicate
          ? `Invoice ${d.invoice_number ?? "?"} is a DUPLICATE of an existing one (${JSON.stringify(d.duplicate)}): no draft created.`
          : `DRAFT purchase_id ${d.purchase_id}: supplier ${d.supplier ?? "not recognized"}, invoice ${d.invoice_number ?? "no number"}, total ${d.total ?? "?"}, ${d.lines} lines (${d.matched} matched, ${d.ambiguous} need a SKU choice, ${d.unmatched} unmatched). Price flags: ${JSON.stringify(d.price_flags ?? [])}. Issues: ${(d.issues ?? []).join("; ") || "none"}.`,
      )
      .join(" ") +
    " Call purchase_draft for each draft, summarize for the owner and propose propose_post_purchase_draft (nothing is posted until the owner approves)."
  );
}

function DocButtons({ load, label }: { load: () => Promise<PurchaseDoc>; label?: string }) {
  const [busy, setBusy] = useState(false);
  const go = async (kind: "pdf" | "xlsx") => {
    setBusy(true);
    try {
      await downloadPurchase(await load(), kind);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذر تجهيز الملف");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {label ? <span className="text-muted-foreground">{label}</span> : null}
      <Button
        size="sm"
        variant="outline"
        className="h-7 text-xs"
        disabled={busy}
        onClick={() => go("pdf")}
      >
        ⬇ PDF
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="h-7 text-xs"
        disabled={busy}
        onClick={() => go("xlsx")}
      >
        ⬇ Excel
      </Button>
    </div>
  );
}

function Message({ m, onReverse }: { m: any; onReverse: (id: string) => void }) {
  const user = m.role === "user";
  const content = user ? String(m.content).split("\n\n[Attached file:")[0] : m.content;
  return (
    <div className={cn("flex flex-col gap-2", user ? "items-end" : "items-start")}>
      <div
        dir={isAr(content) ? "rtl" : "ltr"}
        className={cn(
          "max-w-[92%] whitespace-pre-wrap break-words rounded-2xl px-4 py-3 text-sm leading-relaxed [overflow-wrap:anywhere]",
          user ? "bg-primary text-primary-foreground" : "bg-muted/50",
        )}
      >
        {content}
        {user && m.meta?.attachments?.length ? (
          <div className="mt-1 text-[11px] opacity-80">📎 {m.meta.attachments.join("، ")}</div>
        ) : null}
      </div>
      {!user && m.meta?.steps?.length ? (
        <div className="flex flex-wrap gap-1 text-[11px] text-muted-foreground">
          {m.meta.steps.map((s: any, i: number) => (
            <span
              key={i}
              className={cn("rounded bg-muted px-1.5 py-0.5", !s.ok && "text-destructive")}
            >
              {s.ok ? "✓" : "✕"} {stepLabel(s.tool)}
            </span>
          ))}
        </div>
      ) : null}
      {(m.meta?.docs ?? []).map((d: any) => (
        <DocButtons
          key={d.purchase_id}
          label={`فاتورة ${d.label}`}
          load={() => docFromPurchase(db, d.purchase_id)}
        />
      ))}
      {(m.meta?.actions ?? []).map((id: string) => (
        <ActionCard key={id} id={id} onReverse={onReverse} />
      ))}
    </div>
  );
}

/** Money by default; stock quantities are plain numbers. */
const fmtImpact = (x: any, v: any) =>
  v == null ? "—" : x.unit === "qty" ? `${Number(v)} قطعة` : egp(Number(v));

const STATUS: Record<string, { t: string; tone: "default" | "warn" | "bad" | "good" }> = {
  proposed: { t: "مستني موافقتك", tone: "warn" },
  executing: { t: "بيتنفذ…", tone: "default" },
  executed: { t: "اتنفذت", tone: "good" },
  failed: { t: "فشلت", tone: "bad" },
  rejected: { t: "اترفضت", tone: "default" },
  reversed: { t: "اتلغت", tone: "default" },
};

function ActionCard({ id, onReverse }: { id: string; onReverse: (id: string) => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const { data: a } = useQuery({
    queryKey: ["cfo-action", id],
    queryFn: async () => (await db.from("cfo_actions").select("*").eq("id", id).maybeSingle()).data,
  });
  if (!a) return null;
  const p = a.preview ?? {};
  const st = STATUS[a.status] ?? { t: a.status, tone: "default" as const };
  const decide = async (decision: "approve" | "reject") => {
    setBusy(true);
    const r = await authed("/api/cfo/actions", { action_id: id, decision });
    setBusy(false);
    if (!r.ok) toast.error(r.data.error ?? "فشلت");
    else toast.success(decision === "approve" ? "اتنفذت" : "اترفضت");
    qc.invalidateQueries({ queryKey: ["cfo-action", id] });
    qc.invalidateQueries({ queryKey: ["cfo-msgs"] });
    qc.invalidateQueries({ queryKey: ["cfo-cash"] });
    qc.invalidateQueries({ queryKey: ["cfo-suppliers"] });
  };
  return (
    <div
      dir="rtl"
      className="w-full min-w-0 max-w-full rounded-xl border bg-card p-3 shadow-sm [overflow-wrap:anywhere] sm:max-w-[92%] sm:p-4"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="text-sm font-semibold">{p.title ?? a.kind}</div>
        <Chip tone={st.tone}>{st.t}</Chip>
      </div>
      {(p.lines ?? []).length ? (
        <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
          {p.lines.map((l: string, i: number) => (
            <li key={i}>• {l}</li>
          ))}
        </ul>
      ) : null}
      {(p.impact ?? []).length ? (
        <div className="mt-3 space-y-1 rounded-lg bg-muted/40 p-2 text-xs">
          {p.impact.map((x: any, i: number) => (
            <div key={i} className="flex flex-wrap items-center justify-between gap-2">
              <span>{x.label}</span>
              <span className="tabular-nums">
                {fmtImpact(x, x.before)} ← {x.after != null ? <b>{fmtImpact(x, x.after)}</b> : "—"}
                {x.change != null ? (
                  <span
                    className={cn("ms-1", x.change < 0 ? "text-destructive" : "text-emerald-600")}
                  >
                    ({x.change > 0 ? "+" : ""}
                    {fmtImpact(x, x.change)})
                  </span>
                ) : null}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {(p.warnings ?? []).length ? (
        <ul className="mt-2 space-y-0.5 rounded-lg bg-amber-50 p-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          {p.warnings.map((w: string, i: number) => (
            <li key={i}>⚠ {w}</li>
          ))}
        </ul>
      ) : null}
      {a.kind === "post_purchase_draft" ? (
        <div className="mt-3">
          <DocButtons label="الفاتورة النهائية:" load={async () => docFromAction(a)} />
        </div>
      ) : null}
      {a.error ? <div className="mt-2 text-xs text-destructive">{a.error}</div> : null}
      {a.status === "proposed" ? (
        <div className="mt-3 flex gap-2">
          <Button size="sm" disabled={busy} onClick={() => decide("approve")}>
            ✓ موافق، نفّذ
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => decide("reject")}>
            رفض
          </Button>
        </div>
      ) : null}
      {a.status === "executed" ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          {(a.result?.links ?? []).map((l: any) => (
            <a key={l.href} href={l.href} className="text-primary underline">
              {l.label}
            </a>
          ))}
          {a.kind !== "reversal" ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 text-xs"
              onClick={() => onReverse(a.id)}
            >
              إلغاء العملية
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Briefing({ onAsk }: { onAsk: (q: string) => void }) {
  const qc = useQueryClient();
  const b = useQuery({
    queryKey: ["cfo-briefing"],
    queryFn: async () => (await db.rpc("fin_daily_briefing")).data,
  });
  const tasks = useQuery({
    queryKey: ["cfo-tasks"],
    queryFn: async () =>
      (
        await db
          .from("cfo_tasks")
          .select("*")
          .eq("status", "open")
          .order("severity")
          .order("due_date", { nullsFirst: false })
          .limit(30)
      ).data ?? [],
  });
  const B = b.data as any;
  const setStatus = async (id: string, status: string) => {
    await db.from("cfo_tasks").update({ status }).eq("id", id);
    qc.invalidateQueries({ queryKey: ["cfo-tasks"] });
  };
  return (
    <div className="space-y-5" dir="rtl">
      <div>
        <div className="text-base font-semibold">صباح الخير 👋 ملخص النهارده</div>
        <div className="text-xs text-muted-foreground">{B?.date}</div>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat big label="الكاش المتاح" value={B?.cash_on_hand} tone="good" />
        <Stat label="محصّل امبارح" value={B?.collected_yesterday} />
        <Stat label="محصّل الشهر" value={B?.collected_month_to_date} />
        <Stat label="متوقع من الشحن" value={B?.expected_courier_collections} />
        <Stat
          label="للموردين خلال 7 أيام"
          value={B?.supplier_due_7_days}
          tone={Number(B?.supplier_due_7_days) > 0 ? "warn" : undefined}
        />
        <Stat
          label="متأخر للموردين"
          value={B?.supplier_overdue}
          tone={Number(B?.supplier_overdue) > 0 ? "bad" : "muted"}
        />
      </div>
      <div className="space-y-2">
        <div className="text-sm font-semibold">المطلوب منك ({(tasks.data ?? []).length})</div>
        {!(tasks.data ?? []).length ? (
          <div className="text-xs text-muted-foreground">مفيش حاجة مفتوحة ✓</div>
        ) : (
          <div className="divide-y rounded-xl border">
            {(tasks.data ?? []).map((t: any) => (
              <div
                key={t.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              >
                <button
                  className="min-w-0 flex-1 text-start [overflow-wrap:anywhere]"
                  onClick={() => onAsk(`ساعدني في: ${t.title}${t.detail ? ` (${t.detail})` : ""}`)}
                >
                  <div className="flex min-w-0 items-start gap-2 text-sm">
                    <span
                      className={cn(
                        "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                        t.severity === "critical"
                          ? "bg-destructive"
                          : t.severity === "warn"
                            ? "bg-amber-500"
                            : "bg-muted-foreground/40",
                      )}
                    />
                    {t.title}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {[t.detail, t.amount ? egp(Number(t.amount)) : null, t.due_date]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                </button>
                <div className="flex shrink-0 gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs"
                    onClick={() => setStatus(t.id, "done")}
                  >
                    تم
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs text-muted-foreground"
                    onClick={() => setStatus(t.id, "dismissed")}
                  >
                    تجاهل
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
