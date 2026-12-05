import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/app-shell";
import { AskCfoTab } from "@/components/finance/ask-cfo-tab";
import { useFinanceLock } from "@/hooks/use-finance-lock";
import { FinanceUnlockScreen } from "./finance";

export const Route = createFileRoute("/_authenticated/ai-cfo")({
  head: () => ({ meta: [{ title: "AI CFO — Mansouj" }] }),
  component: AiCfoPage,
});

function AiCfoPage() {
  const { isFinanceUnlocked } = useFinanceLock();
  return (
    <AppShell title="AI CFO">
      {isFinanceUnlocked ? <AskCfoTab /> : <FinanceUnlockScreen />}
    </AppShell>
  );
}
