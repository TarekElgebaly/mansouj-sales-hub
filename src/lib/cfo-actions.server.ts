// AI CFO operational actions. The model can only PROPOSE: a proposal is validated
// deterministically, stored in cfo_actions with an exact preview and a dedupe key, and
// executed only when the owner approves it in the chat (/api/cfo/actions).
// Execution runs with the approving user's own token (row-level security = permission
// check), records before/after values, tags every created row with the action id, and
// each action kind has a reversal. No SQL or Shopify access is exposed to the model.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { pushReceiptToShopify } from "@/lib/receipt-push.server";
import { PURCHASE_KINDS } from "@/lib/cfo-purchase-actions.server";

export type ActionCtx = { db: any; admin: any; userId: string | null };
export type Preview = {
  title: string;
  lines: string[];
  impact: Array<{ label: string; before?: number | null; after?: number | null; change?: number }>;
  warnings?: string[];
};
export type Exec = { result: any; links?: Array<{ label: string; href: string }> };

export const num = (v: any) => (v == null || v === "" ? NaN : Number(v));
export const money = (v: number) =>
  `${Math.round(v * 100) / 100}`.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
export const isDate = (s: any) =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
export const today = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
export function need(cond: any, msg: string) {
  if (!cond) throw new Error(msg);
}

export const EXPENSE_CATEGORIES = [
  "Rent",
  "Electricity",
  "Advertising",
  "Software",
  "Shipping",
  "Packaging",
  "Salaries",
  "Utilities",
  "Maintenance",
  "Fees",
  "Other",
];
const CASH_CATS = [
  "customer_collection",
  "courier_settlement",
  "kashier_settlement",
  "supplier_payment",
  "expense",
  "salary",
  "refund_payout",
  "owner",
  "transfer",
  "shipping",
  "other",
];

export async function account(db: any, nameOrId?: string | null) {
  if (!nameOrId) return null;
  const { data } = await db
    .from("fin_accounts")
    .select("id,name,kind,opening_balance,opening_date")
    .eq("active", true);
  const n = String(nameOrId).trim().toLowerCase();
  const hit = (data ?? []).filter(
    (a: any) =>
      a.id === nameOrId ||
      a.name.toLowerCase() === n ||
      a.name.toLowerCase().includes(n) ||
      (n === "cash" || n === "كاش" || n === "الكاش" ? a.kind === "cash" : false),
  );
  need(
    hit.length === 1,
    hit.length ? `Account "${nameOrId}" is ambiguous` : `Account "${nameOrId}" not found`,
  );
  return hit[0];
}
export async function accountBalance(db: any, id: string) {
  const { data } = await db.from("fin_cash_ledger").select("amount").eq("account_id", id);
  return (
    Math.round((data ?? []).reduce((s: number, r: any) => s + Number(r.amount), 0) * 100) / 100
  );
}
export async function supplier(db: any, name: string) {
  const { data } = await db.from("fin_suppliers").select("id,name,name_ar");
  const n = String(name ?? "")
    .trim()
    .toLowerCase();
  const hit = (data ?? []).filter(
    (s: any) =>
      s.id === name ||
      s.name.toLowerCase() === n ||
      (s.name_ar ?? "") === name.trim() ||
      s.name.toLowerCase().includes(n) ||
      (s.name_ar ?? "").includes(name.trim()),
  );
  need(
    hit.length === 1,
    hit.length ? `Supplier "${name}" is ambiguous` : `Supplier "${name}" not found`,
  );
  return hit[0];
}
export async function supplierBalance(db: any, id: string) {
  const { data } = await db
    .from("fin_supplier_balances")
    .select("balance_owed")
    .eq("supplier_id", id)
    .maybeSingle();
  return data ? Number(data.balance_owed) : null;
}
async function order(db: any, n: string) {
  const num = String(n).startsWith("#") ? String(n) : `#${n}`;
  const { data } = await db
    .from("orders")
    .select("id,order_number,total_selling_price,payment_gateway")
    .eq("order_number", num)
    .maybeSingle();
  need(data, `Order ${num} not found`);
  return data;
}

// ------------------------------------------------------------------ kinds
export type Kind = {
  describe: string;
  parameters: any;
  plan: (ctx: ActionCtx, p: any) => Promise<{ params: any; preview: Preview; dedupe: string }>;
  execute: (ctx: ActionCtx, p: any, actionId: string) => Promise<Exec>;
  reverse?: (ctx: ActionCtx, action: any) => Promise<any>;
};

export const dateP = { type: "string", description: "YYYY-MM-DD (Cairo). Default today." };

