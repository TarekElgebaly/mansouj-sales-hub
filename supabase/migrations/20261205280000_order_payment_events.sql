-- Order cash events (owner, 2026-12-05; issue found on order #6334).
-- Collections follow real Shopify payment transactions, not the latest archive date:
-- * each successful SALE/CAPTURE is collected on its own processed date (Cairo);
-- * money refunds made after the first payment are paid out on their own refund date;
-- * order edits/exchanges change the order value only; with no price difference
--   there is no transaction, so no cash;
-- * unarchive / cancelled fulfillment / edit / re-archive never move the first
--   archive date (first_archived_at only ever moves earlier) and never count a
--   payment twice (transactions are keyed by their Shopify id);
-- * archived orders whose payments are not (yet) read keep the previous rule
--   (current total on the FIRST archive date) and are flagged for review.
-- Owner-confirmed historical reconciliation and Kashier settlement rules unchanged.

-- 1. Payment transactions -------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_payment_transactions (
  shopify_transaction_id text PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  shopify_order_id text NOT NULL,
  kind text NOT NULL,
  status text NOT NULL,
  gateway text,
  amount numeric(14,2) NOT NULL DEFAULT 0,
  processed_at timestamptz,
  parent_transaction_id text,
  synced_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_payment_transactions_order_idx ON public.order_payment_transactions(order_id);
GRANT SELECT ON public.order_payment_transactions TO authenticated;
GRANT ALL ON public.order_payment_transactions TO service_role;
ALTER TABLE public.order_payment_transactions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "order_payment_transactions finance read" ON public.order_payment_transactions;
CREATE POLICY "order_payment_transactions finance read" ON public.order_payment_transactions FOR SELECT TO authenticated
  USING (public.can_finance(auth.uid()));

-- 2. Archive history ------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS first_archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS first_archived_source text,
  ADD COLUMN IF NOT EXISTS payments_synced_at timestamptz;

CREATE TABLE IF NOT EXISTS public.order_archive_events (
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  event text NOT NULL CHECK (event IN ('archived','unarchived')),
  happened_at timestamptz NOT NULL,
  source text NOT NULL DEFAULT 'sync',
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, event, happened_at)
);
GRANT SELECT ON public.order_archive_events TO authenticated;
GRANT ALL ON public.order_archive_events TO service_role;
ALTER TABLE public.order_archive_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "order_archive_events finance read" ON public.order_archive_events;
CREATE POLICY "order_archive_events finance read" ON public.order_archive_events FOR SELECT TO authenticated
  USING (public.can_finance(auth.uid()));

-- first_archived_at never moves later and is never cleared.
CREATE OR REPLACE FUNCTION public.orders_keep_first_archive()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $fn$
DECLARE cand timestamptz;
BEGIN
  cand := least(
    CASE WHEN TG_OP = 'UPDATE' THEN OLD.first_archived_at END,
    NEW.first_archived_at,
    CASE WHEN coalesce(NEW.is_shopify_archived, false) THEN NEW.shopify_archived_at END);
  IF TG_OP = 'UPDATE' AND cand IS DISTINCT FROM OLD.first_archived_at AND NEW.first_archived_source IS NOT DISTINCT FROM OLD.first_archived_source THEN
    NEW.first_archived_source := CASE WHEN cand = NEW.shopify_archived_at THEN 'sync' ELSE coalesce(NEW.first_archived_source, 'sync') END;
  ELSIF TG_OP = 'INSERT' AND cand IS NOT NULL AND NEW.first_archived_source IS NULL THEN
    NEW.first_archived_source := 'sync';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.first_archived_at IS NOT NULL AND cand = OLD.first_archived_at THEN
    NEW.first_archived_source := OLD.first_archived_source;
  END IF;
  NEW.first_archived_at := cand;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS orders_keep_first_archive ON public.orders;
CREATE TRIGGER orders_keep_first_archive BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_keep_first_archive();

CREATE OR REPLACE FUNCTION public.orders_log_archive_events()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $fn$
BEGIN
  IF coalesce(NEW.is_shopify_archived, false) AND NEW.shopify_archived_at IS NOT NULL
     AND (TG_OP = 'INSERT' OR NOT coalesce(OLD.is_shopify_archived, false) OR OLD.shopify_archived_at IS DISTINCT FROM NEW.shopify_archived_at) THEN
    INSERT INTO public.order_archive_events (order_id, event, happened_at, source)
    VALUES (NEW.id, 'archived', NEW.shopify_archived_at, 'sync') ON CONFLICT DO NOTHING;
  ELSIF TG_OP = 'UPDATE' AND coalesce(OLD.is_shopify_archived, false) AND NOT coalesce(NEW.is_shopify_archived, false) THEN
    INSERT INTO public.order_archive_events (order_id, event, happened_at, source)
    VALUES (NEW.id, 'unarchived', coalesce(NEW.shopify_updated_at, now()), 'sync') ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END
$fn$;
DROP TRIGGER IF EXISTS orders_log_archive_events ON public.orders;
CREATE TRIGGER orders_log_archive_events AFTER INSERT OR UPDATE OF is_shopify_archived, shopify_archived_at ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_log_archive_events();

-- Backfill from what is stored today (the history backfill then corrects re-archived
-- orders from Shopify's own archive events).
UPDATE public.orders SET first_archived_at = shopify_archived_at, first_archived_source = 'stored_archive_date'
WHERE coalesce(is_shopify_archived, false) AND shopify_archived_at IS NOT NULL AND first_archived_at IS NULL;
INSERT INTO public.order_archive_events (order_id, event, happened_at, source)
SELECT id, 'archived', shopify_archived_at, 'stored' FROM public.orders
WHERE coalesce(is_shopify_archived, false) AND shopify_archived_at IS NOT NULL
ON CONFLICT DO NOTHING;

-- 3. Collections ----------------------------------------------------------------
CREATE OR REPLACE VIEW public.fin_collected_payments
WITH (security_invoker = true) AS
SELECT t.order_id, t.shopify_transaction_id, t.amount, t.processed_at, t.gateway
FROM public.order_payment_transactions t
JOIN public.orders o ON o.id = t.order_id
WHERE t.kind IN ('sale','capture') AND t.status = 'success' AND t.processed_at IS NOT NULL
  AND lower(coalesce(t.gateway, '')) NOT LIKE '%kashier%'
  AND o.first_archived_at IS NOT NULL
  AND o.order_status <> 'Cancelled'
  AND lower(coalesce(o.payment_gateway, '')) NOT LIKE '%kashier%';
REVOKE ALL ON public.fin_collected_payments FROM anon;
GRANT SELECT ON public.fin_collected_payments TO authenticated, service_role;

DROP VIEW IF EXISTS public.fin_collections;
CREATE VIEW public.fin_collections
WITH (security_invoker = true) AS
WITH first_pay AS (SELECT order_id, min(processed_at) AS first_at FROM public.fin_collected_payments GROUP BY order_id)
-- a) payments on their own dates
SELECT o.id AS order_id, o.order_number, o.order_date, 'payment'::text AS basis,
       CASE WHEN lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END AS channel,
       (p.processed_at AT TIME ZONE 'Africa/Cairo')::date AS collected_date,
       p.amount AS gross, 0::numeric AS fees, p.amount AS net, 'collected'::text AS collection_status
FROM public.fin_collected_payments p JOIN public.orders o ON o.id = p.order_id
UNION ALL
-- b) money refunded after the customer had paid, on the refund date
SELECT o.id, o.order_number, o.order_date, 'refund',
       CASE WHEN lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END,
       (r.refund_processed_at AT TIME ZONE 'Africa/Cairo')::date,
       -r.amount_refunded, 0::numeric, -r.amount_refunded, 'collected'
