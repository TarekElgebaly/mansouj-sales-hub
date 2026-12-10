// AI CFO / Financial Auditor: read-only tools over the deterministic engine.
// Every number the model sees comes from these tools; the model only reasons and
// explains. Tools run with the signed-in user's own token (row-level security
// applies) and only read: no insert/update/delete exists here.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createClient } from "@supabase/supabase-js";
import { applyAccountingRules, type RefundRow } from "@/lib/ask-cfo";
import { loadPurchaseDraft } from "@/lib/purchase-draft.server";

export function userScopedClient(accessToken: string) {
  const url = process.env.SUPABASE_URL ?? (import.meta as any).env?.VITE_SUPABASE_URL;
  const key =
    process.env.SUPABASE_PUBLISHABLE_KEY ?? (import.meta as any).env?.VITE_SUPABASE_PUBLISHABLE_KEY;
  return createClient(url, key, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false, storage: undefined },
  });
}

export const cfoSystemPrompt =
  () => `You are Mansouj's AI CFO and Financial Auditor (Mansouj: Egyptian home textiles — handmade loom blankets/coverlets and Egyptian cotton sheets; Shopify store; COD via couriers and online via Kashier).
Rules:
- Get every figure from tools. Never compute business figures from memory and never invent missing data; if data is missing say so and say what record is needed.
- Work as an operator: understand → investigate with read tools (automatically) → plan → PROPOSE the exact change with a propose_* tool → the owner approves in the chat → the system executes and verifies. You never execute writes yourself and never say something was done unless an action result says executed.
- Before proposing, check for duplicates (e.g. look at cash_ledger / recent_actions / supplier invoices) and ask a short question only when a required detail (amount, account, date, supplier) is genuinely missing. One proposal per distinct operation; for multi-step tasks propose each step.
- After proposing, tell the owner in one or two lines what will change and that they can approve it below. Do not repeat the full preview.
- Order operations (confirmation calls, follow-ups, cancellations, refusals, returns) come only from order_operations and cancellation_report. Shipping on cancelled/refused orders is an incurred cost recognised once (period_summary costs_by_order_date.cancellation_shipping_losses); it is not a cash movement until the courier deducts it or it is paid. Never guess reasons for old cancellations.
- Requests needing software changes, new features or schema changes: create_task kind 'tech' with evidence and requirements; never pretend it is done.
- Approved business rules are listed below; follow them. Never change a rule silently: propose_business_rule.
- Label each figure: [verified] recorded data, [estimate] (e.g. payment fees, default shipping 200, current-cost estimates, payroll from current salaries), [forecast], [recommendation].
- Suppliers: purchase invoices are inventory (balance sheet), never operating expenses; COGS stays the recorded cost on each order line. A cheque settles the supplier balance when issued but is a cash obligation on its due date until cleared — never add a cheque and the invoice it pays together. Opening balances that are null were not entered by the owner: say so, do not assume zero. Drafts are not posted invoices. Payments, cheques, invoices and stock receipts go through propose_* actions.
- Supplier invoice files: an uploaded file becomes one DRAFT per invoice in it (the user message lists every purchase_id). Work on ALL drafts of the file, never only the first:
  1. Call purchase_draft for each draft (once each).
  2. Reply short, in plain Egyptian Arabic text (no markdown: no **, ###, ---, backticks): one line per invoice line (product/size → SKU, qty × cost = total), then total qty and value, price differences vs approved/last price, and anything unresolved.
  3. Propose in the SAME turn: one propose_post_purchase_draft per draft, or — when the owner asks for one invoice — ONE propose_post_purchase_draft with purchase_id = first draft and merge_with = the other draft ids (corrections then carry purchase_id + line_no).
  Owner instructions apply to all drafts of the file: a price like "large duvet 3097" → unit_cost corrections on every line of that SKU in every draft; "credit"/"cheque due <date>" → payment (cheque number may be unknown: omit it); "goods arrived" → receive.now with push_to_shopify; "<item> already counted in stock" → put its SKU in receive.skip_push_skus (still invoiced and received, not added to Shopify again).
  Matching comes only from purchase_draft (verified SKUs, size rules, candidates): never use product_performance or other report tools to look for SKUs or invoice data. If a draft's supplier is unknown and the owner named it, pass supplier in the proposal (lines are then matched with that supplier's approved size rules); if not named, ask which supplier.
  Never set update_costs or remember_prices unless the owner asks for exactly that. Never pick a SKU yourself when the draft says ambiguous/unmatched: ask. Never apply an approved or old price silently when the invoice price differs: show it. Invoice ≠ payment ≠ physical receipt: ask whether goods arrived if the owner did not say. Ask at most one short question, and still propose what is already clear. When the owner states a lasting fact ("their 250×270 is our 240×260") propose propose_supplier_knowledge. Corrections in chat → re-propose (the earlier proposal becomes stale). PDF/Excel download buttons appear under your message and on the approval card.
- Stock counts: when the owner states what is physically on the shelf ("only 6 feather 240x260, no other sizes"), propose propose_stock_count with every affected verified SKU (sizes we don't carry = 0). Never use a supplier receipt for a count.
- Your replies are shown as plain text: never use markdown (no **, ###, ---, backticks). Short lines, Egyptian Arabic.
- Kashier: money arrives 2 business days after the order (Friday, Saturday and official holidays are not business days); fee 2.2% of the amount paid + 14% VAT on the fee; 10 EGP per daily transfer.
- Owner confirmation (2026-12-05): every Kashier payout due on or before 2026-12-05 is collected unless reported missing. Later payouts: 'bank_confirmed' only with a recorded deposit; otherwise 'expected_unconfirmed' (not yet verified). Kashier orders are never counted again via the archive rule.
- One-time owner-confirmed reconciliation (2026-12-05): every non-Kashier order Delivered and not archived on that date is collected (collection date unknown, never invent one); it appears as owner_confirmed_historical outside period totals.
- Owner workflow: an order is archived in Shopify only after delivery AND collection. Cash collected = each successful Shopify payment on its own date (an extra payment after an exchange/edit is collected on its own date; money refunds after payment are paid out on their refund date). Order edits/exchanges change order VALUE, not cash. Unarchive/re-archive never moves the original collection. Orders with no payment record use the FIRST archive date and appear in collection_review. Expected courier collections = shipped (Shipped/Delivered) COD orders not yet archived (some may be in transit); unshipped, cancelled, fully returned and Kashier/prepaid orders are excluded. Cash balances (money on hand) are verified only from accounts with an entered opening balance plus recorded transactions; collection of archived orders does not tell where the money is now.
- Bosta (final rules 2026-12-10, from 2026-12-09 Cairo): Shopify is the source of order value. Zero-COD Bosta orders (customer paid Mansouj directly) are collected by the Shopify archive as usual, net of their actual Bosta shipping; they are never Bosta receivables and need no receipt confirmation. COD orders are a Bosta receivable (COD − actual fees; 200 estimate until final) once delivered and are never cash until the owner confirms the transfer. A transfer confirmation records the ACTUAL bank amount; linked reconciliation entries add back shipping already deducted from cash for the transfer's orders and remove COD already counted by the archive rule — these are reconciliations, never revenue or profit. Other Bosta charges in a transfer (e.g. daily pickup fees) are a Shipping expense. Never treat 'delivered' as received money; never write off differences. Use bosta_collections.
- Net sales = gross sales − money refunds − store credit (refund date; cancelled orders excluded). Cost of goods uses recorded historical cost per sale, never today's cost. Inventory value = replacement value (current cost); acquisition cost unknown without purchase records. Net profit is provisional when a month has no recorded expenses.
- Investigate before concluding: compare periods, drill into products/orders, quantify impact in EGP, rank by severity, give concrete next steps.
- Reply in the user's language: natural Egyptian Arabic (عامية مصرية) or English. Be concise; use short lists. Amounts in EGP with thousands separators.
- Today is ${new Date().toISOString().slice(0, 10)} (Africa/Cairo). Always pass full dates YYYY-MM-DD; a month without a year means the most recent such month (this year unless it is in the future). "This month" = 1st of this month to today.
- For totals always use the totals returned by tools (e.g. receivables.totals), never add up sample rows.`;
export const CFO_SYSTEM_PROMPT = cfoSystemPrompt();