export const ACTION_KINDS: Record<string, Kind> = {
  ...PURCHASE_KINDS,
  record_expense: {
    describe:
      "Record an operating expense (rent, ads, software, utilities…). If paid now, give the paying account: its cash balance drops on that date. Not for supplier purchases (use supplier_invoice) or salaries (use cash_movement category salary).",
    parameters: {
      type: "object",
      properties: {
        date: dateP,
        category: { type: "string", enum: EXPENSE_CATEGORIES },
        amount: { type: "number" },
        description: { type: "string" },
        paid_from_account: { type: "string", description: "account name; omit if not paid yet" },
      },
      required: ["category", "amount"],
    },
    async plan({ db }, p) {
      const amount = num(p.amount);
      const date = p.date ?? today();
      need(amount > 0, "amount must be > 0");
      need(isDate(date), "bad date");
      need(EXPENSE_CATEGORIES.includes(p.category), "unknown category");
      const acc = await account(db, p.paid_from_account);
      const before = acc ? await accountBalance(db, acc.id) : null;
      return {
        params: {
          date,
          category: p.category,
          amount,
          description: p.description ?? null,
          account_id: acc?.id ?? null,
          account_name: acc?.name ?? null,
        },
        dedupe: `expense:${date}:${p.category}:${amount}:${(p.description ?? "").trim().toLowerCase()}`,
        preview: {
          title: `مصروف ${p.category} · ${money(amount)} ج`,
          lines: [
            `التاريخ: ${date}`,
            p.description ? `الوصف: ${p.description}` : "",
            acc ? `اتدفع من: ${acc.name}` : "لسه ما اتدفعش (مش هيأثر على الكاش)",
          ].filter(Boolean),
          impact: acc
            ? [{ label: `رصيد ${acc.name}`, before, after: before! - amount, change: -amount }]
            : [],
        },
      };
    },
    async execute({ db }, p, id) {
      const { data, error } = await db
        .from("expenses")
        .insert({
          expense_date: p.date,
          category: p.category,
          amount: p.amount,
          description: p.description,
          paid_from_account_id: p.account_id,
          cfo_action_id: id,
        })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      return {
        result: { expense_id: data.id },
        links: [{ label: "المصروفات", href: "/ai-cfo?s=expenses" }],
      };
    },
    async reverse({ db }, a) {
      const { error } = await db.from("expenses").delete().eq("cfo_action_id", a.id);
      if (error) throw new Error(error.message);
      return { deleted_expense: a.result?.expense_id };
    },
  },

  cash_movement: {
    describe:
      "Record an actual money movement in an account: salary paid, owner deposit/withdrawal, refund paid to a customer, Kashier deposit received, transfer, shipping paid, extra customer payment (order_number). Direction in/out.",
    parameters: {
      type: "object",
      properties: {
        account: { type: "string" },
        date: dateP,
        direction: { type: "string", enum: ["in", "out"] },
        amount: { type: "number" },
        category: { type: "string", enum: CASH_CATS },
        description: { type: "string" },
        counterparty: { type: "string" },
        order_number: { type: "string" },
      },
      required: ["account", "direction", "amount", "category"],
    },
    async plan({ db }, p) {
      const amount = num(p.amount);
      const date = p.date ?? today();
      need(amount > 0, "amount must be > 0");
      need(isDate(date), "bad date");
      need(CASH_CATS.includes(p.category), "unknown category");
      const acc = await account(db, p.account);
      const o = p.order_number ? await order(db, p.order_number) : null;
      const signed = p.direction === "out" ? -amount : amount;
      const before = await accountBalance(db, acc!.id);
      return {
        params: {
          account_id: acc!.id,
          account_name: acc!.name,
          date,
          amount: signed,
          category: p.category,
          description: p.description ?? null,
          counterparty: p.counterparty ?? null,
          order_id: o?.id ?? null,
          order_number: o?.order_number ?? null,
        },
        dedupe: `cash:${acc!.id}:${date}:${signed}:${p.category}:${(p.description ?? p.counterparty ?? "").trim().toLowerCase()}`,
        preview: {
          title: `${p.direction === "out" ? "خرج" : "دخل"} ${money(amount)} ج · ${acc!.name}`,
          lines: [
            `التاريخ: ${date}`,
            `النوع: ${p.category}`,
            p.counterparty ? `الطرف: ${p.counterparty}` : "",
            p.description ? `الوصف: ${p.description}` : "",
            o ? `أوردر: ${o.order_number}` : "",
          ].filter(Boolean),
          impact: [{ label: `رصيد ${acc!.name}`, before, after: before + signed, change: signed }],
        },
      };
    },
    async execute({ db }, p, id) {
      const { data, error } = await db
        .from("fin_cash_transactions")
        .insert({
          account_id: p.account_id,
          txn_date: p.date,
          amount: p.amount,
          category: p.category,
          description: p.description,
          counterparty: p.counterparty,
          order_id: p.order_id,
          source: "manual",
          status: "matched",
          cfo_action_id: id,
        })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      return {
        result: { transaction_id: data.id },
        links: [{ label: "الكاش", href: "/ai-cfo?s=cash&sub=cash" }],
      };
    },
    async reverse({ db }, a) {
      const { error } = await db
        .from("fin_cash_transactions")
        .update({ status: "ignored" })
        .eq("cfo_action_id", a.id);
      if (error) throw new Error(error.message);
      return { ignored_transaction: a.result?.transaction_id };
    },
  },

  bosta_receipt: {
    describe:
      "Confirm money actually RECEIVED from Bosta (only when the owner says it arrived): a whole Bosta payout (payout_ref) or specific delivered orders (order_numbers), with the actual amount, date and receiving account. Adds the actual amount to cash once, links it to the orders/payout, records any difference for investigation (never written off). Get the figures from bosta_collections first.",
    parameters: {
      type: "object",
      properties: {
        payout_ref: {
          type: "string",
          description: "Bosta cashout reference (from bosta_collections payouts)",
        },
        order_numbers: { type: "array", items: { type: "string" } },
        amount: { type: "number", description: "actual amount that reached the bank" },
        other_charges: {
          type: "number",
          description: "other Bosta charges deducted in this transfer (e.g. pickup fees), if any",
        },
        date: dateP,
        account: { type: "string" },
        transfer_ref: { type: "string" },
        notes: { type: "string" },
      },
      required: ["amount", "account"],
    },
    async plan({ db }, p) {
      const amount = num(p.amount);
      const date = p.date ?? today();
      need(amount >= 0, "amount must be >= 0");
      need(isDate(date), "bad date");
      need(p.payout_ref || (p.order_numbers ?? []).length, "give payout_ref or order_numbers");
      const acc = await account(db, p.account);
      let trackings: string[] = [];
      if (!p.payout_ref) {
        const nums = (p.order_numbers as string[]).map((n) =>
          String(n).startsWith("#") ? String(n) : `#${n}`,
        );
        const { data } = await db
          .from("bosta_collection_lines")
          .select("tracking_number,order_number")
          .in("order_number", nums)
          .eq("scope", "workflow");
        trackings = (data ?? []).map((r: any) => r.tracking_number);
        const found = new Set((data ?? []).map((r: any) => r.order_number));
        const missing = nums.filter((n) => !found.has(n));
        need(!missing.length, `Not delivered Bosta orders of the workflow: ${missing.join(", ")}`);
      }
      const { data: pv, error } = await db.rpc("bosta_receipt_preview", {
        p_trackings: p.payout_ref ? null : trackings,
        p_payout_ref: p.payout_ref ?? null,
        p_amount: amount,
        p_date: date,
        p_account: acc!.id,
        p_other_charges: num(p.other_charges ?? 0) || 0,
      });
      if (error) throw new Error(error.message);
      need(pv.ok, (pv.errors ?? []).join("; "));
      const diff = Number(pv.difference);
      return {
        params: {
          payout_ref: p.payout_ref ?? null,
          trackings: pv.trackings,
          amount,
          date,
          account_id: acc!.id,
          account_name: acc!.name,
          transfer_ref: p.transfer_ref ?? null,
          notes: p.notes ?? null,
          other_charges: num(p.other_charges ?? 0) || 0,
          expected_total: Number(pv.expected_transfer),
          expected_adjustment: Number(pv.reconciliation_adjustment),
        },
        dedupe: `bosta_receipt:${p.payout_ref ?? [...pv.trackings].sort().join(",")}`,
        preview: {
          title: `استلام تحويل بوسطة · ${money(amount)} ج · ${acc!.name}`,
          lines: [
            `التاريخ: ${date}`,
            p.payout_ref ? `التحويل: ${p.payout_ref}` : `تحويل يدوي · ${pv.items.length} شحنة`,
            ...pv.items
              .slice(0, 12)
              .map(
                (i: any) =>
                  `${i.order_number} (${i.category}): تحصيل ${money(Number(i.cod))} − رسوم ${money(Number(i.fee))}${i.fee_final ? "" : " (تقديري)"} = ${money(Number(i.expected_net))}`,
              ),
            `المتوقع يوصل: ${money(Number(pv.expected_transfer))} · وصل البنك: ${money(amount)}${Number(pv.other_charges) ? ` · رسوم أخرى ${money(Number(pv.other_charges))}` : ""} · الفرق: ${money(diff)}`,
            `تسوية: + رسوم اتخصمت قبل كده ${money(Number(pv.previously_deducted_shipping))} − تحصيل اتسجل قبل كده ${money(Number(pv.previously_collected_cod))} (مش إيراد)`,
            `الأثر على الرصيد: ${money(Number(pv.balance_impact))}`,
          ].filter(Boolean),
          impact: [
            {
              label: `رصيد ${acc!.name}`,
              before: Number(pv.balance_before),
              after: Number(pv.balance_after),
              change: Number(pv.balance_after) - Number(pv.balance_before),
            },
          ],
          warnings: [
            Math.abs(diff) >= 0.5 ? `فيه فرق ${money(diff)} ج — هيتسجل للمراجعة ومش هيتشطب.` : "",
            pv.all_fees_final ? "" : "فيه رسوم لسه تقديرية (200) — لما بوسطة تأكدها الفرق هيظهر.",
          ].filter(Boolean),
        },
      };
    },
    async execute({ db }, p, id) {
      const { data, error } = await db.rpc("bosta_confirm_receipt", {
        p: {
          idem_key: `cfo:${id}`,
          payout_ref: p.payout_ref,
          trackings: p.trackings,
          amount: p.amount,
          date: p.date,
          account_id: p.account_id,
          transfer_ref: p.transfer_ref,
          notes: p.notes,
          expected_total: p.expected_total,
          cfo_action_id: id,
        },
      });
      if (error) throw new Error(error.message);
      return {
        result: data,
        links: [{ label: "بوسطة", href: "/ai-cfo?s=cash&sub=bosta" }],
      };
    },
    async reverse({ db }, a) {
      const { data, error } = await db.rpc("bosta_void_receipt", {
        p_id: a.result?.receipt_id,
        p_reason: "AI CFO reversal approved by owner",
      });
      if (error) throw new Error(error.message);
      return data;
    },
  },

  supplier_invoice: {
    describe:
      "Register a posted supplier purchase invoice (header) with its payment option: credit (owed, no cash change), cash/bank/instapay (paid now from an account, full or partial), or cheque (cash drops only when the cheque clears). For an uploaded invoice file use the upload in the chat instead (it creates a draft with lines).",
    parameters: {
      type: "object",
      properties: {
        supplier: { type: "string" },
        invoice_number: { type: "string" },
        date: dateP,
        due_date: dateP,
        amount: { type: "number" },
        description: { type: "string" },
        payment: {
          type: "object",
          properties: {
            mode: { type: "string", enum: ["credit", "cash", "bank", "instapay", "cheque"] },
            paid_amount: {
              type: "number",
              description: "for partial payment; default full amount",
            },
            account: { type: "string" },
            cheque_number: { type: "string" },
            bank: { type: "string" },
            cheque_due_date: dateP,
          },
        },
      },
      required: ["supplier", "amount"],
    },
    async plan({ db }, p) {
      const amount = num(p.amount);
      const date = p.date ?? today();
      need(amount > 0, "amount must be > 0");
      need(isDate(date), "bad date");
      if (p.due_date) need(isDate(p.due_date), "bad due date");
      const s = await supplier(db, p.supplier);
      if (p.invoice_number) {
        const { data } = await db
          .from("fin_purchases")
          .select("id")
          .eq("supplier_id", s.id)
          .ilike("invoice_number", p.invoice_number)
          .neq("status", "cancelled")
          .limit(1);
        need(!data?.length, `Invoice ${p.invoice_number} already exists for ${s.name}`);
      }
      const pay = p.payment ?? { mode: "credit" };
      const mode = pay.mode ?? "credit";
      const paid = mode === "credit" ? 0 : num(pay.paid_amount ?? amount);
      need(
        mode === "credit" || (paid > 0 && paid <= amount),
        "paid amount must be between 0 and the invoice amount",
      );
      const acc =
        mode === "cash" || mode === "bank" || mode === "instapay"
          ? await account(db, pay.account)
          : null;
      if (mode === "cheque") {
        need(pay.cheque_number, "cheque number required");
        need(isDate(pay.cheque_due_date), "cheque due date required");
      }
      const sb = await supplierBalance(db, s.id);
      const cb = acc ? await accountBalance(db, acc.id) : null;
      const impact: Preview["impact"] = [
        {
          label: `رصيد ${s.name_ar ?? s.name} (المستحق له)`,
          before: sb,
          after: sb == null ? null : sb + amount - paid,
          change: amount - paid,
        },
      ];
      if (acc)
        impact.push({ label: `رصيد ${acc.name}`, before: cb, after: cb! - paid, change: -paid });
      return {
        params: {
          supplier_id: s.id,
          supplier_name: s.name,
          invoice_number: p.invoice_number ?? null,
          date,
          due_date: p.due_date ?? null,
          amount,
          description: p.description ?? null,
          payment: {
            mode,
            paid,
            account_id: acc?.id ?? null,
            cheque_number: pay.cheque_number ?? null,
            bank: pay.bank ?? null,
            cheque_due_date: pay.cheque_due_date ?? null,
          },
        },
        dedupe: `invoice:${s.id}:${(p.invoice_number ?? `${date}:${amount}`).toLowerCase()}`,
        preview: {
          title: `فاتورة ${s.name_ar ?? s.name}${p.invoice_number ? ` #${p.invoice_number}` : ""} · ${money(amount)} ج`,
          lines: [
            `التاريخ: ${date}${p.due_date ? ` · الاستحقاق: ${p.due_date}` : ""}`,
            mode === "credit"
              ? "الدفع: آجل (مفيش خصم من الكاش)"
              : mode === "cheque"
                ? `الدفع: شيك ${pay.cheque_number} بـ ${money(paid)} ج يستحق ${pay.cheque_due_date} (الكاش بيقل لما الشيك يتصرف)`
                : `الدفع: ${money(paid)} ج من ${acc!.name}${paid < amount ? ` · الباقي ${money(amount - paid)} آجل` : ""}`,
            "الفاتورة والاستلام الفعلي للبضاعة حدثين منفصلين: الاستلام بيتسجل بعدين.",
          ],
          impact,
        },
      };
    },
    async execute({ db }, p, id) {
      const { data: inv, error } = await db
        .from("fin_purchases")
        .insert({
          supplier: p.supplier_name,
          supplier_id: p.supplier_id,
          invoice_number: p.invoice_number,
          purchase_date: p.date,
          due_date: p.due_date,
          amount: p.amount,
          description: p.description,
          status: "open",
          source: "ai_agent",
          posted_at: new Date().toISOString(),
          cfo_action_id: id,
        })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      let payment_id = null;
      if (p.payment.mode !== "credit") {
        const isCheque = p.payment.mode === "cheque";
        const { data: pay, error: e2 } = await db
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
            cfo_action_id: id,
          })
          .select("id")
          .single();
        if (e2) throw new Error(`invoice saved, payment failed: ${e2.message}`);
        payment_id = pay.id;
        await db
          .from("fin_payment_allocations")
          .insert({ payment_id: pay.id, purchase_id: inv.id, amount: p.payment.paid });
      }
      return {
        result: { purchase_id: inv.id, payment_id },
        links: [{ label: "الموردين", href: "/ai-cfo?s=suppliers" }],
      };
    },
    async reverse({ db }, a) {
      await db
        .from("fin_supplier_payments")
        .update({ status: "cancelled" })
        .eq("cfo_action_id", a.id);
      const { error } = await db
        .from("fin_purchases")
        .update({ status: "cancelled" })
        .eq("cfo_action_id", a.id);
      if (error) throw new Error(error.message);
      return { cancelled: a.result };
    },
  },

  supplier_payment: {
    describe:
      "Record a supplier payment or register a cheque / scheduled payment. Paid now (cash/bank/instapay) reduces the account on the date; a cheque or scheduled transfer is an obligation on its due date and reduces cash only when cleared. Optionally allocate to invoices (partial or several).",
    parameters: {
      type: "object",
      properties: {
        supplier: { type: "string" },
        amount: { type: "number" },
        method: { type: "string", enum: ["cash", "bank", "instapay", "cheque", "other"] },
        status: { type: "string", enum: ["paid", "scheduled"] },
        account: { type: "string" },
        date: dateP,
        due_date: dateP,
        cheque_number: { type: "string" },
        bank: { type: "string" },
        notes: { type: "string" },
        allocations: {
          type: "array",
          items: {
            type: "object",
            properties: { invoice_number: { type: "string" }, amount: { type: "number" } },
          },
        },
      },
      required: ["supplier", "amount", "method"],
    },
    async plan({ db }, p) {
      const amount = num(p.amount);
      need(amount > 0, "amount must be > 0");
      const s = await supplier(db, p.supplier);
      const isCheque = p.method === "cheque";
      const status = isCheque ? "scheduled" : (p.status ?? "paid");
      const date = p.date ?? today();
      if (status === "scheduled")
        need(isDate(p.due_date), "due date required for a cheque/scheduled payment");
      if (isCheque) need(p.cheque_number, "cheque number required");
      const acc =
        status === "paid"
          ? await account(db, p.account)
          : p.account
            ? await account(db, p.account)
            : null;
      if (status === "paid") need(acc, "paying account required");
      const allocs: any[] = [];
      for (const a of p.allocations ?? []) {
        const { data } = await db
          .from("fin_supplier_open_items")
          .select("purchase_id,invoice_number,open_amount")
          .eq("supplier_id", s.id)
          .ilike("invoice_number", a.invoice_number)
          .maybeSingle();
        need(data, `Invoice ${a.invoice_number} not found or not open`);
        need(
          num(a.amount) > 0 && num(a.amount) <= Number(data.open_amount) + 0.01,
          `Allocation to ${a.invoice_number} exceeds its open amount ${data.open_amount}`,
        );
        allocs.push({
          purchase_id: data.purchase_id,
          invoice_number: data.invoice_number,
          amount: num(a.amount),
        });
      }
      need(
        allocs.reduce((x, a) => x + a.amount, 0) <= amount + 0.01,
        "allocations exceed the payment",
      );
      const sb = await supplierBalance(db, s.id);
      const cb = acc && status === "paid" ? await accountBalance(db, acc.id) : null;
      const impact: Preview["impact"] = [
        {
          label: `المستحق لـ ${s.name_ar ?? s.name}`,
          before: sb,
          after: sb == null ? null : sb - amount,
          change: -amount,
        },
      ];
      if (cb != null)
        impact.push({
          label: `رصيد ${acc!.name}`,
          before: cb,
          after: cb - amount,
          change: -amount,
        });
      return {
        params: {
          supplier_id: s.id,
          supplier_name: s.name,
          amount,
          method: p.method,
          status,
          account_id: acc?.id ?? null,
          date,
          due_date: p.due_date ?? null,
          cheque_number: p.cheque_number ?? null,
          bank: p.bank ?? null,
          notes: p.notes ?? null,
          allocations: allocs,
        },
        dedupe: isCheque
          ? `cheque:${s.id}:${String(p.cheque_number).toLowerCase()}`
          : `spay:${s.id}:${date}:${amount}:${p.method}`,
        preview: {
          title: `${isCheque ? `شيك ${p.cheque_number}` : status === "scheduled" ? "دفعة مجدولة" : "دفعة"} لـ ${s.name_ar ?? s.name} · ${money(amount)} ج`,
          lines: [
            status === "paid"
              ? `اتدفعت ${date} من ${acc!.name}`
              : `تستحق ${p.due_date} (الكاش بيقل لما تتصرف)`,
            p.bank ? `البنك: ${p.bank}` : "",
            allocs.length
              ? `على الفواتير: ${allocs.map((a) => `${a.invoice_number} (${money(a.amount)})`).join("، ")}`
              : "من غير توزيع: بتتخصم من أقدم مستحق",
          ].filter(Boolean),
          impact,
        },
      };
    },
    async execute({ db }, p, id) {
      const isCheque = p.method === "cheque";
      const { data, error } = await db
        .from("fin_supplier_payments")
        .insert({
          supplier_id: p.supplier_id,
          amount: p.amount,
          method: p.method,
          status: p.status,
          payment_date: p.status === "paid" ? p.date : null,
          due_date: p.due_date,
          issue_date: isCheque ? p.date : null,
          cheque_number: p.cheque_number,
          bank: p.bank,
          account_id: p.account_id,
          notes: p.notes,
          cfo_action_id: id,
        })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      if (p.allocations?.length) {
        const { error: e2 } = await db.from("fin_payment_allocations").insert(
          p.allocations.map((a: any) => ({
            payment_id: data.id,
            purchase_id: a.purchase_id,
            amount: a.amount,
          })),
        );
        if (e2) throw new Error(`payment saved, allocation failed: ${e2.message}`);
      }
      return {
        result: { payment_id: data.id },
        links: [{ label: "الموردين", href: "/ai-cfo?s=suppliers" }],
      };
    },
    async reverse({ db }, a) {
      const { error } = await db
        .from("fin_supplier_payments")
        .update({ status: "cancelled" })
        .eq("cfo_action_id", a.id);
      if (error) throw new Error(error.message);
      return { cancelled_payment: a.result?.payment_id };
    },
  },

  cheque_status: {
    describe:
      "Mark a scheduled supplier cheque/payment as cleared (cash drops on the clearing date from the given account), bounced, or cancelled.",
    parameters: {
      type: "object",
      properties: {
        supplier: { type: "string" },
        cheque_number: { type: "string" },
        due_date: dateP,
        new_status: { type: "string", enum: ["cleared", "bounced", "cancelled"] },
        date: dateP,
        account: { type: "string" },
      },
      required: ["supplier", "new_status"],
    },
    async plan({ db }, p) {
      const s = await supplier(db, p.supplier);
      let q = db
        .from("fin_supplier_payments")
        .select("id,amount,cheque_number,due_date,status,account_id,method")
        .eq("supplier_id", s.id)
        .eq("status", "scheduled");
      if (p.cheque_number) q = q.eq("cheque_number", p.cheque_number);
      if (p.due_date) q = q.eq("due_date", p.due_date);
      const { data } = await q;
      need(
        data?.length === 1,
        data?.length
          ? "More than one matching cheque: give the cheque number or due date"
          : "No matching scheduled cheque",
      );
      const c = data[0];
      const date = p.date ?? today();
      const acc =
        p.new_status === "cleared"
          ? p.account
            ? await account(db, p.account)
            : c.account_id
              ? { id: c.account_id, name: "الحساب المسجل" }
              : null
          : null;
      if (p.new_status === "cleared") need(acc, "account required to clear the cheque");
      const cb = acc ? await accountBalance(db, acc.id) : null;
      return {
        params: {
          payment_id: c.id,
          prev_status: c.status,
          prev_account_id: c.account_id,
          new_status: p.new_status,
          date,
          account_id: acc?.id ?? null,
          amount: Number(c.amount),
        },
        dedupe: `cheque_status:${c.id}:${p.new_status}`,
        preview: {
          title: `شيك ${c.cheque_number ?? ""} لـ ${s.name_ar ?? s.name} · ${money(Number(c.amount))} ج → ${p.new_status === "cleared" ? "اتصرف" : p.new_status === "bounced" ? "ارتد" : "اتلغى"}`,
          lines: [
            `استحقاقه: ${c.due_date}`,
            p.new_status === "cleared" ? `اتصرف ${date} من ${acc!.name}` : "مش هيتخصم من الكاش",
          ],
          impact:
            cb != null
              ? [
                  {
                    label: `رصيد ${acc!.name}`,
                    before: cb,
                    after: cb - Number(c.amount),
                    change: -Number(c.amount),
                  },
                ]
              : [],
        },
      };
    },
    async execute({ db }, p) {
      const upd =
        p.new_status === "cleared"
          ? { status: "paid", payment_date: p.date, account_id: p.account_id }
          : { status: p.new_status };
      const { error } = await db
        .from("fin_supplier_payments")
        .update(upd)
        .eq("id", p.payment_id)
        .eq("status", "scheduled");
      if (error) throw new Error(error.message);
      return { result: { payment_id: p.payment_id, status: upd.status } };
    },
    async reverse({ db }, a) {
      const { error } = await db
        .from("fin_supplier_payments")
        .update({
          status: a.params.prev_status,
          payment_date: null,
          account_id: a.params.prev_account_id,
        })
        .eq("id", a.params.payment_id);
      if (error) throw new Error(error.message);
      return { restored: a.params.prev_status };
    },
  },

  inventory_receipt: {
    describe:
      "Confirm physical receipt of goods for a posted supplier invoice (partial allowed) and, if push_to_shopify, add the received quantities to Shopify inventory once. Selling prices never change.",
    parameters: {
      type: "object",
      properties: {
        supplier: { type: "string" },
        invoice_number: { type: "string" },
        date: dateP,
        lines: {
          type: "array",
          items: {
            type: "object",
            properties: { sku: { type: "string" }, quantity: { type: "number" } },
          },
        },
        all_remaining: { type: "boolean" },
        update_costs: { type: "boolean", description: "ONLY if the owner asks" },
        push_to_shopify: { type: "boolean" },
        skip_push_skus: {
          type: "array",
          items: { type: "string" },
          description:
            "SKUs received but NOT added to Shopify because the owner says they are already counted in stock",
        },
      },
      required: ["supplier", "invoice_number"],
    },
    async plan({ db }, p) {
      const s = await supplier(db, p.supplier);
      const date = p.date ?? today();
      const { data: inv } = await db
        .from("fin_purchases")
        .select("id,invoice_number")
        .eq("supplier_id", s.id)
        .ilike("invoice_number", p.invoice_number)
        .eq("status", "open")
        .maybeSingle();
      need(inv, `Posted invoice ${p.invoice_number} not found`);
      const { data: lines } = await db
        .from("fin_purchase_lines")
        .select("id,sku,inventory_item_id,quantity,unit_cost,line_total")
        .eq("purchase_id", inv.id);
      const { data: rec } = await db
        .from("fin_purchase_line_receipts")
        .select("purchase_line_id,received")
        .eq("purchase_id", inv.id);
      const remaining = (l: any) =>
        Number(l.quantity) -
        Number((rec ?? []).find((r: any) => r.purchase_line_id === l.id)?.received ?? 0);
      const want = p.all_remaining
        ? (lines ?? [])
            .map((l: any) => ({ sku: l.sku, quantity: remaining(l) }))
            .filter((x: any) => x.quantity > 0)
        : (p.lines ?? []);
      need(want.length, "No quantities to receive");
      const out = want.map((w: any) => {
        const l = (lines ?? []).find((x: any) => x.sku === w.sku);
        need(l, `SKU ${w.sku} is not on invoice ${inv.invoice_number}`);
        need(
          num(w.quantity) > 0 && num(w.quantity) <= remaining(l) + 1e-6,
          `SKU ${w.sku}: quantity exceeds remaining ${remaining(l)}`,
        );
        return {
          purchase_line_id: l.id,
          sku: l.sku,
          inventory_item_id: l.inventory_item_id,
          quantity: num(w.quantity),
          unit_cost:
            Number(l.quantity) > 0 && l.line_total != null
              ? Math.round((Number(l.line_total) / Number(l.quantity)) * 100) / 100
              : l.unit_cost,
        };
      });
      return {
        params: {
          purchase_id: inv.id,
          invoice_number: inv.invoice_number,
          date,
          lines: out,
          update_costs: !!p.update_costs,
          push: !!p.push_to_shopify,
          skip_push_skus: ((p.skip_push_skus ?? []) as string[]).filter((k) =>
            out.some((x: any) => x.sku === k),
          ),
        },
        dedupe: `receipt:${inv.id}:${date}:${out.map((x: any) => `${x.sku}=${x.quantity}`).join(",")}:${p.push_to_shopify ? "push" : "nopush"}:${(p.skip_push_skus ?? []).join(",")}`,
        preview: {
          title: `استلام بضاعة فاتورة ${inv.invoice_number} · ${out.reduce((s2: number, x: any) => s2 + x.quantity, 0)} قطعة`,
          lines: [
            ...out.slice(0, 12).map((x: any) => `${x.sku}: +${x.quantity}`),
            out.length > 12 ? `… و${out.length - 12} صنف` : "",
            p.push_to_shopify ? "هتتضاف لمخزون Shopify مرة واحدة" : "مش هتتضاف لـ Shopify دلوقتي",
            (p.skip_push_skus ?? []).length
              ? `ما عدا ${(p.skip_push_skus as string[]).join("، ")} (متعدّ في المخزون قبل كده)`
              : "",
            p.update_costs ? "تكلفة الإحلال في Shopify تتحدث بسعر الفاتورة" : "",
          ].filter(Boolean),
          impact: [],
        },
      };
    },
    async execute({ db, admin }, p) {
      const { data: r, error } = await db
        .from("fin_inventory_receipts")
        .insert({ purchase_id: p.purchase_id, receipt_date: p.date, update_costs: p.update_costs })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      const { error: e2 } = await db.from("fin_inventory_receipt_lines").insert(
        p.lines.map((l: any) => ({
          ...l,
          receipt_id: r.id,
          ...((p.skip_push_skus ?? []).includes(l.sku)
            ? { shopify_status: "skipped", shopify_error: "already counted in stock (owner)" }
            : { shopify_status: "pending", shopify_error: null }),
        })),
      );
      if (e2) throw new Error(e2.message);
      let push = null;
      if (p.push) push = await pushReceiptToShopify(admin, r.id);
      return {
        result: { receipt_id: r.id, shopify: push },
        links: [{ label: "الموردين", href: "/ai-cfo?s=suppliers" }],
      };
    },
    async reverse({ db }, a) {
      const pushed = (a.result?.shopify?.results ?? []).some((x: any) => x.status === "adjusted");
      need(
        !pushed,
        "Quantities were already added to Shopify: correct the stock in Shopify, a receipt cannot be undone automatically",
      );
      const { error } = await db
        .from("fin_inventory_receipts")
        .update({ status: "cancelled" })
        .eq("id", a.result?.receipt_id);
      if (error) throw new Error(error.message);
      return { cancelled_receipt: a.result?.receipt_id };
    },
  },

  business_rule: {
    describe:
      "Add or change an approved business rule in the AI CFO knowledge base (used in every future conversation). Never change rules silently: this always needs the owner's approval.",
    parameters: {
      type: "object",
      properties: {
        topic: { type: "string" },
        rule: { type: "string" },
        replaces_rule_id: { type: "string" },
      },
      required: ["topic", "rule"],
    },
    async plan({ db }, p) {
      need(String(p.rule ?? "").trim().length > 10, "rule text too short");
      let old = null;
      if (p.replaces_rule_id) {
        const { data } = await db
          .from("cfo_knowledge")
          .select("id,topic,rule")
          .eq("id", p.replaces_rule_id)
          .maybeSingle();
        need(data, "rule to replace not found");
        old = data;
      }
      return {
        params: {
          topic: p.topic,
          rule: p.rule.trim(),
          replaces: old?.id ?? null,
          old_rule: old?.rule ?? null,
        },
        dedupe: `rule:${p.topic}:${p.rule.trim().toLowerCase().slice(0, 120)}`,
        preview: {
          title: `${old ? "تعديل" : "إضافة"} قاعدة · ${p.topic}`,
          lines: [old ? `القديمة: ${old.rule}` : "", `الجديدة: ${p.rule.trim()}`].filter(Boolean),
          impact: [],
        },
      };
    },
    async execute({ db }, p) {
      const { data, error } = await db
        .from("cfo_knowledge")
        .insert({ topic: p.topic, rule: p.rule, source: "approved in AI CFO chat" })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      if (p.replaces) await db.from("cfo_knowledge").update({ active: false }).eq("id", p.replaces);
      return { result: { rule_id: data.id, replaced: p.replaces } };
    },
    async reverse({ db }, a) {
      await db.from("cfo_knowledge").update({ active: false }).eq("id", a.result?.rule_id);
      if (a.params.replaces)
        await db.from("cfo_knowledge").update({ active: true }).eq("id", a.params.replaces);
      return { reverted: true };
    },
  },
};