FROM public.order_refunds r
JOIN first_pay fp ON fp.order_id = r.order_id
JOIN public.orders o ON o.id = r.order_id
WHERE r.amount_refunded > 0 AND r.refund_processed_at IS NOT NULL AND r.refund_processed_at >= fp.first_at
  AND NOT ('shopify_store_credit' = ANY (coalesce(r.gateways, '{}'::text[])))
UNION ALL
-- c) archived with no payment transaction on record: previous rule on the FIRST archive date
SELECT o.id, o.order_number, o.order_date,
       CASE WHEN o.payments_synced_at IS NULL THEN 'archive' ELSE 'archive_no_payment_record' END,
       CASE WHEN lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END,
       (o.first_archived_at AT TIME ZONE 'Africa/Cairo')::date,
       coalesce(o.total_selling_price, 0), 0::numeric, coalesce(o.total_selling_price, 0), 'collected'
FROM public.orders o
WHERE o.first_archived_at IS NOT NULL AND o.order_status <> 'Cancelled'
  AND lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%'
  AND coalesce(o.total_selling_price, 0) > 0
  AND NOT EXISTS (SELECT 1 FROM first_pay fp WHERE fp.order_id = o.id)
UNION ALL
-- d) Kashier settlement (unchanged)
SELECT k.order_id, k.order_number, k.paid_date, 'kashier_payout', 'kashier', k.expected_payout_date,
       k.amount_paid, k.fee + k.fee_vat, k.net, k.collection_status
