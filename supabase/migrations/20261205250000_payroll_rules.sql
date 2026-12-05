-- Payroll rules (owner, 2026-12-05):
-- * Display order: Tarek, Arwa, Karim, Yara, Sayed, Hager, Aisha, Rent.
-- * Karim's salary for month M = 3.5% of NET SALES of month M-1
--   (net sales = gross sales by order date - money refunds - store credit by refund date,
--    refunds on cancelled orders excluded; same rule as the rest of AI CFO).
-- Everyone else keeps a fixed monthly amount. Nothing is invented: if the previous
-- month has no sales data the variable salary is 0 and flagged.

ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS sort_order integer,
  ADD COLUMN IF NOT EXISTS pay_basis text NOT NULL DEFAULT 'fixed',
  ADD COLUMN IF NOT EXISTS pay_rate numeric(8,5);
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_pay_basis_check;
ALTER TABLE public.employees ADD CONSTRAINT employees_pay_basis_check
  CHECK (pay_basis IN ('fixed','pct_prev_month_net_sales'));

UPDATE public.employees SET sort_order = v.o
FROM (VALUES ('1af306f3-4af3-4e11-9ede-1db1a1202c85'::uuid, 1), ('fcd30f06-3bf4-48c2-a76c-e43ca016242d'::uuid, 2),
             ('2ea5c8a2-8043-499e-b98f-4b8129ab70e3'::uuid, 3), ('2c53a086-4ae0-426d-843b-c07aecd4d842'::uuid, 4),
             ('3e842889-56d0-41aa-abc3-779e647131d4'::uuid, 5), ('632a8d76-a038-4fec-bd7f-da3effbe6cf2'::uuid, 6),
             ('ecc042d1-2b57-4412-b65e-97d030208c73'::uuid, 7), ('d2d2f68c-b4b4-4314-aff6-477f76fb67ff'::uuid, 8)) v(id, o)
WHERE employees.id = v.id;
UPDATE public.employees SET pay_basis = 'pct_prev_month_net_sales', pay_rate = 0.035
WHERE id = '2ea5c8a2-8043-499e-b98f-4b8129ab70e3';