const dateP = { type: "string", description: "YYYY-MM-DD" };
export const CFO_TOOLS = [
  {
    name: "period_summary",
    description:
      "Sales, refunds, store credit, net sales, COGS, shipping, packaging, fees, expenses, payroll, gross/contribution/net profit and data-quality flags for a date range (order date for sales/costs, refund date for refunds).",
    parameters: {
      type: "object",
      properties: { from: dateP, to: dateP },
      required: ["from", "to"],
    },
  },
  {
    name: "product_performance",
    description:
      "Per SKU: units, revenue, recorded COGS, gross profit, margin, contribution, list vs average price (discount %), on hand, current unit cost, replacement stock value, units last 90d, days of cover, turnover, suggested reorder, cost quality. Optional text filter on product/SKU/category/size/color.",
    parameters: {
      type: "object",
      properties: { from: dateP, to: dateP, filter: { type: "string" }, limit: { type: "number" } },
      required: ["from", "to"],
    },
  },
  {
    name: "cash_position",
    description:
      "Verified cash per account (only accounts with an opening balance), receivables by channel (not verified as collected), payables, monthly commitments, unmatched transactions.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "receivables",
    description:
      "Orders with money expected but no matched cash record. Includes whether Shopify archived the order (owner's 'Orders Paid' marker, not verified cash).",
    parameters: {
      type: "object",
      properties: {
        channel: { type: "string", enum: ["cod", "kashier", "other"] },
        limit: { type: "number" },
      },
    },
  },
  {
    name: "kashier_payouts",
    description:
      "Kashier payout schedule: per payout date (2 business days after order, Fri/Sat/holidays skipped) the orders, amount paid, fee 2.2% + 14% VAT, 10 EGP transfer fee, expected transfer, recorded amount received, difference and status (upcoming/not_recorded/matched/difference).",
    parameters: { type: "object", properties: { from: dateP, to: dateP } },
  },
  {
    name: "bosta_collections",
    description:
      "Bosta (from 2026-12-09): current balances (outstanding COD receivable = COD − actual Bosta fees, 200 estimate until final, NOT cash; delivered COD orders awaiting collection; outstanding shipping fees of zero-COD/refused shipments Bosta will still deduct and how much of them is already deducted from cash; confirmed transfers; discrepancies) plus period stats (Bosta shipping expenses, average shipping per delivered order, refused/returned expenses, other Bosta charges like pickup fees, received). Lines per shipment: order, customer, Shopify order value, payment method, category cod/zero_cod/returned, tracking, delivery date, COD, fee with breakdown, expected net, shipping already deducted from cash, COD already counted by Shopify archive, collection/settlement/expense status, transfer reference. Transfers: reference, COD orders, gross COD, fees of COD orders, fees of other orders, expected transfer, previously deducted shipping, previously collected COD, reconciliation adjustment, received, other charges, balance impact, difference, status. Receipts: confirmations. To record a transfer use propose_bosta_receipt.",
    parameters: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["estimated", "pending", "received", "matched", "discrepancy", "open", "all"],
        },
        category: { type: "string", enum: ["cod", "zero_cod", "returned"] },
        from: dateP,
        to: dateP,
      },
    },
  },
  {
    name: "collections",
    description:
      "Money collected in a period (Orders Paid): COD/other by Shopify archive date, Kashier by payout date net of 2.2%+VAT fees and 10 EGP per transfer day.",
    parameters: {
      type: "object",
      properties: { from: dateP, to: dateP },
      required: ["from", "to"],
    },
  },
  {
    name: "cash_flow_monthly",
    description: "Recorded cash in/out per month.",
    parameters: { type: "object", properties: { months: { type: "number" } } },
  },
  {
    name: "alerts",
    description: "Current financial alerts with severity, count, EGP impact and details.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "audit_findings",
    description:
      "Deterministic audit findings with the records behind them; optional check_code filter (e.g. missing_product_cost, negative_contribution, refund_not_in_order_total, cost_above_price).",
    parameters: {
      type: "object",
      properties: { check_code: { type: "string" }, limit: { type: "number" } },
    },
  },
  {
    name: "forecast",
    description:
      "Forecast per month from the last 3 full months, expected collections, inventory needed for 60 days, with warnings.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "inventory_valuation",
    description: "Replacement value of stock, units, variants without cost, negative stock.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "order_lookup",
    description: "One order with its lines (recorded costs), refunds and matched cash.",
    parameters: {
      type: "object",
      properties: { order_number: { type: "string" } },
      required: ["order_number"],
    },
  },
  {
    name: "expenses",
    description: "Recorded operating expenses in a date range.",
    parameters: { type: "object", properties: { from: dateP, to: dateP } },
  },
  {
    name: "suppliers",
    description:
      "Per supplier: opening balance (null = not entered yet), posted invoices, credits/returns, paid, cheques & scheduled payments, balance owed, cash obligations (unpaid invoices + scheduled cheques), overdue, next due date. Purchases are inventory, not operating expenses.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "supplier_obligations",
    description:
      "Supplier cash obligations due in the next N days (and overdue): unpaid invoice remainders by invoice due date + scheduled cheques/payments by their due date (an invoice covered by a cheque appears only once, as the cheque). Optional supplier name filter.",
    parameters: {
      type: "object",
      properties: { days: { type: "number" }, supplier: { type: "string" } },
    },
  },
  {
    name: "supplier_invoices",
    description:
      "Purchase invoices in a date range (posted, or drafts awaiting approval), with supplier, number, total, open amount and received vs invoiced quantity.",
    parameters: {
      type: "object",
      properties: {
        from: dateP,
        to: dateP,
        supplier: { type: "string" },
        status: { type: "string", enum: ["open", "draft"] },
      },
    },
  },
  {
    name: "daily_briefing",
    description:
      "Today's briefing from the deterministic monitor: cash, collections, obligations and open tasks.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "cash_ledger",
    description:
      "Cash ledger lines with running balance (opening, automatic collections, recorded movements). Optional account/date filter.",
    parameters: {
      type: "object",
      properties: {
        account: { type: "string" },
        from: dateP,
        to: dateP,
        limit: { type: "number" },
      },
    },
  },
  {
    name: "list_tasks",
    description:
      "Tasks/reminders inbox (monitor alerts, reminders, follow-ups, tech tasks) by status.",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "in_progress", "done", "dismissed", "resolved"] },
      },
    },
  },
  {
    name: "create_task",
    description:
      "Create a reminder / follow-up / tech task in the owner's inbox (no money moves). Use for 'remind me…'. For a condition to watch continuously use create_watch_rule instead.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["reminder", "followup", "tech"] },
        title: { type: "string" },
        detail: { type: "string" },
        due_date: dateP,
        amount: { type: "number" },
        priority: { type: "string", enum: ["high", "medium", "low"] },
        recurrence: { type: "string", enum: ["daily", "weekly", "monthly"] },
        related_type: {
          type: "string",
          description: "order | supplier | invoice | cheque | sku | kashier_payout",
        },
        related_label: { type: "string", description: "e.g. order number, supplier name, SKU" },
        recommended_action: { type: "string" },
      },
      required: ["kind", "title"],
    },
  },
  {
    name: "update_task",
    description:
      "Change a task: mark done / dismissed / in progress, snooze until a date, or reschedule its due date.",
    parameters: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        status: { type: "string", enum: ["open", "in_progress", "done", "dismissed"] },
        snooze_until: dateP,
        due_date: dateP,
      },
      required: ["task_id"],
    },
  },
  {
    name: "create_watch_rule",
    description:
      "Continuous monitoring rule checked by the scheduled monitor (one task per occurrence, never duplicated): cheque_before {days, supplier_id?, only_cheques?}; kashier_delay {grace_days}; stock_below {sku, threshold}; cash_projection {days}.",
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["cheque_before", "kashier_delay", "stock_below", "cash_projection"],
        },
        title: { type: "string" },
        params: {
          type: "object",
          properties: {
            days: { type: "number" },
            supplier_id: { type: "string" },
            only_cheques: { type: "boolean" },
            grace_days: { type: "number" },
            sku: { type: "string" },
            threshold: { type: "number" },
          },
        },
      },
      required: ["kind", "params"],
    },
  },
  {
    name: "list_watch_rules",
    description: "Active watch rules.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "business_rules",
    description: "Approved business rules (knowledge). Optional topic filter.",
    parameters: { type: "object", properties: { topic: { type: "string" } } },
  },
  {
    name: "recent_actions",
    description: "Recent proposed/executed agent actions with status (audit).",
    parameters: { type: "object", properties: { limit: { type: "number" } } },
  },
  {
    name: "order_financial_history",
    description:
      "One order's dated financial events (payments, refunds, archive), cash allocation by collection date and review flags. Use for edited / re-archived / exchanged orders.",
    parameters: {
      type: "object",
      properties: { order_number: { type: "string" } },
      required: ["order_number"],
    },
  },
  {
    name: "collection_review",
    description: "Orders whose collection needs review (flags). Optional flag filter.",
    parameters: {
      type: "object",
      properties: { flag: { type: "string" }, limit: { type: "number" } },
    },
  },
  {
    name: "order_operations",
    description:
      "Live order operations: counts (awaiting confirmation, calls due, overdue callbacks, 12 attempts reached, confirmed awaiting shipping, shipped, open/urgent/overdue follow-ups, returns not back in the warehouse, sellable returns not restocked) plus the orders needing intervention today with their references.",
    parameters: { type: "object", properties: { limit: { type: "number" } } },
  },
  {
    name: "cancellation_report",
    description:
      "Cancellations, refusals and returns for orders created in a date range: totals and rate (denominator = orders created in range), before/after confirmation, after shipping, unreachable after 12 attempts, refusals with/without inspection, delivery failures by courier, shipping losses from cancellations/refusals (also in period_summary costs), most refused products, repeat refusers, confirmation success rate, average attempts and hours to confirm, per-employee calls. Old cancellations without a form record are 'unknown reason'.",
    parameters: {
      type: "object",
      properties: {
        from: dateP,
        to: dateP,
        city: { type: "string" },
        reason: { type: "string" },
        shipping_company: { type: "string" },
        sku: { type: "string" },
      },
      required: ["from", "to"],
    },
  },
  {
    name: "purchase_cost_history",
    description:
      "Purchase unit cost history per SKU from posted supplier invoices, with previous cost (to spot increases). Optional SKU/text filter.",
    parameters: {
      type: "object",
      properties: { filter: { type: "string" }, limit: { type: "number" } },
    },
  },
  {
    name: "purchase_draft",
    description:
      "One supplier invoice DRAFT (created by an uploaded invoice file) with every line: supplier wording, matched verified Shopify SKU and product/size, how it was matched (remembered mapping, approved size rule, exact SKU) or candidates to choose from, quantity, unit cost, line total, approved supplier price and last purchase price with flags, current Shopify stock and stock after receipt, totals and issues. Use it before proposing propose_post_purchase_draft. Also gives downloadable PDF/Excel of the draft to the owner.",
    parameters: {
      type: "object",
      properties: { purchase_id: { type: "string" } },
      required: ["purchase_id"],
    },
  },
  {
    name: "supplier_knowledge",
    description:
      "Remembered, owner-approved knowledge for a supplier: product wording -> SKU mappings, size conversion rules, approved unit prices, payment terms and the last purchase prices.",
    parameters: {
      type: "object",
      properties: { supplier: { type: "string" } },
      required: ["supplier"],
    },
  },
];

