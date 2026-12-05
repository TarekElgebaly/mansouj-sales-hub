import { createFileRoute } from "@tanstack/react-router";
import { FinancePage } from "./finance";

// AI CFO = the whole finance workspace (chat, money, profit, spending, review).
export const Route = createFileRoute("/_authenticated/ai-cfo")({
  head: () => ({ meta: [{ title: "AI CFO — Mansouj" }] }),
  component: () => <FinancePage title="AI CFO" />,
});
