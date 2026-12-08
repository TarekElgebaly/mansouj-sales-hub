// Suppliers, purchasing & payables. Invoice, physical receipt and payment are separate
// events. AI only reads uploaded invoices into DRAFTS; posting, receiving stock and
// pushing quantities to Shopify are explicit actions here. Finance users only (RLS).
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { egp } from "@/lib/format";
import { bucketObligations, checkAllocations, supplierKey } from "@/lib/supplier-utils";

const db = supabase as any;
const today = () => new Date().toISOString().slice(0, 10);
const n = (v: any) => (v === "" || v == null ? null : Number(v));
const money = (v: any) => (v == null ? "—" : egp(Number(v)));
const sel = "h-9 rounded-md border bg-background px-2 text-sm";
const KIND: Record<string, string> = {
  invoice: "فاتورة",
  opening: "رصيد افتتاحي",
  cheque: "شيك",
  scheduled_payment: "دفعة مجدولة",
  payment: "دفعة",
  credit_note: "إشعار دائن",
  purchase_return: "مرتجع",
};

async function run(p: PromiseLike<{ error: any }>, ok?: string) {
  const { error } = await p;
  if (error) {
    toast.error(error.message);
    return false;
  }
  if (ok) toast.success(ok);
  return true;
}
async function api(path: string, body: any) {
  const { data: sess } = await supabase.auth.getSession();
  const r = await fetch(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${sess.session?.access_token ?? ""}`,
    },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: j };
}

function useSupplierData() {
  return useQuery({
    queryKey: ["cfo-suppliers"],
    queryFn: async () => {
      const [s, o, r, a] = await Promise.all([
        db.from("fin_supplier_balances").select("*").order("name"),
        db.from("fin_supplier_obligations").select("*").order("due_date", { nullsFirst: true }),
        db.rpc("fin_supplier_reminders"),
        db.from("fin_accounts").select("id,name").order("name"),
      ]);
      for (const x of [s, o, r, a]) if (x.error) throw new Error(x.error.message);
      return {
        suppliers: s.data ?? [],
        obligations: o.data ?? [],
        reminders: r.data ?? [],
        accounts: a.data ?? [],
      };
    },
  });
}

export function SuppliersTab() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["cfo-suppliers"] });
  const { data, isLoading, error } = useSupplierData();
  const [tab, setTab] = useState("summary");
  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (error || !data)
    return <p className="text-sm text-destructive">{String((error as any)?.message ?? "Error")}</p>;
  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList className="flex w-full justify-start overflow-x-auto">
        <TabsTrigger value="summary">الأرصدة والمواعيد · Balances</TabsTrigger>
        <TabsTrigger value="invoices">الفواتير والاستلام · Invoices</TabsTrigger>
        <TabsTrigger value="payments">الدفعات والشيكات · Payments</TabsTrigger>
        <TabsTrigger value="statement">كشف حساب · Statement</TabsTrigger>
        <TabsTrigger value="costs">أسعار الشراء · Costs</TabsTrigger>
      </TabsList>
      <TabsContent value="summary" className="mt-4 space-y-4">
        <Summary data={data} refresh={refresh} />
      </TabsContent>
      <TabsContent value="invoices" className="mt-4 space-y-4">
        <Invoices data={data} refresh={refresh} />
      </TabsContent>
      <TabsContent value="payments" className="mt-4 space-y-4">
        <Payments data={data} refresh={refresh} />
      </TabsContent>
      <TabsContent value="statement" className="mt-4">
        <Statement suppliers={data.suppliers} />
      </TabsContent>
      <TabsContent value="costs" className="mt-4">
        <Costs />
      </TabsContent>
    </Tabs>
  );
}

// ---------------------------------------------------------------- balances & calendar
function Summary({ data, refresh }: { data: any; refresh: () => void }) {
  const cal = bucketObligations(data.obligations, today());
  const [name, setName] = useState("");
  const [nameAr, setNameAr] = useState("");
  const [open, setOpen] = useState<Record<string, { amount: string; date: string }>>({});
  const missing = data.suppliers.filter((s: any) => !s.opening_recorded);
  return (
    <>
      {data.reminders.length > 0 && (
        <Card className="border-amber-400">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">تنبيهات · Reminders (7 days)</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {data.reminders.map((r: any, i: number) => (
              <div key={i} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <Badge variant={r.level === "overdue" ? "destructive" : "secondary"}>
                    {r.level === "overdue"
                      ? `متأخر ${-r.days_left} يوم`
                      : r.days_left === 0
                        ? "اليوم"
                        : `بعد ${r.days_left} يوم`}
                  </Badge>{" "}
                  {r.supplier} · {KIND[r.kind] ?? r.kind} {r.ref ?? ""}
                </span>
                <span className="font-medium">{money(r.amount)}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">جدول السداد · Payment calendar</CardTitle>
          <CardDescription>
            Unpaid invoices by due date + cheques/scheduled payments by their due date (each
            obligation counted once).
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          <div className="rounded-md border border-destructive/50 p-2">
            <div className="text-xs text-muted-foreground">متأخر · Overdue</div>
            <div className="font-semibold">{money(cal.overdue)}</div>
          </div>
          {cal.horizons.map((h) => (
            <div key={h.days} className="rounded-md border p-2">
              <div className="text-xs text-muted-foreground">{h.days} يوم</div>
              <div className="font-semibold">{money(h.amount)}</div>
            </div>
          ))}
          <div className="rounded-md border p-2">
            <div className="text-xs text-muted-foreground">بدون تاريخ استحقاق</div>
            <div className="font-semibold">{money(cal.no_due_date)}</div>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">الموردين · Suppliers</CardTitle>
          {missing.length > 0 && (
            <CardDescription className="text-amber-600">
              الرصيد الافتتاحي غير مسجّل لـ:{" "}
              {missing.map((s: any) => s.name_ar ?? s.name).join("، ")} — الأرصدة ناقصة لحد ما
              يتسجل.
            </CardDescription>
          )}
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>المورد</TableHead>
                <TableHead>رصيد افتتاحي</TableHead>
                <TableHead>فواتير</TableHead>
                <TableHead>مدفوع</TableHead>
                <TableHead>شيكات/مجدول</TableHead>
                <TableHead>مرتجعات</TableHead>
                <TableHead>المستحق له</TableHead>
                <TableHead>متأخر</TableHead>
                <TableHead>أقرب استحقاق</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.suppliers.map((s: any) => (
                <TableRow key={s.supplier_id}>
                  <TableCell className="font-medium whitespace-nowrap">
                    {s.name_ar ?? s.name}
                    <div className="text-xs text-muted-foreground">{s.name}</div>
                  </TableCell>
                  <TableCell className="min-w-[180px]">
                    {s.opening_recorded ? (
                      money(s.opening_balance)
                    ) : (
                      <div className="flex gap-1">
                        <Input
                          className="h-8 w-24"
                          placeholder="مبلغ"
                          inputMode="decimal"
                          value={open[s.supplier_id]?.amount ?? ""}
                          onChange={(e) =>
                            setOpen((o) => ({
                              ...o,
                              [s.supplier_id]: {
                                amount: e.target.value,
                                date: o[s.supplier_id]?.date ?? today(),
                              },
                            }))
                          }
                        />
                        <Input
                          className="h-8 w-32"
                          type="date"
                          value={open[s.supplier_id]?.date ?? today()}
                          onChange={(e) =>
                            setOpen((o) => ({
                              ...o,
                              [s.supplier_id]: {
                                amount: o[s.supplier_id]?.amount ?? "",
                                date: e.target.value,
                              },
                            }))
                          }
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8"
                          disabled={!open[s.supplier_id]?.amount}
                          onClick={async () => {
                            const v = open[s.supplier_id];
                            if (
                              await run(
                                db
                                  .from("fin_suppliers")
                                  .update({
                                    opening_balance: Number(v.amount),
                                    opening_date: v.date,
                                  })
                                  .eq("id", s.supplier_id),
                                "Saved",
                              )
                            )
                              refresh();
                          }}
                        >
                          حفظ
                        </Button>
                      </div>
                    )}
                  </TableCell>
                  <TableCell>{money(s.invoices)}</TableCell>
                  <TableCell>{money(s.paid)}</TableCell>
                  <TableCell>{money(s.cheques_and_scheduled)}</TableCell>
                  <TableCell>{money(s.credits)}</TableCell>
                  <TableCell className="font-semibold">
                    {money(s.balance_owed)}
                    {!s.opening_recorded && <span className="text-amber-600"> *</span>}
                  </TableCell>
                  <TableCell className={Number(s.overdue) > 0 ? "text-destructive" : ""}>
                    {money(s.overdue)}
                  </TableCell>
                  <TableCell>{s.next_due ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="mt-2 text-xs text-muted-foreground">
            المستحق له = افتتاحي + فواتير − مرتجعات − مدفوع − شيكات صادرة. الشيك بيقفل الفاتورة في
            الرصيد، وبيظهر في جدول السداد بتاريخ استحقاقه لحد ما يتصرف.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Input
              className="w-40"
              placeholder="Supplier name (EN)"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Input
              className="w-40"
              placeholder="الاسم بالعربي"
              value={nameAr}
              onChange={(e) => setNameAr(e.target.value)}
            />
            <Button
              size="sm"
              disabled={!name.trim()}
              onClick={async () => {
                if (
                  await run(
                    db
                      .from("fin_suppliers")
                      .insert({ name: name.trim(), name_ar: nameAr.trim() || null }),
                    "Supplier added",
                  )
                ) {
                  setName("");
                  setNameAr("");
                  refresh();
                }
              }}
            >
              + مورد جديد
            </Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">الالتزامات · Obligations</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <ObligationsTable rows={data.obligations} accounts={data.accounts} refresh={refresh} />
        </CardContent>
      </Card>
    </>
  );
}

function ObligationsTable({
  rows,
  accounts,
  refresh,
}: {
  rows: any[];
  accounts: any[];
  refresh: () => void;
}) {
  const [acct, setAcct] = useState("");
  if (!rows.length) return <p className="text-sm text-muted-foreground">لا توجد التزامات مسجلة.</p>;
  return (
    <>
      <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
        حساب الصرف عند تسجيل صرف الشيك:
        <select className={sel} value={acct} onChange={(e) => setAcct(e.target.value)}>
          <option value="">— بدون (لا يسجَّل في حركة الكاش) —</option>
          {accounts.map((a: any) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>الاستحقاق</TableHead>
            <TableHead>المورد</TableHead>
            <TableHead>النوع</TableHead>
            <TableHead>مرجع</TableHead>
            <TableHead>المبلغ</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((o: any, i: number) => (
            <TableRow key={i}>
              <TableCell
                className={
                  o.due_date && o.due_date < today()
                    ? "text-destructive whitespace-nowrap"
                    : "whitespace-nowrap"
                }
              >
                {o.due_date ?? "—"}
              </TableCell>
              <TableCell>{o.supplier}</TableCell>
              <TableCell>{KIND[o.kind] ?? o.kind}</TableCell>
              <TableCell>{o.ref ?? "—"}</TableCell>
              <TableCell>{money(o.amount)}</TableCell>
              <TableCell className="whitespace-nowrap">
                {(o.kind === "cheque" || o.kind === "scheduled_payment") && (
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7"
                      onClick={async () => {
                        const upd: any = { status: "paid", payment_date: today() };
                        if (acct) upd.account_id = acct;
                        if (
                          await run(
                            db.from("fin_supplier_payments").update(upd).eq("id", o.ref_id),
                            "Marked paid",
                          )
                        )
                          refresh();
                      }}
                    >
                      اتصرف
                    </Button>
                    {o.kind === "cheque" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 text-destructive"
                        onClick={async () => {
                          if (
                            await run(
                              db
                                .from("fin_supplier_payments")
                                .update({ status: "bounced" })
                                .eq("id", o.ref_id),
                              "Marked bounced",
                            )
                          )
                            refresh();
                        }}
                      >
                        ارتد
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7"
                      onClick={async () => {
                        if (
                          await run(
                            db
                              .from("fin_supplier_payments")
                              .update({ status: "cancelled" })
                              .eq("id", o.ref_id),
                            "Cancelled",
                          )
                        )
                          refresh();
                      }}
                    >
                      إلغاء
                    </Button>
                  </div>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}

// ---------------------------------------------------------------- invoices
async function fileToPayload(
  file: File,
): Promise<{ file_base64?: string; mime?: string; text?: string; filename: string }> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".csv") || name.endsWith(".txt"))
    return { text: await file.text(), filename: file.name };
  if (name.endsWith(".xlsx")) {
    const { default: readXlsxFile } = await import("read-excel-file/browser");
    const sheets = await readXlsxFile(file);
    const text = sheets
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
      .join("\n\n");
    return { text, filename: file.name };
  }
  if (name.endsWith(".xls")) throw new Error("Old .xls: please save it as .xlsx or CSV");
  let blob: Blob = file;
  let mime = file.type || "application/octet-stream";
  if (mime.startsWith("image/") && file.size > 1_500_000) {
    // shrink large phone photos before sending (keeps text readable, fewer AI tokens)
    const img = await createImageBitmap(file);
    const scale = Math.min(1, 2200 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    blob = await new Promise<Blob>((res) => c.toBlob((b) => res(b!), "image/jpeg", 0.85));
    mime = "image/jpeg";
  }
  if (blob.size > 10_000_000) throw new Error("File too large (max 10 MB)");
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000)
    bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { file_base64: btoa(bin), mime, filename: file.name };
}

function Invoices({ data, refresh }: { data: any; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [supplierId, setSupplierId] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const { data: invoices, refetch } = useQuery({
    queryKey: ["cfo-suppliers", "invoices"],
    queryFn: async () => {
      const { data: rows, error } = await db
        .from("fin_purchases")
        .select(
          "id,supplier,supplier_id,invoice_number,purchase_date,due_date,amount,status,source,attachment_path,extraction",
        )
        .neq("status", "cancelled")
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw new Error(error.message);
      return rows ?? [];
    },
  });
  const upload = async (file: File, force = false): Promise<void> => {
    setBusy(true);
    try {
      const payload = await fileToPayload(file);
      const r = await api("/api/cfo/invoice-extract", {
        ...payload,
        supplier_id: supplierId || undefined,
        force,
      });
      if (r.status === 409 && r.data.duplicate) {
        toast.error(
          `فاتورة مكررة: نفس الرقم مسجل بتاريخ ${r.data.duplicate.purchase_date} بمبلغ ${r.data.duplicate.amount}. لم يتم إنشاء مسودة.`,
        );
        return;
      }
      if (!r.ok) {
        toast.error(r.data.error ?? "Failed");
        return;
      }
      toast.success(
        `مسودة جاهزة: ${r.data.lines} سطر · ${r.data.matched} مطابق · ${r.data.ambiguous} محتاج مراجعة · ${r.data.unmatched} غير مطابق`,
      );
      await refetch();
      setOpenId(r.data.purchase_id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const drafts = (invoices ?? []).filter((p: any) => p.status === "draft");
  const posted = (invoices ?? []).filter((p: any) => p.status === "open");
  return (
    <>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">رفع فاتورة مورد · Upload supplier invoice</CardTitle>
          <CardDescription>
            صورة، PDF، Excel أو CSV. الذكاء الاصطناعي بيقرأ الفاتورة بس ويعمل مسودة — مفيش ترحيل ولا
            تعديل مخزون غير بموافقتك.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2">
          <select
            className={sel}
            value={supplierId}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            <option value="">المورد: تحديد تلقائي من الفاتورة</option>
            {data.suppliers.map((s: any) => (
              <option key={s.supplier_id} value={s.supplier_id}>
                {s.name_ar ?? s.name}
              </option>
            ))}
          </select>
          <Input
            type="file"
            className="max-w-xs"
            disabled={busy}
            accept="image/*,application/pdf,.xlsx,.xls,.csv"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void upload(f);
            }}
          />
          {busy && <span className="text-sm text-muted-foreground">جاري القراءة…</span>}
        </CardContent>
      </Card>
      <ManualInvoice
        suppliers={data.suppliers}
        onCreated={async (id) => {
          await refetch();
          setOpenId(id);
        }}
      />
      {drafts.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">مسودات للمراجعة · Drafts</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {drafts.map((p: any) => (
              <div key={p.id} className="rounded-md border p-2">
                <button
                  className="flex w-full flex-wrap items-center justify-between gap-2 text-left text-sm"
                  onClick={() => setOpenId(openId === p.id ? null : p.id)}
                >
                  <span>
                    <Badge variant="secondary">مسودة</Badge> {p.supplier} ·{" "}
                    {p.invoice_number ?? "بدون رقم"} · {p.purchase_date}
                  </span>
                  <span className="font-medium">{money(p.amount)}</span>
                </button>
                {openId === p.id && (
                  <DraftEditor
                    purchase={p}
                    suppliers={data.suppliers}
                    accounts={data.accounts}
                    onDone={() => {
                      void refetch();
                      refresh();
                      setOpenId(null);
                    }}
                  />
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">الفواتير المرحّلة · Posted invoices</CardTitle>
          <CardDescription>المشتريات مخزون — مش مصروف تشغيل.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {!posted.length && <p className="text-sm text-muted-foreground">لا توجد فواتير.</p>}
          {posted.map((p: any) => (
            <div key={p.id} className="rounded-md border p-2">
              <button
                className="flex w-full flex-wrap items-center justify-between gap-2 text-left text-sm"
                onClick={() => setOpenId(openId === p.id ? null : p.id)}
              >
                <span>
                  {p.supplier} · {p.invoice_number ?? "—"} · {p.purchase_date}
                  {p.due_date ? ` · استحقاق ${p.due_date}` : ""}
                </span>
                <span className="font-medium">{money(p.amount)}</span>
              </button>
              {openId === p.id && (
                <Receiving
                  purchase={p}
                  onDone={() => {
                    void refetch();
                    refresh();
                  }}
                />
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </>
  );
}

function ManualInvoice({
  suppliers,
  onCreated,
}: {
  suppliers: any[];
  onCreated: (id: string) => void;
}) {
  const [f, setF] = useState({
    supplier_id: "",
    invoice_number: "",
    purchase_date: today(),
    due_date: "",
    amount: "",
  });
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">إدخال فاتورة يدوي · Manual invoice</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <select
          className={sel}
          value={f.supplier_id}
          onChange={(e) => setF({ ...f, supplier_id: e.target.value })}
        >
          <option value="">المورد</option>
          {suppliers.map((s: any) => (
            <option key={s.supplier_id} value={s.supplier_id}>
              {s.name_ar ?? s.name}
            </option>
          ))}
        </select>
        <Input
          className="w-32"
          placeholder="رقم الفاتورة"
          value={f.invoice_number}
          onChange={(e) => setF({ ...f, invoice_number: e.target.value })}
        />
        <Input
          className="w-36"
          type="date"
          value={f.purchase_date}
          onChange={(e) => setF({ ...f, purchase_date: e.target.value })}
        />
        <Input
          className="w-36"
          type="date"
          title="Due date"
          value={f.due_date}
          onChange={(e) => setF({ ...f, due_date: e.target.value })}
        />
        <Input
          className="w-28"
          placeholder="الإجمالي"
          inputMode="decimal"
          value={f.amount}
          onChange={(e) => setF({ ...f, amount: e.target.value })}
        />
        <Button
          size="sm"
          disabled={!f.supplier_id || !f.amount}
          onClick={async () => {
            const s = suppliers.find((x: any) => x.supplier_id === f.supplier_id);
            const { data, error } = await db
              .from("fin_purchases")
              .insert({
                supplier: s.name,
                supplier_id: f.supplier_id,
                invoice_number: f.invoice_number || null,
                purchase_date: f.purchase_date,
                due_date: f.due_date || null,
                amount: Number(f.amount),
                status: "draft",
                source: "manual",
              })
              .select("id")
              .single();
            if (error) {
              toast.error(
                error.message.includes("fin_purchases_invoice_unique")
                  ? "فاتورة مكررة لنفس المورد"
                  : error.message,
              );
              return;
            }
            setF({
              supplier_id: "",
              invoice_number: "",
              purchase_date: today(),
              due_date: "",
              amount: "",
            });
            onCreated(data.id);
          }}
        >
          إنشاء مسودة
        </Button>
      </CardContent>
    </Card>
  );
}

function useLines(purchaseId: string) {
  return useQuery({
    queryKey: ["cfo-suppliers", "lines", purchaseId],
    queryFn: async () => {
      const { data, error } = await db
        .from("fin_purchase_lines")
        .select("*")
        .eq("purchase_id", purchaseId)
        .order("line_no");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
}

async function openAttachment(path: string) {
  const r = await api("/api/cfo/invoice-file", { path });
  if (!r.ok) toast.error(r.data.error ?? "Failed");
  else window.open(r.data.url, "_blank", "noopener");
}

function DraftEditor({
  purchase,
  suppliers,
  accounts,
  onDone,
}: {
  purchase: any;
  suppliers: any[];
  accounts: any[];
  onDone: () => void;
}) {
  // payment option chosen when the invoice is posted (invoice, receipt and payment stay separate events)
  const [pay, setPay] = useState({
    mode: "credit",
    account_id: "",
    paid: "",
    cheque_number: "",
    bank: "",
    cheque_due: "",
  });
  const { data: lines, refetch } = useLines(purchase.id);
  const [h, setH] = useState({
    supplier_id: purchase.supplier_id ?? "",
    invoice_number: purchase.invoice_number ?? "",
    purchase_date: purchase.purchase_date,
    due_date: purchase.due_date ?? "",
    amount: String(purchase.amount ?? ""),
  });
  const [skuEdit, setSkuEdit] = useState<Record<string, string>>({});
  const [newLine, setNewLine] = useState({ sku: "", description: "", quantity: "", unit_cost: "" });
  const issues: string[] = purchase.extraction?.issues ?? [];
  const linesTotal = (lines ?? []).reduce((x: number, l: any) => x + Number(l.line_total ?? 0), 0);
  const needs = (lines ?? []).filter(
    (l: any) =>
      Number(l.quantity) > 0 &&
      (!l.sku || l.match_status === "ambiguous" || l.match_status === "unmatched"),
  );

  const setSku = async (line: any, sku: string) => {
    sku = sku.trim();
    if (!sku) return;
    const { data: inv } = await db
      .from("inventory")
      .select("sku,inventory_item_id,shopify_variant_id")
      .eq("sku", sku)
      .eq("is_shopify_stale", false)
      .limit(2);
    if (!inv?.length) {
      toast.error(`SKU ${sku} مش موجود في المخزون`);
      return;
    }
    if (inv.length > 1) {
      toast.error(`SKU ${sku} مكرر في Shopify — راجعه الأول`);
      return;
    }
    if (
      await run(
        db
          .from("fin_purchase_lines")
          .update({
            sku,
            inventory_item_id: inv[0].inventory_item_id,
            shopify_variant_id: inv[0].shopify_variant_id,
            match_status: "approved",
          })
          .eq("id", line.id),
      )
    )
      void refetch();
  };
  const post = async () => {
    if (!h.supplier_id) return toast.error("اختار المورد");
    if (!h.amount || Number(h.amount) <= 0) return toast.error("الإجمالي مطلوب");
    if (needs.length) return toast.error(`${needs.length} سطر محتاج SKU مؤكد`);
    const total = Number(h.amount);
    const paidAmt = pay.mode === "credit" ? 0 : Number(pay.paid || total);
    if (pay.mode !== "credit" && !(paidAmt > 0 && paidAmt <= total))
      return toast.error("المبلغ المدفوع لازم يكون بين صفر وإجمالي الفاتورة");
    if (["cash", "bank", "instapay"].includes(pay.mode) && !pay.account_id)
      return toast.error("اختار الحساب اللي اتدفع منه");
    if (pay.mode === "cheque" && (!pay.cheque_number || !pay.cheque_due))
      return toast.error("رقم الشيك وتاريخ استحقاقه مطلوبين");
    const s = suppliers.find((x: any) => x.supplier_id === h.supplier_id);
    const ok = await run(
      db
        .from("fin_purchases")
        .update({
          supplier_id: h.supplier_id,
          supplier: s.name,
          invoice_number: h.invoice_number || null,
          purchase_date: h.purchase_date,
          due_date: h.due_date || null,
          amount: Number(h.amount),
          status: "open",
          posted_at: new Date().toISOString(),
        })
        .eq("id", purchase.id)
        .eq("status", "draft"),
    );
    if (!ok) return;
    // remember this supplier's wording -> SKU for next time (approved by posting)
    const maps = (lines ?? [])
      .filter((l: any) => l.sku && supplierKey(l.supplier_description, l.size))
      .map((l: any) => ({
        supplier_id: h.supplier_id,
        supplier_key: supplierKey(l.supplier_description, l.size),
        sku: l.sku,
        inventory_item_id: l.inventory_item_id,
        approved_at: new Date().toISOString(),
      }));
    if (maps.length)
      await db
        .from("fin_supplier_sku_map")
        .upsert(maps, { onConflict: "supplier_id,supplier_key" });
    if (pay.mode !== "credit") {
      const cheque = pay.mode === "cheque";
      const { data: sp, error } = await db
        .from("fin_supplier_payments")
        .insert({
          supplier_id: h.supplier_id,
          amount: paidAmt,
          method: pay.mode,
          status: cheque ? "scheduled" : "paid",
          payment_date: cheque ? null : h.purchase_date,
          due_date: cheque ? pay.cheque_due : null,
          issue_date: cheque ? h.purchase_date : null,
          cheque_number: pay.cheque_number || null,
          bank: pay.bank || null,
          account_id: pay.account_id || null,
          reference: h.invoice_number || null,
        })
        .select("id")
        .single();
      if (error) toast.error(`الفاتورة اتسجلت لكن الدفع لأ: ${error.message}`);
      else
        await db
          .from("fin_payment_allocations")
          .insert({ payment_id: sp.id, purchase_id: purchase.id, amount: paidAmt });
    }
    toast.success("تم ترحيل الفاتورة");
    onDone();
  };
  return (
    <div className="mt-3 space-y-3 text-sm">
      {issues.length > 0 && (
        <div className="rounded-md bg-amber-50 p-2 text-amber-800 dark:bg-amber-950 dark:text-amber-200">
          ملاحظات القراءة: {issues.join(" · ")}
        </div>
      )}
      {!purchase.extraction?.supplier_matched && purchase.source === "ai_extract" && (
        <div className="text-amber-700">المورد مش متعرّف عليه تلقائيًا — اختاره.</div>
      )}
      <div className="flex flex-wrap gap-2">
        <select
          className={sel}
          value={h.supplier_id}
          onChange={(e) => setH({ ...h, supplier_id: e.target.value })}
        >
          <option value="">المورد</option>
          {suppliers.map((s: any) => (
            <option key={s.supplier_id} value={s.supplier_id}>
              {s.name_ar ?? s.name}
            </option>
          ))}
        </select>
        <Input
          className="w-32"
          placeholder="رقم الفاتورة"
          value={h.invoice_number}
          onChange={(e) => setH({ ...h, invoice_number: e.target.value })}
        />
        <Input
          className="w-36"
          type="date"
          value={h.purchase_date}
          onChange={(e) => setH({ ...h, purchase_date: e.target.value })}
        />
        <Input
          className="w-36"
          type="date"
          title="Due date"
          value={h.due_date}
          onChange={(e) => setH({ ...h, due_date: e.target.value })}
        />
        <Input
          className="w-28"
          placeholder="الإجمالي"
          inputMode="decimal"
          value={h.amount}
          onChange={(e) => setH({ ...h, amount: e.target.value })}
        />
        {purchase.attachment_path && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => openAttachment(purchase.attachment_path)}
          >
            الملف الأصلي
          </Button>
        )}
      </div>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>#</TableHead>
              <TableHead>وصف المورد</TableHead>
              <TableHead>SKU</TableHead>
              <TableHead>كمية</TableHead>
              <TableHead>سعر</TableHead>
              <TableHead>إجمالي</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(lines ?? []).map((l: any) => (
              <TableRow key={l.id}>
                <TableCell>{l.line_no}</TableCell>
                <TableCell className="min-w-[160px]">
                  {l.supplier_description ?? "—"}
                  <div className="text-xs text-muted-foreground">
                    {[l.product_type, l.size, l.color].filter(Boolean).join(" · ")}
                  </div>
                </TableCell>
                <TableCell className="min-w-[200px]">
                  {l.sku && l.match_status !== "ambiguous" ? (
                    <span>
                      {l.sku}{" "}
                      <Badge variant="outline">
                        {l.match_status === "approved" ? "مؤكد" : "مطابق"}
                      </Badge>
                    </span>
                  ) : (
                    <div className="space-y-1">
                      <Badge variant={l.match_status === "ambiguous" ? "secondary" : "destructive"}>
                        {l.match_status === "ambiguous" ? "محتمل — اختار" : "غير مطابق"}
                      </Badge>
                      {(l.match_candidates ?? []).map((c: any) => (
                        <Button
                          key={c.sku}
                          size="sm"
                          variant="outline"
                          className="h-7 block"
                          onClick={() => setSku(l, c.sku)}
                        >
                          {c.sku} · {c.name}
                        </Button>
                      ))}
                      <div className="flex gap-1">
                        <Input
                          className="h-7 w-28"
                          placeholder="SKU"
                          value={skuEdit[l.id] ?? ""}
                          onChange={(e) => setSkuEdit({ ...skuEdit, [l.id]: e.target.value })}
                        />
                        <Button
                          size="sm"
                          className="h-7"
                          onClick={() => setSku(l, skuEdit[l.id] ?? "")}
                        >
                          تأكيد
                        </Button>
                      </div>
                    </div>
                  )}
                </TableCell>
                <TableCell>{l.quantity}</TableCell>
                <TableCell>{l.unit_cost ?? "—"}</TableCell>
                <TableCell>{money(l.line_total)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-wrap gap-1">
        <Input
          className="h-8 w-28"
          placeholder="SKU"
          value={newLine.sku}
          onChange={(e) => setNewLine({ ...newLine, sku: e.target.value })}
        />
        <Input
          className="h-8 w-40"
          placeholder="وصف"
          value={newLine.description}
          onChange={(e) => setNewLine({ ...newLine, description: e.target.value })}
        />
        <Input
          className="h-8 w-20"
          placeholder="كمية"
          inputMode="decimal"
          value={newLine.quantity}
          onChange={(e) => setNewLine({ ...newLine, quantity: e.target.value })}
        />
        <Input
          className="h-8 w-24"
          placeholder="سعر الوحدة"
          inputMode="decimal"
          value={newLine.unit_cost}
          onChange={(e) => setNewLine({ ...newLine, unit_cost: e.target.value })}
        />
        <Button
          size="sm"
          variant="outline"
          className="h-8"
          disabled={!newLine.quantity || !newLine.unit_cost}
          onClick={async () => {
            const q = Number(newLine.quantity),
              c = Number(newLine.unit_cost);
            const { data: ins, error } = await db
              .from("fin_purchase_lines")
              .insert({
                purchase_id: purchase.id,
                line_no: (lines?.length ?? 0) + 1,
                supplier_description: newLine.description || null,
                quantity: q,
                unit_cost: c,
                line_total: Math.round(q * c * 100) / 100,
                match_status: "unmatched",
              })
              .select("*")
              .single();
            if (error) return toast.error(error.message);
            setNewLine({ sku: "", description: "", quantity: "", unit_cost: "" });
            if (newLine.sku) await setSku(ins, newLine.sku);
            else void refetch();
          }}
        >
          + سطر
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          مجموع السطور {money(linesTotal)} · إجمالي الفاتورة {money(n(h.amount))}
          {Math.abs(linesTotal - Number(h.amount || 0)) > 1 && (lines?.length ?? 0) > 0
            ? " — يوجد فرق (خصم/ضريبة؟) راجع"
            : ""}
        </span>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              if (
                await run(
                  db.from("fin_purchases").update({ status: "cancelled" }).eq("id", purchase.id),
                  "Draft cancelled",
                )
              )
                onDone();
            }}
          >
            إلغاء المسودة
          </Button>
          <Button size="sm" onClick={post}>
            موافقة وترحيل · Approve & post
          </Button>
        </div>
      </div>
      <div className="space-y-2 rounded-lg border p-3">
        <div className="text-xs font-medium">طريقة الدفع</div>
        <div className="flex flex-wrap gap-1">
          {[
            ["credit", "آجل"],
            ["cash", "كاش"],
            ["bank", "تحويل بنكي"],
            ["instapay", "InstaPay"],
            ["cheque", "شيك"],
          ].map(([k, l]) => (
            <button
              key={k}
              onClick={() => setPay({ ...pay, mode: k })}
              className={`rounded-full border px-3 py-1 text-xs ${pay.mode === k ? "bg-primary text-primary-foreground" : ""}`}
            >
              {l}
            </button>
          ))}
        </div>
        {pay.mode === "credit" ? (
          <p className="text-xs text-muted-foreground">بيزود المستحق للمورد ومش بيقلل الكاش.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Input
              className="w-32"
              inputMode="decimal"
              placeholder={`المدفوع (${h.amount || "الإجمالي"})`}
              value={pay.paid}
              onChange={(e) => setPay({ ...pay, paid: e.target.value })}
            />
            {pay.mode === "cheque" ? (
              <>
                <Input
                  className="w-28"
                  placeholder="رقم الشيك"
                  value={pay.cheque_number}
                  onChange={(e) => setPay({ ...pay, cheque_number: e.target.value })}
                />
                <Input
                  className="w-28"
                  placeholder="البنك"
                  value={pay.bank}
                  onChange={(e) => setPay({ ...pay, bank: e.target.value })}
                />
                <Input
                  className="w-36"
                  type="date"
                  title="استحقاق الشيك"
                  value={pay.cheque_due}
                  onChange={(e) => setPay({ ...pay, cheque_due: e.target.value })}
                />
              </>
            ) : (
              <select
                className={sel}
                value={pay.account_id}
                onChange={(e) => setPay({ ...pay, account_id: e.target.value })}
              >
                <option value="">اتدفع من…</option>
                {accounts.map((a: any) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            )}
            <p className="w-full text-xs text-muted-foreground">
              {pay.mode === "cheque"
                ? "الشيك بيقفل الفاتورة في رصيد المورد، والكاش بيقل لما يتصرف."
                : "بيتخصم من الحساب بتاريخ الفاتورة؛ لو جزئي الباقي بيفضل مستحق للمورد."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function Receiving({ purchase, onDone }: { purchase: any; onDone: () => void }) {
  const { data: lines } = useLines(purchase.id);
  const { data: rec, refetch } = useQuery({
    queryKey: ["cfo-suppliers", "receipts", purchase.id],
    queryFn: async () => {
      const [r, lr] = await Promise.all([
        db
          .from("fin_inventory_receipts")
          .select(
            "id,receipt_date,status,update_costs,fin_inventory_receipt_lines(sku,quantity,shopify_status,shopify_error)",
          )
          .eq("purchase_id", purchase.id)
          .order("created_at"),
        db.from("fin_purchase_line_receipts").select("*").eq("purchase_id", purchase.id),
      ]);
      return { receipts: r.data ?? [], received: lr.data ?? [] };
    },
  });
  const [qty, setQty] = useState<Record<string, string>>({});
  const [date, setDate] = useState(today());
  const [updateCosts, setUpdateCosts] = useState(false);
  const [pushing, setPushing] = useState<string | null>(null);
  const remaining = (l: any) =>
    Number(l.quantity) -
    Number((rec?.received ?? []).find((r: any) => r.purchase_line_id === l.id)?.received ?? 0);
  const confirm = async () => {
    const rows = (lines ?? [])
      .map((l: any) => ({ l, q: Number(qty[l.id] || 0) }))
      .filter((x: any) => x.q > 0);
    if (!rows.length) return toast.error("اكتب الكميات المستلمة");
    for (const { l, q } of rows) {
      if (!l.sku) return toast.error(`سطر ${l.line_no} بدون SKU`);
      if (q - remaining(l) > 0.0001)
        return toast.error(`سطر ${l.line_no}: الكمية أكبر من المتبقي (${remaining(l)})`);
    }
    const { data: r, error } = await db
      .from("fin_inventory_receipts")
      .insert({ purchase_id: purchase.id, receipt_date: date, update_costs: updateCosts })
      .select("id")
      .single();
    if (error) return toast.error(error.message);
    const ok = await run(
      db.from("fin_inventory_receipt_lines").insert(
        rows.map(({ l, q }: any) => ({
          receipt_id: r.id,
          purchase_line_id: l.id,
          sku: l.sku,
          inventory_item_id: l.inventory_item_id,
          quantity: q,
          unit_cost:
            l.quantity > 0 && l.line_total != null
              ? Math.round((l.line_total / l.quantity) * 100) / 100
              : l.unit_cost,
        })),
      ),
      "تم تسجيل الاستلام الفعلي",
    );
    if (ok) {
      setQty({});
      void refetch();
      onDone();
    }
  };
  const push = async (id: string) => {
    setPushing(id);
    const r = await api("/api/cfo/receipt-push", { receipt_id: id });
    setPushing(null);
    if (!r.ok) return toast.error(r.data.error ?? "Failed");
    const res = r.data.results ?? [];
    toast.success(
      `Shopify: ${res.filter((x: any) => x.status === "adjusted").length} adjusted · ${res.filter((x: any) => x.status !== "adjusted").length} need review`,
    );
    void refetch();
  };
  return (
    <div className="mt-3 space-y-3 text-sm">
      {purchase.attachment_path && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => openAttachment(purchase.attachment_path)}
        >
          الملف الأصلي
        </Button>
      )}
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>SKU</TableHead>
              <TableHead>وصف</TableHead>
              <TableHead>مفوتر</TableHead>
              <TableHead>متبقي</TableHead>
              <TableHead>استلام الآن</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(lines ?? []).map((l: any) => (
              <TableRow key={l.id}>
                <TableCell>{l.sku ?? "—"}</TableCell>
                <TableCell>{l.supplier_description ?? ""}</TableCell>
                <TableCell>{l.quantity}</TableCell>
                <TableCell>{remaining(l)}</TableCell>
                <TableCell>
                  {remaining(l) > 0 && l.sku ? (
                    <Input
                      className="h-8 w-20"
                      inputMode="decimal"
                      value={qty[l.id] ?? ""}
                      onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })}
                    />
                  ) : (
                    "—"
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="w-36"
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <label className="flex items-center gap-1 text-xs">
          <input
            type="checkbox"
            checked={updateCosts}
            onChange={(e) => setUpdateCosts(e.target.checked)}
          />{" "}
          حدّث تكلفة الإحلال في Shopify بسعر الفاتورة (الطلبات القديمة لا تتغير)
        </label>
        <Button size="sm" onClick={confirm}>
          تأكيد الاستلام الفعلي
        </Button>
      </div>
      {(rec?.receipts ?? []).map((r: any) => (
        <div key={r.id} className="rounded-md border p-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              استلام {r.receipt_date} ·{" "}
              <Badge variant={r.status === "pushed" ? "default" : "secondary"}>
                {r.status === "pushed"
                  ? "اتضاف لـ Shopify"
                  : r.status === "partially_pushed"
                    ? "جزئي"
                    : "لم يُضف لـ Shopify"}
              </Badge>
            </span>
            {r.status !== "pushed" &&
              (r.fin_inventory_receipt_lines ?? []).some(
                (x: any) => x.shopify_status === "pending",
              ) && (
                <Button size="sm" disabled={pushing === r.id} onClick={() => push(r.id)}>
                  {pushing === r.id ? "…" : "أضف الكميات لمخزون Shopify"}
                </Button>
              )}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {(r.fin_inventory_receipt_lines ?? [])
              .map(
                (x: any) =>
                  `${x.sku} +${x.quantity} (${x.shopify_status}${x.shopify_error ? ": " + x.shopify_error : ""})`,
              )
              .join(" · ")}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- payments, cheques, credits
function Payments({ data, refresh }: { data: any; refresh: () => void }) {
  const blank = {
    supplier_id: "",
    amount: "",
    method: "bank",
    status: "paid",
    payment_date: today(),
    due_date: "",
    issue_date: today(),
    cheque_number: "",
    bank: "",
    account_id: "",
    reference: "",
    notes: "",
  };
  const [f, setF] = useState(blank);
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const { data: openItems } = useQuery({
    queryKey: ["cfo-suppliers", "open-items", f.supplier_id],
    enabled: !!f.supplier_id,
    queryFn: async () =>
      (
        await db
          .from("fin_supplier_open_items")
          .select("*")
          .eq("supplier_id", f.supplier_id)
          .eq("kind", "invoice")
          .gt("open_amount", 0.5)
          .order("due_date")
      ).data ?? [],
  });
  const isCheque = f.method === "cheque";
  const status = isCheque ? "scheduled" : f.status;
  const save = async () => {
    const amount = Number(f.amount);
    if (!f.supplier_id || !(amount > 0)) return toast.error("المورد والمبلغ مطلوبين");
    if (isCheque && (!f.cheque_number || !f.due_date))
      return toast.error("رقم الشيك وتاريخ الاستحقاق مطلوبين");
    if (status === "scheduled" && !f.due_date) return toast.error("تاريخ الاستحقاق مطلوب");
    const allocs = (openItems ?? [])
      .map((o: any) => ({
        purchase_id: o.purchase_id,
        open: Number(o.open_amount),
        amount: Number(alloc[o.purchase_id] || 0),
      }))
      .filter((a: any) => a.amount > 0);
    const errs = checkAllocations(amount, allocs);
    if (errs.length) return toast.error(errs.join(" · "));
    const { data: p, error } = await db
      .from("fin_supplier_payments")
      .insert({
        supplier_id: f.supplier_id,
        amount,
        method: f.method,
        status,
        payment_date: status === "paid" ? f.payment_date : null,
        due_date: f.due_date || null,
        issue_date: isCheque ? f.issue_date : null,
        cheque_number: f.cheque_number || null,
        bank: f.bank || null,
        account_id: f.account_id || null,
        reference: f.reference || null,
        notes: f.notes || null,
      })
      .select("id")
      .single();
    if (error) return toast.error(error.message);
    if (allocs.length)
      await run(
        db.from("fin_payment_allocations").insert(
          allocs.map((a: any) => ({
            payment_id: p.id,
            purchase_id: a.purchase_id,
            amount: a.amount,
          })),
        ),
      );
    toast.success(isCheque ? "تم تسجيل الشيك" : "تم تسجيل الدفعة");
    setF(blank);
    setAlloc({});
    refresh();
  };
  return (
    <>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">دفعة / شيك · Payment or cheque</CardTitle>
          <CardDescription>
            الدفعة ممكن تتوزع على أكتر من فاتورة أو تكون جزئية. لو ما اتوزعتش، بتتخصم من أقدم
            المستحق.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <select
              className={sel}
              value={f.supplier_id}
              onChange={(e) => {
                setF({ ...f, supplier_id: e.target.value });
                setAlloc({});
              }}
            >
              <option value="">المورد</option>
              {data.suppliers.map((s: any) => (
                <option key={s.supplier_id} value={s.supplier_id}>
                  {s.name_ar ?? s.name}
                </option>
              ))}
            </select>
            <Input
              className="w-28"
              placeholder="المبلغ"
              inputMode="decimal"
              value={f.amount}
              onChange={(e) => setF({ ...f, amount: e.target.value })}
            />
            <select
              className={sel}
              value={f.method}
              onChange={(e) => setF({ ...f, method: e.target.value })}
            >
              <option value="bank">تحويل بنكي</option>
              <option value="instapay">InstaPay</option>
              <option value="cash">كاش</option>
              <option value="cheque">شيك</option>
              <option value="other">أخرى</option>
            </select>
            {!isCheque && (
              <select
                className={sel}
                value={f.status}
                onChange={(e) => setF({ ...f, status: e.target.value })}
              >
                <option value="paid">مدفوعة</option>
                <option value="scheduled">مجدولة</option>
              </select>
            )}
            {status === "paid" && (
              <Input
                className="w-36"
                type="date"
                title="Payment date"
                value={f.payment_date}
                onChange={(e) => setF({ ...f, payment_date: e.target.value })}
              />
            )}
            {status === "scheduled" && (
              <Input
                className="w-36"
                type="date"
                title="Due date"
                value={f.due_date}
                onChange={(e) => setF({ ...f, due_date: e.target.value })}
              />
            )}
            <select
              className={sel}
              value={f.account_id}
              onChange={(e) => setF({ ...f, account_id: e.target.value })}
            >
              <option value="">الحساب (اختياري)</option>
              {data.accounts.map((a: any) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          {isCheque && (
            <div className="flex flex-wrap gap-2">
              <Input
                className="w-32"
                placeholder="رقم الشيك"
                value={f.cheque_number}
                onChange={(e) => setF({ ...f, cheque_number: e.target.value })}
              />
              <Input
                className="w-32"
                placeholder="البنك"
                value={f.bank}
                onChange={(e) => setF({ ...f, bank: e.target.value })}
              />
              <label className="text-xs text-muted-foreground">
                إصدار{" "}
                <Input
                  className="inline-block w-36"
                  type="date"
                  value={f.issue_date}
                  onChange={(e) => setF({ ...f, issue_date: e.target.value })}
                />
              </label>
              <label className="text-xs text-muted-foreground">
                استحقاق{" "}
                <Input
                  className="inline-block w-36"
                  type="date"
                  value={f.due_date}
                  onChange={(e) => setF({ ...f, due_date: e.target.value })}
                />
              </label>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Input
              className="w-40"
              placeholder="مرجع"
              value={f.reference}
              onChange={(e) => setF({ ...f, reference: e.target.value })}
            />
            <Input
              className="w-64"
              placeholder="ملاحظات"
              value={f.notes}
              onChange={(e) => setF({ ...f, notes: e.target.value })}
            />
          </div>
          {(openItems ?? []).length > 0 && (
            <div className="rounded-md border p-2">
              <div className="mb-1 text-xs text-muted-foreground">توزيع على الفواتير (اختياري)</div>
              {(openItems ?? []).map((o: any) => (
                <div key={o.purchase_id} className="flex flex-wrap items-center gap-2 py-1 text-sm">
                  <span className="min-w-[220px]">
                    {o.invoice_number ?? "—"} · {o.doc_date} · متبقي {money(o.open_amount)}
                  </span>
                  <Input
                    className="h-8 w-28"
                    inputMode="decimal"
                    value={alloc[o.purchase_id] ?? ""}
                    onChange={(e) => setAlloc({ ...alloc, [o.purchase_id]: e.target.value })}
                  />
                </div>
              ))}
            </div>
          )}
          <Button size="sm" onClick={save}>
            حفظ
          </Button>
        </CardContent>
      </Card>
      <CreditForm suppliers={data.suppliers} refresh={refresh} />
      <PaymentsList refresh={refresh} />
    </>
  );
}

function CreditForm({ suppliers, refresh }: { suppliers: any[]; refresh: () => void }) {
  const [f, setF] = useState({
    supplier_id: "",
    credit_date: today(),
    amount: "",
    kind: "purchase_return",
    reference: "",
    reason: "",
  });
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">مرتجع / إشعار دائن · Return or credit note</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <select
          className={sel}
          value={f.supplier_id}
          onChange={(e) => setF({ ...f, supplier_id: e.target.value })}
        >
          <option value="">المورد</option>
          {suppliers.map((s: any) => (
            <option key={s.supplier_id} value={s.supplier_id}>
              {s.name_ar ?? s.name}
            </option>
          ))}
        </select>
        <select
          className={sel}
          value={f.kind}
          onChange={(e) => setF({ ...f, kind: e.target.value })}
        >
          <option value="purchase_return">مرتجع مشتريات</option>
          <option value="credit_note">إشعار دائن</option>
        </select>
        <Input
          className="w-36"
          type="date"
          value={f.credit_date}
          onChange={(e) => setF({ ...f, credit_date: e.target.value })}
        />
        <Input
          className="w-28"
          placeholder="المبلغ"
          inputMode="decimal"
          value={f.amount}
          onChange={(e) => setF({ ...f, amount: e.target.value })}
        />
        <Input
          className="w-32"
          placeholder="مرجع"
          value={f.reference}
          onChange={(e) => setF({ ...f, reference: e.target.value })}
        />
        <Input
          className="w-48"
          placeholder="السبب"
          value={f.reason}
          onChange={(e) => setF({ ...f, reason: e.target.value })}
        />
        <Button
          size="sm"
          disabled={!f.supplier_id || !f.amount}
          onClick={async () => {
            if (
              await run(
                db.from("fin_supplier_credits").insert({
                  ...f,
                  amount: Number(f.amount),
                  reference: f.reference || null,
                  reason: f.reason || null,
                }),
                "Saved",
              )
            ) {
              setF({ ...f, amount: "", reference: "", reason: "" });
              refresh();
            }
          }}
        >
          حفظ
        </Button>
        <p className="w-full text-xs text-muted-foreground">
          المرتجع هنا مالي فقط — كميات المخزون الراجعة للمورد تتعدل في Shopify يدويًا.
        </p>
      </CardContent>
    </Card>
  );
}

function PaymentsList({ refresh }: { refresh: () => void }) {
  const { data } = useQuery({
    queryKey: ["cfo-suppliers", "payments"],
    queryFn: async () =>
      (
        await db
          .from("fin_supplier_payments")
          .select(
            "id,amount,method,status,payment_date,due_date,cheque_number,bank,reference,fin_suppliers(name,name_ar)",
          )
          .order("created_at", { ascending: false })
          .limit(60)
      ).data ?? [],
  });
  if (!data?.length) return null;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">آخر الدفعات والشيكات</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>المورد</TableHead>
              <TableHead>الطريقة</TableHead>
              <TableHead>الحالة</TableHead>
              <TableHead>دفع/استحقاق</TableHead>
              <TableHead>رقم</TableHead>
              <TableHead>المبلغ</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.map((p: any) => (
              <TableRow key={p.id}>
                <TableCell>{p.fin_suppliers?.name_ar ?? p.fin_suppliers?.name}</TableCell>
                <TableCell>
                  {p.method}
                  {p.bank ? ` · ${p.bank}` : ""}
                </TableCell>
                <TableCell>
                  <Badge
                    variant={
                      p.status === "bounced"
                        ? "destructive"
                        : p.status === "paid"
                          ? "default"
                          : "secondary"
                    }
                  >
                    {p.status}
                  </Badge>
                </TableCell>
                <TableCell>{p.payment_date ?? p.due_date}</TableCell>
                <TableCell>{p.cheque_number ?? p.reference ?? "—"}</TableCell>
                <TableCell>{money(p.amount)}</TableCell>
                <TableCell>
                  {p.status === "bounced" && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7"
                      onClick={async () => {
                        if (
                          await run(
                            db
                              .from("fin_supplier_payments")
                              .update({ status: "cancelled" })
                              .eq("id", p.id),
                            "Cancelled",
                          )
                        )
                          refresh();
                      }}
                    >
                      إلغاء
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- statement & costs
function Statement({ suppliers }: { suppliers: any[] }) {
  const [id, setId] = useState(suppliers[0]?.supplier_id ?? "");
  const { data } = useQuery({
    queryKey: ["cfo-suppliers", "statement", id],
    enabled: !!id,
    queryFn: async () =>
      (
        await db
          .from("fin_supplier_statement")
          .select("*")
          .eq("supplier_id", id)
          .order("entry_date", { nullsFirst: true })
          .order("seq")
      ).data ?? [],
  });
  const s = suppliers.find((x: any) => x.supplier_id === id);
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">كشف حساب · Statement</CardTitle>
        <select className={sel} value={id} onChange={(e) => setId(e.target.value)}>
          {suppliers.map((x: any) => (
            <option key={x.supplier_id} value={x.supplier_id}>
              {x.name_ar ?? x.name}
            </option>
          ))}
        </select>
        {s && !s.opening_recorded && (
          <CardDescription className="text-amber-600">
            الرصيد الافتتاحي غير مسجّل — الرصيد الجاري يبدأ من صفر.
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>التاريخ</TableHead>
              <TableHead>البيان</TableHead>
              <TableHead>مرجع</TableHead>
              <TableHead>مدين (علينا)</TableHead>
              <TableHead>دائن (سداد)</TableHead>
              <TableHead>الرصيد</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(data ?? []).map((e: any, i: number) => (
              <TableRow key={i}>
                <TableCell className="whitespace-nowrap">{e.entry_date ?? "—"}</TableCell>
                <TableCell>
                  {KIND[e.kind] ?? e.kind}
                  {e.status === "scheduled" ? " (لم يُصرف)" : ""}
                </TableCell>
                <TableCell>{e.ref ?? "—"}</TableCell>
                <TableCell>{Number(e.debit) ? money(e.debit) : ""}</TableCell>
                <TableCell>{Number(e.credit) ? money(e.credit) : ""}</TableCell>
                <TableCell className="font-medium">{money(e.running_balance)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function Costs() {
  const [q, setQ] = useState("");
  const { data } = useQuery({
    queryKey: ["cfo-suppliers", "costs"],
    queryFn: async () =>
      (
        await db
          .from("fin_purchase_cost_history")
          .select("*")
          .order("purchase_date", { ascending: false })
          .limit(500)
      ).data ?? [],
  });
  const rows = useMemo(
    () =>
      (data ?? []).filter((r: any) => !q || String(r.sku).toLowerCase().includes(q.toLowerCase())),
    [data, q],
  );
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">تاريخ أسعار الشراء · Purchase cost history</CardTitle>
        <CardDescription>من الفواتير المرحّلة. تكلفة الطلبات القديمة لا تتغير.</CardDescription>
        <Input
          className="max-w-xs"
          placeholder="SKU"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>SKU</TableHead>
              <TableHead>التاريخ</TableHead>
              <TableHead>المورد</TableHead>
              <TableHead>فاتورة</TableHead>
              <TableHead>كمية</TableHead>
              <TableHead>سعر الوحدة</TableHead>
              <TableHead>التغير</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r: any, i: number) => {
              const ch = r.previous_unit_cost
                ? (Number(r.unit_cost) / Number(r.previous_unit_cost) - 1) * 100
                : null;
              return (
                <TableRow key={i}>
                  <TableCell>{r.sku}</TableCell>
                  <TableCell>{r.purchase_date}</TableCell>
                  <TableCell>{r.supplier}</TableCell>
                  <TableCell>{r.invoice_number ?? "—"}</TableCell>
                  <TableCell>{r.quantity}</TableCell>
                  <TableCell>{money(r.unit_cost)}</TableCell>
                  <TableCell className={ch != null && ch > 0.5 ? "text-destructive" : ""}>
                    {ch == null ? "—" : `${ch > 0 ? "+" : ""}${ch.toFixed(1)}%`}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
