// Phase 02B: Financial Auditor (deterministic, read-only).
// Shows the engine's period figures with their data-quality notes, inventory
// replacement value, and every audit finding with the records behind it.
import { Fragment, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { egp } from "@/lib/format";
import {
  getAuditFindings,
  getInventoryValuation,
  getPeriodSummary,
  groupFindings,
} from "@/lib/finance-engine";
import { usePeriod } from "./period-filter";

const severityVariant = { high: "destructive", medium: "default", low: "secondary" } as const;

function Figure({
  label,
  value,
  note,
}: {
  label: string;
  value: number | null | undefined;
  note?: string;
}) {
  return (
    <div className="rounded-md border p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold">{value == null ? "—" : egp(Number(value))}</div>
      {note ? <div className="text-[11px] text-muted-foreground mt-1">{note}</div> : null}
    </div>
  );
}

export function AuditTab() {
  const period = usePeriod();
  const [open, setOpen] = useState<string | null>(null);

  const summary = useQuery({
    queryKey: ["fin-summary", period.from, period.to],
    queryFn: () => getPeriodSummary(supabase, period.from, period.to),
  });
  const inventory = useQuery({
    queryKey: ["fin-inventory"],
    queryFn: () => getInventoryValuation(supabase),
  });
  const findings = useQuery({ queryKey: ["fin-audit"], queryFn: () => getAuditFindings(supabase) });

  const s = summary.data;
  const groups = groupFindings(findings.data ?? []);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>
            Financial engine — {period.from} to {period.to}
          </CardTitle>
          <CardDescription>
            Sales and costs by order date, refunds by refund date. Revenue is Shopify&apos;s current
            order total, not authoritative net revenue; estimates and gaps are counted below.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {summary.error ? (
            <div className="text-sm text-destructive">
              {String((summary.error as Error).message)}
            </div>
          ) : !s ? (
            <div className="text-sm text-muted-foreground">Loading…</div>
          ) : (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Figure
                label="Gross sales"
                value={s.sales_by_order_date.gross_sales}
                note={`${s.sales_by_order_date.orders} orders`}
              />
              <Figure
                label="Shopify current total"
                value={s.sales_by_order_date.shopify_current_total}
              />
              <Figure
                label="Money refunded (by refund date)"
                value={s.refunds_by_refund_date.money_refunded}
                note={`store credit ${egp(Number(s.refunds_by_refund_date.store_credit_issued))}`}
              />
              <Figure
                label="Cost of goods"
                value={s.costs_by_order_date.cogs}
                note={`${s.data_quality.orders_cost_missing} orders missing cost`}
              />
              <Figure label="Gross profit" value={s.gross_profit_shopify_basis} />
              <Figure
                label="Contribution profit"
                value={s.contribution_profit_shopify_basis}
                note="after shipping, packaging, estimated gateway fees"
              />
              <Figure
                label="Operating expenses"
                value={
                  Number(s.operating_expenses.recorded_expenses) +
                  Number(s.operating_expenses.payroll_estimate)
                }
                note="payroll uses current salaries"
              />
              <Figure label="Net business profit" value={s.net_business_profit_shopify_basis} />
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Inventory</CardTitle>
          <CardDescription>
            Replacement value uses the latest recorded supplier cost. Acquisition cost needs
            purchase records.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Figure
            label="Replacement value"
            value={inventory.data?.replacement_value}
            note={`${inventory.data?.units_on_hand ?? "—"} units`}
          />
          <Figure
            label="Acquisition cost"
            value={inventory.data?.acquisition_cost}
            note={inventory.data?.acquisition_cost_reason}
          />
          <div className="rounded-md border p-3 text-sm">
            Variants without cost: {inventory.data?.variants_without_cost ?? "—"}
          </div>
          <div className="rounded-md border p-3 text-sm">
            Negative stock units: {inventory.data?.negative_stock_units ?? "—"}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Financial Auditor — findings</CardTitle>
          <CardDescription>
            Read-only checks. Every finding lists the records to verify it. Nothing is changed
            automatically.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {findings.error ? (
            <div className="text-sm text-destructive">
              {String((findings.error as Error).message)}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Check</TableHead>
                  <TableHead>Severity</TableHead>
                  <TableHead className="text-right">Findings</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {groups.map((g) => (
                  <Fragment key={g.code}>
                    <TableRow
                      className="cursor-pointer"
                      onClick={() => setOpen(open === g.code ? null : g.code)}
                    >
                      <TableCell>
                        <div>{g.label.en}</div>
                        <div className="text-xs text-muted-foreground" dir="rtl">
                          {g.label.ar}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={severityVariant[g.severity]}>{g.severity}</Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        {g.code.endsWith("_collected") || g.code === "shipping_cost_default"
                          ? g.rows[0].entity_ref
                          : g.count}
                      </TableCell>
                      <TableCell className="text-right">{g.total ? egp(g.total) : "—"}</TableCell>
                    </TableRow>
                    {open === g.code
                      ? g.rows.slice(0, 50).map((r, i) => (
                          <TableRow key={`${g.code}-${i}`} className="bg-muted/40 text-xs">
                            <TableCell colSpan={2}>
                              {r.entity}: {r.entity_ref}
                            </TableCell>
                            <TableCell colSpan={2} className="font-mono break-all">
                              {JSON.stringify(r.details)}
                            </TableCell>
                          </TableRow>
                        ))
                      : null}
                  </Fragment>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
