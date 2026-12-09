// AI CFO purchase-invoice actions (owner approval required, like every propose_* kind):
// * post_purchase_draft: post an uploaded invoice DRAFT with the owner's corrections in ONE
//   approval: final lines (verified SKUs, consolidated), supplier balance, payment
//   (credit / cash / partial / cheque), optional physical receipt + Shopify stock push
//   (verified by Shopify's own reply), and the remembered supplier wording / prices.
// * supplier_knowledge: remember an owner-approved size rule or approved unit price.
// Historical costs are never rewritten: the posted lines keep this invoice's cost, the
// Shopify unit cost changes only when update_costs is approved.
// NOTE: helpers from cfo-actions are used only inside functions (circular import safe).
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  account,
  accountBalance,
  isDate,
  money,
  need,
  num,
  supplier,
  supplierBalance,
  today,
  type ActionCtx,
  type Exec,
  type Kind,
  type Preview,
} from "@/lib/cfo-actions.server";
import { pushReceiptToShopify, setShopifyStock } from "@/lib/receipt-push.server";
import { applyCorrections, loadPurchaseDraft, totals } from "@/lib/purchase-draft.server";
import { normKey, supplierKey } from "@/lib/supplier-utils";
import { normSize } from "@/lib/supplier-invoice.server";

const DATE = { type: "string", description: "YYYY-MM-DD (Cairo). Default today." };
const PAYMENT = {
  type: "object",
  description:
    "credit = owed to the supplier (no cash change). cash/bank/instapay = paid now from an account (paid_amount < total = partial, the rest stays owed). cheque = cash drops only when it clears.",
  properties: {
    mode: { type: "string", enum: ["credit", "cash", "bank", "instapay", "cheque"] },
    paid_amount: { type: "number" },
    account: { type: "string" },
    cheque_number: { type: "string" },
    bank: { type: "string" },
    cheque_due_date: DATE,
  },
};

function hash(s: string) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

async function liveVariants(db: any, skus: string[]) {
  if (!skus.length) return [];
  const { data } = await db
    .from("inventory")
    .select(
      "sku,product_name,variant_name,size,inventory_item_id,shopify_variant_id,available_quantity,current_inventory,cost_price",
    )
    .in("sku", skus)
    .eq("is_shopify_stale", false);
  return data ?? [];
}

async function planPayment(db: any, pay: any, amount: number) {
  const mode = pay?.mode ?? "credit";
  const paid = mode === "credit" ? 0 : num(pay.paid_amount ?? amount);
  need(
    mode === "credit" || (paid > 0 && paid <= amount + 0.005),
    "paid amount must be between 0 and the invoice total",
  );
  const acc =
    mode === "cash" || mode === "bank" || mode === "instapay"
      ? await account(db, pay?.account ?? (mode === "cash" ? "cash" : null))
      : null;
  if (mode !== "credit" && mode !== "cheque") need(acc, "payment account required");
  if (mode === "cheque") need(isDate(pay.cheque_due_date), "cheque due date required");
  return {
    mode,
    paid,
    account_id: acc?.id ?? null,
    account_name: acc?.name ?? null,
    cheque_number: pay?.cheque_number ?? null,
    bank: pay?.bank ?? null,
    cheque_due_date: pay?.cheque_due_date ?? null,
  };
}

async function recordPayment(db: any, p: any, purchaseId: string, actionId: string) {
  if (p.payment.mode === "credit") return null;
  const isCheque = p.payment.mode === "cheque";
  const { data: pay, error } = await db
    .from("fin_supplier_payments")
    .insert({
      supplier_id: p.supplier_id,
      amount: p.payment.paid,
      method: p.payment.mode,
      status: isCheque ? "scheduled" : "paid",
      payment_date: isCheque ? null : p.date,
      due_date: isCheque ? p.payment.cheque_due_date : null,
      issue_date: isCheque ? p.date : null,
      cheque_number: p.payment.cheque_number,
      bank: p.payment.bank,
      account_id: p.payment.account_id,
      reference: p.invoice_number,
      cfo_action_id: actionId,
    })
    .select("id")
    .single();
  if (error) throw new Error(`invoice posted, payment failed: ${error.message}`);
  await db
    .from("fin_payment_allocations")
    .insert({ payment_id: pay.id, purchase_id: purchaseId, amount: p.payment.paid });
  return pay.id;
}

