import { createWorkflow } from "@lovable.dev/workflows-sdk";
import { runScheduledIncrementalSync } from "./run-incremental-sync";

export const shopifyOrderSync = createWorkflow({
  id: "shopify-order-sync",
  version: "v1",
  description: "Pulls recently changed Shopify orders into the app every 30 minutes.",
}).handler(async (ctx) => {
  return await ctx.step("sync-recent-orders", () => runScheduledIncrementalSync(), {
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
});
