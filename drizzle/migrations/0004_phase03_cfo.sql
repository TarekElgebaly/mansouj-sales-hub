-- Phase 03: ledger, cash, reconciliation, product intelligence, alerts, forecast.
-- Rules: accrual (accounting) and cash (money actually recorded) are separate
-- bases and are never added together. Nothing is assumed collected: an order is
-- collected only when a recorded cash transaction is matched to it. Cash on
-- hand comes only from accounts whose opening balance the owner entered.
-- Read functions are SECURITY INVOKER (row-level security applies).

-- 1. Money accounts (bank, cash box, Kashier, couriers) ----------------------
CREATE TABLE IF NOT EXISTS public.fin_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('bank','cash','kashier','courier','other')),
  opening_balance numeric(14,2),
  opening_date date,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.fin_accounts TO authenticated;
GRANT ALL ON public.fin_accounts TO service_role;
ALTER TABLE public.fin_accounts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_accounts finance" ON public.fin_accounts;
CREATE POLICY "fin_accounts finance" ON public.fin_accounts FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

-- 2. Supplier purchases (payables) -------------------------------------------
CREATE TABLE IF NOT EXISTS public.fin_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier text NOT NULL,
  purchase_date date NOT NULL,
  due_date date,
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  description text,
  reference text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','cancelled')),
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.fin_purchases TO authenticated;
GRANT ALL ON public.fin_purchases TO service_role;
ALTER TABLE public.fin_purchases ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_purchases finance" ON public.fin_purchases;
CREATE POLICY "fin_purchases finance" ON public.fin_purchases FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

