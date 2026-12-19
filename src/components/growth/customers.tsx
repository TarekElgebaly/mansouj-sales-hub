/* eslint-disable @typescript-eslint/no-explicit-any */
// Customer Growth & Retention — customer list (segment / opportunity / KPI drill-down) and the 360 profile.
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { exportCsv } from "@/lib/export-table";
import { fmtDate } from "@/lib/format";
import { useContext } from "react";
import {
  Kpi,
  LangContext,
  LoadState,
  Panel,
  money,
  num,
  useGrowthRpc,
  useT,
  type GrowthScope,
} from "./shared";

const PAGE = 50;

export type ListPreset = { filters: Record<string, unknown>; title: string } | null;

const STATUS_TONE: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  successful: "default",
  pending: "secondary",
  unverified: "outline",
  cancelled: "destructive",
  failed: "destructive",
  refunded: "destructive",
};

export function CustomersTab({
  scope,
  preset,
  clearPreset,
}: {
  scope: GrowthScope;
  preset: ListPreset;
  clearPreset: () => void;
}) {
  const t = useT();
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [sort, setSort] = useState("last");
  const [page, setPage] = useState(0);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => {
      setDebounced(search);
      setPage(0);
    }, 350);
    return () => clearTimeout(id);
  }, [search]);
  useEffect(() => setPage(0), [preset, sort, scope.basis]);

  const filters = preset?.filters ?? {};
  const args = {
    p_filters: filters,
    p_search: debounced || null,
    p_sort: sort,
    p_limit: PAGE,
    p_offset: page * PAGE,
    p_basis: scope.basis,
  };
  const q = useGrowthRpc("cg_customer_list", args);
  const d: any = q.data;

  const exportAll = async () => {
    setExporting(true);
    try {
      const { data, error } = await (supabase.rpc as any)("cg_customer_list", {
        ...args,
        p_limit: 5000,
        p_offset: 0,
      });
      if (error) throw new Error(error.message);
      const rows = ((data?.rows ?? []) as any[]).map((r) => ({
        name: r.name,
        phone: r.phone,
        email: r.email,
        governorate: r.governorate,
        city: r.city,
        purchases: r.occasions,
        orders: r.orders,
        net_sales: r.revenue,
        first_purchase: r.first,
        last_purchase: r.last,
        days_since_last: r.days_since,
        segment: r.segment,
        categories: (r.categories ?? []).join(" | "),
        fabrics: (r.fabrics ?? []).join(" | "),
      }));
      exportCsv(
        rows,
        `customers-${(preset?.title ?? "all").replace(/[^\w\u0600-\u06FF]+/g, "-")}.csv`,
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("Search name, phone, e-mail…", "ابحث بالاسم أو الموبايل أو الإيميل…")}
          className="h-9 max-w-xs"
        />
        <Select value={sort} onValueChange={setSort}>
          <SelectTrigger className="h-9 w-[180px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="last">{t("Latest purchase", "آخر شراء")}</SelectItem>
            <SelectItem value="spend">{t("Highest spend", "الأعلى إنفاقًا")}</SelectItem>
            <SelectItem value="orders">{t("Most purchases", "الأكتر شراءً")}</SelectItem>
            <SelectItem value="first">{t("Newest customers", "الأحدث")}</SelectItem>
          </SelectContent>
        </Select>
        {preset && (
          <Badge variant="secondary" className="gap-1 py-1">
            {preset.title}
            <button type="button" onClick={clearPreset} aria-label="clear">
              <X className="h-3 w-3" />
            </button>
          </Badge>
        )}
        <div className="ms-auto flex items-center gap-2 text-xs text-muted-foreground">
          {d && (
            <span>
              {num(d.total)} {t("customers", "عميل")} · {money(d.total_revenue)}
            </span>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={exporting || !d?.pii}
            onClick={exportAll}
            title={
              d && !d.pii
                ? t("Export needs contact-data permission", "التصدير محتاج صلاحية بيانات الاتصال")
                : undefined
            }
          >
            {t("Export CSV", "تصدير CSV")}
          </Button>
        </div>
      </div>
      <LoadState q={q}>
        {d && (
          <div className="overflow-x-auto rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("Customer", "العميل")}</TableHead>
                  <TableHead>{t("Location", "المكان")}</TableHead>
                  <TableHead className="text-right">{t("Purchases", "مرات الشراء")}</TableHead>
                  <TableHead className="text-right">{t("Net sales", "صافي المبيعات")}</TableHead>
                  <TableHead>{t("First", "أول شراء")}</TableHead>
                  <TableHead>{t("Last", "آخر شراء")}</TableHead>
                  <TableHead>{t("Segment", "الشريحة")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(d.rows as any[]).map((r) => (
                  <TableRow
                    key={r.key}
                    className="cursor-pointer"
                    onClick={() => setOpenKey(r.key)}
                  >
                    <TableCell>
                      <div className="font-medium">{r.name ?? "—"}</div>
                      {r.phone && (
                        <div className="font-mono text-xs text-muted-foreground" dir="ltr">
                          {r.phone}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {r.governorate}
                      <div className="text-muted-foreground">{r.city}</div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {r.occasions}
                      {r.pending > 0 && (
                        <span className="text-xs text-muted-foreground"> +{r.pending}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{money(r.revenue)}</TableCell>
                    <TableCell className="text-xs">{fmtDate(r.first)}</TableCell>
                    <TableCell className="text-xs">
                      {fmtDate(r.last)}
                      {r.days_since != null && (
                        <div className="text-muted-foreground">
                          {r.days_since} {t("days ago", "يوم")}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      {r.segment && <Badge variant="outline">{r.segment}</Badge>}
                    </TableCell>
                  </TableRow>
                ))}
                {d.rows.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                      {t("No customers match.", "مفيش عملاء مطابقين.")}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </LoadState>
      {d && d.total > PAGE && (
        <div className="flex items-center justify-end gap-2 text-xs">
          <Button
            size="sm"
            variant="outline"
            disabled={page === 0}
            onClick={() => setPage((p) => p - 1)}
          >
            {t("Previous", "السابق")}
          </Button>
          <span className="tabular-nums">
            {page * PAGE + 1}–{Math.min((page + 1) * PAGE, d.total)} / {num(d.total)}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={(page + 1) * PAGE >= d.total}
            onClick={() => setPage((p) => p + 1)}
          >
            {t("Next", "التالي")}
          </Button>
        </div>
      )}
      <ProfileSheet customerKey={openKey} onClose={() => setOpenKey(null)} />
    </div>
  );
}

function PrefList({ title, rows }: { title: string; rows: any[] | null | undefined }) {
  if (!rows?.length) return null;
  return (
    <div>
      <div className="mb-1 text-xs text-muted-foreground">{title}</div>
      <div className="flex flex-wrap gap-1">
        {rows.slice(0, 8).map((r) => (
          <Badge key={r.value} variant="secondary">
            {r.value} ×{r.qty}
          </Badge>
        ))}
      </div>
    </div>
  );
}

export function ProfileSheet({
  customerKey,
  onClose,
}: {
  customerKey: string | null;
  onClose: () => void;
}) {
  const t = useT();
  const q = useGrowthRpc("cg_customer_profile", { p_key: customerKey }, !!customerKey);
  const d: any = q.data;
  const c = d?.customer;
  const lang = useContext(LangContext);
  return (
    <Sheet open={!!customerKey} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        side="right"
        className="w-full overflow-y-auto sm:max-w-2xl"
        dir={lang === "ar" ? "rtl" : "ltr"}
      >
        <SheetHeader>
          <SheetTitle>{c?.name ?? t("Customer", "العميل")}</SheetTitle>
        </SheetHeader>
        <LoadState q={q}>
          {c && (
            <div className="space-y-4 px-4 pb-8 text-sm">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {c.phone && (
                  <span className="font-mono" dir="ltr">
                    {c.phone}
                  </span>
                )}
                {c.email && <span dir="ltr">{c.email}</span>}
                <span>{[c.city, c.governorate].filter(Boolean).join(" · ")}</span>
                {c.rfm_segment && <Badge variant="outline">{c.rfm_segment}</Badge>}
                {c.identity_flag && <Badge variant="secondary">{c.identity_flag}</Badge>}
                {c.email_marketing_state && (
                  <Badge variant="outline">
                    {t("E-mail marketing", "تسويق بالإيميل")}: {c.email_marketing_state}
                  </Badge>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                <Kpi
                  label={t("Successful purchases", "مشتريات ناجحة")}
                  value={num(c.o_occasions)}
                  hint={`${num(c.o_orders)} ${t("orders", "أوردر")}`}
                />
                <Kpi
                  label={t("Lifetime net sales", "صافي الإنفاق")}
                  value={money(c.o_revenue)}
                  hint={`${t("collected", "محصّل")} ${money(c.collected_revenue)}`}
                />
                <Kpi
                  label={t("Average order", "متوسط الأوردر")}
                  value={money(c.o_orders ? c.o_revenue / c.o_orders : null)}
                />
                <Kpi
                  label={t("Avg days between purchases", "متوسط الأيام بين المشتريات")}
                  value={c.avg_interval_days ?? "—"}
                />
                {c.o_profit != null && (
                  <Kpi
                    label={t("Contribution profit", "ربح المساهمة")}
                    value={money(c.o_profit)}
                    hint={`${num(c.o_profit_orders)} ${t("orders with recorded profit", "أوردر له ربح مسجل")}`}
                  />
                )}
                <Kpi
                  label={t("Customer since", "عميل من")}
                  value={fmtDate(c.o_first ?? c.s_first)}
                />
                <Kpi
                  label={t("Last purchase", "آخر شراء")}
                  value={fmtDate(c.o_last)}
                  hint={
                    c.days_since != null ? `${c.days_since} ${t("days ago", "يوم")}` : undefined
                  }
                />
                <Kpi
                  label={t("Cancelled / refunded / open", "ملغي / مرتجع / مفتوح")}
                  value={`${c.cancelled_orders} / ${c.refunded_orders} / ${c.pending_orders}`}
                />
              </div>
              <Panel
                title={t(
                  "Preferences (derived from purchases)",
                  "التفضيلات (مستنتجة من المشتريات)",
                )}
                subtitle={t(
                  "Inferred from what was bought — not something the customer told us.",
                  "استنتاج من المشتريات — مش كلام العميل نفسه.",
                )}
              >
                <div className="space-y-3">
                  <PrefList title={t("Categories", "الفئات")} rows={d.preferences?.categories} />
                  <PrefList title={t("Fabrics", "الخامات")} rows={d.preferences?.fabrics} />
                  <PrefList title={t("Sizes", "المقاسات")} rows={d.preferences?.sizes} />
                  <PrefList
                    title={t("Colors / variants", "الألوان")}
                    rows={d.preferences?.colors}
                  />
                  {d.preferences?.price_max != null && (
                    <div className="text-xs text-muted-foreground">
                      {t("Unit price range", "نطاق سعر القطعة")}: {money(d.preferences.price_min)} –{" "}
                      {money(d.preferences.price_max)}
                    </div>
                  )}
                  <div className="text-xs text-muted-foreground">
                    {t("Discounted orders", "أوردرات بخصم")}: {c.discount_orders} / {c.o_orders}
                  </div>
                </div>
              </Panel>
              <Panel title={t("Order timeline", "سجل الأوردرات")}>
                <div className="space-y-3">
                  {(d.orders as any[]).map((o) => (
                    <div key={o.order_key} className="rounded-lg border p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-medium">
                          {o.order_number ?? o.order_key}{" "}
                          <span className="text-xs font-normal text-muted-foreground">
                            · {fmtDate(o.date)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant={STATUS_TONE[o.status] ?? "outline"}>
                            {o.status}
                            {!o.in_app && o.status === "successful" ? " *" : ""}
                          </Badge>
                          <span className="tabular-nums">{money(o.net)}</span>
                        </div>
                      </div>
                      <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                        {(o.items as any[]).map((i, n) => (
                          <li key={n}>
                            {i.qty}× {i.title}
                            {[i.size, i.color].filter((x) => x && x !== "Default Title").length
                              ? ` — ${[i.size, i.color].filter((x) => x && x !== "Default Title").join(" / ")}`
                              : ""}
                          </li>
                        ))}
                      </ul>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {o.gateway}
                        {o.refunded > 0 && ` · ${t("refunded", "مرتجع")} ${money(o.refunded)}`}
                        {o.discounts > 0 && ` · ${t("discount", "خصم")} ${money(o.discounts)}`}
                        {o.profit != null && ` · ${t("profit", "ربح")} ${money(o.profit)}`}
                      </div>
                    </div>
                  ))}
                  <div className="text-xs text-muted-foreground">
                    *{" "}
                    {t(
                      "Before the app's records: Shopify fulfilment/payment used as a proxy for delivery.",
                      "أقدم من سجلات السيستم: حالة Shopify مستخدمة كتقدير للتسليم.",
                    )}
                  </div>
                </div>
              </Panel>
            </div>
          )}
        </LoadState>
      </SheetContent>
    </Sheet>
  );
}
