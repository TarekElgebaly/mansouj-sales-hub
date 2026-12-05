-- Shopify archive status is NOT verified collection (owner, 2026-12-05).
-- Receivables again include archived orders, flagged so they can be shown apart.
CREATE OR REPLACE VIEW public.fin_receivables
WITH (security_invoker = true) AS
SELECT f.order_id, f.order_number, f.order_date, f.order_status,
  CASE WHEN lower(coalesce(f.payment_gateway,'')) LIKE '%kashier%' THEN 'kashier'
       WHEN lower(coalesce(f.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod'
       ELSE 'other' END AS channel,
  f.shopify_current_total - f.gateway_fee_estimate AS expected,
  coalesce(c.received, 0) AS received,
  f.shopify_current_total - f.gateway_fee_estimate - coalesce(c.received, 0) AS outstanding,
  coalesce(o.is_shopify_archived, false) AS shopify_archived
FROM public.fin_order_facts f
JOIN public.orders o ON o.id = f.order_id
LEFT JOIN (SELECT order_id, sum(amount) AS received FROM public.fin_cash_transactions
           WHERE status = 'matched' AND order_id IS NOT NULL GROUP BY order_id) c ON c.order_id = f.order_id
WHERE NOT f.is_cancelled AND f.shopify_current_total > 0
  AND (f.order_status = 'Delivered' OR lower(coalesce(f.payment_gateway,'')) LIKE '%kashier%')
  AND f.shopify_current_total - f.gateway_fee_estimate - coalesce(c.received, 0) > 0.5;
REVOKE ALL ON public.fin_receivables FROM anon;
GRANT SELECT ON public.fin_receivables TO authenticated, service_role;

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
    'payroll', (SELECT coalesce(sum(monthly_salary), 0) FROM public.employees WHERE active)),
  'unmatched_transactions', (SELECT count(*) FROM public.fin_cash_transactions WHERE status = 'unmatched')
);
$fn$;
NOTIFY pgrst, 'reload schema';
