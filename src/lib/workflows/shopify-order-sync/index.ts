import { createWorkflow } from "@lovable.dev/workflows-sdk";
import {
  runFinanceMonitor,
  runPaymentsBackfill,
  runPayrollSnapshot,
  runBostaSyncStep,
  runBostaCollectionsStep,
  runScheduledIncrementalSync,
  runCustomerGrowthStep,
} from "./run-incremental-sync";

export const shopifyOrderSync = createWorkflow({
  id: "shopify-order-sync",
  version: "v1",
  description: "Pulls recently changed Shopify orders into the app every 30 minutes.",
}).handler(async (ctx) => {
  const sync = await ctx.step("sync-recent-orders", () => runScheduledIncrementalSync(), {
    timeout: 300000,
    meta: {
      title: "Sync recent Shopify orders",
      description: `Runs the same sync as the "Sync Recent Orders" button, without anyone pressing it.
- Reads only orders Shopify changed since the last saved checkpoint, plus a 5-minute overlap.
- Retries orders that failed in earlier runs before reading new ones.
- Does nothing when another order sync is already running.
- Updates existing orders in place, so no order is duplicated.
- Marks the run as failed when Shopify or the sync returns an error; the next run 30 minutes later picks up from the same checkpoint.`,
    },
  });
  await ctx.step("payroll-snapshot", () => runPayrollSnapshot(), {
    timeout: 60000,
    meta: {
      title: "Lock sales-based salaries",
      description: `Refreshes this month's sales-based salaries (Karim: 3.5% of last month's delivered sales) until day 10 (Cairo), then locks them from day 11. One database call; never fails the order sync.`,
    },
  });
  await ctx.step("payments-backfill", () => runPaymentsBackfill(), {
    timeout: 240000,
    meta: {
      title: "Read payment history of archived orders",
      description: `One-time catch-up, up to 300 orders per run: stores Shopify payment transactions and archive/unarchive events for archived orders that were never read, so collections use real payment dates. Does nothing once every order is read; never fails the order sync.`,
    },
  });
  await ctx.step("finance-monitor", () => runFinanceMonitor(), {
    timeout: 60000,
    meta: {
      title: "Finance monitoring checks",
      description: `Deterministic checks (no AI): supplier cheques due/overdue, Kashier payouts not received, cash shortage vs 7-day obligations, missing costs and other engine alerts, out-of-stock items that sell, unusual expenses, collections needing review, Shopify sync failures. Updates the AI CFO task inbox; never fails the order sync.`,
    },
  });
  await ctx.step("bosta-shipping-cost", () => runBostaSyncStep(), {
    timeout: 240000,
    meta: {
      title: "Bosta shipping cost sync",
      description: `Only for orders sent to Bosta from the app. Does nothing until the BOSTA_API_KEY secret exists.
- Weekly: refreshes Bosta's district list and records which fee fields Bosta's delivery details contain (field names and fee numbers only, no customer data).
- Reads the state of open shipments when no webhook arrived for 6 hours (stored as events; never changes order status, collections or cash income).
- Retries the actual shipping cost of delivered / refused shipments still pending; the 200 default stays until a verified cost exists.
Never fails the order sync.`,
    },
  });
  await ctx.step("bosta-collections", () => runBostaCollectionsStep(), {
    timeout: 240000,
    meta: {
      title: "Bosta collections sync",
      description: `Reads Bosta deliveries (including ones created in Bosta's dashboard), their actual fees, Bosta's net and the payout (cashout) they were paid in, and Bosta's cashout list.
- Links a delivery to an order only when certain (order number, or exactly one order with the customer's phone in the 21 days before); otherwise it is listed as unmatched for the team.
- Deliveries finished before 2026-12-09 are left to the previous workflow.
- Never changes order status, archive, collections or cash: Bosta money enters cash only when the owner confirms the receipt in AI CFO → Cash → Bosta.
Never fails the order sync.`,
    },
  });
  await ctx.step("customer-growth", () => runCustomerGrowthStep(), {
    timeout: 240000,
    meta: {
      title: "Customer Growth history & metrics",
      description: `Reads orders Shopify changed since the last checkpoint into the slim customer-history copy (ids, contact, totals, items) and rebuilds customer retention metrics.
- Read-only: never changes orders, statuses, costs, collections, cash or anything in Shopify.
- The first runs walk the full Shopify history in time-boxed pieces and continue where they stopped.
- Sends no customer messages.
Never fails the order sync.`,
    },
  });
  return sync;
});
