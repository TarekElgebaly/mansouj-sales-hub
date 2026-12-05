import { defineSchedule, every, registerWorkflows } from "@lovable.dev/workflows-sdk";
import { shopifyOrderSync } from "./shopify-order-sync";

const shopifyOrderSyncSchedule = defineSchedule({
  id: "shopify-order-sync",
  workflow: shopifyOrderSync,
  cadence: every({ minutes: 30 }),
  timeZone: "UTC",
  input: {},
  overlapPolicy: "skip",
  enabled: true,
});

export default registerWorkflows({
  workflows: [shopifyOrderSync],
  triggers: [shopifyOrderSyncSchedule],
});
