import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { LockKeyhole, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { OrdersProfitTab } from "@/components/finance/orders-profit-tab";
import { ExpensesTab } from "@/components/finance/expenses-tab";
import { PayrollTab } from "@/components/finance/payroll-tab";
import { ProfitLossTab } from "@/components/finance/profit-loss-tab";
import { AuditTab } from "@/components/finance/audit-tab";
import { SuppliersTab } from "@/components/finance/suppliers-tab";
import { CashTab, KashierTab, ReconcileTab } from "@/components/finance/cash-tab";
import { BostaTab } from "@/components/finance/bosta-tab";
import { AskCfoTab } from "@/components/finance/ask-cfo-tab";
import { OverviewTab } from "@/components/finance/overview-tab";
import { OrdersPaidTab } from "@/components/finance/orders-paid-tab";
import { InsightsTab } from "@/components/finance/insights-tab";
import { PeriodProvider, PeriodFilter } from "@/components/finance/period-filter";
import { supabase } from "@/integrations/supabase/client";
import { useFinanceLock } from "@/hooks/use-finance-lock";
import { useQueryClient } from "@tanstack/react-query";

export const Route = createFileRoute("/_authenticated/finance")({
  head: () => ({ meta: [{ title: "Finance — Mansouj" }] }),
  component: () => <FinancePage title="AI CFO" />,
});

const scrollTabs = "flex w-full justify-start overflow-x-auto";

export function FinancePage({ title = "AI CFO" }: { title?: string }) {
  const [section, setSection] = useState("overview");
  const [sub, setSub] = useState<Record<string, string>>({
    cash: "paid",
    profit: "orders",
    expenses: "expenses",
    audit: "alerts",
  });
  const go = (sec: string, tab?: string) => {
    if (tab) setSub((x) => ({ ...x, [sec]: tab }));
    setSection(sec);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const subTabs = (sec: string) => ({
    value: sub[sec],
    onValueChange: (v: string) => setSub((x) => ({ ...x, [sec]: v })),
  });
  const qc = useQueryClient();
  const { isFinanceUnlocked, lockFinanceSession } = useFinanceLock();

  const lockFinance = () => {
    lockFinanceSession();
    qc.removeQueries({
      predicate: (query) => {
        const key = String(query.queryKey[0] ?? "");
        return [
          "orders-finance",
          "expenses",
          "employees",
          "pl-orders",
          "pl-expenses",
          "pl-employees",
          "order-items",
        ].includes(key);
      },
    });
    toast.success("Finance locked");
  };

  if (!isFinanceUnlocked) {
    return (
      <AppShell title={title}>
        <FinanceUnlockScreen />
      </AppShell>
    );
  }

  return (
    <AppShell
      title={title}
      actions={
        <Button variant="outline" size="sm" onClick={lockFinance}>
          Lock
        </Button>
      }
    >
      <PeriodProvider>
        <div className="mb-4">
          <PeriodFilter />
        </div>
        <Tabs value={section} onValueChange={setSection}>
          <TabsList className={scrollTabs}>
            <TabsTrigger value="overview">نظرة عامة · Overview</TabsTrigger>
            <TabsTrigger value="ask">اسأل · Ask CFO</TabsTrigger>
            <TabsTrigger value="cash">الكاش · Cash</TabsTrigger>
            <TabsTrigger value="suppliers">الموردين · Suppliers</TabsTrigger>
            <TabsTrigger value="profit">الأرباح · Profit</TabsTrigger>
            <TabsTrigger value="expenses">المصروفات · Expenses</TabsTrigger>
            <TabsTrigger value="audit">المراجعة · Audit</TabsTrigger>
          </TabsList>
          <TabsContent value="overview" className="mt-4">
            <OverviewTab onNavigate={go} />
          </TabsContent>
          <TabsContent value="ask" className="mt-4">
            <AskCfoTab />
          </TabsContent>
          <TabsContent value="cash" className="mt-4">
            <Tabs {...subTabs("cash")}>
              <TabsList className={scrollTabs}>
                <TabsTrigger value="paid">المحصّل</TabsTrigger>
                <TabsTrigger value="cash">الكاش</TabsTrigger>
                <TabsTrigger value="kashier">كاشير</TabsTrigger>
                <TabsTrigger value="bosta">بوسطة</TabsTrigger>
                <TabsTrigger value="reconcile">المطابقة</TabsTrigger>
              </TabsList>
              <TabsContent value="paid" className="mt-6">
                <OrdersPaidTab />
              </TabsContent>
              <TabsContent value="cash" className="mt-6">
                <CashTab />
              </TabsContent>
              <TabsContent value="kashier" className="mt-6">
                <KashierTab />
              </TabsContent>
              <TabsContent value="bosta" className="mt-6">
                <BostaTab />
              </TabsContent>
              <TabsContent value="reconcile" className="mt-6">
                <ReconcileTab />
              </TabsContent>
            </Tabs>
          </TabsContent>
          <TabsContent value="suppliers" className="mt-4">
            <SuppliersTab />
          </TabsContent>
          <TabsContent value="profit" className="mt-4">
            <Tabs {...subTabs("profit")}>
              <TabsList className={scrollTabs}>
                <TabsTrigger value="orders">ربح الأوردرات · Orders Profit</TabsTrigger>
                <TabsTrigger value="pl">الأرباح والخسائر · P&amp;L</TabsTrigger>
                <TabsTrigger value="products">المنتجات · Products</TabsTrigger>
              </TabsList>
              <TabsContent value="orders" className="mt-4">
                <OrdersProfitTab />
              </TabsContent>
              <TabsContent value="pl" className="mt-4">
                <ProfitLossTab />
              </TabsContent>
              <TabsContent value="products" className="mt-4">
                <InsightsTab part="products" />
              </TabsContent>
            </Tabs>
          </TabsContent>
          <TabsContent value="expenses" className="mt-4">
            <Tabs {...subTabs("expenses")}>
              <TabsList className={scrollTabs}>
                <TabsTrigger value="expenses">المصروفات · Expenses</TabsTrigger>
                <TabsTrigger value="payroll">المرتبات · Payroll</TabsTrigger>
              </TabsList>
              <TabsContent value="expenses" className="mt-4">
                <ExpensesTab />
              </TabsContent>
              <TabsContent value="payroll" className="mt-4">
                <PayrollTab />
              </TabsContent>
            </Tabs>
          </TabsContent>
          <TabsContent value="audit" className="mt-4">
            <Tabs {...subTabs("audit")}>
              <TabsList className={scrollTabs}>
                <TabsTrigger value="alerts">التنبيهات والتوقعات · Alerts & Forecast</TabsTrigger>
                <TabsTrigger value="audit">مراجعة الحسابات · Audit</TabsTrigger>
              </TabsList>
              <TabsContent value="alerts" className="mt-4">
                <InsightsTab part="alerts" />
              </TabsContent>
              <TabsContent value="audit" className="mt-4">
                <AuditTab />
              </TabsContent>
            </Tabs>
          </TabsContent>
        </Tabs>
      </PeriodProvider>
    </AppShell>
  );
}

export function FinanceUnlockScreen() {
  const { unlockFinanceSession } = useFinanceLock();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) {
        throw new Error("Please sign in again before unlocking Finance.");
      }

      const res = await fetch("/api/finance/unlock", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ password }),
      });
      const json = await res.json().catch(() => ({}));

      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Incorrect password");
      }

      unlockFinanceSession();
      setPassword("");
      toast.success("Finance unlocked");
    } catch (err: any) {
      const message = err?.message || "Incorrect password";
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-8rem)] grid place-items-center">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="mx-auto mb-2 h-10 w-10 rounded-lg bg-primary text-primary-foreground grid place-items-center">
            <LockKeyhole className="h-5 w-5" />
          </div>
          <CardTitle>Finance is locked</CardTitle>
          <CardDescription>
            Enter the finance password to view Orders Profit, Expenses, Payroll, and Profit & Loss.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-3">
            <div>
              <Label>Finance password</Label>
              <Input
                type="password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError("");
                }}
                autoComplete="current-password"
                autoFocus
                required
              />
            </div>
            {error && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {error}
              </div>
            )}
            <Button type="submit" className="w-full" disabled={loading || !password}>
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : "Unlock Finance"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
