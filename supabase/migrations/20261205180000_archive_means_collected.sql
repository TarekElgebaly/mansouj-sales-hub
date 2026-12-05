-- Owner policy (2026-12-05): archiving an order in Shopify means it was delivered
-- AND the money was received. Archived orders are therefore collected and leave
-- receivables. (Column list unchanged; shopify_archived is now always false here.)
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
  AND NOT coalesce(o.is_shopify_archived, false)
  AND (f.order_status = 'Delivered' OR lower(coalesce(f.payment_gateway,'')) LIKE '%kashier%')
  AND f.shopify_current_total - f.gateway_fee_estimate - coalesce(c.received, 0) > 0.5;
REVOKE ALL ON public.fin_receivables FROM anon;
GRANT SELECT ON public.fin_receivables TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
