/* eslint-disable @typescript-eslint/no-explicit-any */
// Customer Growth & Retention — shared pieces: bilingual labels, RPC hook, scope bar, KPI card.
import { createContext, useContext, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { egp } from "@/lib/format";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CATEGORIES,
  FABRICS,
  SCOPE_PRESETS,
  pctChange,
  type GrowthBasis,
  type GrowthFilters,
  type ScopePreset,
} from "@/lib/growth";

export type Lang = "ar" | "en";
export type GrowthScope = {
  preset: ScopePreset;
  customFrom: string;
  customTo: string;
  from: string;
  to: string;
  basis: GrowthBasis;
  filters: GrowthFilters;
};

export const LangContext = createContext<Lang>("ar");
export function useT() {
  const lang = useContext(LangContext);
  return (en: string, ar: string) => (lang === "ar" ? ar : en);
}

export function useGrowthRpc<T = any>(fn: string, args: Record<string, unknown>, enabled = true) {
  return useQuery<T>({
    queryKey: ["growth", fn, args],
    enabled,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase.rpc as any)(fn, args);
      if (error) throw new Error(error.message);
      return data as T;
    },
  });
}

export const num = (v: unknown) => new Intl.NumberFormat("en-EG").format(Number(v ?? 0));
export const pct = (v: unknown) => (v == null ? "—" : `${Number(v)}%`);
export const money = (v: unknown) => (v == null ? "—" : egp(Number(v)));

export function LoadState({
  q,
  children,
}: {
  q: { isLoading: boolean; error: unknown; data: unknown };
  children: ReactNode;
}) {
  const t = useT();
  if (q.isLoading)
    return (
      <div className="py-10 text-center text-sm text-muted-foreground">
        {t("Loading…", "جاري التحميل…")}
      </div>
    );
  if (q.error) {
    const msg = q.error instanceof Error ? q.error.message : String(q.error);
    const missing = /cg_|does not exist|schema cache/i.test(msg);
    return (
      <div className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
        {missing
          ? t(
              "The Customer Growth database objects are not installed yet (migration pending).",
              "جداول قسم العملاء لسه ما اتطبقتش على قاعدة البيانات (الـ migration مستني).",
            )
          : /not allowed/i.test(msg)
            ? t("Your role cannot open this section.", "صلاحيتك ما تسمحش بفتح القسم ده.")
            : msg}
      </div>
    );
  }
  if (q.data == null) return null;
  return <>{children}</>;
}

export function Kpi({
  label,
  value,
  hint,
  prev,
  cur,
  onClick,
  invert,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  prev?: unknown;
  cur?: unknown;
  onClick?: () => void;
  invert?: boolean;
}) {
  const change = prev !== undefined ? pctChange(cur, prev) : null;
  const good = change != null && (invert ? change < 0 : change > 0);
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className={cn(
        "rounded-xl border bg-card p-4 text-start",
        onClick && "hover:bg-muted/40 transition-colors cursor-pointer",
      )}
    >
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums tracking-tight">{value}</div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        {change != null && change !== 0 && (
          <span
            className={cn(
              "inline-flex items-center gap-0.5",
              good ? "text-emerald-600" : "text-destructive",
            )}
          >
            {change > 0 ? (
              <ArrowUpRight className="h-3 w-3" />
            ) : (
              <ArrowDownRight className="h-3 w-3" />
            )}
            {Math.abs(change)}%
          </span>
        )}
        {hint}
      </div>
    </button>
  );
}

