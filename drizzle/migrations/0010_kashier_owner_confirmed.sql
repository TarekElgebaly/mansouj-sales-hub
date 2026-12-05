-- Kashier collection rule (owner confirmation, 2026-12-05):
-- * Every Kashier payout whose expected date is on or before 2026-12-05 is
--   collected (owner-confirmed), whatever the delivery/fulfilment/archive state,
--   unless the owner reports that payout day missing/delayed (fin_kashier_issues).
-- * Payout dates after 2026-12-05: 'bank_confirmed' only when a deposit is
--   recorded that day (Kashier account or kashier_settlement), otherwise
--   'expected_unconfirmed' once the date passes, 'pending' before it.
-- * No bank transactions or balances are created by this rule.
-- * Kashier orders are never collected through the Shopify archive rule (no double count).

CREATE TABLE IF NOT EXISTS public.fin_kashier_issues (
  payout_date date PRIMARY KEY,
  note text,
  resolved boolean NOT NULL DEFAULT false,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_kashier_issues TO authenticated;
GRANT ALL ON public.fin_kashier_issues TO service_role;
ALTER TABLE public.fin_kashier_issues ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_kashier_issues finance" ON public.fin_kashier_issues;
CREATE POLICY "fin_kashier_issues finance" ON public.fin_kashier_issues FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

CREATE OR REPLACE VIEW public.fin_kashier_orders
WITH (security_invoker = true) AS
WITH base AS (
  SELECT o.id AS order_id, o.order_number,
    (o.shopify_created_at AT TIME ZONE 'Africa/Cairo')::date AS paid_date,
    public.fin_add_business_days((o.shopify_created_at AT TIME ZONE 'Africa/Cairo')::date, 2) AS expected_payout_date,
    coalesce(o.original_total_price, o.total_selling_price, 0) AS amount_paid,
    round(coalesce(o.original_total_price, o.total_selling_price, 0) * 0.022, 2) AS fee,
    round(round(coalesce(o.original_total_price, o.total_selling_price, 0) * 0.022, 2) * 0.14, 2) AS fee_vat,
    o.order_status, o.refund_status
  FROM public.orders o
  WHERE lower(coalesce(o.payment_gateway, '')) LIKE '%kashier%'
    AND o.order_status <> 'Cancelled'
    AND coalesce(o.original_total_price, o.total_selling_price, 0) > 0
),
dep AS (
  SELECT DISTINCT t.txn_date FROM public.fin_cash_transactions t LEFT JOIN public.fin_accounts a ON a.id = t.account_id
  WHERE t.status <> 'ignored' AND t.amount > 0 AND (t.category = 'kashier_settlement' OR a.kind = 'kashier')
)
SELECT b.order_id, b.order_number, b.paid_date, b.expected_payout_date, b.amount_paid, b.fee, b.fee_vat,
  b.amount_paid - b.fee - b.fee_vat AS net, b.order_status, b.refund_status,
  CASE
    WHEN EXISTS (SELECT 1 FROM public.fin_kashier_issues i WHERE i.payout_date = b.expected_payout_date AND NOT i.resolved) THEN 'reported_missing'
    WHEN EXISTS (SELECT 1 FROM dep WHERE dep.txn_date = b.expected_payout_date) THEN 'bank_confirmed'
    WHEN b.expected_payout_date <= DATE '2026-12-05' THEN 'owner_confirmed'
    WHEN b.expected_payout_date <= current_date THEN 'expected_unconfirmed'
    ELSE 'pending'
  END AS collection_status
FROM base b;
REVOKE ALL ON public.fin_kashier_orders FROM anon;
GRANT SELECT ON public.fin_kashier_orders TO authenticated, service_role;

CREATE OR REPLACE VIEW public.fin_receivables
WITH (security_invoker = true) AS
  SELECT f.order_id, f.order_number, f.order_date, f.order_status,
    CASE WHEN lower(coalesce(f.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END AS channel,
    f.shopify_current_total AS expected,
    coalesce(c.received, 0) AS received,
    f.shopify_current_total - coalesce(c.received, 0) AS outstanding,
    false AS shopify_archived,
    'not_collected'::text AS collection_status
  FROM public.fin_order_facts f
  JOIN public.orders o ON o.id = f.order_id
  LEFT JOIN (SELECT order_id, sum(amount) AS received FROM public.fin_cash_transactions
             WHERE status = 'matched' AND order_id IS NOT NULL GROUP BY order_id) c ON c.order_id = f.order_id
  WHERE NOT f.is_cancelled AND f.shopify_current_total > 0
    AND lower(coalesce(f.payment_gateway,'')) NOT LIKE '%kashier%'
    AND NOT coalesce(o.is_shopify_archived, false)
    AND f.order_status = 'Delivered'
    AND f.shopify_current_total - coalesce(c.received, 0) > 0.5
UNION ALL
  SELECT k.order_id, k.order_number, k.paid_date, k.order_status, 'kashier', k.net, 0, k.net, false, k.collection_status
  FROM public.fin_kashier_orders k
  WHERE k.collection_status IN ('pending', 'expected_unconfirmed', 'reported_missing');
REVOKE ALL ON public.fin_receivables FROM anon;
GRANT SELECT ON public.fin_receivables TO authenticated, service_role;


CREATE OR REPLACE VIEW public.fin_kashier_settlements
WITH (security_invoker = true) AS
WITH exp AS (
  SELECT expected_payout_date AS payout_date, count(*) AS orders, sum(amount_paid) AS gross,
         sum(fee) AS fees, sum(fee_vat) AS fee_vat, sum(net) AS net_orders
  FROM public.fin_kashier_orders GROUP BY 1
),
act AS (
  SELECT t.txn_date AS payout_date, sum(t.amount) AS received, count(*) AS transfers
  FROM public.fin_cash_transactions t LEFT JOIN public.fin_accounts a ON a.id = t.account_id
  WHERE t.status <> 'ignored' AND t.amount > 0 AND (t.category = 'kashier_settlement' OR a.kind = 'kashier')
  GROUP BY 1
)
SELECT coalesce(e.payout_date, a.payout_date) AS payout_date,
  coalesce(e.orders, 0) AS orders, coalesce(e.gross, 0) AS gross, coalesce(e.fees, 0) AS fees,
  coalesce(e.fee_vat, 0) AS fee_vat,
  CASE WHEN e.orders > 0 THEN 5 ELSE 0 END AS transfer_fee,
  coalesce(e.net_orders, 0) - CASE WHEN e.orders > 0 THEN 5 ELSE 0 END AS expected_transfer,
  a.received,
  CASE WHEN a.received IS NULL THEN NULL
       ELSE round(a.received - (coalesce(e.net_orders, 0) - CASE WHEN e.orders > 0 THEN 5 ELSE 0 END), 2) END AS difference,
  CASE WHEN EXISTS (SELECT 1 FROM public.fin_kashier_issues i WHERE i.payout_date = coalesce(e.payout_date, a.payout_date) AND NOT i.resolved) THEN 'reported_missing'
       WHEN a.received IS NULL AND coalesce(e.payout_date, a.payout_date) > current_date THEN 'upcoming'
       WHEN a.received IS NULL AND coalesce(e.payout_date, a.payout_date) <= DATE '2026-12-05' THEN 'owner_confirmed'
       WHEN a.received IS NULL THEN 'not_recorded'
       WHEN abs(a.received - (coalesce(e.net_orders, 0) - CASE WHEN e.orders > 0 THEN 5 ELSE 0 END)) < 1 THEN 'matched'
       ELSE 'difference' END AS status
FROM exp e FULL JOIN act a ON a.payout_date = e.payout_date;
REVOKE ALL ON public.fin_kashier_settlements FROM anon;
GRANT SELECT ON public.fin_kashier_settlements TO authenticated, service_role;

-- Orders Paid: COD/other by archive date; Kashier by payout date when collected
-- (owner-confirmed or bank-confirmed). Expected-but-unconfirmed payouts are listed
-- with status so the UI can show them apart; they are not counted as collected.
CREATE OR REPLACE VIEW public.fin_collections
WITH (security_invoker = true) AS
  SELECT o.id AS order_id, o.order_number, o.order_date, 'archive'::text AS basis,
         CASE WHEN lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END AS channel,
         (o.shopify_archived_at AT TIME ZONE 'Africa/Cairo')::date AS collected_date,
         coalesce(o.total_selling_price, 0) AS gross, 0::numeric AS fees, coalesce(o.total_selling_price, 0) AS net,
         'collected'::text AS collection_status
  FROM public.orders o
  WHERE coalesce(o.is_shopify_archived, false) AND o.shopify_archived_at IS NOT NULL
    AND o.order_status <> 'Cancelled' AND lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%'
    AND coalesce(o.total_selling_price, 0) > 0
UNION ALL
  SELECT k.order_id, k.order_number, k.paid_date, 'kashier_payout', 'kashier', k.expected_payout_date,
         k.amount_paid, k.fee + k.fee_vat, k.net, k.collection_status
  FROM public.fin_kashier_orders k
  WHERE k.expected_payout_date <= current_date;
REVOKE ALL ON public.fin_collections FROM anon;
GRANT SELECT ON public.fin_collections TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fin_collections_summary(p_from date, p_to date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH c AS (SELECT * FROM public.fin_collections WHERE collected_date BETWEEN p_from AND p_to),
ok AS (SELECT * FROM c WHERE collection_status IN ('collected', 'owner_confirmed', 'bank_confirmed')),
k AS (SELECT count(DISTINCT collected_date) AS days FROM ok WHERE channel = 'kashier')
SELECT jsonb_build_object(
  'from', p_from, 'to', p_to,
  'orders', (SELECT count(*) FROM ok),
  'cod', jsonb_build_object('orders', (SELECT count(*) FROM ok WHERE channel = 'cod'), 'amount', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'cod')),
  'other', jsonb_build_object('orders', (SELECT count(*) FROM ok WHERE channel = 'other'), 'amount', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'other')),
  'kashier', jsonb_build_object('orders', (SELECT count(*) FROM ok WHERE channel = 'kashier'),
     'paid_by_customers', (SELECT coalesce(sum(gross), 0) FROM ok WHERE channel = 'kashier'),
     'fees_incl_vat', (SELECT coalesce(sum(fees), 0) FROM ok WHERE channel = 'kashier'),
     'transfer_fees', (SELECT days * 5 FROM k),
     'net_received', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'kashier') - (SELECT days * 5 FROM k),
     'owner_confirmed_net', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'kashier' AND collection_status = 'owner_confirmed'),
     'bank_confirmed_net', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'kashier' AND collection_status = 'bank_confirmed'),
     'expected_unconfirmed', jsonb_build_object('orders', (SELECT count(*) FROM c WHERE channel = 'kashier' AND collection_status = 'expected_unconfirmed'),
                                                 'net', (SELECT coalesce(sum(net), 0) FROM c WHERE channel = 'kashier' AND collection_status = 'expected_unconfirmed')),
     'reported_missing', jsonb_build_object('orders', (SELECT count(*) FROM c WHERE channel = 'kashier' AND collection_status = 'reported_missing'),
                                             'net', (SELECT coalesce(sum(net), 0) FROM c WHERE channel = 'kashier' AND collection_status = 'reported_missing'))),
  'total_collected', (SELECT coalesce(sum(net), 0) FROM ok) - (SELECT days * 5 FROM k)
);
$fn$;

-- Monthly collections (accounting view of money received) next to recorded cash.
CREATE OR REPLACE FUNCTION public.fin_collections_monthly(p_months integer DEFAULT 12)
RETURNS TABLE (month text, collected numeric, kashier_unconfirmed numeric)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  SELECT to_char(date_trunc('month', collected_date), 'YYYY-MM'),
         coalesce(sum(net) FILTER (WHERE collection_status IN ('collected', 'owner_confirmed', 'bank_confirmed')), 0),
         coalesce(sum(net) FILTER (WHERE collection_status = 'expected_unconfirmed'), 0)
  FROM public.fin_collections
  WHERE collected_date >= (date_trunc('month', current_date) - make_interval(months => p_months - 1))::date
  GROUP BY 1 ORDER BY 1;
$fn$;
REVOKE ALL ON FUNCTION public.fin_collections_monthly(integer) FROM PUBLIC;
DO $$ BEGIN
  GRANT EXECUTE ON FUNCTION public.fin_collections_monthly(integer) TO authenticated, service_role;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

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
