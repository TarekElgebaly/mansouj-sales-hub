/* eslint-disable @typescript-eslint/no-explicit-any */
// Customer Growth & Retention — Settings (thresholds, history import, data quality) and the honest
// "not built yet" panel for sections that arrive in the next phases.
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fmtDateTime } from "@/lib/format";
import { useUser } from "@/hooks/use-user";
import { Kpi, LoadState, Panel, num, useGrowthRpc, useT } from "./shared";

const FIELDS: { key: string; en: string; ar: string }[] = [
  { key: "high_value_min", en: "High-value from (EGP lifetime)", ar: "قيمة عالية من (ج إجمالي)" },
  { key: "vip_min", en: "VIP from (EGP lifetime)", ar: "VIP من (ج إجمالي)" },
  {
    key: "at_risk_days",
    en: "At risk after (days without purchase)",
    ar: "معرض للتوقف بعد (يوم بدون شراء)",
  },
  {
    key: "inactive_days",
    en: "Inactive after (days without purchase)",
    ar: "غير نشط بعد (يوم بدون شراء)",
  },
  {
    key: "second_purchase_ready_from_days",
    en: "Second-purchase window from (days)",
    ar: "نافذة الشراء التاني من (يوم)",
  },
  {
    key: "second_purchase_ready_to_days",
    en: "Second-purchase window to (days)",
    ar: "نافذة الشراء التاني إلى (يوم)",
  },
  {
    key: "promo_max_7d",
    en: "Max promotional messages / 7 days",
    ar: "أقصى رسائل ترويجية / 7 أيام",
  },
  {
    key: "promo_max_30d",
    en: "Max promotional messages / 30 days",
    ar: "أقصى رسائل ترويجية / 30 يوم",
  },
  {
    key: "quiet_from_hour",
    en: "Quiet hours from (Cairo hour)",
    ar: "ساعات الهدوء من (بتوقيت القاهرة)",
  },
  { key: "quiet_to_hour", en: "Quiet hours to (Cairo hour)", ar: "ساعات الهدوء إلى" },
  {
    key: "attribution_window_days",
    en: "Attribution window (days)",
    ar: "نافذة نسب المبيعات (يوم)",
  },
];