FROM public.fin_kashier_orders k
WHERE k.expected_payout_date <= current_date
UNION ALL
-- e) owner-confirmed historical reconciliation (unchanged, undated)
SELECT o.id, o.order_number, o.order_date, 'owner_historical',
       CASE WHEN lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END,
       NULL::date, coalesce(o.total_selling_price, 0), 0::numeric, coalesce(o.total_selling_price, 0),
       'owner_confirmed_historical'
FROM public.fin_historical_collected h JOIN public.orders o ON o.id = h.order_id
WHERE o.first_archived_at IS NULL;
REVOKE ALL ON public.fin_collections FROM anon;
GRANT SELECT ON public.fin_collections TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fin_collections_summary(p_from date, p_to date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH c AS (SELECT * FROM public.fin_collections WHERE collected_date BETWEEN p_from AND p_to),
ok AS (SELECT * FROM c WHERE collection_status IN ('collected', 'owner_confirmed', 'bank_confirmed')),
k AS (SELECT count(DISTINCT collected_date) AS days FROM ok WHERE channel = 'kashier'),
cnt AS (SELECT channel, count(DISTINCT order_id) FILTER (WHERE net > 0) AS orders FROM ok GROUP BY channel)
SELECT jsonb_build_object(
  'from', p_from, 'to', p_to,
  'orders', (SELECT count(DISTINCT order_id) FILTER (WHERE net > 0) FROM ok),
  'cod', jsonb_build_object('orders', coalesce((SELECT orders FROM cnt WHERE channel = 'cod'), 0), 'amount', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'cod')),
  'other', jsonb_build_object('orders', coalesce((SELECT orders FROM cnt WHERE channel = 'other'), 0), 'amount', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'other')),
  'kashier', jsonb_build_object('orders', coalesce((SELECT orders FROM cnt WHERE channel = 'kashier'), 0),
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
  'payments', jsonb_build_object(
     'payment_transactions', (SELECT count(*) FROM ok WHERE basis = 'payment'),
     'additional_payments_on_earlier_orders', (SELECT count(*) FROM ok o WHERE basis = 'payment'
         AND EXISTS (SELECT 1 FROM public.fin_collections e WHERE e.order_id = o.order_id AND e.basis = 'payment' AND e.collected_date < o.collected_date)),
     'refunds_paid_out', (SELECT coalesce(-sum(net), 0) FROM ok WHERE basis = 'refund'),
     'archive_rule_no_payment_record', (SELECT coalesce(sum(net), 0) FROM ok WHERE basis IN ('archive', 'archive_no_payment_record'))),
  'total_collected', (SELECT coalesce(sum(net), 0) FROM ok) - (SELECT days * 5 FROM k),
  'historical_owner_confirmed_undated', (SELECT jsonb_build_object('orders', count(*), 'amount', coalesce(sum(net), 0))
     FROM public.fin_collections WHERE collection_status = 'owner_confirmed_historical')
);
$fn$;