-- 3. Recorded cash movements (manual entries and bank statement imports) ------
CREATE TABLE IF NOT EXISTS public.fin_cash_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.fin_accounts(id) ON DELETE RESTRICT,
  txn_date date NOT NULL,
  amount numeric(14,2) NOT NULL,            -- + money in, - money out
  category text NOT NULL DEFAULT 'other' CHECK (category IN
    ('customer_collection','courier_settlement','kashier_settlement','supplier_payment',
     'expense','salary','refund_payout','owner','transfer','other')),
  description text,
  counterparty text,
  external_ref text,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','bank_import')),
  import_batch text,
  order_id uuid REFERENCES public.orders(id) ON DELETE RESTRICT,
  purchase_id uuid REFERENCES public.fin_purchases(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched','matched','ignored')),
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fin_cash_txn_ref_key
  ON public.fin_cash_transactions(account_id, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS fin_cash_txn_order_idx ON public.fin_cash_transactions(order_id);
CREATE INDEX IF NOT EXISTS fin_cash_txn_date_idx ON public.fin_cash_transactions(txn_date);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_cash_transactions TO authenticated;
GRANT ALL ON public.fin_cash_transactions TO service_role;
ALTER TABLE public.fin_cash_transactions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_cash_txn finance" ON public.fin_cash_transactions;
CREATE POLICY "fin_cash_txn finance" ON public.fin_cash_transactions FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

-- 4. Ledger: every financial movement once, tagged accrual or cash -----------
CREATE OR REPLACE VIEW public.fin_ledger
WITH (security_invoker = true) AS
  SELECT f.order_date AS entry_date, 'accrual'::text AS basis, 'sales'::text AS category,
         f.gross_sales AS amount, false AS is_estimate, f.order_id, f.order_number AS ref
  FROM public.fin_order_facts f WHERE NOT f.is_cancelled AND f.gross_sales <> 0
UNION ALL
  SELECT (r.refund_processed_at AT TIME ZONE 'Africa/Cairo')::date, 'accrual',
         CASE WHEN 'shopify_store_credit' = ANY (r.gateways) THEN 'store_credit_issued' ELSE 'refunds' END,
         -r.amount_refunded, false, r.order_id, o.order_number
  FROM public.order_refunds r JOIN public.orders o ON o.id = r.order_id
  WHERE r.amount_refunded > 0 AND o.order_status <> 'Cancelled'
UNION ALL
  SELECT f.order_date, 'accrual', 'cogs', -f.cogs, f.cogs_quality IN ('missing','estimated'), f.order_id, f.order_number
  FROM public.fin_order_facts f WHERE NOT f.is_cancelled AND f.cogs <> 0
UNION ALL
  SELECT f.order_date, 'accrual', 'shipping', -f.shipping_cost, f.shipping_is_default_estimate, f.order_id, f.order_number
  FROM public.fin_order_facts f WHERE NOT f.is_cancelled AND f.shipping_cost <> 0
UNION ALL
  SELECT f.order_date, 'accrual', 'packaging', -f.packaging_cost, false, f.order_id, f.order_number
  FROM public.fin_order_facts f WHERE NOT f.is_cancelled AND f.packaging_cost <> 0
UNION ALL
  SELECT f.order_date, 'accrual', 'payment_fees', -f.gateway_fee_estimate, true, f.order_id, f.order_number
  FROM public.fin_order_facts f WHERE NOT f.is_cancelled AND f.gateway_fee_estimate <> 0
UNION ALL
  SELECT e.expense_date, 'accrual', 'expense:' || coalesce(e.category, 'Other'), -e.amount, false, NULL::uuid, e.description
  FROM public.expenses e
UNION ALL
  SELECT p.purchase_date, 'balance', 'inventory_purchase', p.amount, false, NULL::uuid, p.supplier
  FROM public.fin_purchases p WHERE p.status = 'open'
UNION ALL
  SELECT t.txn_date, 'cash', t.category, t.amount, false, t.order_id, coalesce(t.counterparty, t.description)
  FROM public.fin_cash_transactions t WHERE t.status <> 'ignored';
REVOKE ALL ON public.fin_ledger FROM anon;
GRANT SELECT ON public.fin_ledger TO authenticated, service_role;

-- 5. Receivables: money expected but not yet recorded as received -------------
CREATE OR REPLACE VIEW public.fin_receivables
WITH (security_invoker = true) AS
SELECT f.order_id, f.order_number, f.order_date, f.order_status,
  CASE WHEN lower(coalesce(f.payment_gateway,'')) LIKE '%kashier%' THEN 'kashier'
       WHEN lower(coalesce(f.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod'
       ELSE 'other' END AS channel,
  f.shopify_current_total - f.gateway_fee_estimate AS expected,
  coalesce(c.received, 0) AS received,
  f.shopify_current_total - f.gateway_fee_estimate - coalesce(c.received, 0) AS outstanding
FROM public.fin_order_facts f
LEFT JOIN (SELECT order_id, sum(amount) AS received FROM public.fin_cash_transactions
           WHERE status = 'matched' AND order_id IS NOT NULL GROUP BY order_id) c ON c.order_id = f.order_id
WHERE NOT f.is_cancelled AND f.shopify_current_total > 0
  AND (f.order_status = 'Delivered' OR lower(coalesce(f.payment_gateway,'')) LIKE '%kashier%')
  AND f.shopify_current_total - f.gateway_fee_estimate - coalesce(c.received, 0) > 0.5;
REVOKE ALL ON public.fin_receivables FROM anon;
GRANT SELECT ON public.fin_receivables TO authenticated, service_role;

-- 6. Payables: supplier purchases not yet paid --------------------------------
CREATE OR REPLACE VIEW public.fin_payables
WITH (security_invoker = true) AS
SELECT p.id AS purchase_id, p.supplier, p.purchase_date, p.due_date, p.amount,
       coalesce(-sum(t.amount), 0) AS paid,
       p.amount + coalesce(sum(t.amount), 0) AS outstanding
FROM public.fin_purchases p
LEFT JOIN public.fin_cash_transactions t ON t.purchase_id = p.id AND t.status = 'matched'
WHERE p.status = 'open'
GROUP BY p.id
HAVING p.amount + coalesce(sum(t.amount), 0) > 0.5;
REVOKE ALL ON public.fin_payables FROM anon;
GRANT SELECT ON public.fin_payables TO authenticated, service_role;

-- 7. Cash position --------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fin_cash_position()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH acc AS (
  SELECT a.id, a.name, a.kind, a.opening_balance, a.opening_date,
         a.opening_balance + coalesce((SELECT sum(t.amount) FROM public.fin_cash_transactions t
            WHERE t.account_id = a.id AND t.status <> 'ignored' AND t.txn_date >= a.opening_date), 0) AS balance
  FROM public.fin_accounts a WHERE a.active
),
rec AS (SELECT channel, sum(outstanding) AS amt, count(*) AS n FROM public.fin_receivables GROUP BY channel),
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
    'note', 'not verified as collected: no matched cash record yet'),
  'payables', jsonb_build_object(
    'total', (SELECT coalesce(sum(outstanding), 0) FROM public.fin_payables),
    'due_30_days', (SELECT coalesce(sum(outstanding), 0) FROM public.fin_payables
                    WHERE due_date IS NULL OR due_date <= current_date + 30)),
  'monthly_commitments', jsonb_build_object(
    'avg_recorded_expenses', (SELECT round(avg_monthly, 2) FROM exp),
    'payroll', (SELECT coalesce(sum(monthly_salary), 0) FROM public.employees WHERE active)),
  'unmatched_transactions', (SELECT count(*) FROM public.fin_cash_transactions WHERE status = 'unmatched')
);
$fn$;

-- 8. Monthly cash flow (recorded cash only) ------------------------------------
CREATE OR REPLACE FUNCTION public.fin_cash_flow_monthly(p_months integer DEFAULT 12)
RETURNS TABLE (month text, inflow numeric, outflow numeric, net numeric, transactions bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  SELECT to_char(date_trunc('month', txn_date), 'YYYY-MM'),
         coalesce(sum(amount) FILTER (WHERE amount > 0), 0),
         coalesce(-sum(amount) FILTER (WHERE amount < 0), 0),
         coalesce(sum(amount), 0), count(*)
  FROM public.fin_cash_transactions
  WHERE status <> 'ignored' AND txn_date >= (date_trunc('month', current_date) - make_interval(months => p_months - 1))::date
  GROUP BY 1 ORDER BY 1;
$fn$;

-- 9. Reconciliation suggestions: unmatched money-in vs outstanding orders ------
CREATE OR REPLACE FUNCTION public.fin_recon_suggestions()
RETURNS TABLE (transaction_id uuid, txn_date date, amount numeric, order_id uuid, order_number text,
               order_date date, outstanding numeric, channel text, score integer)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  SELECT t.id, t.txn_date, t.amount, r.order_id, r.order_number, r.order_date, r.outstanding, r.channel,
         (CASE WHEN abs(r.outstanding - t.amount) < 1 THEN 60 ELSE 30 END
          + CASE WHEN t.description ILIKE '%' || replace(r.order_number, '#', '') || '%' THEN 40 ELSE 0 END)::int
  FROM public.fin_cash_transactions t
  JOIN public.fin_receivables r
    ON r.order_date BETWEEN t.txn_date - 75 AND t.txn_date
   AND (abs(r.outstanding - t.amount) < 1
        OR t.description ILIKE '%' || replace(r.order_number, '#', '') || '%')
  WHERE t.status = 'unmatched' AND t.amount > 0
  ORDER BY t.txn_date DESC, 9 DESC;
$fn$;

-- 10. Product intelligence ------------------------------------------------------
-- Revenue = line price x current quantity; cost = recorded historical line cost;
-- order shipping/packaging/fees are allocated to lines by revenue share.
-- Stock value = replacement value (current cost), never acquisition cost.
CREATE OR REPLACE FUNCTION public.fin_product_performance(p_from date, p_to date)
RETURNS TABLE (sku text, product text, category text, size text, color text,
               units numeric, revenue numeric, cogs numeric, gross_profit numeric, gross_margin numeric,
               contribution numeric, list_price numeric, avg_price numeric, discount_pct numeric,
               on_hand numeric, unit_cost_now numeric, stock_value_replacement numeric,
               units_90d numeric, days_of_cover numeric, turnover_annual numeric, suggested_reorder numeric,
               cost_quality text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH lines AS (
  SELECT i.sku, i.product_name, i.size, i.color, i.cost_source,
         coalesce(i.cogs_quantity, i.quantity) AS cost_qty, i.quantity,
         i.unit_selling_price * i.quantity AS rev, coalesce(i.cogs_quantity, i.quantity) * i.unit_cost AS cost,
         i.unit_cost, o.order_date, f.shipping_cost + f.packaging_cost + f.gateway_fee_estimate AS order_overhead,
         sum(i.unit_selling_price * i.quantity) OVER (PARTITION BY i.order_id) AS order_rev
  FROM public.order_items i
  JOIN public.orders o ON o.id = i.order_id
  JOIN public.fin_order_facts f ON f.order_id = o.id
  WHERE NOT f.is_cancelled AND coalesce(i.line_status, 'active') = 'active'
    AND o.order_date BETWEEN least(p_from, current_date - 90) AND p_to
),
inv AS (
  SELECT DISTINCT ON (sku) sku, coalesce(shopify_product_type, '') AS category, greatest(on_hand_quantity, 0) AS on_hand,
         cost_price, sale_price
  FROM public.inventory WHERE NOT coalesce(is_shopify_stale, false) AND sku IS NOT NULL
  ORDER BY sku, updated_at DESC
),
agg AS (
  SELECT l.sku, max(l.product_name) AS product, max(l.size) AS size, max(l.color) AS color,
    sum(l.quantity) FILTER (WHERE l.order_date BETWEEN p_from AND p_to) AS units,
    sum(l.rev) FILTER (WHERE l.order_date BETWEEN p_from AND p_to) AS revenue,
    sum(l.cost) FILTER (WHERE l.order_date BETWEEN p_from AND p_to) AS cogs,
    sum(CASE WHEN l.order_rev > 0 THEN l.order_overhead * l.rev / l.order_rev ELSE 0 END)
      FILTER (WHERE l.order_date BETWEEN p_from AND p_to) AS overhead,
    sum(l.quantity) FILTER (WHERE l.order_date > current_date - 90) AS units_90d,
    bool_or(l.cost_qty > 0 AND coalesce(l.unit_cost, 0) <= 0) AS any_missing,
    bool_or(l.cost_source = 'current_cost_estimate') AS any_estimated
  FROM lines l GROUP BY l.sku
)
SELECT a.sku, a.product, nullif(inv.category, ''), a.size, a.color,
  coalesce(a.units, 0), round(coalesce(a.revenue, 0), 2), round(coalesce(a.cogs, 0), 2),
  round(coalesce(a.revenue, 0) - coalesce(a.cogs, 0), 2),
  CASE WHEN coalesce(a.revenue, 0) > 0 THEN round((a.revenue - coalesce(a.cogs, 0)) / a.revenue * 100, 1) END,
  round(coalesce(a.revenue, 0) - coalesce(a.cogs, 0) - coalesce(a.overhead, 0), 2),
  inv.sale_price,
  CASE WHEN coalesce(a.units, 0) > 0 THEN round(a.revenue / a.units, 2) END,
  CASE WHEN coalesce(a.units, 0) > 0 AND inv.sale_price > 0 THEN round((1 - (a.revenue / a.units) / inv.sale_price) * 100, 1) END,
  inv.on_hand, inv.cost_price, round(coalesce(inv.on_hand, 0) * coalesce(inv.cost_price, 0), 2),
  coalesce(a.units_90d, 0),
  CASE WHEN coalesce(a.units_90d, 0) > 0 THEN round(coalesce(inv.on_hand, 0) / (a.units_90d / 90.0), 0) END,
  CASE WHEN coalesce(inv.on_hand, 0) > 0 THEN round(coalesce(a.units_90d, 0) * 4.0 / inv.on_hand, 2) END,
  CASE WHEN coalesce(a.units_90d, 0) > 0 THEN greatest(0, ceil(a.units_90d / 90.0 * 60 - coalesce(inv.on_hand, 0))) ELSE 0 END,
  CASE WHEN a.any_missing THEN 'missing' WHEN a.any_estimated THEN 'estimated' ELSE 'recorded' END
FROM agg a LEFT JOIN inv ON inv.sku = a.sku
WHERE coalesce(a.units, 0) > 0 OR coalesce(a.units_90d, 0) > 0 OR coalesce(inv.on_hand, 0) > 0;
$fn$;

-- 11. Alerts (computed on demand; no scheduled job) -----------------------------
CREATE OR REPLACE FUNCTION public.fin_alerts()
RETURNS TABLE (code text, severity text, title_en text, title_ar text, impact numeric, count bigint, details jsonb)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH pp AS (SELECT * FROM public.fin_product_performance((current_date - 90), current_date)),
cp AS (SELECT public.fin_cash_position() AS j),
af AS (SELECT * FROM public.fin_audit_findings())
  SELECT 'missing_cost', 'high', 'Sales with no recorded cost', 'مبيعات من غير تكلفة متسجلة',
         sum(amount), count(*), jsonb_build_object('orders', (array_agg(DISTINCT entity_ref))[1:15])
  FROM af WHERE check_code = 'missing_product_cost' HAVING count(*) > 0
UNION ALL
  SELECT 'negative_margin_product', 'high', 'Products sold below cost (last 90 days)', 'منتجات بتتباع بخسارة (آخر ٩٠ يوم)',
         -sum(gross_profit), count(*), jsonb_agg(jsonb_build_object('sku', sku, 'product', product, 'gross_profit', gross_profit))
  FROM pp WHERE gross_profit < 0 AND cost_quality = 'recorded' HAVING count(*) > 0
UNION ALL
  SELECT 'low_margin_product', 'medium', 'Products with gross margin under 20%', 'منتجات هامشها أقل من ٢٠٪',
         NULL, count(*), jsonb_agg(jsonb_build_object('sku', sku, 'product', product, 'margin', gross_margin))
  FROM pp WHERE gross_margin >= 0 AND gross_margin < 20 AND cost_quality = 'recorded' HAVING count(*) > 0
UNION ALL
  SELECT 'refund_discrepancy', 'high', 'Refunds not reflected in order totals', 'مرتجعات مش ظاهرة في إجمالي الأوردر',
         sum(amount), count(*), jsonb_build_object('orders', array_agg(entity_ref))
  FROM af WHERE check_code = 'refund_not_in_order_total' HAVING count(*) > 0
UNION ALL
  SELECT 'unreconciled_payments', 'medium', 'Recorded money not matched to orders', 'فلوس متسجلة مش متربطة بأوردرات',
         sum(amount), count(*), '{}'::jsonb
  FROM public.fin_cash_transactions WHERE status = 'unmatched' HAVING count(*) > 0
UNION ALL
  SELECT 'uncollected_cod', 'medium', 'Delivered COD orders with no recorded collection', 'أوردرات كاش اتسلمت ومفيش تحصيل متسجل',
         sum(outstanding), count(*), jsonb_build_object('oldest', min(order_date))
  FROM public.fin_receivables WHERE channel = 'cod' HAVING count(*) > 0
UNION ALL
  SELECT 'unusual_expense', 'medium', 'Expense over 3x its category average', 'مصروف أكبر من ٣ أضعاف متوسط نوعه',
         sum(e.amount), count(*), jsonb_agg(jsonb_build_object('date', e.expense_date, 'category', e.category, 'amount', e.amount))
  FROM public.expenses e
  JOIN (SELECT category, avg(amount) AS avg_amt, count(*) AS n FROM public.expenses GROUP BY category) c ON c.category = e.category
  WHERE c.n >= 3 AND e.amount > 3 * c.avg_amt AND e.expense_date > current_date - 60 HAVING count(*) > 0
UNION ALL
  SELECT 'low_stock', 'medium', 'Selling items with under 14 days of stock', 'أصناف بتتباع ومخزونها أقل من أسبوعين',
         NULL, count(*), jsonb_agg(jsonb_build_object('sku', sku, 'product', product, 'on_hand', on_hand, 'days', days_of_cover, 'reorder', suggested_reorder))
  FROM pp WHERE units_90d > 0 AND coalesce(days_of_cover, 0) < 14 HAVING count(*) > 0
UNION ALL
  SELECT 'excess_inventory', 'low', 'Stock for more than 180 days (or not selling)', 'مخزون يكفي أكتر من ٦ شهور أو مش بيتباع',
         sum(stock_value_replacement), count(*), '{}'::jsonb
  FROM pp WHERE on_hand > 0 AND (days_of_cover > 180 OR units_90d = 0) HAVING count(*) > 0
UNION ALL
  SELECT CASE WHEN check_code = 'sync_failure_parked' THEN 'sync_failure_parked' ELSE 'sync_failure' END,
         CASE WHEN check_code = 'sync_failure_parked' OR check_code = 'sync_stale' THEN 'high' ELSE 'medium' END, 'Shopify order sync problems', 'مشاكل في مزامنة الأوردرات', NULL, count(*),
         jsonb_build_object('orders', array_agg(entity_ref))
  FROM af WHERE check_code IN ('sync_failure_open', 'sync_failure_parked', 'sync_stale') GROUP BY check_code
UNION ALL
  SELECT 'cash_shortage', 'high', 'Verified cash below next 30 days of obligations', 'الكاش المؤكد أقل من التزامات ٣٠ يوم',
         ((j->'payables'->>'due_30_days')::numeric + (j->'monthly_commitments'->>'avg_recorded_expenses')::numeric
          + (j->'monthly_commitments'->>'payroll')::numeric) - (j->>'verified_cash')::numeric, 1, j
  FROM cp
  WHERE (j->>'accounts_without_opening_balance')::int = 0 AND jsonb_array_length(j->'accounts') > 0
    AND (j->>'verified_cash')::numeric < (j->'payables'->>'due_30_days')::numeric
        + (j->'monthly_commitments'->>'avg_recorded_expenses')::numeric + (j->'monthly_commitments'->>'payroll')::numeric
UNION ALL
  SELECT 'no_cash_records', 'medium', 'No verified cash balance recorded', 'مفيش رصيد كاش مؤكد متسجل',
         NULL, 1, '{}'::jsonb
  WHERE NOT EXISTS (SELECT 1 FROM public.fin_accounts WHERE opening_balance IS NOT NULL AND opening_date IS NOT NULL);
$fn$;

-- 12. Forecast: average of the last 3 full months (labelled as a forecast) -----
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
pay AS (SELECT coalesce(sum(monthly_salary), 0) AS payroll FROM public.employees WHERE active)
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

REVOKE ALL ON FUNCTION public.fin_cash_position() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fin_cash_flow_monthly(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fin_recon_suggestions() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fin_product_performance(date, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fin_alerts() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fin_forecast(integer) FROM PUBLIC;
DO $$ BEGIN
  GRANT EXECUTE ON FUNCTION public.fin_cash_position() TO authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.fin_cash_flow_monthly(integer) TO authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.fin_recon_suggestions() TO authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.fin_product_performance(date, date) TO authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.fin_alerts() TO authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.fin_forecast(integer) TO authenticated, service_role;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

NOTIFY pgrst, 'reload schema';
