-- Money collected per day (owner rules, 2026-12-05):
-- * COD / cash / manual / other: collected on the day the order is archived in
--   Shopify (archive = delivered and paid); amount = current order total.
-- * Kashier: collected on the payout day (2 business days after the order,
--   Fri/Sat/holidays skipped), whatever the delivery or archive date; amount =
--   paid amount − 2.2% fee − 14% VAT on the fee. The 5 EGP transfer fee is per
--   payout day (fin_kashier_settlements). Only payout days up to today count.
CREATE OR REPLACE VIEW public.fin_collections
WITH (security_invoker = true) AS
  SELECT o.id AS order_id, o.order_number, o.order_date, 'archive'::text AS basis,
         CASE WHEN lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END AS channel,
         (o.shopify_archived_at AT TIME ZONE 'Africa/Cairo')::date AS collected_date,
         coalesce(o.total_selling_price, 0) AS gross, 0::numeric AS fees, coalesce(o.total_selling_price, 0) AS net
  FROM public.orders o
  WHERE coalesce(o.is_shopify_archived, false) AND o.shopify_archived_at IS NOT NULL
    AND o.order_status <> 'Cancelled' AND lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%'
    AND coalesce(o.total_selling_price, 0) > 0
UNION ALL
  SELECT k.order_id, k.order_number, k.paid_date, 'kashier_payout', 'kashier', k.expected_payout_date,
         k.amount_paid, k.fee + k.fee_vat, k.net
  FROM public.fin_kashier_orders k
  WHERE k.expected_payout_date <= current_date;
REVOKE ALL ON public.fin_collections FROM anon;
GRANT SELECT ON public.fin_collections TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fin_collections_summary(p_from date, p_to date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH c AS (SELECT * FROM public.fin_collections WHERE collected_date BETWEEN p_from AND p_to),
k AS (SELECT count(DISTINCT collected_date) AS days FROM c WHERE channel = 'kashier')
SELECT jsonb_build_object(
  'from', p_from, 'to', p_to,
  'orders', (SELECT count(*) FROM c),
  'cod', jsonb_build_object('orders', (SELECT count(*) FROM c WHERE channel = 'cod'), 'amount', (SELECT coalesce(sum(net), 0) FROM c WHERE channel = 'cod')),
  'other', jsonb_build_object('orders', (SELECT count(*) FROM c WHERE channel = 'other'), 'amount', (SELECT coalesce(sum(net), 0) FROM c WHERE channel = 'other')),
  'kashier', jsonb_build_object('orders', (SELECT count(*) FROM c WHERE channel = 'kashier'),
     'paid_by_customers', (SELECT coalesce(sum(gross), 0) FROM c WHERE channel = 'kashier'),
     'fees_incl_vat', (SELECT coalesce(sum(fees), 0) FROM c WHERE channel = 'kashier'),
     'transfer_fees', (SELECT days * 5 FROM k),
     'net_received', (SELECT coalesce(sum(net), 0) FROM c WHERE channel = 'kashier') - (SELECT days * 5 FROM k)),
  'total_collected', (SELECT coalesce(sum(net), 0) FROM c) - (SELECT days * 5 FROM k)
);
$fn$;
REVOKE ALL ON FUNCTION public.fin_collections_summary(date, date) FROM PUBLIC;
DO $$ BEGIN
  GRANT EXECUTE ON FUNCTION public.fin_collections_summary(date, date) TO authenticated, service_role;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;
NOTIFY pgrst, 'reload schema';