-- 4. Receivables: an order that was archived (collected) and is now unarchived for an
--    edit owes only what exceeds the payments already received.
DROP VIEW IF EXISTS public.fin_receivables;
CREATE VIEW public.fin_receivables
WITH (security_invoker = true) AS
  SELECT f.order_id, f.order_number, f.order_date, f.order_status,
    CASE WHEN lower(coalesce(f.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END AS channel,
    f.shopify_current_total AS expected,
    coalesce(c.received, 0) + CASE WHEN o.first_archived_at IS NOT NULL THEN coalesce(pp.paid, f.shopify_current_total) ELSE 0 END AS received,
    f.shopify_current_total - coalesce(c.received, 0)
      - CASE WHEN o.first_archived_at IS NOT NULL THEN coalesce(pp.paid, f.shopify_current_total) ELSE 0 END AS outstanding,
    false AS shopify_archived,
    CASE WHEN o.first_archived_at IS NOT NULL THEN 'additional_after_edit'
         WHEN f.order_status = 'Shipped' THEN 'in_transit' ELSE 'delivered_not_archived' END AS collection_status
  FROM public.fin_order_facts f
  JOIN public.orders o ON o.id = f.order_id
  LEFT JOIN (SELECT order_id, sum(amount) AS received FROM public.fin_cash_transactions
             WHERE status = 'matched' AND order_id IS NOT NULL GROUP BY order_id) c ON c.order_id = f.order_id
  LEFT JOIN (SELECT order_id, sum(amount) AS paid FROM public.fin_collected_payments GROUP BY order_id) pp ON pp.order_id = f.order_id
  WHERE NOT f.is_cancelled AND f.shopify_current_total > 0
    AND coalesce(o.refund_status, 'none') <> 'full'
    AND lower(coalesce(f.payment_gateway,'')) NOT LIKE '%kashier%'
    AND NOT coalesce(o.is_shopify_archived, false)
    AND NOT EXISTS (SELECT 1 FROM public.fin_historical_collected h WHERE h.order_id = f.order_id)
    AND (
      (lower(coalesce(f.payment_gateway,'')) LIKE '%cash on delivery%' AND f.order_status IN ('Shipped', 'Delivered'))
      OR (lower(coalesce(f.payment_gateway,'')) NOT LIKE '%cash on delivery%' AND f.order_status = 'Delivered')
      OR o.first_archived_at IS NOT NULL
    )
    AND f.shopify_current_total - coalesce(c.received, 0)
        - CASE WHEN o.first_archived_at IS NOT NULL THEN coalesce(pp.paid, f.shopify_current_total) ELSE 0 END > 0.5
UNION ALL
  SELECT k.order_id, k.order_number, k.paid_date, k.order_status, 'kashier', k.net, 0, k.net, false, k.collection_status
  FROM public.fin_kashier_orders k
  WHERE k.collection_status IN ('pending', 'expected_unconfirmed', 'reported_missing');
REVOKE ALL ON public.fin_receivables FROM anon;
GRANT SELECT ON public.fin_receivables TO authenticated, service_role;

-- 5. Financial event history per order ----------------------------------------
CREATE OR REPLACE VIEW public.fin_order_financial_events
WITH (security_invoker = true) AS
SELECT o.id AS order_id, o.order_number, o.shopify_created_at AS happened_at, 'order_placed'::text AS event,
       o.original_total_price AS amount, 'order value (not cash)'::text AS note
FROM public.orders o
UNION ALL
SELECT o.id, o.order_number, o.shopify_updated_at, 'current_order_value', o.total_selling_price,
       'value after edits/exchanges/refunds (not cash)'
FROM public.orders o WHERE o.original_total_price IS DISTINCT FROM o.total_selling_price
UNION ALL
SELECT t.order_id, o.order_number, t.processed_at, 'payment_' || t.kind || '_' || t.status, t.amount,
       coalesce(t.gateway, '') || ' #' || t.shopify_transaction_id
FROM public.order_payment_transactions t JOIN public.orders o ON o.id = t.order_id
UNION ALL
SELECT r.order_id, o.order_number, r.refund_processed_at,
       CASE WHEN 'shopify_store_credit' = ANY (coalesce(r.gateways, '{}'::text[])) THEN 'refund_store_credit' ELSE 'refund_money' END,
       -r.amount_refunded, 'refund #' || r.shopify_refund_id
FROM public.order_refunds r JOIN public.orders o ON o.id = r.order_id
UNION ALL
SELECT a.order_id, o.order_number, a.happened_at, a.event, NULL::numeric, a.source
FROM public.order_archive_events a JOIN public.orders o ON o.id = a.order_id;
REVOKE ALL ON public.fin_order_financial_events FROM anon;
GRANT SELECT ON public.fin_order_financial_events TO authenticated, service_role;

-- 6. Orders needing review (never invented: flagged instead) --------------------
CREATE OR REPLACE VIEW public.fin_collection_review
WITH (security_invoker = true) AS
WITH pay AS (SELECT order_id, sum(amount) AS paid, count(*) AS n, min(processed_at) AS first_at FROM public.fin_collected_payments GROUP BY order_id),
ref AS (SELECT r.order_id, sum(r.amount_refunded) AS refunded FROM public.order_refunds r JOIN pay ON pay.order_id = r.order_id
        WHERE r.amount_refunded > 0 AND r.refund_processed_at >= pay.first_at
          AND NOT ('shopify_store_credit' = ANY (coalesce(r.gateways, '{}'::text[]))) GROUP BY r.order_id),
arc AS (SELECT order_id, count(*) FILTER (WHERE event = 'archived') AS archived_n, count(*) FILTER (WHERE event = 'unarchived') AS unarchived_n
        FROM public.order_archive_events GROUP BY order_id)
SELECT o.id AS order_id, o.order_number, o.order_date, o.first_archived_at, o.first_archived_source, o.shopify_archived_at,
       o.total_selling_price AS order_value, pay.paid, pay.n AS payments, coalesce(ref.refunded, 0) AS refunded_after_payment,
       coalesce(pay.paid, 0) - coalesce(ref.refunded, 0) AS net_collected,
       array_remove(ARRAY[
         CASE WHEN o.payments_synced_at IS NULL THEN 'payments_not_read_yet' END,
         CASE WHEN o.payments_synced_at IS NOT NULL AND pay.order_id IS NULL THEN 'no_payment_record_archive_date_used' END,
         CASE WHEN pay.order_id IS NOT NULL AND abs(coalesce(pay.paid, 0) - coalesce(ref.refunded, 0) - coalesce(o.total_selling_price, 0)) > 1 THEN 'collected_differs_from_order_value' END,
         CASE WHEN coalesce(arc.unarchived_n, 0) > 0 OR coalesce(arc.archived_n, 0) > 1 THEN 'rearchived' END,
         CASE WHEN pay.n > 1 THEN 'multiple_payments' END,
         CASE WHEN o.first_archived_source = 'stored_archive_date' AND o.payments_synced_at IS NOT NULL THEN 'first_archive_date_not_confirmed_by_shopify_events' END
       ], NULL) AS flags
FROM public.orders o
LEFT JOIN pay ON pay.order_id = o.id
LEFT JOIN ref ON ref.order_id = o.id
LEFT JOIN arc ON arc.order_id = o.id
WHERE o.first_archived_at IS NOT NULL AND o.order_status <> 'Cancelled'
  AND lower(coalesce(o.payment_gateway, '')) NOT LIKE '%kashier%';
REVOKE ALL ON public.fin_collection_review FROM anon;
GRANT SELECT ON public.fin_collection_review TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
