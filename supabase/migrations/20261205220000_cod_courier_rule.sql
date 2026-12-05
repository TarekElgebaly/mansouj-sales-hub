-- Owner workflow (2026-12-05): an order is archived in Shopify only after it is
-- delivered AND its money is collected. So:
-- * Expected courier collections (COD) = shipped (Shipped or Delivered), NOT archived
--   COD orders; unshipped, cancelled and fully returned orders excluded; the amount is
--   the current order total (partial returns already reduce it).
-- * Archived COD orders are collected on the archive date (fin_collections, unchanged).
-- * Kashier / prepaid orders are never courier collections (Kashier rules unchanged).
CREATE OR REPLACE VIEW public.fin_receivables
WITH (security_invoker = true) AS
  SELECT f.order_id, f.order_number, f.order_date, f.order_status,
    CASE WHEN lower(coalesce(f.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END AS channel,
    f.shopify_current_total AS expected,
    coalesce(c.received, 0) AS received,
    f.shopify_current_total - coalesce(c.received, 0) AS outstanding,
    false AS shopify_archived,
    CASE WHEN f.order_status = 'Shipped' THEN 'in_transit' ELSE 'delivered_not_archived' END AS collection_status
  FROM public.fin_order_facts f
  JOIN public.orders o ON o.id = f.order_id
  LEFT JOIN (SELECT order_id, sum(amount) AS received FROM public.fin_cash_transactions
             WHERE status = 'matched' AND order_id IS NOT NULL GROUP BY order_id) c ON c.order_id = f.order_id
  WHERE NOT f.is_cancelled AND f.shopify_current_total > 0
    AND coalesce(o.refund_status, 'none') <> 'full'
    AND lower(coalesce(f.payment_gateway,'')) NOT LIKE '%kashier%'
    AND NOT coalesce(o.is_shopify_archived, false)
    AND (
      (lower(coalesce(f.payment_gateway,'')) LIKE '%cash on delivery%' AND f.order_status IN ('Shipped', 'Delivered'))
      OR (lower(coalesce(f.payment_gateway,'')) NOT LIKE '%cash on delivery%' AND f.order_status = 'Delivered')
    )
    AND f.shopify_current_total - coalesce(c.received, 0) > 0.5
UNION ALL
  SELECT k.order_id, k.order_number, k.paid_date, k.order_status, 'kashier', k.net, 0, k.net, false, k.collection_status
  FROM public.fin_kashier_orders k
  WHERE k.collection_status IN ('pending', 'expected_unconfirmed', 'reported_missing');
REVOKE ALL ON public.fin_receivables FROM anon;
GRANT SELECT ON public.fin_receivables TO authenticated, service_role;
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
  SELECT 'uncollected_cod', 'low', 'Expected courier collections (shipped COD, not archived yet)', 'تحصيلات متوقعة من شركات الشحن (كاش اتشحن ولسه متأرشفش)',
         sum(outstanding), count(*), jsonb_build_object('oldest', min(order_date))
  FROM public.fin_receivables WHERE channel = 'cod' HAVING count(*) > 0
UNION ALL
  SELECT 'kashier_unconfirmed', 'medium', 'Kashier payouts due but no bank deposit recorded', 'تحويلات كاشير ميعادها عدى ومفيش إيداع متسجل',
         sum(outstanding), count(*), jsonb_build_object('oldest', min(order_date))
  FROM public.fin_receivables WHERE channel = 'kashier' AND collection_status = 'expected_unconfirmed' HAVING count(*) > 0
UNION ALL
  SELECT 'kashier_missing', 'high', 'Kashier payouts reported missing or delayed', 'تحويلات كاشير متبلّغ إنها ناقصة أو متأخرة',
         sum(outstanding), count(*), '{}'::jsonb
  FROM public.fin_receivables WHERE channel = 'kashier' AND collection_status = 'reported_missing' HAVING count(*) > 0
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

NOTIFY pgrst, 'reload schema';
