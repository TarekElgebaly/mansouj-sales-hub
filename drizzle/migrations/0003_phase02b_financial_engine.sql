-- Phase 02B — Deterministic financial engine
--
-- One place that computes every financial figure. The dashboard and the
-- Financial Auditor read these functions; nothing re-derives figures itself.
--
-- Principles:
-- - Every figure says what it is based on. Nothing estimated is presented as
--   verified: estimates and gaps are counted next to each total.
-- - No new accounting rule is assumed. Where the business has not decided a
--   rule (net sales treatment of store credit and refunds without items),
--   the components are reported separately instead of combined.
-- - Read-only: these functions only SELECT. They run with the caller's rights
--   (SECURITY INVOKER), so row-level security still applies.
-- - Requires Phase 02A (order_refunds, cost_source, cogs_quantity, line_status).

-- 1. Per-order financial facts -------------------------------------------------
CREATE OR REPLACE VIEW public.fin_order_facts
WITH (security_invoker = true) AS
WITH line_stats AS (
  SELECT
    i.order_id,
    count(*) FILTER (WHERE coalesce(i.line_status, 'active') = 'active') AS lines,
    count(*) FILTER (WHERE coalesce(i.line_status, 'active') = 'active'
                       AND coalesce(i.cogs_quantity, i.quantity) > 0
                       AND coalesce(i.unit_cost, 0) <= 0) AS lines_missing_cost,
    count(*) FILTER (WHERE coalesce(i.line_status, 'active') = 'active'
                       AND i.cost_source = 'current_cost_estimate') AS lines_cost_estimated,
    count(*) FILTER (WHERE coalesce(i.line_status, 'active') = 'active'
                       AND (i.cost_source IS NULL OR i.cost_source = 'recorded_unverified')
                       AND coalesce(i.unit_cost, 0) > 0) AS lines_cost_unverified,
    count(*) FILTER (WHERE i.line_status = 'unmatched') AS lines_unmatched
  FROM public.order_items i
  GROUP BY i.order_id
),
refund_stats AS (
  SELECT
    r.order_id,
    sum(r.amount_refunded) FILTER (WHERE NOT ('shopify_store_credit' = ANY (r.gateways))) AS refunds_money,
    sum(r.amount_refunded) FILTER (WHERE 'shopify_store_credit' = ANY (r.gateways)) AS refunds_store_credit,
    sum(r.amount_pending_or_failed) AS refunds_pending_or_failed,
    count(*) FILTER (WHERE r.amount_refunded > 0 AND r.refunded_quantity = 0) AS refunds_without_items,
    min(r.refund_processed_at) AS first_refund_at
  FROM public.order_refunds r
  GROUP BY r.order_id
)
SELECT
  o.id AS order_id,
  o.order_number,
  o.order_date,
  o.order_status,
  (o.order_status = 'Cancelled') AS is_cancelled,
  o.payment_gateway,
  -- Sales
  CASE WHEN o.order_status = 'Cancelled' THEN 0
       ELSE coalesce(o.original_total_price, o.total_selling_price, 0) END AS gross_sales,
  CASE WHEN o.order_status = 'Cancelled' THEN 0 ELSE coalesce(o.total_selling_price, 0) END AS shopify_current_total,
  coalesce(rs.refunds_money, 0) AS refunds_money,
  coalesce(rs.refunds_store_credit, 0) AS refunds_store_credit,
  coalesce(rs.refunds_pending_or_failed, 0) AS refunds_pending_or_failed,
  coalesce(rs.refunds_without_items, 0) AS refunds_without_items,
  -- Costs
  CASE WHEN o.order_status = 'Cancelled' THEN 0 ELSE coalesce(o.items_cost, 0) END AS cogs,
  CASE WHEN o.order_status = 'Cancelled' THEN 0 ELSE coalesce(o.shipping_cost, 0) END AS shipping_cost,
  CASE WHEN o.order_status = 'Cancelled' THEN 0 ELSE coalesce(o.packaging_cost, 0) END AS packaging_cost,
  -- Kashier fee: the app's existing estimate (2.2% + 14% VAT on the order total).
  -- An estimate until Kashier settlements are recorded (Phase 04).
  CASE WHEN o.order_status <> 'Cancelled'
        AND lower(coalesce(o.payment_gateway, '')) NOT LIKE '%cash on delivery%'
        AND lower(coalesce(o.payment_gateway, '')) ~ '(kashier|card|wallet|installment|visa|mastercard|online payment)'
       THEN round(coalesce(o.total_selling_price, 0) * 0.022 * 1.14, 2) ELSE 0 END AS gateway_fee_estimate,
  -- Data quality of this order's cost
  coalesce(ls.lines, 0) AS lines,
  coalesce(ls.lines_missing_cost, 0) AS lines_missing_cost,
  coalesce(ls.lines_cost_estimated, 0) AS lines_cost_estimated,
  coalesce(ls.lines_cost_unverified, 0) AS lines_cost_unverified,
  coalesce(ls.lines_unmatched, 0) AS lines_unmatched,
  CASE
    WHEN coalesce(ls.lines, 0) = 0 THEN 'no_lines'
    WHEN coalesce(ls.lines_missing_cost, 0) > 0 THEN 'missing'
    WHEN coalesce(ls.lines_cost_estimated, 0) > 0 THEN 'estimated'
    WHEN coalesce(ls.lines_cost_unverified, 0) > 0 THEN 'unverified'
    ELSE 'verified'
  END AS cogs_quality,
  (coalesce(o.shipping_cost, 0) = 200) AS shipping_is_default_estimate,
  o.collected_at,
  o.refund_status,
  rs.first_refund_at
