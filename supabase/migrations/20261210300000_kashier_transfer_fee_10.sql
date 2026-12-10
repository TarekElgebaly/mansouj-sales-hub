-- Owner decision 2026-12-10: Kashier deducts 10 EGP per daily transfer (not 5). Every
-- transfer arrived 5 EGP below the expected amount. Fee 2.2% + 14% VAT and the payout dates
-- are unchanged; recorded deposits are not touched.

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
  CASE WHEN e.orders > 0 THEN 10 ELSE 0 END AS transfer_fee,
  coalesce(e.net_orders, 0) - CASE WHEN e.orders > 0 THEN 10 ELSE 0 END AS expected_transfer,
  a.received,
  CASE WHEN a.received IS NULL THEN NULL
       ELSE round(a.received - (coalesce(e.net_orders, 0) - CASE WHEN e.orders > 0 THEN 10 ELSE 0 END), 2) END AS difference,
  CASE WHEN EXISTS (SELECT 1 FROM public.fin_kashier_issues i WHERE i.payout_date = coalesce(e.payout_date, a.payout_date) AND NOT i.resolved) THEN 'reported_missing'
       WHEN a.received IS NULL AND coalesce(e.payout_date, a.payout_date) > current_date THEN 'upcoming'
       WHEN a.received IS NULL AND coalesce(e.payout_date, a.payout_date) <= DATE '2026-12-05' THEN 'owner_confirmed'
       WHEN a.received IS NULL THEN 'not_recorded'
       WHEN abs(a.received - (coalesce(e.net_orders, 0) - CASE WHEN e.orders > 0 THEN 10 ELSE 0 END)) < 1 THEN 'matched'
       ELSE 'difference' END AS status
FROM exp e FULL JOIN act a ON a.payout_date = e.payout_date;
REVOKE ALL ON public.fin_kashier_settlements FROM anon;
GRANT SELECT ON public.fin_kashier_settlements TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fin_collections_summary(p_from date, p_to date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH c AS (SELECT * FROM public.fin_collections WHERE collected_date BETWEEN p_from AND p_to),
ok AS (SELECT * FROM c WHERE collection_status IN ('collected', 'owner_confirmed', 'bank_confirmed')),
k AS (SELECT count(DISTINCT collected_date) AS days FROM ok WHERE channel = 'kashier'),
cnt AS (SELECT channel, count(DISTINCT order_id) FILTER (WHERE net > 0) AS orders FROM ok GROUP BY channel)
SELECT jsonb_build_object(
  'from', p_from, 'to', p_to,
  'orders', (SELECT count(DISTINCT order_id) FILTER (WHERE net > 0) FROM ok),
  'cod', jsonb_build_object('orders', coalesce((SELECT orders FROM cnt WHERE channel = 'cod'), 0), 'amount', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'cod'), 'gross', (SELECT coalesce(sum(gross), 0) FROM ok WHERE channel = 'cod'), 'shipping', (SELECT coalesce(sum(shipping), 0) FROM ok WHERE channel = 'cod')),
  'other', jsonb_build_object('orders', coalesce((SELECT orders FROM cnt WHERE channel = 'other'), 0), 'amount', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'other')),
  'kashier', jsonb_build_object('orders', coalesce((SELECT orders FROM cnt WHERE channel = 'kashier'), 0),
     'paid_by_customers', (SELECT coalesce(sum(gross), 0) FROM ok WHERE channel = 'kashier'),
     'fees_incl_vat', (SELECT coalesce(sum(fees), 0) FROM ok WHERE channel = 'kashier'),
     'transfer_fees', (SELECT days * 10 FROM k),
     'net_received', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'kashier') - (SELECT days * 10 FROM k),
     'owner_confirmed_net', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'kashier' AND collection_status = 'owner_confirmed'),
     'bank_confirmed_net', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'kashier' AND collection_status = 'bank_confirmed'),
     'expected_unconfirmed', jsonb_build_object('orders', (SELECT count(*) FROM c WHERE channel = 'kashier' AND collection_status = 'expected_unconfirmed'),
                                                 'net', (SELECT coalesce(sum(net), 0) FROM c WHERE channel = 'kashier' AND collection_status = 'expected_unconfirmed')),
     'reported_missing', jsonb_build_object('orders', (SELECT count(*) FROM c WHERE channel = 'kashier' AND collection_status = 'reported_missing'),
                                             'net', (SELECT coalesce(sum(net), 0) FROM c WHERE channel = 'kashier' AND collection_status = 'reported_missing'))),
  'payments', jsonb_build_object(
     'payment_transactions', (SELECT count(*) FROM ok WHERE basis = 'payment'),
     'additional_payments_on_earlier_orders', (SELECT count(*) FROM ok o WHERE basis = 'payment'
         AND EXISTS (SELECT 1 FROM public.fin_collections e WHERE e.order_id = o.order_id AND e.basis = 'payment' AND e.collected_date < o.collected_date)),
     'refunds_paid_out', (SELECT coalesce(-sum(net), 0) FROM ok WHERE basis = 'refund'),
     'archive_rule_no_payment_record', (SELECT coalesce(sum(net), 0) FROM ok WHERE basis IN ('archive', 'archive_no_payment_record'))),
  'gross_collected', (SELECT coalesce(sum(gross), 0) FROM ok),
  'shipping_deducted', (SELECT coalesce(sum(shipping), 0) FROM ok),
  'cod_orders_without_shipping_cost', (SELECT count(DISTINCT ok.order_id) FROM ok JOIN public.orders o ON o.id = ok.order_id
       WHERE ok.channel = 'cod' AND ok.net > 0 AND ok.shipping = 0 AND coalesce(o.shipping_cost, 0) = 0),
  'kashier_fees', (SELECT coalesce(sum(fees), 0) FROM ok WHERE channel = 'kashier') + (SELECT days * 10 FROM k),
  'total_collected', (SELECT coalesce(sum(net), 0) FROM ok) - (SELECT days * 10 FROM k),
  'historical_owner_confirmed_undated', (SELECT jsonb_build_object('orders', count(*), 'amount', coalesce(sum(net), 0))
     FROM public.fin_collections WHERE collection_status = 'owner_confirmed_historical')
);
$fn$;

UPDATE public.cfo_knowledge
SET rule = replace(rule, '5 EGP once per daily transfer', '10 EGP once per daily transfer (owner 2026-12-10)')
WHERE rule LIKE '%5 EGP once per daily transfer%';

NOTIFY pgrst, 'reload schema';
