// Shared (client + server) helpers for supplier invoices.
export const normKey = (s?: string | null) =>
  (s ?? "")
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Size normalized, smaller side first: "250*270", "270 × 250", "٢٥٠*٢٧٠" -> "250x270". */
export const sizeKey = (s?: string | null) => {
  const t = String(s ?? "").replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  const m = t.match(/(\d{2,3})\s*[*×xX/\\-]\s*(\d{2,3})/);
  if (!m) return null;
  // order-insensitive: Arabic documents are often read right-to-left ("260*240" = 240×260)
  const [a, b] = [Number(m[1]), Number(m[2])].sort((x, y) => x - y);
  return `${a}x${b}`;
};

/** Remembered supplier wording key. The printed size is part of it, so one product name
 * printed in several sizes never collapses onto a single SKU. */
export const supplierKey = (description?: string | null, size?: string | null) => {
  const k = normKey(description);
  const z = sizeKey(size) ?? sizeKey(description);
  return k && z && !k.includes(z.replace("x", " ")) ? `${k} ${z}` : k;
};

/** Payment calendar buckets (days ahead). Overdue items are always included. */
export const HORIZONS = [7, 15, 30, 60, 90] as const;

export function bucketObligations<T extends { due_date: string | null; amount: number | string }>(
  rows: T[],
  today: string,
) {
  const add = (d: string, n: number) =>
    new Date(new Date(d + "T00:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);
  const sum = (r: T[]) => Math.round(r.reduce((x, o) => x + Number(o.amount), 0) * 100) / 100;
  const overdue = rows.filter((o) => o.due_date && o.due_date < today);
  return {
    overdue: sum(overdue),
    no_due_date: sum(rows.filter((o) => !o.due_date)),
    horizons: HORIZONS.map((h) => ({
      days: h,
      amount: sum(
        rows.filter((o) => o.due_date && o.due_date >= today && o.due_date <= add(today, h)),
      ),
    })),
  };
}

/** Validate allocations of one payment across invoices. */
export function checkAllocations(amount: number, allocs: { open: number; amount: number }[]) {
  const errs: string[] = [];
  const total = allocs.reduce((x, a) => x + (a.amount || 0), 0);
  if (total - amount > 0.005) errs.push("allocated more than the payment amount");
  allocs.forEach((a, i) => {
    if (a.amount < 0) errs.push(`line ${i + 1}: negative`);
    if (a.amount - a.open > 0.005) errs.push(`line ${i + 1}: more than the invoice open amount`);
  });
  return errs;
}