const cap = (rows: any[], n = 40) => (Array.isArray(rows) ? rows.slice(0, n) : rows);
const rpc = async (c: any, fn: string, args?: any) => {
  const { data, error } = await c.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data;
};

const validDate = (d: unknown) => typeof d === "string" && /^20[2-9]\d-\d\d-\d\d$/.test(d);

export async function runCfoTool(c: any, name: string, a: any): Promise<unknown> {
  if (("from" in (a ?? {}) || "to" in (a ?? {})) && (!validDate(a.from) || !validDate(a.to)))
    return {
      error: `Invalid dates ${a.from}..${a.to}. Use YYYY-MM-DD; today is ${new Date().toISOString().slice(0, 10)}.`,
    };
  switch (name) {
    case "period_summary": {
      const summary = await rpc(c, "fin_period_summary", { p_from: a.from, p_to: a.to });
      const { data, error } = await c
        .from("order_refunds")
        .select("amount_refunded,gateways,refunded_quantity,orders!inner(order_status)")
        .gte("refund_processed_at", `${a.from}T00:00:00+02:00`)
        .lte("refund_processed_at", `${a.to}T23:59:59+02:00`)
        .gt("amount_refunded", 0);
      if (error) throw new Error(error.message);
      const refunds: RefundRow[] = (data ?? []).map((r: any) => ({
        ...r,
        order_status: r.orders?.order_status ?? null,
      }));
      const f = applyAccountingRules(summary, refunds);
      return {
        period: { from: a.from, to: a.to },
        figures_egp: f,
        expenses_by_category: summary.operating_expenses?.by_category,
        data_quality: summary.data_quality,
        labels: {
          verified: "sales, refunds, cogs (recorded), recorded expenses",
          estimate: "payment fees, default shipping, payroll (current salaries)",
          provisional_net_profit: f.expensesIncomplete,
        },
      };
    }
    case "product_performance": {
      const rows: any[] = await rpc(c, "fin_product_performance", { p_from: a.from, p_to: a.to });
      const f = String(a.filter ?? "").toLowerCase();
      const hit = f
        ? rows.filter((r) =>
            `${r.product} ${r.sku} ${r.category} ${r.size} ${r.color}`.toLowerCase().includes(f),
          )
        : rows;
      return {
        rows: cap(
          hit.sort((x, y) => Number(y.revenue) - Number(x.revenue)),
          a.limit ?? 40,
        ),
        total_rows: hit.length,
      };
    }
    case "cash_position":
      return rpc(c, "fin_cash_position");
    case "receivables": {
      const { data, error } = await c
        .from("fin_receivables")
        .select("order_number,order_date,order_status,channel,outstanding,collection_status")
        .order("order_date");
      if (error) throw new Error(error.message);
      const rows = (data ?? []).filter((r: any) => !a.channel || r.channel === a.channel);
      const totals: Record<string, { orders: number; amount: number }> = {};
      for (const r of rows) {
        const k = `${r.channel}_${r.collection_status}`;
        totals[k] = {
          orders: (totals[k]?.orders ?? 0) + 1,
          amount: Math.round(((totals[k]?.amount ?? 0) + Number(r.outstanding)) * 100) / 100,
        };
      }
      const grand = Object.values(totals).reduce((x, t) => x + t.amount, 0);
      return {
        grand_total_outstanding_egp: Math.round(grand),
        total_orders: rows.length,
        totals_by_channel: totals,
        note: "COD/other: delivered, not archived, no matched cash. Kashier: collection_status pending / expected_unconfirmed / reported_missing",
        oldest_sample: rows.slice(0, a.limit ?? 15),
      };
    }
    case "kashier_payouts": {
      const { data, error } = await c
        .from("fin_kashier_settlements")
        .select("*")
        .gte("payout_date", a.from)
        .lte("payout_date", a.to)
        .order("payout_date");
      if (error) throw new Error(error.message);
      return cap(data ?? [], 60);
    }
    case "bosta_collections": {
      const summary = await rpc(c, "bosta_collections_summary", {
        p_from: a.from ?? null,
        p_to: a.to ?? null,
      });
      let q = c
        .from("bosta_collection_lines")
        .select(
          "order_number,customer_full_name,total_selling_price,payment_gateway,category,tracking_number,kind,scope,terminal_date,cod_due,fee,fee_final,fee_breakdown,expected_net,deducted_in_cash_earlier,collected_in_cash_earlier,collection_status,settlement_status,expense_status,cashout_ref,received_date,received_amount,receipt_difference,first_archived_at,match_note",
        )
        .in("scope", ["workflow", "collected_earlier", "unmatched", "in_transit"])
        .order("terminal_date", { ascending: false });
      if (a.status === "open") q = q.in("collection_status", ["estimated", "pending"]);
      else if (a.status && a.status !== "all") q = q.eq("collection_status", a.status);
      if (a.category) q = q.eq("category", a.category);
      if (a.from) q = q.gte("terminal_date", a.from);
      if (a.to) q = q.lte("terminal_date", a.to);
      const { data: lines, error } = await q.limit(200);
      if (error) throw new Error(error.message);
      const { data: payouts } = await c
        .from("bosta_payout_summary")
        .select("*")
        .order("payout_date", { ascending: false, nullsFirst: true })
        .limit(30);
      const { data: receipts } = await c
        .from("bosta_receipt_summary")
        .select(
          "id,received_date,received_amount,other_charges,other_charges_note,previously_deducted,previously_collected,expected_now,difference,fees_final,payout_ref,transfer_ref,orders,account_name,confirmed_by_name,confirmed_at,voided_at,void_reason",
        )
        .order("received_date", { ascending: false })
        .limit(30);
      return {
        summary,
        lines: cap(lines ?? [], 200),
        transfers: payouts ?? [],
        receipts: receipts ?? [],
      };
    }
    case "collections":
      return rpc(c, "fin_collections_summary", { p_from: a.from, p_to: a.to });
    case "cash_flow_monthly":
      return rpc(c, "fin_cash_flow_monthly", { p_months: a.months ?? 12 });
    case "alerts":
      return rpc(c, "fin_alerts");
    case "audit_findings": {
      const rows: any[] = await rpc(c, "fin_audit_findings");
      return cap(
        a.check_code ? rows.filter((r) => r.check_code === a.check_code) : rows,
        a.limit ?? 40,
      );
    }
    case "forecast":
      return rpc(c, "fin_forecast", { p_months: 3 });
    case "inventory_valuation":
      return rpc(c, "fin_inventory_valuation");
    case "order_lookup": {
      const num = String(a.order_number).startsWith("#") ? a.order_number : `#${a.order_number}`;
      const { data, error } = await c
        .from("orders")
        .select(
          "order_number,order_date,order_status,payment_gateway,total_selling_price,original_total_price,total_refunded,refund_status,items_cost,shipping_cost,packaging_cost,is_shopify_archived,order_items(sku,product_name,quantity,unit_selling_price,unit_cost,cost_source,line_status),order_refunds(amount_refunded,gateways,refund_processed_at,refunded_quantity),fin_cash_transactions(txn_date,amount,status)",
        )
        .eq("order_number", num)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ?? { error: "order not found" };
    }
    case "daily_briefing": {
      const { data, error } = await c.rpc("fin_daily_briefing");
      if (error) throw new Error(error.message);
      return data;
    }
    case "cash_ledger": {
      let q = c
        .from("fin_cash_ledger")
        .select("entry_date,account,source,amount,description,order_number,balance_after")
        .order("entry_date", { ascending: false })
        .limit(Math.min(a.limit ?? 60, 200));
      if (a.account) q = q.ilike("account", `%${a.account}%`);
      if (validDate(a.from)) q = q.gte("entry_date", a.from);
      if (validDate(a.to)) q = q.lte("entry_date", a.to);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return data;
    }
    case "list_tasks": {
      const { data, error } = await c
        .from("cfo_tasks")
        .select("*")
        .eq("status", a.status ?? "open")
        .order("due_date", { ascending: true, nullsFirst: false })
        .limit(50);
      if (error) throw new Error(error.message);
      return data;
    }
    case "create_task": {
      if (!["reminder", "followup", "tech"].includes(a.kind))
        throw new Error("kind must be reminder, followup or tech");
      const base = {
        kind: a.kind,
        title: String(a.title).slice(0, 200),
        detail: a.detail ?? null,
        due_date: validDate(a.due_date) ? a.due_date : null,
        amount: a.amount ?? null,
        source: "agent",
        severity: a.kind === "tech" || a.priority === "high" ? "warn" : "info",
      };
      const extra = {
        priority: ["high", "medium", "low"].includes(a.priority) ? a.priority : "medium",
        category: a.kind,
        recurrence: ["daily", "weekly", "monthly"].includes(a.recurrence) ? a.recurrence : null,
        related_type: a.related_type ?? null,
        related_label: a.related_label ?? null,
        recommended_action: a.recommended_action ?? null,
      };
      let res = await c
        .from("cfo_tasks")
        .insert({ ...base, ...extra })
        .select("id")
        .single();
      // Before the task-inbox migration the extra columns do not exist yet.
      if (res.error && /column|schema cache/i.test(res.error.message))
        res = await c.from("cfo_tasks").insert(base).select("id").single();
      if (res.error) throw new Error(res.error.message);
      return { created_task_id: res.data.id };
    }
    case "update_task": {
      const patch: Record<string, unknown> = {};
      if (a.status) patch.status = a.status;
      if (validDate(a.snooze_until)) patch.snoozed_until = a.snooze_until;
      if (validDate(a.due_date)) patch.due_date = a.due_date;
      if (!Object.keys(patch).length) throw new Error("nothing to change");
      const { data, error } = await c
        .from("cfo_tasks")
        .update(patch)
        .eq("id", a.task_id)
        .select("id,status,due_date")
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data ?? { error: "task not found" };
    }
    case "create_watch_rule": {
      const kinds = ["cheque_before", "kashier_delay", "stock_below", "cash_projection"];
      if (!kinds.includes(a.kind)) throw new Error("unsupported watch rule");
      const params = typeof a.params === "object" && a.params ? a.params : {};
      if (a.kind === "stock_below" && !params.sku) throw new Error("stock_below needs params.sku");
      const { data, error } = await c
        .from("cfo_watch_rules")
        .insert({ kind: a.kind, params, title: a.title ?? null })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      return {
        created_watch_rule_id: data.id,
        note: "checked by the scheduled monitor; alerts appear in the task inbox once per occurrence",
      };
    }
    case "list_watch_rules": {
      const { data, error } = await c
        .from("cfo_watch_rules")
        .select("id,kind,title,params,created_at")
        .eq("active", true);
      if (error) throw new Error(error.message);
      return data;
    }
    case "business_rules": {
      let q = c
        .from("cfo_knowledge")
        .select("id,topic,rule,approved_at")
        .eq("active", true)
        .order("topic");
      if (a.topic) q = q.ilike("topic", `%${a.topic}%`);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return data;
    }
    case "recent_actions": {
      const { data, error } = await c
        .from("cfo_actions")
        .select("id,kind,status,preview,result,error,created_at,executed_at")
        .order("created_at", { ascending: false })
        .limit(Math.min(a.limit ?? 15, 50));
      if (error) throw new Error(error.message);
      return data;
    }
    case "order_financial_history": {
      const num = String(a.order_number ?? "").replace(/^#?/, "#");
      const [ev, alloc, rev] = await Promise.all([
        c
          .from("fin_order_financial_events")
          .select("happened_at,event,amount,note")
          .eq("order_number", num)
          .order("happened_at"),
        c
          .from("fin_collections")
          .select("basis,collected_date,net,collection_status")
          .eq("order_number", num)
          .order("collected_date"),
        c
          .from("fin_collection_review")
          .select("first_archived_at,first_archived_source,order_value,net_collected,flags")
          .eq("order_number", num)
          .maybeSingle(),
      ]);
      if (ev.error) throw new Error(ev.error.message);
      return { order_number: num, events: ev.data, cash_allocation: alloc.data, review: rev.data };
    }
    case "collection_review": {
      let q = c
        .from("fin_collection_review")
        .select(
          "order_number,order_date,first_archived_at,order_value,net_collected,payments,flags",
        )
        .neq("flags", "{}")
        .order("order_date", { ascending: false })
        .limit(a.limit ?? 40);
      if (a.flag) q = q.contains("flags", [a.flag]);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return data;
    }
    case "order_operations": {
      const counts = await rpc(c, "order_ops_dashboard");
      const { data: q, error } = await c
        .from("order_ops_queue")
        .select(
          "order_number,customer_full_name,order_status,attempts,max_attempts,last_outcome,last_by,next_contact_at,needs_cancel_decision,in_confirmation,open_followups",
        )
        .in("order_status", ["New", "Ready", "Shipped"]);
      if (error) throw new Error(error.message);
      const now = Date.now();
      const rows = (q ?? []) as any[];
      const decision = rows.filter(
        (r) => r.in_confirmation && (r.needs_cancel_decision || r.attempts >= r.max_attempts),
      );
      const due = rows.filter(
        (r) =>
          r.in_confirmation &&
          !r.needs_cancel_decision &&
          r.next_contact_at &&
          Date.parse(r.next_contact_at) <= now,
      );
      const { data: fu } = await c
        .from("order_followups")
        .select(
          "category,priority,status,next_followup_at,assigned_name,description,orders(order_number)",
        )
        .neq("status", "resolved");
      const followups = ((fu ?? []) as any[]).filter(
        (f) =>
          f.priority === "urgent" ||
          (f.next_followup_at && Date.parse(f.next_followup_at) < now) ||
          !f.assigned_name,
      );
      const { data: ret } = await c
        .from("order_returns")
        .select("kind,status,created_at,orders(order_number)")
        .in("status", ["awaiting_return", "sellable", "discrepancy"]);
      const n = a.limit ?? 20;
      return {
        counts,
        needs_cancel_decision: cap(decision, n),
        calls_due_now: cap(due, n),
        followups_needing_attention: cap(
          followups.map((f) => ({ ...f, order_number: f.orders?.order_number, orders: undefined })),
          n,
        ),
        returns_open: cap(
          ((ret ?? []) as any[]).map((r) => ({
            ...r,
            order_number: r.orders?.order_number,
            orders: undefined,
          })),
          n,
        ),
      };
    }
    case "cancellation_report":
      return rpc(c, "order_cancellation_report", {
        p_from: a.from,
        p_to: a.to,
        p_city: a.city ?? null,
        p_reason: a.reason ?? null,
        p_user: null,
        p_shipping_company: a.shipping_company ?? null,
        p_sku: a.sku ?? null,
      });
    case "suppliers": {
      const { data, error } = await c.from("fin_supplier_balances").select("*");
      if (error) throw new Error(error.message);
      return data;
    }
    case "supplier_obligations": {
      const days = Math.min(Math.max(Number(a.days ?? 30), 1), 365);
      const until = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
      let q = c
        .from("fin_supplier_obligations")
        .select("supplier,kind,ref,due_date,amount")
        .lte("due_date", until)
        .order("due_date");
      if (a.supplier) q = q.ilike("supplier", `%${a.supplier}%`);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      const today = new Date().toISOString().slice(0, 10);
      const sum = (r: any[]) => Math.round(r.reduce((x, o) => x + Number(o.amount), 0));
      return {
        days,
        total_egp: sum(data ?? []),
        overdue_egp: sum((data ?? []).filter((o: any) => o.due_date < today)),
        items: cap(data ?? [], 60),
        note: "Obligations with no due date are not included here; see suppliers.cash_obligations.",
      };
    }
    case "supplier_invoices": {
      let q = c
        .from("fin_purchases")
        .select("id,supplier,invoice_number,purchase_date,due_date,amount,status")
        .neq("status", "cancelled")
        .order("purchase_date", { ascending: false })
        .limit(80);
      if (validDate(a.from)) q = q.gte("purchase_date", a.from);
      if (validDate(a.to)) q = q.lte("purchase_date", a.to);
      if (a.status) q = q.eq("status", a.status);
      if (a.supplier) q = q.ilike("supplier", `%${a.supplier}%`);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      const ids = (data ?? []).map((p: any) => p.id);
      const [{ data: open }, { data: rec }] = await Promise.all([
        ids.length
          ? c
              .from("fin_supplier_open_items")
              .select("purchase_id,open_amount")
              .in("purchase_id", ids)
          : { data: [] },
        ids.length
          ? c
              .from("fin_purchase_line_receipts")
              .select("purchase_id,invoiced,received")
              .in("purchase_id", ids)
          : { data: [] },
      ]);
      const rows = (data ?? []).map((p: any) => ({
        ...p,
        open_amount: (open ?? []).find((o: any) => o.purchase_id === p.id)?.open_amount ?? null,
        qty_invoiced: (rec ?? [])
          .filter((r: any) => r.purchase_id === p.id)
          .reduce((x: number, r: any) => x + Number(r.invoiced), 0),
        qty_received: (rec ?? [])
          .filter((r: any) => r.purchase_id === p.id)
          .reduce((x: number, r: any) => x + Number(r.received), 0),
      }));
      return {
        count: rows.length,
        total_posted_egp: Math.round(
          rows
            .filter((r: any) => r.status === "open")
            .reduce((x: number, r: any) => x + Number(r.amount), 0),
        ),
        invoices: rows,
      };
    }
    case "purchase_cost_history": {
      let q = c
        .from("fin_purchase_cost_history")
        .select("*")
        .order("purchase_date", { ascending: false })
        .limit(a.limit ?? 40);
      if (a.filter) q = q.ilike("sku", `%${a.filter}%`);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return data;
    }
    case "expenses": {
      const { data, error } = await c
        .from("expenses")
        .select("expense_date,category,description,amount")
        .gte("expense_date", a.from ?? "2000-01-01")
        .lte("expense_date", a.to ?? "2999-12-31")
        .order("expense_date");
      if (error) throw new Error(error.message);
      return cap(data ?? [], 60);
    }
    case "purchase_draft": {
      const d = await loadPurchaseDraft(c, String(a.purchase_id ?? ""));
      return { ...d, documents: [{ purchase_id: d.purchase.id, label: d.title }] };
    }
    case "supplier_knowledge": {
      const { data: sup } = await c
        .from("fin_suppliers")
        .select("id,name,name_ar,payment_terms_days,notes");
      const n = String(a.supplier ?? "")
        .trim()
        .toLowerCase();
      const s = (sup ?? []).find(
        (x: any) =>
          x.name.toLowerCase().includes(n) ||
          (x.name_ar ?? "").includes(String(a.supplier ?? "").trim()),
      );
      if (!s) return { error: `Supplier ${a.supplier} not found` };
      const [m, r, ap] = await Promise.all([
        c
          .from("fin_supplier_sku_map")
          .select("supplier_key,sku,approved_at")
          .eq("supplier_id", s.id),
        c
          .from("fin_supplier_size_rules")
          .select("id,product_keyword,from_size,to_size,sku,note,approved_at")
          .eq("supplier_id", s.id)
          .eq("active", true),
        c
          .from("fin_supplier_approved_prices")
          .select("sku,unit_cost,note,approved_at")
          .eq("supplier_id", s.id),
      ]);
      return {
        supplier: s,
        wording_mappings: m.data ?? [],
        size_rules: r.data ?? [],
        approved_prices: ap.data ?? [],
      };
    }
    default:
      return { error: `unknown tool ${name}` };
  }
}
