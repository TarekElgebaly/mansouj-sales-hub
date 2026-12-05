-- One-time owner-confirmed historical reconciliation as of 2026-12-05.
-- Every non-Kashier order that was Delivered (not cancelled, not fully returned)
-- and not archived in Shopify on 2026-12-05 is treated as delivered, collected and
-- financially archived. The list is frozen here, so orders delivered later still
-- follow the normal rule (Shopify archive = delivered and collected).
-- Shopify data is not changed, nothing is archived in Shopify, and no collection
-- date, bank transaction or cash balance is created (collection date stays unknown).
-- Kashier keeps its own settlement rules. In-transit, unshipped, cancelled and
-- fully returned orders are excluded.

CREATE TABLE IF NOT EXISTS public.fin_historical_collected (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE RESTRICT,
  order_number text,
  order_status_at_confirmation text,
  amount_at_confirmation numeric(14,2),
  confirmed_on date NOT NULL DEFAULT DATE '2026-12-05',
  note text NOT NULL DEFAULT 'owner-confirmed historical collection (one-time reconciliation)'
);
GRANT SELECT ON public.fin_historical_collected TO authenticated;
GRANT ALL ON public.fin_historical_collected TO service_role;
ALTER TABLE public.fin_historical_collected ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_historical_collected read finance" ON public.fin_historical_collected;
CREATE POLICY "fin_historical_collected read finance" ON public.fin_historical_collected FOR SELECT TO authenticated
  USING (public.can_finance(auth.uid()));

INSERT INTO public.fin_historical_collected (order_id, order_number, order_status_at_confirmation, amount_at_confirmation)
SELECT o.id, o.order_number, o.order_status, o.total_selling_price
FROM public.orders o
WHERE o.order_status = 'Delivered'
  AND NOT coalesce(o.is_shopify_archived, false)
  AND coalesce(o.refund_status, 'none') <> 'full'
  AND lower(coalesce(o.payment_gateway, '')) NOT LIKE '%kashier%'
  AND (o.shopify_created_at AT TIME ZONE 'Africa/Cairo')::date <= DATE '2026-12-05'
ON CONFLICT (order_id) DO NOTHING;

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
    AND NOT EXISTS (SELECT 1 FROM public.fin_historical_collected h WHERE h.order_id = f.order_id)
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
  WHERE k.expected_payout_date <= current_date
UNION ALL
  -- Owner-confirmed historical collections: no collection date is known, so none is invented.
  SELECT o.id, o.order_number, o.order_date, 'owner_historical',
         CASE WHEN lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END,
         NULL::date, coalesce(o.total_selling_price, 0), 0::numeric, coalesce(o.total_selling_price, 0),
         'owner_confirmed_historical'
  FROM public.fin_historical_collected h JOIN public.orders o ON o.id = h.order_id
  WHERE NOT coalesce(o.is_shopify_archived, false);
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
  'total_collected', (SELECT coalesce(sum(net), 0) FROM ok) - (SELECT days * 5 FROM k),
  'historical_owner_confirmed_undated', (SELECT jsonb_build_object('orders', count(*), 'amount', coalesce(sum(net), 0))
     FROM public.fin_collections WHERE collection_status = 'owner_confirmed_historical')
);
$fn$;

NOTIFY pgrst, 'reload schema';