FROM public.orders o
LEFT JOIN line_stats ls ON ls.order_id = o.id
LEFT JOIN refund_stats rs ON rs.order_id = o.id;
REVOKE ALL ON public.fin_order_facts FROM anon;
GRANT SELECT ON public.fin_order_facts TO authenticated, service_role;

COMMENT ON VIEW public.fin_order_facts IS
  'Phase 02B: one row per order with sales, refunds, costs and data-quality flags. shopify_current_total is Shopify''s view, not authoritative net revenue.';

-- 2. Period summary --------------------------------------------------------------
-- Sales and costs by ORDER date; refunds by REFUND date; expenses by expense date.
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
  SELECT coalesce(sum(monthly_salary), 0) AS monthly FROM public.employees WHERE active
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
    'payroll_estimate', p.monthly * (SELECT n FROM months),
    'payroll_note', 'current active salaries x months in period; salary history is not recorded'),
  'net_business_profit_shopify_basis',
     s.shopify_current_total - s.cogs - s.shipping_cost - s.packaging_cost - s.gateway_fee_estimate
     - e.total - p.monthly * (SELECT n FROM months),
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

-- 3. Inventory valuation -------------------------------------------------------
-- Replacement value = units on hand x the latest recorded unit cost.
-- Historical acquisition cost needs purchase records, which do not exist yet:
-- it is returned as NULL with the reason, never estimated.
CREATE OR REPLACE FUNCTION public.fin_inventory_valuation()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
SELECT jsonb_build_object(
  'replacement_value', coalesce(sum(greatest(on_hand_quantity, 0) * cost_price) FILTER (WHERE cost_price > 0), 0),
  'units_on_hand', coalesce(sum(greatest(on_hand_quantity, 0)), 0),
  'variants', count(*),
  'variants_without_cost', count(*) FILTER (WHERE coalesce(cost_price, 0) <= 0),
  'units_without_cost', coalesce(sum(greatest(on_hand_quantity, 0)) FILTER (WHERE coalesce(cost_price, 0) <= 0), 0),
  'negative_stock_variants', count(*) FILTER (WHERE on_hand_quantity < 0),
  'negative_stock_units', coalesce(-sum(on_hand_quantity) FILTER (WHERE on_hand_quantity < 0), 0),
  'acquisition_cost', NULL,
  'acquisition_cost_reason', 'no purchase records: historical acquisition cost cannot be computed',
  'basis', 'on_hand_quantity x current inventory.cost_price (latest recorded supplier cost)'
)
FROM public.inventory
WHERE NOT coalesce(is_shopify_stale, false);
$fn$;