-- Net sales for a date range (independent of fin_period_summary to avoid recursion).
CREATE OR REPLACE FUNCTION public.fin_net_sales(p_from date, p_to date)
RETURNS numeric LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  SELECT coalesce((SELECT sum(gross_sales) FROM public.fin_order_facts WHERE order_date BETWEEN p_from AND p_to), 0)
       - coalesce((SELECT sum(r.amount_refunded) FROM public.order_refunds r JOIN public.orders o ON o.id = r.order_id
                   WHERE coalesce(o.order_status, '') <> 'Cancelled'
                     AND (r.refund_processed_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN p_from AND p_to), 0);
$fn$;

-- Payroll for one month (any date inside the month), per line.
CREATE OR REPLACE FUNCTION public.fin_payroll_month(p_month date)
RETURNS TABLE (employee_id uuid, name text, role text, sort_order integer, pay_basis text, pay_rate numeric,
               basis_month date, basis_net_sales numeric, amount numeric)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  WITH m AS (SELECT date_trunc('month', p_month)::date AS start),
  prev AS (SELECT (start - interval '1 month')::date AS start, (start - 1) AS stop FROM m),
  ns AS (SELECT public.fin_net_sales(prev.start, prev.stop) AS v, prev.start FROM prev)
  SELECT e.id, e.name, e.role, e.sort_order, e.pay_basis, e.pay_rate,
         CASE WHEN e.pay_basis = 'pct_prev_month_net_sales' THEN ns.start END,
         CASE WHEN e.pay_basis = 'pct_prev_month_net_sales' THEN round(ns.v, 2) END,
         CASE WHEN e.pay_basis = 'pct_prev_month_net_sales' THEN round(greatest(ns.v, 0) * coalesce(e.pay_rate, 0), 2)
              ELSE e.monthly_salary END
  FROM public.employees e, ns
  WHERE e.active
  ORDER BY e.sort_order NULLS LAST, e.created_at;
$fn$;

CREATE OR REPLACE FUNCTION public.fin_payroll_total(p_month date)
RETURNS numeric LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  SELECT coalesce(sum(amount), 0) FROM public.fin_payroll_month(p_month);
$fn$;

-- Payroll for a period = sum over the months it touches.
CREATE OR REPLACE FUNCTION public.fin_payroll_period(p_from date, p_to date)
RETURNS numeric LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  SELECT coalesce(sum(public.fin_payroll_total(m::date)), 0)
  FROM generate_series(date_trunc('month', p_from::timestamp), date_trunc('month', p_to::timestamp), interval '1 month') m;
$fn$;

REVOKE ALL ON FUNCTION public.fin_net_sales(date, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fin_payroll_month(date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fin_payroll_total(date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fin_payroll_period(date, date) FROM PUBLIC;
DO $$ BEGIN
  GRANT EXECUTE ON FUNCTION public.fin_net_sales(date, date) TO authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.fin_payroll_month(date) TO authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.fin_payroll_total(date) TO authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.fin_payroll_period(date, date) TO authenticated, service_role;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

-- Use the payroll rules everywhere payroll was the sum of fixed salaries.
CREATE OR REPLACE FUNCTION public.fin_period_summary(p_from date, p_to date)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH f AS (
  SELECT * FROM public.fin_order_facts WHERE order_date BETWEEN p_from AND p_to
),
sales AS (
  SELECT
    count(*) FILTER (WHERE NOT is_cancelled) AS orders,
    count(*) FILTER (WHERE is_cancelled) AS cancelled_orders,
    coalesce(sum(gross_sales), 0) AS gross_sales,
    coalesce(sum(shopify_current_total), 0) AS shopify_current_total,
    coalesce(sum(cogs), 0) AS cogs,
    coalesce(sum(shipping_cost), 0) AS shipping_cost,
    coalesce(sum(packaging_cost), 0) AS packaging_cost,
    coalesce(sum(gateway_fee_estimate), 0) AS gateway_fee_estimate,
    count(*) FILTER (WHERE NOT is_cancelled AND cogs_quality = 'missing') AS orders_cost_missing,
    count(*) FILTER (WHERE NOT is_cancelled AND cogs_quality = 'estimated') AS orders_cost_estimated,
    count(*) FILTER (WHERE NOT is_cancelled AND cogs_quality = 'unverified') AS orders_cost_unverified,
    count(*) FILTER (WHERE NOT is_cancelled AND shipping_is_default_estimate) AS orders_shipping_default
  FROM f
),
refunds AS (
  SELECT
    coalesce(sum(r.amount_refunded) FILTER (WHERE NOT ('shopify_store_credit' = ANY (r.gateways))), 0) AS money,
    coalesce(sum(r.amount_refunded) FILTER (WHERE 'shopify_store_credit' = ANY (r.gateways)), 0) AS store_credit,
    coalesce(sum(r.amount_refunded) FILTER (WHERE r.refunded_quantity = 0), 0) AS without_items,
    count(*) FILTER (WHERE r.amount_refunded > 0) AS count
  FROM public.order_refunds r
  WHERE (r.refund_processed_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN p_from AND p_to
),
expenses AS (
  SELECT coalesce(sum(amt), 0) AS total,
         coalesce(jsonb_object_agg(category, amt) FILTER (WHERE category IS NOT NULL), '{}'::jsonb) AS by_category
  FROM (SELECT category, sum(amount) AS amt FROM public.expenses
        WHERE expense_date BETWEEN p_from AND p_to GROUP BY category) e
),
months AS (
  SELECT count(*) AS n,
         count(*) FILTER (WHERE NOT EXISTS (
           SELECT 1 FROM public.expenses x
           WHERE date_trunc('month', x.expense_date) = m.month)) AS without_expenses
  FROM (SELECT generate_series(date_trunc('month', p_from::timestamp), date_trunc('month', p_to::timestamp), interval '1 month') AS month) m
),
payroll AS (
  SELECT public.fin_payroll_period(p_from, p_to) AS total
)
SELECT jsonb_build_object(
  'period', jsonb_build_object('from', p_from, 'to', p_to, 'months', (SELECT n FROM months)),
  'sales_by_order_date', jsonb_build_object(
    'orders', s.orders,
    'cancelled_orders', s.cancelled_orders,
    'gross_sales', s.gross_sales,
    'shopify_current_total', s.shopify_current_total,
    'note', 'shopify_current_total is Shopify''s current order total, not authoritative net revenue'),
  'refunds_by_refund_date', jsonb_build_object(
    'money_refunded', r.money,
    'store_credit_issued', r.store_credit,
    'refunds_without_items', r.without_items,
    'count', r.count),
  'costs_by_order_date', jsonb_build_object(
    'cogs', s.cogs,
    'shipping', s.shipping_cost,
    'packaging', s.packaging_cost,
    'gateway_fees_estimate', s.gateway_fee_estimate),
  'gross_profit_shopify_basis', s.shopify_current_total - s.cogs,
  'contribution_profit_shopify_basis',
     s.shopify_current_total - s.cogs - s.shipping_cost - s.packaging_cost - s.gateway_fee_estimate,
  'operating_expenses', jsonb_build_object(
    'recorded_expenses', e.total,
    'by_category', e.by_category,
    'payroll_estimate', p.total,
    'payroll_note', 'per month: fixed salaries + Karim 3.5% of previous month net sales; salary history is not recorded'),
  'net_business_profit_shopify_basis',
     s.shopify_current_total - s.cogs - s.shipping_cost - s.packaging_cost - s.gateway_fee_estimate
     - e.total - p.total,
  'data_quality', jsonb_build_object(
    'orders_cost_missing', s.orders_cost_missing,
    'orders_cost_estimated', s.orders_cost_estimated,
    'orders_cost_unverified', s.orders_cost_unverified,
    'orders_shipping_default_200', s.orders_shipping_default,
    'months_without_any_expense', (SELECT without_expenses FROM months),
    'gateway_fees_are_estimates', true,
    'net_sales_rule_pending', 'store credit and refunds without items are reported separately until the owner approves a net-sales rule')
)
FROM sales s, refunds r, expenses e, payroll p;
$fn$;

CREATE OR REPLACE FUNCTION public.fin_cash_position()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH acc AS (
  SELECT a.id, a.name, a.kind, a.opening_balance, a.opening_date,
         a.opening_balance + coalesce((SELECT sum(t.amount) FROM public.fin_cash_transactions t
            WHERE t.account_id = a.id AND t.status <> 'ignored' AND t.txn_date >= a.opening_date), 0) AS balance
  FROM public.fin_accounts a WHERE a.active
),
rec AS (SELECT channel, sum(outstanding) AS amt, count(*) AS n FROM public.fin_receivables WHERE NOT shopify_archived GROUP BY channel),
arch AS (SELECT coalesce(sum(outstanding), 0) AS amt, count(*) AS n FROM public.fin_receivables WHERE shopify_archived),
exp AS (
  SELECT coalesce(sum(amount), 0) / 3.0 AS avg_monthly FROM public.expenses
  WHERE expense_date >= (date_trunc('month', current_date) - interval '3 months')::date
    AND expense_date < date_trunc('month', current_date)::date
)
SELECT jsonb_build_object(
  'verified_cash', (SELECT coalesce(sum(balance), 0) FROM acc WHERE opening_balance IS NOT NULL AND opening_date IS NOT NULL),
  'accounts', coalesce((SELECT jsonb_agg(jsonb_build_object('name', name, 'kind', kind, 'balance', balance,
        'verified', opening_balance IS NOT NULL AND opening_date IS NOT NULL)) FROM acc), '[]'::jsonb),
  'accounts_without_opening_balance', (SELECT count(*) FROM acc WHERE opening_balance IS NULL OR opening_date IS NULL),
  'receivables', jsonb_build_object(
    'cod_with_couriers', coalesce((SELECT amt FROM rec WHERE channel = 'cod'), 0),
    'cod_orders', coalesce((SELECT n FROM rec WHERE channel = 'cod'), 0),
    'kashier_pending', coalesce((SELECT amt FROM rec WHERE channel = 'kashier'), 0),
    'other', coalesce((SELECT amt FROM rec WHERE channel = 'other'), 0),
    'marked_paid_in_shopify_unverified', (SELECT amt FROM arch),
    'marked_paid_in_shopify_orders', (SELECT n FROM arch),
    'note', 'no matched cash record; Shopify-archived orders are marked paid but not verified'),
  'payables', jsonb_build_object(
    'total', (SELECT coalesce(sum(outstanding), 0) FROM public.fin_payables),
    'due_30_days', (SELECT coalesce(sum(outstanding), 0) FROM public.fin_payables
                    WHERE due_date IS NULL OR due_date <= current_date + 30)),
  'monthly_commitments', jsonb_build_object(
    'avg_recorded_expenses', (SELECT round(avg_monthly, 2) FROM exp),
    'payroll', public.fin_payroll_total(current_date)),
  'unmatched_transactions', (SELECT count(*) FROM public.fin_cash_transactions WHERE status = 'unmatched')
);
$fn$;

CREATE OR REPLACE FUNCTION public.fin_forecast(p_months integer DEFAULT 3)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH m AS (
  SELECT date_trunc('month', order_date)::date AS month,
         sum(shopify_current_total) AS sales, sum(cogs) AS cogs,
         sum(shipping_cost + packaging_cost + gateway_fee_estimate) AS overhead
  FROM public.fin_order_facts
  WHERE NOT is_cancelled AND order_date >= (date_trunc('month', current_date) - interval '3 months')::date
    AND order_date < date_trunc('month', current_date)::date
  GROUP BY 1
),
base AS (SELECT count(*) AS months, avg(sales) AS sales, avg(cogs) AS cogs, avg(overhead) AS overhead FROM m),
opx AS (SELECT coalesce(sum(amount), 0) / 3.0 AS expenses FROM public.expenses
        WHERE expense_date >= (date_trunc('month', current_date) - interval '3 months')::date
          AND expense_date < date_trunc('month', current_date)::date),
pay AS (SELECT public.fin_payroll_total(current_date) AS payroll)
SELECT jsonb_build_object(
  'type', 'forecast',
  'method', 'average of the last 3 full months; no seasonality',
  'based_on_months', b.months,
  'per_month', jsonb_build_object(
    'sales', round(b.sales, 0), 'cogs', round(b.cogs, 0),
    'gross_profit', round(b.sales - b.cogs, 0),
    'gross_margin_pct', CASE WHEN b.sales > 0 THEN round((b.sales - b.cogs) / b.sales * 100, 1) END,
    'contribution', round(b.sales - b.cogs - b.overhead, 0),
    'operating_profit', round(b.sales - b.cogs - b.overhead - o.expenses - p.payroll, 0),
    'expenses_basis', round(o.expenses, 0), 'payroll', p.payroll),
  'months_ahead', p_months,
  'expected_collections_now', (SELECT coalesce(sum(outstanding), 0) FROM public.fin_receivables),
  'inventory_needed_60_days', (SELECT coalesce(sum(suggested_reorder * coalesce(unit_cost_now, 0)), 0)
                                FROM public.fin_product_performance(current_date - 90, current_date)),
  'warnings', jsonb_build_array(
    CASE WHEN o.expenses = 0 THEN 'no expenses recorded in the base months: operating profit overstated' END,
    CASE WHEN b.months < 3 THEN 'fewer than 3 months of history' END))
FROM base b, opx o, pay p;
$fn$;

NOTIFY pgrst, 'reload schema';
