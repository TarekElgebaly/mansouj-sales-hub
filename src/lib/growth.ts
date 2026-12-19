// Customer Growth & Retention — scope presets and small pure helpers shared by the screens.
export type GrowthBasis = "operational" | "shopify";

export type ScopePreset =
  | "today"
  | "yesterday"
  | "7d"
  | "30d"
  | "60d"
  | "90d"
  | "180d"
  | "365d"
  | "mtd"
  | "qtd"
  | "ytd"
  | "prev_month"
  | "prev_year"
  | "all"
  | "custom";

export const SCOPE_PRESETS: { id: ScopePreset; en: string; ar: string }[] = [
  { id: "today", en: "Today", ar: "النهارده" },
  { id: "yesterday", en: "Yesterday", ar: "امبارح" },
  { id: "7d", en: "Last 7 days", ar: "آخر 7 أيام" },
  { id: "30d", en: "Last 30 days", ar: "آخر 30 يوم" },
  { id: "60d", en: "Last 60 days", ar: "آخر 60 يوم" },
  { id: "90d", en: "Last 90 days", ar: "آخر 90 يوم" },
  { id: "180d", en: "Last 180 days", ar: "آخر 180 يوم" },
  { id: "365d", en: "Last 365 days", ar: "آخر 365 يوم" },
  { id: "mtd", en: "Month to date", ar: "الشهر الحالي" },
  { id: "qtd", en: "Quarter to date", ar: "الربع الحالي" },
  { id: "ytd", en: "Year to date", ar: "السنة الحالية" },
  { id: "prev_month", en: "Previous month", ar: "الشهر اللي فات" },
  { id: "prev_year", en: "Previous year", ar: "السنة اللي فاتت" },
  { id: "all", en: "All time", ar: "كل الفترة" },
  { id: "custom", en: "Custom range", ar: "فترة مخصصة" },
];

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m, d));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
};

/** Today's date in Cairo as YYYY-MM-DD. */
export function cairoToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(now);
}

export const ALL_TIME_FROM = "2024-01-01";

/** Inclusive date range for a preset, in Cairo days. */
export function scopeRange(
  preset: ScopePreset,
  today: string,
  custom?: { from?: string; to?: string },
): { from: string; to: string } {
  const [y, m, d] = today.split("-").map(Number);
  const back = (n: number) => ({ from: iso(y, m - 1, d - (n - 1)), to: today });
  switch (preset) {
    case "today":
      return { from: today, to: today };
    case "yesterday": {
      const t = iso(y, m - 1, d - 1);
      return { from: t, to: t };
    }
    case "7d":
      return back(7);
    case "30d":
      return back(30);
    case "60d":
      return back(60);
    case "90d":
      return back(90);
    case "180d":
      return back(180);
    case "365d":
      return back(365);
    case "mtd":
      return { from: iso(y, m - 1, 1), to: today };
    case "qtd":
      return { from: iso(y, Math.floor((m - 1) / 3) * 3, 1), to: today };
    case "ytd":
      return { from: iso(y, 0, 1), to: today };
    case "prev_month":
      return { from: iso(y, m - 2, 1), to: iso(y, m - 1, 0) };
    case "prev_year":
      return { from: iso(y - 1, 0, 1), to: iso(y - 1, 11, 31) };
    case "all":
      return { from: ALL_TIME_FROM, to: today };
    case "custom": {
      const from = custom?.from || today;
      const to = custom?.to || from;
      return from <= to ? { from, to } : { from: to, to: from };
    }
  }
}

export type GrowthFilters = {
  category?: string;
  fabric?: string;
  governorate?: string;
  discount?: "used" | "none";
};

export function cleanFilters(f: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v != null && v !== ""));
}

/** Percent change vs a comparison value; null when it cannot be computed. */
export function pctChange(cur: unknown, prev: unknown): number | null {
  const a = Number(cur);
  const b = Number(prev);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return null;
  return Math.round(((a - b) / Math.abs(b)) * 1000) / 10;
}

export const CATEGORIES = [
  "Bed Sheets",
  "Pillowcases",
  "Duvet Covers",
  "Duvets",
  "Bamboo Comforters",
  "Coverlets",
  "Throws",
  "Pillows",
  "Mattress Protectors",
  "Pillow Protectors",
  "Mattress Toppers",
];
export const FABRICS = [
  "Jersey",
  "Percale",
  "Sateen",
  "Handmade",
  "Microfiber",
  "Feather",
  "Bamboo",
  "Linen",
];