export function Panel({
  title,
  subtitle,
  action,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-end justify-between gap-2 border-b px-4 py-3">
        <div>
          <h3 className="text-sm font-semibold">{title}</h3>
          {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p> : null}
        </div>
        {action}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Bars({
  rows,
  max,
}: {
  rows: { label: string; value: number; hint?: string }[];
  max?: number;
}) {
  const top = max ?? Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="space-y-2">
      {rows.map((r) => (
        <div key={r.label} className="text-xs">
          <div className="flex justify-between gap-2">
            <span className="truncate">{r.label}</span>
            <span className="tabular-nums text-muted-foreground">{r.hint ?? num(r.value)}</span>
          </div>
          <div className="mt-1 h-1.5 rounded bg-muted">
            <div
              className="h-1.5 rounded bg-primary"
              style={{ width: `${Math.min(100, (r.value / top) * 100)}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

const ANY = "__any";

export function ScopeBar({
  scope,
  onChange,
  governorates,
  showFilters = true,
}: {
  scope: GrowthScope;
  onChange: (patch: Partial<GrowthScope>) => void;
  governorates?: string[];
  showFilters?: boolean;
}) {
  const t = useT();
  const lang = useContext(LangContext);
  const setFilter = (k: keyof GrowthFilters, v: string) =>
    onChange({ filters: { ...scope.filters, [k]: v === ANY ? undefined : v } as GrowthFilters });
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3">
      <Select value={scope.preset} onValueChange={(v) => onChange({ preset: v as ScopePreset })}>
        <SelectTrigger className="h-9 w-[160px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {SCOPE_PRESETS.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {lang === "ar" ? p.ar : p.en}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {scope.preset === "custom" && (
        <>
          <Input
            type="date"
            className="h-9 w-[150px]"
            value={scope.customFrom}
            onChange={(e) => onChange({ customFrom: e.target.value })}
          />
          <Input
            type="date"
            className="h-9 w-[150px]"
            value={scope.customTo}
            onChange={(e) => onChange({ customTo: e.target.value })}
          />
        </>
      )}
      <span className="text-xs text-muted-foreground tabular-nums" dir="ltr">
        {scope.from} → {scope.to}
      </span>
      <Select value={scope.basis} onValueChange={(v) => onChange({ basis: v as GrowthBasis })}>
        <SelectTrigger className="h-9 w-[210px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="operational">
            {t("Operational successful purchases", "مشتريات ناجحة فعليًا")}
          </SelectItem>
          <SelectItem value="shopify">
            {t("Shopify recorded orders", "أوردرات Shopify المسجلة")}
          </SelectItem>
        </SelectContent>
      </Select>
      {showFilters && (
        <>
          <Select
            value={scope.filters.category ?? ANY}
            onValueChange={(v) => setFilter("category", v)}
          >
            <SelectTrigger className="h-9 w-[160px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>{t("All categories", "كل الفئات")}</SelectItem>
              {CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={scope.filters.fabric ?? ANY} onValueChange={(v) => setFilter("fabric", v)}>
            <SelectTrigger className="h-9 w-[130px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>{t("All fabrics", "كل الخامات")}</SelectItem>
              {FABRICS.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {governorates && governorates.length > 0 && (
            <Select
              value={scope.filters.governorate ?? ANY}
              onValueChange={(v) => setFilter("governorate", v)}
            >
              <SelectTrigger className="h-9 w-[150px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>{t("All governorates", "كل المحافظات")}</SelectItem>
                {governorates.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Select
            value={scope.filters.discount ?? ANY}
            onValueChange={(v) => setFilter("discount", v)}
          >
            <SelectTrigger className="h-9 w-[150px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>{t("Any price", "بخصم أو من غير")}</SelectItem>
              <SelectItem value="used">{t("Discounted orders", "أوردرات بخصم")}</SelectItem>
              <SelectItem value="none">
                {t("Full-price orders", "أوردرات بالسعر الكامل")}
              </SelectItem>
            </SelectContent>
          </Select>
        </>
      )}
    </div>
  );
}

export function CoverageNote({ coverage }: { coverage: any }) {
  const t = useT();
  if (!coverage) return null;
  const complete = !!coverage.history_complete_at;
  return (
    <div
      className={cn(
        "rounded-lg border px-3 py-2 text-xs",
        complete ? "text-muted-foreground" : "border-amber-300 bg-amber-50 text-amber-900",
      )}
    >
      {complete
        ? t(
            `History from ${coverage.earliest_purchase ?? "—"}. Orders before the app's own records (${num(coverage.proxy_orders)}) use Shopify fulfilment/payment as a proxy for delivery, not a verified delivery.`,
            `التاريخ من ${coverage.earliest_purchase ?? "—"}. الأوردرات الأقدم من سجلات السيستم (${num(coverage.proxy_orders)}) بتتحسب ناجحة بحالة Shopify (اتشحن/اتدفع) كتقدير، مش تسليم مؤكد.`,
          )
        : t(
            "Shopify history is not fully imported yet: customers who bought before 2026 may still show as new. Run the history import from Settings.",
            "تاريخ Shopify لسه ما اتسحبش بالكامل: عملاء اشتروا قبل 2026 ممكن يظهروا كعملاء جداد. شغّل سحب التاريخ من الإعدادات.",
          )}
    </div>
  );
}
