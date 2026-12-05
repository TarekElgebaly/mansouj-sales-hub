// Phase 03: cash position, receivables/payables, monthly cash flow, recording
// cash movements, bank statement import and reconciliation. Finance users only (RLS).
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { egp } from "@/lib/format";
import {
  getCashFlow,
  getCashPosition,
  getReconSuggestions,
  parseStatementCsv,
} from "@/lib/cfo-data";

const db = supabase as any;
const CATS = [
  "customer_collection",
  "courier_settlement",
  "kashier_settlement",
  "supplier_payment",
  "expense",
  "salary",
  "refund_payout",
  "owner",
  "transfer",
  "other",
];

function Fig({ label, value, note }: { label: string; value: any; note?: string }) {
  return (
    <div className="rounded-md border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold">{value == null ? "—" : egp(Number(value))}</div>
      {note ? <div className="text-[11px] text-muted-foreground mt-1">{note}</div> : null}
    </div>
  );
}

export function CashTab() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["cfo-cash"] });
  const pos = useQuery({ queryKey: ["cfo-cash", "pos"], queryFn: () => getCashPosition(supabase) });
  const flow = useQuery({
    queryKey: ["cfo-cash", "flow"],
    queryFn: () => getCashFlow(supabase, 12),
  });
  const coll = useQuery({
    queryKey: ["cfo-cash", "coll"],
    queryFn: async () => (await db.rpc("fin_collections_monthly", { p_months: 12 })).data ?? [],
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
          .order("txn_date", { ascending: false })
          .limit(200)
      ).data ?? [],
  });
  const sugg = useQuery({
    queryKey: ["cfo-cash", "sugg"],
    queryFn: () => getReconSuggestions(supabase),
  });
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
      (
        await db
          .from("fin_holidays")
          .select("*")
          .gte("holiday_date", new Date().toISOString().slice(0, 10))
          .order("holiday_date")
      ).data ?? [],
  });
  const [hol, setHol] = useState({ date: "", name: "" });
  const payables = useQuery({
    queryKey: ["cfo-cash", "pay"],
    queryFn: async () => (await db.from("fin_payables").select("*").order("due_date")).data ?? [],
  });

  const [acc, setAcc] = useState({ name: "", kind: "bank", opening_balance: "", opening_date: "" });
  const [tx, setTx] = useState({
    account_id: "",
    txn_date: "",
    amount: "",
    category: "customer_collection",
    description: "",
    order_number: "",
  });
  const [msg, setMsg] = useState("");
  const P = pos.data as any;

  const run = async (fn: () => Promise<{ error: any } | any>) => {
    setMsg("");
    const res = await fn();
    if (res?.error) setMsg(res.error.message);
    else refresh();
  };

  const addTx = () =>
    run(async () => {
      let order_id = null;
      if (tx.order_number) {
        const { data } = await db
          .from("orders")
          .select("id")
          .eq(
            "order_number",
            tx.order_number.startsWith("#") ? tx.order_number : `#${tx.order_number}`,
          )
          .maybeSingle();
        if (!data) return { error: { message: "Order not found" } };
        order_id = data.id;
      }
      return db.from("fin_cash_transactions").insert({
        account_id: tx.account_id,
        txn_date: tx.txn_date,
        amount: Number(tx.amount),
        category: tx.category,
        description: tx.description || null,
        order_id,
        status: order_id ? "matched" : "unmatched",
      });
    });

  const importCsv = async (file: File, accountId: string) => {
    const rows = parseStatementCsv(await file.text());
    if (!rows.length) return setMsg("No rows with date and amount found.");
    const batch = `${file.name}-${new Date().toISOString()}`;
    await run(() =>
      db.from("fin_cash_transactions").upsert(
        rows.map((r) => ({
          ...r,
          account_id: accountId,
          source: "bank_import",
          import_batch: batch,
          category: r.amount > 0 ? "other" : "other",
        })),
        { onConflict: "account_id,external_ref", ignoreDuplicates: true },
      ),
    );
    setMsg(`Imported ${rows.length} rows (duplicates by reference skipped).`);
  };

  const match = (txId: string, orderId: string) =>
    run(() =>
      db
        .from("fin_cash_transactions")
        .update({ order_id: orderId, status: "matched", category: "customer_collection" })
        .eq("id", txId),
    );
  const ignore = (txId: string) =>
    run(() => db.from("fin_cash_transactions").update({ status: "ignored" }).eq("id", txId));
  const unmatched = (txns.data ?? []).filter((t: any) => t.status === "unmatched");

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Cash position · السيولة</CardTitle>
          <CardDescription>
            Only recorded money counts as cash. Archived in Shopify = delivered and collected. ·
            المؤرشف = اتسلم واتحصّل.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Fig
            label="Verified cash · كاش مؤكد"
            value={P?.verified_cash}
            note={
              P?.accounts_without_opening_balance
                ? `${P.accounts_without_opening_balance} account(s) without opening balance`
                : undefined
            }
          />
          <Fig
            label="Expected courier collections · متوقع من شركات الشحن"
            value={P?.receivables?.cod_with_couriers}
            note={`${P?.receivables?.cod_orders ?? 0} shipped COD orders, not archived (some in transit)`}
          />
          <Fig
            label="Kashier pending · كاشير"
            value={P?.receivables?.kashier_pending}
            note="net of estimated fees"
          />
          <Fig
            label="Payables · مستحق للموردين"
            value={P?.payables?.total}
            note={`due in 30 days: ${egp(Number(P?.payables?.due_30_days ?? 0))}`}
          />
          <Fig
            label="Avg monthly expenses · مصروفات شهرية"
            value={P?.monthly_commitments?.avg_recorded_expenses}
          />
          <Fig label="Payroll · مرتبات" value={P?.monthly_commitments?.payroll} />
          <Fig label="Other receivables · مستحقات أخرى" value={P?.receivables?.other} />
          <div className="rounded-md border p-3">
            <div className="text-xs text-muted-foreground">Unmatched transactions · غير مطابقة</div>
            <div className="text-lg font-semibold">{P?.unmatched_transactions ?? "—"}</div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Kashier payouts · تحويلات كاشير</CardTitle>
          <CardDescription>
            2 business days after the order (Fri/Sat and holidays skipped). Fee 2.2% + 14% VAT per
            order; 5 EGP per daily transfer. Record the actual transfer in a Kashier account (or
            category kashier_settlement) to compare. Refunds deducted by Kashier show as a
            difference.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  {[
                    "Payout date",
                    "Orders",
                    "Paid by customers",
                    "Fee + VAT",
                    "Transfer fee",
                    "Expected",
                    "Received",
                    "Difference",
                    "",
                  ].map((h) => (
                    <TableHead key={h}>{h}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {(kashier.data ?? []).map((k: any) => (
                  <TableRow key={k.payout_date}>
                    <TableCell>{k.payout_date}</TableCell>
                    <TableCell>{k.orders}</TableCell>
                    <TableCell>{egp(Number(k.gross))}</TableCell>
                    <TableCell>{egp(Number(k.fees) + Number(k.fee_vat))}</TableCell>
                    <TableCell>{egp(Number(k.transfer_fee))}</TableCell>
                    <TableCell className="font-medium">
                      {egp(Number(k.expected_transfer))}
                    </TableCell>
                    <TableCell>{k.received == null ? "—" : egp(Number(k.received))}</TableCell>
                    <TableCell>{k.difference == null ? "—" : egp(Number(k.difference))}</TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          k.status === "matched"
                            ? "secondary"
                            : k.status === "difference"
                              ? "destructive"
                              : "outline"
                        }
                      >
                        {(
                          {
                            upcoming: "جاي",
                            not_recorded: "مش متسجل",
                            matched: "مطابق",
                            difference: "فرق",
                            owner_confirmed: "متحصّل (تأكيدك)",
                            reported_missing: "ناقص",
                          } as Record<string, string>
                        )[k.status as string] ?? k.status}
                      </Badge>
                      {k.status !== "reported_missing" &&
                      k.payout_date <= new Date().toISOString().slice(0, 10) ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            run(() =>
                              db.from("fin_kashier_issues").upsert({
                                payout_date: k.payout_date,
                                note: "reported missing/delayed",
                                resolved: false,
                              }),
                            )
                          }
                        >
                          بلّغ ناقص
                        </Button>
                      ) : null}
                      {k.status === "reported_missing" ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            run(() =>
                              db
                                .from("fin_kashier_issues")
                                .update({ resolved: true })
                                .eq("payout_date", k.payout_date),
                            )
                          }
                        >
                          اتحلّت
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="flex flex-wrap gap-2 items-center text-sm">
            <span>Official holidays (no transfers) · أجازات رسمية:</span>
            {(holidays.data ?? []).map((h: any) => (
              <Badge key={h.holiday_date} variant="outline">
                {h.holiday_date}
                {h.name ? ` · ${h.name}` : ""}
              </Badge>
            ))}
            <Input
              type="date"
              className="w-40"
              value={hol.date}
              onChange={(e) => setHol({ ...hol, date: e.target.value })}
            />
            <Input
              className="w-40"
              placeholder="Name"
              value={hol.name}
              onChange={(e) => setHol({ ...hol, name: e.target.value })}
            />
            <Button
              size="sm"
              disabled={!hol.date}
              onClick={() =>
                run(() =>
                  db
                    .from("fin_holidays")
                    .upsert({ holiday_date: hol.date, name: hol.name || null }),
                )
              }
            >
              Add holiday
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Monthly cash flow · التدفق النقدي</CardTitle>
          <CardDescription>
            Collected = archive (COD/other) + Kashier payouts (owner-confirmed up to 5 Dec 2026,
            bank-confirmed after). Recorded = bank/cash movements you entered.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Month</TableHead>
                <TableHead>Collected · المحصّل</TableHead>
                <TableHead>Kashier expected, unconfirmed</TableHead>
                <TableHead>Recorded in</TableHead>
                <TableHead>Recorded out</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(coll.data ?? []).map((r: any) => {
                const f = (flow.data ?? []).find((x: any) => x.month === r.month) as any;
                return (
                  <TableRow key={r.month}>
                    <TableCell>{r.month}</TableCell>
                    <TableCell>{egp(Number(r.collected))}</TableCell>
                    <TableCell>
                      {Number(r.kashier_unconfirmed) ? egp(Number(r.kashier_unconfirmed)) : "—"}
                    </TableCell>
                    <TableCell>{f ? egp(Number(f.inflow)) : "—"}</TableCell>
                    <TableCell>{f ? egp(Number(f.outflow)) : "—"}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Record · تسجيل</CardTitle>
          <CardDescription>{msg}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2 items-end">
            <Input
              placeholder="Account name (e.g. CIB, Bosta)"
              value={acc.name}
              onChange={(e) => setAcc({ ...acc, name: e.target.value })}
            />
            <select
              className="h-9 rounded-md border px-2 text-sm"
              value={acc.kind}
              onChange={(e) => setAcc({ ...acc, kind: e.target.value })}
            >
              {["bank", "cash", "kashier", "courier", "other"].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            <Input
              type="number"
              placeholder="Opening balance"
              value={acc.opening_balance}
              onChange={(e) => setAcc({ ...acc, opening_balance: e.target.value })}
            />
            <Input
              type="date"
              value={acc.opening_date}
              onChange={(e) => setAcc({ ...acc, opening_date: e.target.value })}
            />
            <Button
              disabled={!acc.name}
              onClick={() =>
                run(() =>
                  db.from("fin_accounts").insert({
                    name: acc.name,
                    kind: acc.kind,
                    opening_balance:
                      acc.opening_balance === "" ? null : Number(acc.opening_balance),
                    opening_date: acc.opening_date || null,
                  }),
                )
              }
            >
              Add account
            </Button>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-7 gap-2 items-end">
            <select
              className="h-9 rounded-md border px-2 text-sm"
              value={tx.account_id}
              onChange={(e) => setTx({ ...tx, account_id: e.target.value })}
            >
              <option value="">Account…</option>
              {(accounts.data ?? []).map((a: any) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <Input
              type="date"
              value={tx.txn_date}
              onChange={(e) => setTx({ ...tx, txn_date: e.target.value })}
            />
            <Input
              type="number"
              placeholder="+in / -out"
              value={tx.amount}
              onChange={(e) => setTx({ ...tx, amount: e.target.value })}
            />
            <select
              className="h-9 rounded-md border px-2 text-sm"
              value={tx.category}
              onChange={(e) => setTx({ ...tx, category: e.target.value })}
            >
              {CATS.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
            <Input
              placeholder="Order # (optional)"
              value={tx.order_number}
              onChange={(e) => setTx({ ...tx, order_number: e.target.value })}
            />
            <Input
              placeholder="Description"
              value={tx.description}
              onChange={(e) => setTx({ ...tx, description: e.target.value })}
            />
            <Button disabled={!tx.account_id || !tx.txn_date || !tx.amount} onClick={addTx}>
              Add movement
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            فواتير الموردين والدفعات والشيكات من تبويب «الموردين · Suppliers».
          </p>
          <div className="flex flex-wrap gap-2 items-center text-sm">
            <span>Import bank statement CSV · استيراد كشف حساب:</span>
            <select id="imp-acc" className="h-9 rounded-md border px-2 text-sm">
              {(accounts.data ?? []).map((a: any) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <input
              type="file"
              accept=".csv"
              onChange={(e) => {
                const f = e.target.files?.[0];
                const a = (document.getElementById("imp-acc") as HTMLSelectElement)?.value;
                if (f && a) void importCsv(f, a);
              }}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Reconciliation · المطابقة</CardTitle>
          <CardDescription>
            Suggested matches by amount / order number. Nothing is matched automatically.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Description</TableHead>
                <TableHead>Suggestions</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {unmatched.map((t: any) => (
                <TableRow key={t.id}>
                  <TableCell>{t.txn_date}</TableCell>
                  <TableCell>{egp(Number(t.amount))}</TableCell>
                  <TableCell className="max-w-[220px] truncate">{t.description}</TableCell>
                  <TableCell className="space-x-1">
                    {(sugg.data ?? [])
                      .filter((s: any) => s.transaction_id === t.id)
                      .slice(0, 3)
                      .map((s: any) => (
                        <Button
                          key={s.order_id}
                          size="sm"
                          variant="outline"
                          onClick={() => match(t.id, s.order_id)}
                        >
                          {s.order_number} · {egp(Number(s.outstanding))}
                        </Button>
                      ))}
                  </TableCell>
                  <TableCell>
                    <Button size="sm" variant="ghost" onClick={() => ignore(t.id)}>
                      Ignore
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {!unmatched.length ? (
                <TableRow>
                  <TableCell colSpan={5} className="text-muted-foreground">
                    No unmatched transactions · مفيش حاجة محتاجة مطابقة
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Supplier payables · مستحقات الموردين</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Supplier</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Due</TableHead>
                <TableHead>Outstanding</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(payables.data ?? []).map((p: any) => (
                <TableRow key={p.purchase_id}>
                  <TableCell>{p.supplier}</TableCell>
                  <TableCell>{p.purchase_date}</TableCell>
                  <TableCell>
                    {p.due_date ?? "—"}
                    {p.due_date && p.due_date < new Date().toISOString().slice(0, 10) ? (
                      <Badge variant="destructive" className="ml-2">
                        late
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell>{egp(Number(p.outstanding))}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
