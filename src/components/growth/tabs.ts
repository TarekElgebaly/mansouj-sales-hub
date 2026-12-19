export const GROWTH_TABS = [
  { id: "overview", en: "Overview", ar: "نظرة عامة" },
  { id: "retention", en: "Retention Analytics", ar: "تحليلات الاحتفاظ" },
  { id: "journey", en: "Customer Journey", ar: "رحلة العميل" },
  { id: "profiles", en: "Customer Profiles", ar: "ملفات العملاء" },
  { id: "segments", en: "Customer Segments", ar: "شرائح العملاء" },
  { id: "products", en: "Product Intelligence", ar: "ذكاء المنتجات" },
  { id: "nba", en: "Next Best Action", ar: "الخطوة الأنسب" },
  { id: "opportunities", en: "Opportunities", ar: "الفرص" },
  { id: "campaigns", en: "Campaigns & Automations", ar: "الحملات والأتمتة" },
  { id: "performance", en: "Performance", ar: "الأداء" },
  { id: "settings", en: "Settings", ar: "الإعدادات" },
] as const;

export type GrowthTabId = (typeof GROWTH_TABS)[number]["id"];