export const PURCHASE_KINDS: Record<string, Kind> = {
  stock_count: {
    describe:
      "Set Shopify stock to a physical count the owner gives (e.g. 'feather duvets: only 6 of 240x260, none of the other sizes'). Reads the live quantity right before, applies the difference once (reason correction) and re-reads Shopify to verify. Use for counts and corrections, NOT for goods arriving from a supplier (that is the receipt inside post_purchase_draft / inventory_receipt). Selling prices never change.",
    parameters: {
      type: "object",
      properties: {
        counts: {
          type: "array",
          items: {
            type: "object",
            properties: { sku: { type: "string" }, counted: { type: "number" } },
            required: ["sku", "counted"],
          },
        },
        note: { type: "string" },
      },
      required: ["counts"],
    },
    async plan({ db }, p) {
      const items = (p.counts ?? p.items ?? []) as Array<{ sku: string; counted: number }>;
      need(items.length, "No items to count");
      need(new Set(items.map((i) => i.sku)).size === items.length, "A SKU is listed twice");
      const live = await liveVariants(
        db,
        items.map((i) => i.sku),
      );
      const out = items.map((i) => {
        const v = live.filter((x: any) => x.sku === i.sku);
        need(v.length === 1, `SKU ${i.sku} is not exactly one live Shopify variant`);
        const c = num(i.counted);
        need(Number.isInteger(c) && c >= 0, `${i.sku}: count must be a whole number ≥ 0`);
        need(v[0].inventory_item_id, `${i.sku} is not linked to a Shopify inventory item`);
        return {
          sku: i.sku,
          inventory_item_id: String(v[0].inventory_item_id),
          name: `${v[0].product_name} ${v[0].size ?? v[0].variant_name ?? ""}`.trim(),
          counted: c,
          before: Number(v[0].available_quantity ?? v[0].current_inventory ?? 0),
        };
      });
      const changed = out.filter((o) => o.before !== o.counted);
      return {
        params: { items: out, note: p.note ?? null, date: today() },
        dedupe: `stockcount:${today()}:${hash(JSON.stringify(out.map((o) => [o.sku, o.counted])))}`,
        preview: {
          title: `جرد مخزون · ${out.length} صنف`,
          lines: [
            ...out.map((o) => `${o.sku} (${o.name}): ${o.before} ← ${o.counted}`),
            "الرقم الفعلي على Shopify بيتقري تاني لحظة التنفيذ والفرق بيتطبق مرة واحدة",
            p.note ? `ملاحظة: ${p.note}` : "",
          ].filter(Boolean),
          impact: out.map((o) => ({
            label: `مخزون ${o.sku} على Shopify`,
            before: o.before,
            after: o.counted,
            change: o.counted - o.before,
          })),
          warnings: changed.length ? [] : ["كل الأرقام مطابقة بالفعل: مفيش تغيير"],
        },
      };
    },
    async execute({ db, admin }, p, id) {
      const r = await setShopifyStock(admin ?? db, p.items, `gid://mansouj/StockCount/${id}`);
      need(r.results.length, r.error ?? "Shopify stock count failed");
      if (!r.ok && !r.results.some((x) => x.status === "verified"))
        throw new Error(r.error ?? JSON.stringify(r.results));
      return { result: { shopify: r }, links: [{ label: "المخزون", href: "/inventory" }] };
    },
  },

  post_purchase_draft: {
    describe:
      "Post an uploaded supplier invoice DRAFT (see purchase_draft) as ONE approval — or several drafts of the same supplier combined into one invoice (merge_with) when the owner asks: apply the owner's corrections (SKU choice, quantity, unit cost, remove line), merge lines with the same SKU and cost, check duplicates and that every SKU is exactly one live Shopify variant, update the supplier account, record the payment (credit, cash/bank/instapay full or partial, cheque), optionally record the physical receipt and add the quantities to Shopify once (verified), and remember the supplier wording -> SKU (and, if asked, the approved unit prices). Re-propose with new corrections when the owner changes something.",
    parameters: {
      type: "object",
      properties: {
        purchase_id: { type: "string" },
        supplier: {
          type: "string",
          description:
            "only when the draft's supplier is unknown and the owner named it (e.g. Cloudy / كلاودي)",
        },
        merge_with: {
          type: "array",
          items: { type: "string" },
          description:
            "other DRAFT purchase_ids of the same supplier to combine into this one invoice (only when the owner asks for one invoice)",
        },
        invoice_number: {
          type: "string",
          description:
            "type it if the draft has none; combined default = the drafts' numbers joined with +",
        },
        date: DATE,
        due_date: DATE,
        corrections: {
          type: "array",
          items: {
            type: "object",
            properties: {
              purchase_id: {
                type: "string",
                description: "which draft the line_no belongs to (default: purchase_id)",
              },
              line_no: { type: "number" },
              sku: { type: "string" },
              quantity: { type: "number" },
              unit_cost: { type: "number" },
              remove: { type: "boolean" },
            },
            required: ["line_no"],
          },
        },
        consolidate: { type: "boolean", description: "merge same SKU + same cost (default true)" },
        payment: PAYMENT,
        receive: {
          type: "object",
          description: "only when the owner says the goods physically arrived",
          properties: {
            now: { type: "boolean" },
            date: DATE,
            push_to_shopify: { type: "boolean" },
            skip_push_skus: {
              type: "array",
              items: { type: "string" },
              description:
                "SKUs received but NOT added to Shopify because the owner says they are already counted in stock",
            },
            update_costs: {
              type: "boolean",
              description:
                "ONLY if the owner asks: set Shopify current unit cost to this invoice's cost",
            },
          },
        },
        remember_prices: {
          type: "boolean",
          description:
            "ONLY if the owner asks: save the final unit costs as approved supplier prices",
        },
      },
      required: ["purchase_id"],
    },
    async plan({ db }, p) {
      const named = p.supplier ? await supplier(db, String(p.supplier)) : null;
      const first = await loadPurchaseDraft(db, String(p.purchase_id ?? ""));
      const supplierId = first.purchase.supplier_id ?? named?.id ?? null;
      need(
        !(named && first.purchase.supplier_id && named.id !== first.purchase.supplier_id),
        `This draft is already for ${first.supplier?.name ?? first.purchase.supplier}`,
      );
      const primary = supplierId
        ? await loadPurchaseDraft(db, String(p.purchase_id), { supplierId })
        : first;
      const mergeIds = Array.from(
        new Set(((p.merge_with ?? []) as string[]).filter((x) => x && x !== primary.purchase.id)),
      );
      const others = [];
      for (const mid of mergeIds)
        others.push(await loadPurchaseDraft(db, String(mid), { supplierId }));
      const all = [primary, ...others];
      for (const x of all)
        need(x.purchase.status === "draft", `Invoice ${x.title} is already ${x.purchase.status}`);
      need(
        all.every((x) => (x.purchase.supplier_id ?? supplierId) === supplierId),
        "Only drafts of the same supplier can be combined",
      );
      // combined view: line keys are draftIndex*1000 + line_no, so each draft keeps its numbering
      const d = {
        ...primary,
        lines: all.flatMap((x, i) =>
          x.lines.map((l: any) => ({
            ...l,
            line_no: i * 1000 + Number(l.line_no),
            _pid: x.purchase.id,
          })),
        ),
        printed_total: all.every((x) => x.printed_total != null)
          ? all.reduce((t, x) => t + Number(x.printed_total), 0)
          : null,
        issues: all.flatMap((x) =>
          x.issues
            .filter((i: string) => !(mergeIds.length && /invoice number/i.test(i)))
            .map((i: string) => (all.length > 1 ? `${x.title}: ${i}` : i)),
        ),
      };
      const idx = new Map(all.map((x, i) => [x.purchase.id, i]));
      const corrections = ((p.corrections ?? []) as any[]).map((c) => ({
        ...c,
        line_no: (idx.get(c.purchase_id ?? primary.purchase.id) ?? -1) * 1000 + Number(c.line_no),
      }));
      need(
        corrections.every((c) => c.line_no >= 0),
        "A correction points at a draft that is not part of this invoice",
      );
      need(
        supplierId,
        "Supplier not recognized: ask the owner which supplier and pass it as supplier",
      );
      const s = await supplier(db, supplierId);
      const sourceNumbers = all.map((x) => x.purchase.invoice_number).filter(Boolean) as string[];
      const invoiceNumber =
        String(p.invoice_number ?? (sourceNumbers.join("+") || "")).trim() || null;
      const date = p.date ?? d.purchase.purchase_date ?? today();
      need(isDate(date), "bad date");
      if (p.due_date) need(isDate(p.due_date), "bad due date");
      const warnings: string[] = [];
      if (invoiceNumber) {
        for (const n of Array.from(new Set([invoiceNumber, ...sourceNumbers]))) {
          const { data: dup } = await db
            .from("fin_purchases")
            .select("id")
            .eq("supplier_id", s.id)
            .ilike("invoice_number", n)
            .neq("status", "cancelled")
            .limit(5);
          const clash = (dup ?? []).filter((x: any) => !idx.has(x.id));
          need(!clash.length, `Invoice ${n} already exists for ${s.name}`);
        }
      } else warnings.push("الفاتورة من غير رقم: اكتب الرقم لو موجود عشان نمنع التكرار");

      const { lines, errors } = applyCorrections(
        d.lines as any,
        corrections,
        p.consolidate !== false,
      );
      need(!errors.length, errors.join("; "));
      need(lines.length, "No lines left on the invoice");
      const live = await liveVariants(
        db,
        Array.from(new Set(lines.map((l) => l.sku).filter(Boolean))) as string[],
      );
      const final = lines.map((l) => {
        need(l.sku, `Line ${l.line_no} (${l.supplier_description ?? "?"}) has no SKU: choose one`);
        const v = live.filter((x: any) => x.sku === l.sku);
        need(v.length === 1, `SKU ${l.sku} is not exactly one live Shopify variant (${v.length})`);
        need(l.unit_cost != null && l.unit_cost > 0, `Line ${l.line_no}: unit cost missing`);
        return {
          line_no: l.line_no,
          supplier_description: l.supplier_description ?? null,
          sku: l.sku,
          inventory_item_id: v[0].inventory_item_id,
          shopify_variant_id: v[0].shopify_variant_id,
          product_name: v[0].product_name,
          mansouj_size: v[0].size ?? v[0].variant_name,
          quantity: Number(l.quantity),
          unit_cost: Number(l.unit_cost),
          discount: Number(l.discount ?? 0),
          tax: Number(l.tax ?? 0),
          line_total: Number(l.line_total),
          stock_now: Number(v[0].available_quantity ?? v[0].current_inventory ?? 0),
          current_cost: Number(v[0].cost_price ?? 0),
          corrected: (l as any).corrected ?? [],
          merged_ids: l.merged_ids,
        };
      });
      const t = totals(final);
      const amount = t.value;
      need(amount > 0, "invoice total must be > 0");
      if (d.printed_total != null && Math.abs(Number(d.printed_total) - amount) > 1)
        warnings.push(
          `إجمالي السطور ${money(amount)} مختلف عن الإجمالي المطبوع ${money(Number(d.printed_total))}`,
        );
      // price intelligence: shown, never applied silently
      const approved = d.approved_prices as Record<string, number>;
      for (const l of final) {
        const a = approved[l.sku as string];
        if (a != null && Math.abs(a - l.unit_cost) > 0.005)
          warnings.push(`${l.sku}: سعر الفاتورة ${money(l.unit_cost)} ≠ السعر المعتمد ${money(a)}`);
        const prev = d.lines.find((x: any) => x.sku === l.sku)?.last_price;
        if (prev != null && Math.abs(prev - l.unit_cost) > 0.005)
          warnings.push(
            `${l.sku}: ${l.unit_cost > prev ? "زيادة" : "نقص"} عن آخر سعر شراء ${money(prev)} (${Math.round(((l.unit_cost - prev) / prev) * 1000) / 10}%)`,
          );
      }
      const payment = await planPayment(db, p.payment, amount);
      const receive = p.receive?.now
        ? {
            now: true,
            date: p.receive.date ?? date,
            push: !!p.receive.push_to_shopify,
            skip_push_skus: ((p.receive.skip_push_skus ?? []) as string[]).filter((k) =>
              final.some((l) => l.sku === k),
            ),
            update_costs: !!p.receive.update_costs,
          }
        : {
            now: false,
            date: null,
            push: false,
            skip_push_skus: [] as string[],
            update_costs: false,
          };
      if (receive.now) need(isDate(receive.date), "bad receipt date");

      // supplier wording -> SKU memory (one entry per original wording)
      // (wording + printed size; a key that points at two SKUs on this invoice is not remembered)
      const seen = new Map<string, Set<string>>();
      const corrected = applyCorrections(d.lines as any, corrections, false).lines;
      for (const l of corrected) {
        const key = supplierKey(l.supplier_description, l.size);
        if (key && l.sku) seen.set(key, (seen.get(key) ?? new Set()).add(l.sku));
      }
      const maps = new Map<string, string>();
      for (const [k, v] of seen) if (v.size === 1) maps.set(k, [...v][0]);

      const sb = await supplierBalance(db, s.id);
      const cb = payment.account_id ? await accountBalance(db, payment.account_id) : null;
      const impact: Preview["impact"] = [
        {
          label: `رصيد ${s.name_ar ?? s.name} (المستحق له)`,
          before: sb,
          after: sb == null ? null : sb + amount - payment.paid,
          change: amount - payment.paid,
        },
      ];
      if (payment.account_id)
        impact.push({
          label: `رصيد ${payment.account_name}`,
          before: cb,
          after: cb! - payment.paid,
          change: -payment.paid,
        });
      if (receive.push)
        for (const l of final.filter((x) => !receive.skip_push_skus.includes(String(x.sku))))
          impact.push({
            label: `مخزون ${l.sku} على Shopify`,
            unit: "qty",
            before: l.stock_now,
            after: l.stock_now + l.quantity,
            change: l.quantity,
          } as any);

      const params = {
        purchase_id: d.purchase.id,
        merge_with: mergeIds,
        supplier_id: s.id,
        supplier_name: s.name,
        invoice_number: invoiceNumber,
        date,
        due_date: p.due_date ?? d.purchase.due_date ?? null,
        amount,
        lines: final,
        payment,
        receive,
        maps: Array.from(maps, ([supplier_key, sku]) => ({ supplier_key, sku })),
        remember_prices: !!p.remember_prices,
      };
      const fingerprint = hash(
        JSON.stringify([
          mergeIds,
          invoiceNumber,
          date,
          final.map((l) => [l.sku, l.quantity, l.unit_cost]),
          payment,
          receive,
          params.remember_prices,
        ]),
      );
      const payLine =
        payment.mode === "credit"
          ? "الدفع: آجل (مفيش خصم من الكاش)"
          : payment.mode === "cheque"
            ? `الدفع: شيك${payment.cheque_number ? ` ${payment.cheque_number}` : " (رقمه لسه مش متسجل)"} بـ ${money(payment.paid)} ج يستحق ${payment.cheque_due_date}`
            : `الدفع: ${money(payment.paid)} ج من ${payment.account_name}${payment.paid < amount ? ` · الباقي ${money(amount - payment.paid)} آجل` : ""}`;
      return {
        params,
        dedupe: `postdraft:${d.purchase.id}:${fingerprint}`,
        preview: {
          title: `فاتورة ${s.name_ar ?? s.name}${invoiceNumber ? ` #${invoiceNumber}` : ""} · ${t.quantity} قطعة · ${money(amount)} ج`,
          lines: [
            all.length > 1
              ? `فاتورة واحدة مجمّعة من ${all.length} مسودات: ${all.map((x) => x.title).join(" + ")}`
              : "",
            ...final.map(
              (l) =>
                `${l.sku} (${l.mansouj_size ?? ""}): ${l.quantity} × ${money(l.unit_cost)} = ${money(l.line_total)}${l.merged_ids.length ? " · مدمج" : ""}${l.corrected.length ? ` · تعديل: ${l.corrected.join("، ")}` : ""}`,
            ),
            `الإجمالي: ${t.quantity} قطعة · ${money(amount)} ج · التاريخ ${date}`,
            payLine,
            receive.now
              ? `الاستلام: ${receive.date}${receive.push ? " · الكميات تتضاف لـ Shopify مرة واحدة" : " · من غير Shopify"}${receive.skip_push_skus.length ? ` · ما عدا ${receive.skip_push_skus.join("، ")} (متعدّ في المخزون قبل كده)` : ""}${receive.update_costs ? " · تكلفة Shopify الحالية تتحدث (التكلفة التاريخية ثابتة)" : ""}`
              : "البضاعة لسه ما اتستلمتش: المخزون مش هيتغير",
            params.remember_prices ? "الأسعار دي تتسجل كأسعار معتمدة للمورد" : "",
          ].filter(Boolean),
          impact,
          warnings: [
            ...warnings,
            ...d.issues.filter((i: string) => !/needs a SKU|not exactly one/.test(i)),
          ],
        },
      };
    },
    async execute({ db, admin }, p, id): Promise<Exec> {
      // combined invoice: claim the other drafts first (draft -> cancelled, merged into this one)
      const merged: string[] = [];
      for (const mid of p.merge_with ?? []) {
        const { data: m } = await db
          .from("fin_purchases")
          .update({
            status: "cancelled",
            description: `merged into ${p.purchase_id}`,
            cfo_action_id: id,
          })
          .eq("id", mid)
          .eq("status", "draft")
          .select("id")
          .maybeSingle();
        if (!m) {
          for (const back of merged)
            await db
              .from("fin_purchases")
              .update({ status: "draft", description: null, cfo_action_id: null })
              .eq("id", back);
          throw new Error("One of the combined drafts was already posted or cancelled");
        }
        merged.push(mid);
      }
      // claim the draft: only one approval can post it
      const { data: claimed } = await db
        .from("fin_purchases")
        .update({
          supplier_id: p.supplier_id,
          supplier: p.supplier_name,
          invoice_number: p.invoice_number,
          purchase_date: p.date,
          due_date: p.due_date,
          amount: p.amount,
          status: "open",
          posted_at: new Date().toISOString(),
          cfo_action_id: id,
        })
        .eq("id", p.purchase_id)
        .eq("status", "draft")
        .select("id")
        .maybeSingle();
      if (!claimed)
        for (const back of merged)
          await db
            .from("fin_purchases")
            .update({ status: "draft", description: null, cfo_action_id: null })
            .eq("id", back);
      need(claimed, "This draft was already posted or cancelled");
      const { data: oldLines } = await db
        .from("fin_purchase_lines")
        .select("*")
        .eq("purchase_id", p.purchase_id);
      await db.from("fin_purchase_lines").delete().eq("purchase_id", p.purchase_id);
      const { data: newLines, error } = await db
        .from("fin_purchase_lines")
        .insert(
          p.lines.map((l: any, i: number) => ({
            purchase_id: p.purchase_id,
            line_no: i + 1,
            supplier_description: l.supplier_description,
            sku: l.sku,
            inventory_item_id: l.inventory_item_id,
            shopify_variant_id: l.shopify_variant_id,
            size: l.mansouj_size,
            quantity: l.quantity,
            unit_cost: l.unit_cost,
            discount: l.discount,
            tax: l.tax,
            line_total: l.line_total,
            match_status: "approved",
          })),
        )
        .select("id,sku");
      if (error) {
        // put the draft back exactly as it was
        if (oldLines?.length) await db.from("fin_purchase_lines").insert(oldLines);
        await db
          .from("fin_purchases")
          .update({ status: "draft", posted_at: null, cfo_action_id: null })
          .eq("id", p.purchase_id);
        throw new Error(error.message);
      }
      const now = new Date().toISOString();
      if (p.maps.length)
        await db.from("fin_supplier_sku_map").upsert(
          p.maps.map((m: any) => ({
            supplier_id: p.supplier_id,
            supplier_key: m.supplier_key,
            sku: m.sku,
            inventory_item_id: p.lines.find((l: any) => l.sku === m.sku)?.inventory_item_id ?? null,
            approved_at: now,
          })),
          { onConflict: "supplier_id,supplier_key" },
        );
      if (p.remember_prices)
        await db.from("fin_supplier_approved_prices").upsert(
          p.lines.map((l: any) => ({
            supplier_id: p.supplier_id,
            sku: l.sku,
            unit_cost: l.unit_cost,
            approved_at: now,
            note: `approved with invoice ${p.invoice_number ?? p.purchase_id}`,
            cfo_action_id: id,
          })),
          { onConflict: "supplier_id,sku" },
        );
      const payment_id = await recordPayment(db, p, p.purchase_id, id);

      let receipt_id: string | null = null;
      let receipt_error: string | null = null;
      let shopify: any = null;
      let verification: any[] = [];
      if (p.receive.now) {
        const { data: r, error: e2 } = await db
          .from("fin_inventory_receipts")
          .insert({
            purchase_id: p.purchase_id,
            receipt_date: p.receive.date,
            update_costs: p.receive.update_costs,
          })
          .select("id")
          .single();
        if (e2) receipt_error = e2.message;
        else receipt_id = r.id;
      }
      if (p.receive.now && receipt_id) {
        const r = { id: receipt_id };
        const { error: e3 } = await db.from("fin_inventory_receipt_lines").insert(
          p.lines.map((l: any) => ({
            receipt_id: r.id,
            purchase_line_id: (newLines ?? []).find((n: any) => n.sku === l.sku)?.id,
            sku: l.sku,
            inventory_item_id: l.inventory_item_id,
            quantity: l.quantity,
            unit_cost: l.unit_cost,
            // every row carries the same columns: a bulk insert fills a missing key with NULL
            ...((p.receive.skip_push_skus ?? []).includes(l.sku)
              ? { shopify_status: "skipped", shopify_error: "already counted in stock (owner)" }
              : { shopify_status: "pending", shopify_error: null }),
          })),
        );
        if (e3) {
          // the invoice and payment are posted: keep them, drop the empty receipt, report it
          await db.from("fin_inventory_receipts").delete().eq("id", r.id);
          receipt_id = null;
          receipt_error = e3.message;
        } else if (p.receive.push) {
          shopify = await pushReceiptToShopify(admin, r.id);
          verification = p.lines
            .filter((l: any) => !(p.receive.skip_push_skus ?? []).includes(l.sku))
            .map((l: any) => {
              const res = (shopify?.results ?? []).find((x: any) => x.sku === l.sku);
              const expected = l.stock_now + l.quantity;
              return {
                sku: l.sku,
                status: res?.status ?? "not_pushed",
                expected_after: expected,
                shopify_after: res?.available_after ?? null,
                ok:
                  res?.status === "adjusted" &&
                  (res.available_after == null || Number(res.shopify_delta) === Number(l.quantity)),
                note:
                  res?.available_after != null && res.available_after !== expected
                    ? "Shopify quantity changed since the preview (other orders/edits): the delta itself was applied once"
                    : undefined,
              };
            });
        }
      }
      return {
        result: {
          purchase_id: p.purchase_id,
          merged_drafts: merged,
          payment_id,
          receipt_id,
          receipt_error,
          shopify,
          verification,
        },
        links: [{ label: "الموردين", href: "/ai-cfo?s=suppliers" }],
      };
    },
    async reverse({ db }, a) {
      const pushed = (a.result?.shopify?.results ?? []).some((x: any) => x.status === "adjusted");
      need(
        !pushed,
        "Quantities were already added to Shopify: correct the stock in Shopify first, the invoice cannot be undone automatically",
      );
      await db
        .from("fin_supplier_payments")
        .update({ status: "cancelled" })
        .eq("cfo_action_id", a.id);
      if (a.result?.receipt_id)
        await db
          .from("fin_inventory_receipts")
          .update({ status: "cancelled" })
          .eq("id", a.result.receipt_id);
      const { error } = await db
        .from("fin_purchases")
        .update({ status: "cancelled" })
        .eq("id", a.params.purchase_id);
      if (error) throw new Error(error.message);
      return { cancelled: a.result };
    },
  },

  supplier_knowledge: {
    describe:
      "Remember an owner-approved supplier fact for future invoices: a size rule (this supplier's product keyword + size = our verified SKU, e.g. Cloudy microfiber 250x270 = Duvet-240; from_size empty = any size) and/or an approved unit price per SKU (used only to flag differences, never applied silently).",
    parameters: {
      type: "object",
      properties: {
        supplier: { type: "string" },
        size_rule: {
          type: "object",
          properties: {
            product_keyword: { type: "string" },
            from_size: { type: "string" },
            sku: { type: "string" },
          },
        },
        approved_price: {
          type: "object",
          properties: { sku: { type: "string" }, unit_cost: { type: "number" } },
        },
        note: { type: "string" },
      },
      required: ["supplier"],
    },
    async plan({ db }, p) {
      const s = await supplier(db, p.supplier);
      need(p.size_rule || p.approved_price, "nothing to remember");
      const lines: string[] = [];
      const params: any = { supplier_id: s.id, note: p.note ?? null };
      const skus = [p.size_rule?.sku, p.approved_price?.sku].filter(Boolean);
      const live = await liveVariants(db, skus);
      for (const sku of skus)
        need(
          live.filter((x: any) => x.sku === sku).length === 1,
          `SKU ${sku} is not exactly one live Shopify variant`,
        );
      if (p.size_rule) {
        const kw = String(p.size_rule.product_keyword ?? "").trim();
        need(kw.length >= 2, "product keyword required");
        const from = p.size_rule.from_size ? normSize(p.size_rule.from_size) : null;
        if (p.size_rule.from_size) need(from, `size "${p.size_rule.from_size}" not understood`);
        const v = live.find((x: any) => x.sku === p.size_rule.sku);
        params.size_rule = {
          product_keyword: kw,
          from_size: from,
          sku: p.size_rule.sku,
          to_size: normSize(v?.size ?? v?.variant_name) ?? null,
        };
        lines.push(
          `${kw} ${from ?? "(أي مقاس)"} عند ${s.name_ar ?? s.name} = ${p.size_rule.sku} (${v?.size ?? v?.variant_name ?? ""})`,
        );
      }
      if (p.approved_price) {
        const c = num(p.approved_price.unit_cost);
        need(c > 0, "unit cost must be > 0");
        const { data: old } = await db
          .from("fin_supplier_approved_prices")
          .select("unit_cost")
          .eq("supplier_id", s.id)
          .eq("sku", p.approved_price.sku)
          .maybeSingle();
        params.approved_price = {
          sku: p.approved_price.sku,
          unit_cost: c,
          old: old?.unit_cost ?? null,
        };
        lines.push(
          `السعر المعتمد ${p.approved_price.sku}: ${old ? `${money(Number(old.unit_cost))} ← ` : ""}${money(c)} ج (للتنبيه بس، مش بيتطبق لوحده)`,
        );
      }
      return {
        params,
        dedupe: `supknow:${s.id}:${hash(JSON.stringify([params.size_rule, params.approved_price?.sku, params.approved_price?.unit_cost]))}`,
        preview: { title: `معلومة مورد · ${s.name_ar ?? s.name}`, lines, impact: [] },
      };
    },
    async execute({ db }, p, id) {
      const out: any = {};
      if (p.size_rule) {
        const { data: same } = await db
          .from("fin_supplier_size_rules")
          .select("id,product_keyword,from_size")
          .eq("supplier_id", p.supplier_id)
          .eq("active", true);
        const replaced = (same ?? []).filter(
          (r: any) =>
            normKey(r.product_keyword) === normKey(p.size_rule.product_keyword) &&
            (r.from_size ?? null) === (p.size_rule.from_size ?? null),
        );
        for (const r of replaced)
          await db.from("fin_supplier_size_rules").update({ active: false }).eq("id", r.id);
        const { data, error } = await db
          .from("fin_supplier_size_rules")
          .insert({ ...p.size_rule, supplier_id: p.supplier_id, note: p.note, cfo_action_id: id })
          .select("id")
          .single();
        if (error) throw new Error(error.message);
        out.rule_id = data.id;
        out.replaced_rule_ids = replaced.map((r: any) => r.id);
      }
      if (p.approved_price) {
        const { error } = await db.from("fin_supplier_approved_prices").upsert(
          {
            supplier_id: p.supplier_id,
            sku: p.approved_price.sku,
            unit_cost: p.approved_price.unit_cost,
            note: p.note,
            approved_at: new Date().toISOString(),
            cfo_action_id: id,
          },
          { onConflict: "supplier_id,sku" },
        );
        if (error) throw new Error(error.message);
        out.approved_price = p.approved_price;
      }
      return { result: out };
    },
    async reverse({ db }, a) {
      const r = a.result ?? {};
      if (r.rule_id) {
        await db.from("fin_supplier_size_rules").update({ active: false }).eq("id", r.rule_id);
        for (const old of r.replaced_rule_ids ?? [])
          await db.from("fin_supplier_size_rules").update({ active: true }).eq("id", old);
      }
      const ap = a.params.approved_price;
      if (ap) {
        if (ap.old == null)
          await db
            .from("fin_supplier_approved_prices")
            .delete()
            .eq("supplier_id", a.params.supplier_id)
            .eq("sku", ap.sku);
        else
          await db
            .from("fin_supplier_approved_prices")
            .update({ unit_cost: ap.old })
            .eq("supplier_id", a.params.supplier_id)
            .eq("sku", ap.sku);
      }
      return { reverted: true };
    },
  },
};

export type { ActionCtx };