export function SettingsTab() {
  const t = useT();
  const qc = useQueryClient();
  const { canAdmin, canOps } = useUser();
  const q = useGrowthRpc("cg_data_quality", {});
  const d: any = q.data;
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  useEffect(() => {
    const cfg = d?.settings?.config;
    if (cfg)
      setForm(
        Object.fromEntries(
          FIELDS.map((f) => [f.key, cfg[f.key] == null ? "" : String(cfg[f.key])]),
        ),
      );
  }, [d?.settings?.config]);

  const refreshAll = () => qc.invalidateQueries({ queryKey: ["growth"] });

  const save = async () => {
    setBusy("save");
    const cfg = Object.fromEntries(
      Object.entries(form)
        .filter(([, v]) => v !== "" && Number.isFinite(Number(v)))
        .map(([k, v]) => [k, Number(v)]),
    );
    const { error } = await (supabase.rpc as any)("cg_save_settings", { p_config: cfg });
    if (error) toast.error(error.message);
    else {
      const r = await (supabase.rpc as any)("cg_refresh");
      if (r.error) toast.error(r.error.message);
      else toast.success(t("Saved and recalculated", "اتحفظ واتحسب من جديد"));
      refreshAll();
    }
    setBusy(null);
  };

  const recalc = async () => {
    setBusy("refresh");
    const { error } = await (supabase.rpc as any)("cg_refresh");
    if (error) toast.error(error.message);
    else toast.success(t("Customer metrics recalculated", "اتحسبت بيانات العملاء من جديد"));
    refreshAll();
    setBusy(null);
  };

  // The import is time-boxed on the server; keep calling until Shopify has no more pages.
  const importHistory = async () => {
    setBusy("sync");
    let total = 0;
    try {
      for (let i = 0; i < 60; i++) {
        const { data: s } = await supabase.auth.getSession();
        const res = await fetch("/api/growth/sync", {
          method: "POST",
          headers: { Authorization: `Bearer ${s.session?.access_token ?? ""}` },
        });
        const body = (await res.json().catch(() => ({}))) as any;
        if (res.status === 409) {
          toast.message(
            t(
              "Another import is running; try again in a minute.",
              "فيه سحب شغال دلوقتي؛ جرّب بعد دقيقة.",
            ),
          );
          break;
        }
        if (!res.ok || !body.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        total += Number(body.orders) || 0;
        setProgress(`${num(total)} ${t("orders read", "أوردر اتقرا")}`);
        if (body.history_complete) {
          toast.success(t("Shopify history is up to date", "تاريخ Shopify بقى كامل"));
          break;
        }
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
    refreshAll();
    setBusy(null);
  };

  return (
    <LoadState q={q}>
      {d && (
        <div className="space-y-4">
          <Panel
            title={t("Shopify history & refresh", "تاريخ Shopify والتحديث")}
            subtitle={t(
              "Read-only copy of order history (ids, contact, totals, items). Nothing in orders, finance or Shopify is changed. Afterwards it updates itself every 30 minutes.",
              "نسخة قراءة فقط من تاريخ الأوردرات (أرقام، بيانات اتصال، إجماليات، منتجات). مفيش أي تغيير في الأوردرات أو المالية أو Shopify. بعدها بيتحدث لوحده كل 30 دقيقة.",
            )}
            action={
              canOps && (
                <div className="flex gap-2">
                  <Button size="sm" disabled={!!busy} onClick={importHistory}>
                    {busy === "sync"
                      ? (progress ?? "…")
                      : d.settings.history_complete_at
                        ? t("Read latest from Shopify", "اقرا آخر تحديثات Shopify")
                        : t("Import Shopify history", "اسحب تاريخ Shopify")}
                  </Button>
                  <Button size="sm" variant="outline" disabled={!!busy} onClick={recalc}>
                    {t("Recalculate", "إعادة الحساب")}
                  </Button>
                </div>
              )
            }
          >
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <Kpi
                label={t("History orders stored", "أوردرات التاريخ المخزنة")}
                value={num(d.history_orders)}
                hint={
                  d.history_range?.from
                    ? `${String(d.history_range.from).slice(0, 10)} → ${String(d.history_range.to).slice(0, 10)}`
                    : undefined
                }
              />
              <Kpi
                label={t("History import", "سحب التاريخ")}
                value={
                  d.settings.history_complete_at
                    ? t("Complete", "كامل")
                    : t("Not complete", "مش كامل")
                }
                hint={fmtDateTime(d.settings.history_complete_at ?? d.settings.last_sync_at)}
              />
              <Kpi
                label={t("Last recalculation", "آخر حساب")}
                value={fmtDateTime(d.settings.last_refresh_at)}
              />
              <Kpi
                label={t("App orders missing from history", "أوردرات السيستم الناقصة من التاريخ")}
                value={num(d.app_orders_missing_from_history)}
              />
            </div>
            {d.settings.last_sync_error && (
              <div className="mt-2 text-xs text-destructive">{d.settings.last_sync_error}</div>
            )}
          </Panel>
          <Panel
            title={t("Data quality", "جودة البيانات")}
            subtitle={t(
              "Counts only; nothing is estimated or filled in.",
              "أعداد فقط؛ مفيش أي تقدير أو تكملة للناقص.",
            )}
          >
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
              <Kpi
                label={t("Customers (identities)", "العملاء (هويات)")}
                value={num(d.customers.all)}
                hint={`${num(d.customers.with_successful_purchase)} ${t("with a successful purchase", "ليهم شراء ناجح")}`}
              />
              <Kpi
                label={t("Identified by Shopify id", "معرّفين برقم Shopify")}
                value={num(d.customers.shopify_identified)}
              />
              <Kpi label={t("Phone only", "بالموبايل بس")} value={num(d.customers.phone_only)} />
              <Kpi
                label={t("Unidentified orders", "أوردرات من غير هوية")}
                value={num(d.customers.unidentified)}
              />
              <Kpi
                label={t("Merged by same phone", "اتدمجوا بنفس الموبايل")}
                value={num(d.customers.merged_by_phone)}
              />
              <Kpi
                label={t("Merged, names differ (review)", "اتدمجوا والأسماء مختلفة (للمراجعة)")}
                value={num(d.customers.review_merged_by_phone)}
              />
              <Kpi
                label={t("No phone / no e-mail", "من غير موبايل / إيميل")}
                value={`${num(d.customers.no_phone)} / ${num(d.customers.no_email)}`}
              />
              <Kpi
                label={t("E-mail marketing subscribed", "مشتركين في إيميلات التسويق")}
                value={num(d.customers.email_subscribed)}
              />
              <Kpi
                label={t("Successful purchases", "مشتريات ناجحة")}
                value={num(d.purchases.successful)}
                hint={`${num(d.purchases.successful_proxy)} ${t("by Shopify proxy", "بتقدير Shopify")}`}
              />
              <Kpi
                label={t("Cancelled / refunded", "ملغي / مرتجع كامل")}
                value={`${num(d.purchases.cancelled)} / ${num(d.purchases.refunded)}`}
                hint={`${num(d.purchases.partial_refund)} ${t("partial refunds", "مرتجع جزئي")}`}
              />
              <Kpi
                label={t("Open or unverified", "مفتوح أو غير مؤكد")}
                value={`${num(d.purchases.pending)} / ${num(d.purchases.unverified)}`}
              />
              <Kpi
                label={t("Without recorded profit", "من غير ربح مسجل")}
                value={num(d.purchases.without_profit)}
                hint={`${num(d.purchases.without_items)} ${t("without line items", "من غير منتجات")}`}
              />
            </div>
          </Panel>
          <Panel
            title={t("Thresholds & limits", "الحدود والضوابط")}
            subtitle={t(
              "Owner-adjustable. Message limits are stored now and enforced when outbound messaging is built.",
              "بيعدّلها المالك. حدود الرسائل متخزنة دلوقتي وهتتطبق لما الإرسال يتبني.",
            )}
            action={
              canAdmin && (
                <Button size="sm" disabled={!!busy} onClick={save}>
                  {t("Save", "حفظ")}
                </Button>
              )
            }
          >
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {FIELDS.map((f) => (
                <label key={f.key} className="text-xs text-muted-foreground">
                  {t(f.en, f.ar)}
                  <Input
                    type="number"
                    className="mt-1 h-9"
                    disabled={!canAdmin}
                    value={form[f.key] ?? ""}
                    onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                  />
                </label>
              ))}
            </div>
            <div className="mt-3 text-xs text-muted-foreground">
              {t("Outbound promotional messaging", "الرسائل الترويجية")}:{" "}
              <b>
                {d.settings.emergency_pause
                  ? t(
                      "PAUSED (no channel connected, nothing is sent)",
                      "متوقفة (مفيش قناة متوصلة ومفيش أي إرسال)",
                    )
                  : t("enabled", "مفعّلة")}
              </b>
            </div>
          </Panel>
        </div>
      )}
    </LoadState>
  );
}

export function NotBuiltYet({ title, items }: { title: string; items: string[] }) {
  const t = useT();
  return (
    <div className="rounded-xl border border-dashed bg-card p-6">
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        {t(
          "Not built yet — planned for the next phase. Nothing here runs or sends anything today.",
          "لسه ما اتبناش — في المرحلة الجاية. مفيش حاجة هنا شغالة أو بتبعت أي رسائل دلوقتي.",
        )}
      </p>
      <ul className="mt-3 list-disc space-y-1 ps-5 text-xs text-muted-foreground">
        {items.map((i) => (
          <li key={i}>{i}</li>
        ))}
      </ul>
    </div>
  );
}