-- 4. Financial Auditor checks ------------------------------------------------------
-- Deterministic, read-only checks. Each row is one finding with the evidence
-- needed to look it up. The AI layer only explains these; it computes nothing.
CREATE OR REPLACE FUNCTION public.fin_audit_findings()
RETURNS TABLE (
  check_code text,
  severity text,
  entity text,
  entity_ref text,
  amount numeric,
  details jsonb
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  -- Lines with no cost on non-cancelled orders
  SELECT 'missing_product_cost', 'high', 'order_line', o.order_number,
         coalesce(i.cogs_quantity, i.quantity) * i.unit_selling_price,
         jsonb_build_object('order_id', o.id, 'line_id', i.id, 'sku', i.sku, 'product', i.product_name,
                            'quantity', coalesce(i.cogs_quantity, i.quantity), 'order_date', o.order_date)
  FROM public.order_items i JOIN public.orders o ON o.id = i.order_id
  WHERE o.order_status <> 'Cancelled' AND coalesce(i.line_status, 'active') = 'active'
    AND coalesce(i.cogs_quantity, i.quantity) > 0 AND coalesce(i.unit_cost, 0) <= 0
UNION ALL
  -- Unit cost higher than unit selling price
  SELECT 'cost_above_price', 'medium', 'order_line', o.order_number, i.unit_cost - i.unit_selling_price,
         jsonb_build_object('order_id', o.id, 'line_id', i.id, 'sku', i.sku, 'unit_cost', i.unit_cost,
                            'unit_selling_price', i.unit_selling_price, 'cost_source', i.cost_source)
  FROM public.order_items i JOIN public.orders o ON o.id = i.order_id
  WHERE o.order_status <> 'Cancelled' AND coalesce(i.line_status, 'active') = 'active'
    AND i.unit_selling_price > 0 AND i.unit_cost > i.unit_selling_price
UNION ALL
  -- Negative contribution profit
  SELECT 'negative_contribution', 'medium', 'order', f.order_number,
         f.shopify_current_total - f.cogs - f.shipping_cost - f.packaging_cost - f.gateway_fee_estimate,
         jsonb_build_object('order_id', f.order_id, 'order_date', f.order_date, 'revenue', f.shopify_current_total,
                            'cogs', f.cogs, 'shipping', f.shipping_cost, 'packaging', f.packaging_cost,
                            'gateway_fee_estimate', f.gateway_fee_estimate, 'refund_status', f.refund_status)
  FROM public.fin_order_facts f
  WHERE NOT f.is_cancelled
    AND f.shopify_current_total - f.cogs - f.shipping_cost - f.packaging_cost - f.gateway_fee_estimate < 0
UNION ALL
  -- Money refunded while Shopify's current total did not drop (e.g. refunds without items)
  SELECT 'refund_not_in_order_total', 'high', 'order', f.order_number, f.refunds_money,
         jsonb_build_object('order_id', f.order_id, 'gross_sales', f.gross_sales,
                            'shopify_current_total', f.shopify_current_total, 'refunds_money', f.refunds_money,
                            'refunds_store_credit', f.refunds_store_credit)
  FROM public.fin_order_facts f
  WHERE NOT f.is_cancelled AND f.refunds_money > 0
    AND f.shopify_current_total > f.gross_sales - f.refunds_money - f.refunds_store_credit + 0.01
UNION ALL
  -- Delivered orders with no collection record (count, not one row per order)
  SELECT 'delivered_not_collected', 'medium', 'orders', count(*)::text, sum(f.shopify_current_total),
         jsonb_build_object('note', 'missing collection date: not proof of unpaid',
                            'sample', (array_agg(f.order_number ORDER BY f.order_date DESC))[1:10])
  FROM public.fin_order_facts f
  WHERE f.order_status = 'Delivered' AND f.collected_at IS NULL
  HAVING count(*) > 0
UNION ALL
  -- Shipping cost still at the 200 default (count)
  SELECT 'shipping_cost_default', 'low', 'orders', count(*)::text, NULL::numeric,
         jsonb_build_object('note', '200 EGP default: actual courier cost not recorded')
  FROM public.fin_order_facts f
  WHERE NOT f.is_cancelled AND f.shipping_is_default_estimate
  HAVING count(*) > 0
UNION ALL
  -- Order lines kept for review after sync could not match them
  SELECT 'unmatched_order_line', 'medium', 'order_line', o.order_number, i.quantity * i.unit_cost,
         jsonb_build_object('order_id', o.id, 'line_id', i.id, 'sku', i.sku, 'product', i.product_name)
  FROM public.order_items i JOIN public.orders o ON o.id = i.order_id
  WHERE i.line_status = 'unmatched'
UNION ALL
  -- Duplicate order numbers
  SELECT 'duplicate_order_number', 'high', 'order', order_number, NULL::numeric,
         jsonb_build_object('count', count(*), 'order_ids', jsonb_agg(id))
  FROM public.orders GROUP BY order_number HAVING count(*) > 1
UNION ALL
  -- Duplicate expenses (same date, amount, category, description)
  SELECT 'duplicate_expense', 'medium', 'expense', min(expense_date)::text, min(amount),
         jsonb_build_object('count', count(*), 'category', category, 'expense_ids', jsonb_agg(id))
  FROM public.expenses
  GROUP BY expense_date, amount, category, lower(coalesce(description, '')) HAVING count(*) > 1
UNION ALL
  -- Months with orders but no recorded expenses
  SELECT 'month_without_expenses', 'medium', 'month', to_char(m.month, 'YYYY-MM'), NULL::numeric,
         jsonb_build_object('orders', m.orders)
  FROM (SELECT date_trunc('month', order_date) AS month, count(*) AS orders
        FROM public.orders WHERE order_status <> 'Cancelled' GROUP BY 1) m
  WHERE NOT EXISTS (SELECT 1 FROM public.expenses x WHERE date_trunc('month', x.expense_date) = m.month)
UNION ALL
  -- Orders the sync could not save (open) or gave up on (parked)
  SELECT CASE WHEN attempts >= 8 THEN 'sync_failure_parked' ELSE 'sync_failure_open' END,
         CASE WHEN attempts >= 8 THEN 'high' ELSE 'medium' END,
         'shopify_order', coalesce(order_number, shopify_order_id), NULL::numeric,
         jsonb_build_object('shopify_order_id', shopify_order_id, 'attempts', attempts,
                            'last_error', last_error, 'last_failed_at', last_failed_at)
  FROM public.shopify_order_sync_failures WHERE resolved_at IS NULL
UNION ALL
  -- Order sync has not run cleanly recently
  SELECT 'sync_stale', 'high', 'sync', 'orders_incremental', NULL::numeric,
         jsonb_build_object('last_run_at', max(started_at))
  FROM public.shopify_sync_runs WHERE sync_type = 'orders_incremental'
  HAVING max(started_at) < now() - interval '1 hour' OR max(started_at) IS NULL
UNION ALL
  -- Open orders stuck for more than 21 days
  SELECT 'stale_open_order', 'low', 'order', order_number, total_selling_price,
         jsonb_build_object('order_id', id, 'status', order_status, 'order_date', order_date)
  FROM public.orders
  WHERE order_status IN ('New', 'Shipped') AND order_date < current_date - 21
UNION ALL
  -- Missing payment method
  SELECT 'missing_payment_method', 'low', 'order', order_number, total_selling_price,
         jsonb_build_object('order_id', id, 'order_date', order_date)
  FROM public.orders WHERE order_status <> 'Cancelled' AND payment_gateway IS NULL;
$fn$;

COMMENT ON FUNCTION public.fin_audit_findings() IS
  'Phase 02B: deterministic Financial Auditor checks. Read-only. Each row carries the records needed to verify it.';

-- 5. Data quality overview (counts per check) -----------------------------------
CREATE OR REPLACE FUNCTION public.fin_data_quality()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  SELECT coalesce(jsonb_object_agg(check_code, jsonb_build_object('findings', n, 'severity', severity)), '{}'::jsonb)
  FROM (SELECT check_code, max(severity) AS severity, count(*) AS n FROM public.fin_audit_findings() GROUP BY check_code) x;
$fn$;

-- Only signed-in users can call these; row-level security decides what they see.
REVOKE ALL ON FUNCTION public.fin_period_summary(date, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fin_inventory_valuation() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fin_audit_findings() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fin_data_quality() FROM PUBLIC;
DO $$ BEGIN
  GRANT EXECUTE ON FUNCTION public.fin_period_summary(date, date) TO authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.fin_inventory_valuation() TO authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.fin_audit_findings() TO authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.fin_data_quality() TO authenticated, service_role;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

NOTIFY pgrst, 'reload schema';
