import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { cairoToday, scopeRange } from "@/lib/growth";
import { GROWTH_TABS, type GrowthTabId } from "@/components/growth/tabs";
import {
  LangContext,
  ScopeBar,
  useGrowthRpc,
  type GrowthScope,
  type Lang,
} from "@/components/growth/shared";
import {
  OpportunitiesTab,
  OverviewTab,
  ProductTab,
  RetentionTab,
  SegmentsTab,
} from "@/components/growth/analytics";
import { CustomersTab, type ListPreset } from "@/components/growth/customers";
import { NotBuiltYet, SettingsTab } from "@/components/growth/settings";

export const Route = createFileRoute("/_authenticated/growth")({
  head: () => ({ meta: [{ title: "Customer Growth & Retention — Mansouj" }] }),
  validateSearch: (s: Record<string, unknown>): { tab: GrowthTabId } => ({
    tab: GROWTH_TABS.some((t) => t.id === s.tab) ? (s.tab as GrowthTabId) : "overview",
  }),
  component: GrowthPage,
});

const LANG_KEY = "mansouj.growth.lang";

function GrowthPage() {
  const { tab } = Route.useSearch();
  const navigate = useNavigate();
  const [lang, setLang] = useState<Lang>("ar");
  useEffect(() => {
    const saved = window.localStorage.getItem(LANG_KEY);
    if (saved === "en" || saved === "ar") setLang(saved);
  }, []);
  const switchLang = () => {
    const next = lang === "ar" ? "en" : "ar";
    setLang(next);
    window.localStorage.setItem(LANG_KEY, next);
  };

  const today = useMemo(() => cairoToday(), []);
  const [raw, setRaw] = useState<Omit<GrowthScope, "from" | "to">>({
    preset: "ytd",
    customFrom: today,
    customTo: today,
    basis: "operational",
    filters: {},
  });
  const scope: GrowthScope = useMemo(
    () => ({
      ...raw,
      ...scopeRange(raw.preset, today, { from: raw.customFrom, to: raw.customTo }),
    }),
    [raw, today],
  );
  const [preset, setPreset] = useState<ListPreset>(null);
  const seg = useGrowthRpc<{ governorates?: string[] }>("cg_segments", {});

  const goTo = (id: string) => navigate({ to: "/growth", search: { tab: id as GrowthTabId } });
  const openList = (filters: Record<string, unknown>, title: string) => {
    setPreset({ filters, title });
    goTo("profiles");
  };

  const current = GROWTH_TABS.find((t) => t.id === tab) ?? GROWTH_TABS[0];
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const scoped = ["overview", "retention", "profiles", "products"].includes(tab);

  return (
    <LangContext.Provider value={lang}>
      <AppShell
        title="Customer Growth & Retention"
        actions={
          <Button size="sm" variant="outline" onClick={switchLang}>
            {lang === "ar" ? "English" : "عربي"}
          </Button>
        }
      >
        <div className="space-y-4" dir={lang === "ar" ? "rtl" : "ltr"}>
          <div>
            <h2 className="text-lg font-semibold">
              {t("Customer Growth & Retention", "العملاء والاحتفاظ")} · {t(current.en, current.ar)}
            </h2>
          </div>
          <div className="flex gap-1 overflow-x-auto pb-1">
            {GROWTH_TABS.map((x) => (
              <Button
                key={x.id}
                size="sm"
                variant={x.id === tab ? "default" : "ghost"}
                className="shrink-0"
                onClick={() => goTo(x.id)}
              >
                {t(x.en, x.ar)}
              </Button>
            ))}
          </div>
          {scoped && (
            <ScopeBar
              scope={scope}
              onChange={(p) => setRaw((s) => ({ ...s, ...p }))}
              governorates={seg.data?.governorates ?? []}
              showFilters={tab === "overview" || tab === "retention"}
            />
          )}
          {tab === "overview" && <OverviewTab scope={scope} openList={openList} goTo={goTo} />}
          {tab === "retention" && <RetentionTab scope={scope} openList={openList} />}
          {tab === "profiles" && (
            <CustomersTab scope={scope} preset={preset} clearPreset={() => setPreset(null)} />
          )}
          {tab === "segments" && <SegmentsTab openList={openList} />}
          {tab === "products" && <ProductTab scope={scope} />}
          {tab === "opportunities" && <OpportunitiesTab openList={openList} />}
          {tab === "settings" && <SettingsTab />}
          {tab === "journey" && (
            <NotBuiltYet
              title={t("Customer Journey", "رحلة العميل")}
              items={[
                t(
                  "Lifecycle stages with customer counts, conversion and time in stage",
                  "مراحل دورة حياة العميل بالأعداد ونسب التحويل والوقت في كل مرحلة",
                ),
                t(
                  "Journey builder with drafts, versions and single-customer test (no sending)",
                  "بناء الرحلات: مسودات، إصدارات، وتجربة على عميل واحد من غير إرسال",
                ),
                t(
                  "Default post-purchase journey (stages A–K) saved as a draft",
                  "رحلة ما بعد الشراء الافتراضية (A–K) كمسودة",
                ),
              ]}
            />
          )}
          {tab === "nba" && (
            <NotBuiltYet
              title={t("Next Best Action", "الخطوة الأنسب")}
              items={[
                t(
                  "Per-customer next action and next product with the reason and confidence",
                  "أنسب خطوة ومنتج لكل عميل مع السبب ودرجة الثقة",
                ),
                t(
                  "Unresolved problems first; able to recommend sending nothing",
                  "المشاكل المفتوحة أولًا؛ وممكن التوصية تكون ماتبعتش حاجة",
                ),
              ]}
            />
          )}
          {tab === "campaigns" && (
            <NotBuiltYet
              title={t("Campaigns & Automations", "الحملات والأتمتة")}
              items={[
                t(
                  "Draft campaigns from a segment or opportunity, with approval before anything is sent",
                  "حملات مسودة من شريحة أو فرصة، بموافقة قبل أي إرسال",
                ),
                t(
                  "Message templates, frequency limits, quiet hours, consent and global pause",
                  "قوالب الرسائل، حدود التكرار، ساعات الهدوء، الموافقات، والإيقاف العام",
                ),
                t(
                  "No messaging channel is connected today: nothing can be sent from the system",
                  "مفيش قناة رسائل متوصلة حاليًا: السيستم مايقدرش يبعت أي حاجة",
                ),
              ]}
            />
          )}
          {tab === "performance" && (
            <NotBuiltYet
              title={t("Performance", "الأداء")}
              items={[
                t(
                  "Campaign and journey results, attribution windows, holdout groups",
                  "نتائج الحملات والرحلات، نوافذ النسب، ومجموعات المقارنة",
                ),
                t("Depends on campaigns being sent first", "معتمد على إرسال الحملات أولًا"),
              ]}
            />
          )}
        </div>
      </AppShell>
    </LangContext.Provider>
  );
}