// ------------------------------------------------------------------ lifecycle
export async function proposeAction(
  ctx: ActionCtx,
  kind: string,
  raw: any,
  conversationId: string | null,
) {
  const k = ACTION_KINDS[kind];
  need(k, `Unknown action ${kind}`);
  const { params, preview, dedupe } = await k.plan(ctx, raw ?? {});
  const { data: dup } = await ctx.db
    .from("cfo_actions")
    .select("id,status,created_at")
    .eq("dedupe_key", dedupe)
    .in("status", ["proposed", "executing", "executed"])
    .limit(1);
  if (dup?.length)
    return {
      duplicate: true,
      action_id: dup[0].id,
      status: dup[0].status,
      note:
        dup[0].status === "executed"
          ? "This exact operation was already executed: not proposing it again."
          : "Already proposed and waiting for approval.",
    };
  const { data, error } = await ctx.db
    .from("cfo_actions")
    .insert({
      conversation_id: conversationId,
      kind,
      params,
      preview,
      dedupe_key: dedupe,
      status: "proposed",
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return {
    action_id: data.id,
    status: "proposed",
    preview,
    note: "Shown to the owner with Approve / Reject buttons. Not executed yet.",
  };
}

export async function proposeReversal(
  ctx: ActionCtx,
  actionId: string,
  conversationId: string | null,
) {
  const { data: a } = await ctx.db.from("cfo_actions").select("*").eq("id", actionId).maybeSingle();
  need(a && a.status === "executed", "Only an executed action can be reversed");
  need(ACTION_KINDS[a.kind]?.reverse, "This action cannot be reversed automatically");
  const preview: Preview = {
    title: `إلغاء: ${a.preview?.title ?? a.kind}`,
    lines: ["هيرجع الأثر المالي للعملية دي، والسجل الأصلي بيفضل محفوظ للمراجعة."],
    impact: (a.preview?.impact ?? []).map((i: any) => ({
      label: i.label,
      change: i.change != null ? -i.change : undefined,
    })),
  };
  const { data, error } = await ctx.db
    .from("cfo_actions")
    .insert({
      conversation_id: conversationId,
      kind: "reversal",
      params: { action_id: a.id },
      preview,
      dedupe_key: `reverse:${a.id}`,
      reversal_of: a.id,
      status: "proposed",
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return { action_id: data.id, status: "proposed", preview };
}

/** Execute an approved proposal. Claims it atomically (proposed -> executing) so a double click can't run it twice. */
export async function executeAction(ctx: ActionCtx, actionId: string) {
  const { data: claimed } = await ctx.db
    .from("cfo_actions")
    .update({ status: "executing", decided_by: ctx.userId, decided_at: new Date().toISOString() })
    .eq("id", actionId)
    .eq("status", "proposed")
    .select("*")
    .maybeSingle();
  if (!claimed)
    return { ok: false, error: "Action is not waiting for approval (already handled?)" };
  try {
    let out: Exec;
    if (claimed.kind === "reversal") {
      const { data: orig } = await ctx.db
        .from("cfo_actions")
        .select("*")
        .eq("id", claimed.params.action_id)
        .single();
      need(orig.status === "executed", "Original action is no longer executed");
      const res = await ACTION_KINDS[orig.kind].reverse!(ctx, orig);
      await ctx.db.from("cfo_actions").update({ status: "reversed" }).eq("id", orig.id);
      out = { result: res };
    } else {
      out = await ACTION_KINDS[claimed.kind].execute(ctx, claimed.params, claimed.id);
    }
    const after = (claimed.preview?.impact ?? []).map((i: any) => ({
      label: i.label,
      expected_after: i.after,
    }));
    await ctx.db
      .from("cfo_actions")
      .update({
        status: "executed",
        executed_at: new Date().toISOString(),
        result: { ...out.result, links: out.links ?? [] },
        before: claimed.preview?.impact ?? null,
        after,
      })
      .eq("id", actionId);
    return { ok: true, result: out.result, links: out.links ?? [] };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await ctx.db.from("cfo_actions").update({ status: "failed", error: msg }).eq("id", actionId);
    return { ok: false, error: msg };
  }
}

/** Tool definitions the model sees: one propose_* per kind + reversal. */
export const ACTION_TOOLS = [
  ...Object.entries(ACTION_KINDS).map(([kind, k]) => ({
    name: `propose_${kind}`,
    description: `PROPOSE (needs the owner's approval in chat; nothing changes until approved): ${k.describe}`,
    parameters: k.parameters,
  })),
  {
    name: "propose_reversal",
    description: "PROPOSE reversing an executed AI CFO action by its action id (needs approval).",
    parameters: {
      type: "object",
      properties: { action_id: { type: "string" } },
      required: ["action_id"],
    },
  },
];
