// Orders Paid · المحصّل: money collected in the selected period.
// COD/other = archived in Shopify that day; Kashier = payout day (T+2 business days) net of fees.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { usePeriod } from "./period-filter";

const db = supabase as any;

export function OrdersPaidTab() {
  const period = usePeriod();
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
        .limit(1000);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const S = sum.data as any;
  const box = (label: string, value: any, note?: string) => (
    <div className="rounded-md border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold">{value == null ? "—" : egp(Number(value))}</div>
      {note ? <div className="text-[11px] text-muted-foreground mt-1">{note}</div> : null}
    </div>
  );
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>
            Orders Paid · الفلوس المحصّلة — {period.from} → {period.to}
          </CardTitle>
          <CardDescription>
            كاشير لحد 5 ديسمبر 2026 محسوب متحصّل بتأكيدك؛ بعد كده بيتأكد بالإيداع المتسجل. كاش/غيره:
            كل دفعة في يوم تسجيلها في شوبيفاي (الدفعة الإضافية بعد تعديل الأوردر في يومها، والمرتجع
            المدفوع في يومه بالسالب)؛ الأوردر اللي ملهوش دفعة مسجلة: أول يوم أرشيف. إلغاء الأرشيف أو
            التعديل مش بيغيّر تاريخ التحصيل الأصلي. كاشير: يوم التحويل (بعد يومين شغل من الأوردر)
            مهما الأوردر اتسلّم إمتى، بعد خصم 2.2٪ + 14٪ ضريبة و5 ج لكل تحويل.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {box(
            "الإجمالي المحصّل · Total collected",
            S?.total_collected,
            `${S?.orders ?? 0} orders`,
          )}
          {box("كاش عند الاستلام · COD", S?.cod?.amount, `${S?.cod?.orders ?? 0} orders`)}
          {box(
            "كاشير صافي · Kashier net",
            S?.kashier?.net_received,
            `${S?.kashier?.orders ?? 0} orders · paid ${egp(Number(S?.kashier?.paid_by_customers ?? 0))} − fees ${egp(Number(S?.kashier?.fees_incl_vat ?? 0))} − transfers ${egp(Number(S?.kashier?.transfer_fees ?? 0))}`,
          )}
          {box("طرق تانية · Other", S?.other?.amount, `${S?.other?.orders ?? 0} orders`)}
          {box(
            "كاشير متوقع ومش متأكد · Kashier expected, no deposit recorded",
            S?.kashier?.expected_unconfirmed?.net,
            `${S?.kashier?.expected_unconfirmed?.orders ?? 0} orders · not counted above`,
          )}
          {box(
            "متحصّل تاريخي بتأكيدك (من غير تاريخ) · Owner-confirmed historical, undated",
            S?.historical_owner_confirmed_undated?.amount,
            `${S?.historical_owner_confirmed_undated?.orders ?? 0} orders · delivered before 5 Dec 2026 · not in period totals`,
          )}
          {box(
            "مرتجعات اتدفعت · Refunds paid out",
            S?.payments?.refunds_paid_out,
            `${S?.payments?.additional_payments_on_earlier_orders ?? 0} دفعة إضافية على أوردرات قديمة · additional payments`,
          )}
          {box(
            "كاشير متبلّغ ناقص · Reported missing",
            S?.kashier?.reported_missing?.net,
            `${S?.kashier?.reported_missing?.orders ?? 0} orders · not counted above`,
          )}
        </CardContent>
      </Card>
      <Card>
        <CardContent className="pt-4 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                {[
                  "Collected",
                  "Order",
                  "Order date",
                  "Channel",
                  "Status",
                  "Paid",
                  "Fees",
                  "Net",
                ].map((h) => (
                  <TableHead key={h}>{h}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {(rows.data ?? []).map((r: any, i: number) => (
                <TableRow key={`${r.basis}-${r.order_id}-${i}`}>
                  <TableCell>{r.collected_date}</TableCell>
                  <TableCell>
                    {r.order_number}
                    {r.basis === "refund" ? (
                      <Badge variant="destructive" className="ml-1">
                        مرتجع
                      </Badge>
                    ) : r.basis === "archive_no_payment_record" ? (
                      <Badge variant="secondary" className="ml-1">
                        يوم الأرشيف
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell>{r.order_date}</TableCell>
                  <TableCell>
                    <Badge variant="outline">
                      {r.channel === "kashier" ? "Kashier" : r.channel === "cod" ? "COD" : "Other"}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {(
                      {
                        collected: "متحصّل",
                        owner_confirmed: "متحصّل (تأكيدك)",
                        owner_confirmed_historical: "متحصّل تاريخي",
                        bank_confirmed: "متحصّل (بنك)",
                        expected_unconfirmed: "متوقع",
                        reported_missing: "ناقص",
                      } as Record<string, string>
                    )[r.collection_status] ?? r.collection_status}
                  </TableCell>
                  <TableCell>{egp(Number(r.gross))}</TableCell>
                  <TableCell>{Number(r.fees) ? egp(Number(r.fees)) : "—"}</TableCell>
                  <TableCell className="font-medium">{egp(Number(r.net))}</TableCell>
                </TableRow>
              ))}
              {!rows.data?.length ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-muted-foreground">
                    مفيش تحصيلات في الفترة دي
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
