-- Owner rule (2026-12-06): there is no "other" payment method. Every order that is not
-- Kashier is cash: collected into the cash account on its collection date, net of the
-- shipping cost recorded on that order. Kashier transfers, when they arrive, are
-- recorded into the cash account (category kashier_settlement), which also confirms
-- the payout. Same engine everywhere (collections, ledger, receivables).

DROP VIEW IF EXISTS public.fin_cash_ledger;
DROP VIEW IF EXISTS public.fin_collections;
CREATE VIEW public.fin_collections
WITH (security_invoker = true) AS
WITH first_pay AS (SELECT order_id, min(processed_at) AS first_at FROM public.fin_collected_payments GROUP BY order_id),
-- shipping already recorded as its own cash movement for that order: never deduct it twice
ship_recorded AS (SELECT DISTINCT order_id FROM public.fin_cash_transactions WHERE category = 'shipping' AND status <> 'ignored' AND order_id IS NOT NULL),
pay AS (SELECT p.*, row_number() OVER (PARTITION BY p.order_id ORDER BY p.processed_at, p.shopify_transaction_id) AS rn FROM public.fin_collected_payments p)
-- a) payments on their own dates
SELECT o.id AS order_id, o.order_number, o.order_date, 'payment'::text AS basis,
       CASE WHEN lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%' THEN 'cod' ELSE 'other' END AS channel,
       (p.processed_at AT TIME ZONE 'Africa/Cairo')::date AS collected_date,
       p.amount AS gross, 0::numeric AS fees,
       p.amount - CASE WHEN p.rn = 1 AND lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%' AND NOT EXISTS (SELECT 1 FROM ship_recorded s WHERE s.order_id = o.id) THEN coalesce(o.shipping_cost, 0) ELSE 0 END AS net,
       'collected'::text AS collection_status,
       (CASE WHEN p.rn = 1 AND lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%' AND NOT EXISTS (SELECT 1 FROM ship_recorded s WHERE s.order_id = o.id) THEN coalesce(o.shipping_cost, 0) ELSE 0 END)::numeric AS shipping
FROM pay p JOIN public.orders o ON o.id = p.order_id
UNION ALL
-- b) money refunded after the customer had paid, on the refund date
SELECT o.id, o.order_number, o.order_date, 'refund',
       CASE WHEN lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%' THEN 'cod' ELSE 'other' END,
       (r.refund_processed_at AT TIME ZONE 'Africa/Cairo')::date,
       -r.amount_refunded, 0::numeric, -r.amount_refunded, 'collected', 0::numeric
FROM public.order_refunds r
JOIN first_pay fp ON fp.order_id = r.order_id
JOIN public.orders o ON o.id = r.order_id
WHERE r.amount_refunded > 0 AND r.refund_processed_at IS NOT NULL AND r.refund_processed_at >= fp.first_at
  AND NOT ('shopify_store_credit' = ANY (coalesce(r.gateways, '{}'::text[])))
UNION ALL
-- c) archived with no payment transaction on record: previous rule on the FIRST archive date
SELECT o.id, o.order_number, o.order_date,
       CASE WHEN o.payments_synced_at IS NULL THEN 'archive' ELSE 'archive_no_payment_record' END,
       CASE WHEN lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%' THEN 'cod' ELSE 'other' END,
       (o.first_archived_at AT TIME ZONE 'Africa/Cairo')::date,
       coalesce(o.total_selling_price, 0), 0::numeric,
       coalesce(o.total_selling_price, 0) - CASE WHEN lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%' AND NOT EXISTS (SELECT 1 FROM ship_recorded s WHERE s.order_id = o.id) THEN coalesce(o.shipping_cost, 0) ELSE 0 END,
       'collected',
       (CASE WHEN lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%' AND NOT EXISTS (SELECT 1 FROM ship_recorded s WHERE s.order_id = o.id) THEN coalesce(o.shipping_cost, 0) ELSE 0 END)::numeric
FROM public.orders o
WHERE o.first_archived_at IS NOT NULL AND o.order_status <> 'Cancelled'
  AND lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%'
  AND coalesce(o.total_selling_price, 0) > 0
  AND NOT EXISTS (SELECT 1 FROM first_pay fp WHERE fp.order_id = o.id)
UNION ALL
-- d) Kashier settlement (unchanged)
SELECT k.order_id, k.order_number, k.paid_date, 'kashier_payout', 'kashier', k.expected_payout_date,
       k.amount_paid, k.fee + k.fee_vat, k.net, k.collection_status, 0::numeric
FROM public.fin_kashier_orders k
WHERE k.expected_payout_date <= current_date
UNION ALL
-- e) owner-confirmed historical reconciliation (unchanged, undated)
SELECT o.id, o.order_number, o.order_date, 'owner_historical',
       CASE WHEN lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%' THEN 'cod' ELSE 'other' END,
       NULL::date, coalesce(o.total_selling_price, 0), 0::numeric, coalesce(o.total_selling_price, 0),
       'owner_confirmed_historical', 0::numeric
FROM public.fin_historical_collected h JOIN public.orders o ON o.id = h.order_id
WHERE o.first_archived_at IS NULL;
REVOKE ALL ON public.fin_collections FROM anon;
GRANT SELECT ON public.fin_collections TO authenticated, service_role;

DROP VIEW IF EXISTS public.fin_receivables;
CREATE VIEW public.fin_receivables
WITH (security_invoker = true) AS
  SELECT f.order_id, f.order_number, f.order_date, f.order_status,
    'cod'::text AS channel,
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
      f.order_status IN ('Shipped', 'Delivered')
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

-- 3. Cash ledger ------------------------------------------------------------------
CREATE OR REPLACE VIEW public.fin_cash_ledger
WITH (security_invoker = true) AS
-- an order settled by a recorded courier settlement is not added again automatically;
-- extra customer payments recorded by hand (customer_collection) are additional money.
WITH manual_collected AS (
  SELECT DISTINCT order_id FROM public.fin_cash_transactions
  WHERE order_id IS NOT NULL AND status <> 'ignored' AND category = 'courier_settlement'
),
e AS (
  SELECT a.id AS account_id, a.opening_date AS entry_date, 0 AS seq, 'opening'::text AS source,
         a.opening_balance AS amount, 'Opening balance'::text AS description, a.id::text AS ref, NULL::uuid AS order_id, NULL::text AS order_number
  FROM public.fin_accounts a WHERE a.opening_balance IS NOT NULL
  UNION ALL
  SELECT a.id, c.collected_date, 1,
         CASE WHEN c.basis = 'refund' THEN 'order_refund' ELSE 'order_collection' END,
         c.net,
         CASE WHEN c.basis = 'refund' THEN 'Refund ' ELSE 'Cash ' END || c.order_number
           || CASE WHEN c.shipping > 0 THEN ' (gross ' || c.gross || ' − shipping ' || c.shipping || ')' ELSE '' END,
         c.order_id::text || ':' || c.basis || ':' || c.collected_date || ':' || c.gross, c.order_id, c.order_number
  FROM public.fin_collections c
  JOIN public.fin_accounts a ON a.receives_collections AND a.active
  WHERE c.channel = 'cod' AND c.collection_status = 'collected' AND c.collected_date IS NOT NULL
    AND c.collected_date >= coalesce(a.collections_from, a.opening_date + 1)
    AND NOT EXISTS (SELECT 1 FROM manual_collected m WHERE m.order_id = c.order_id)
  UNION ALL
  SELECT t.account_id, t.txn_date, 2, t.category, t.amount,
         coalesce(t.counterparty || ' · ', '') || coalesce(t.description, ''), t.id::text, t.order_id, o.order_number
  FROM public.fin_cash_transactions t
  JOIN public.fin_accounts a ON a.id = t.account_id
  LEFT JOIN public.orders o ON o.id = t.order_id
  WHERE t.status <> 'ignored' AND (a.opening_date IS NULL OR t.txn_date >= a.opening_date)
)
SELECT e.*, a.name AS account,
       sum(e.amount) OVER (PARTITION BY e.account_id ORDER BY e.entry_date, e.seq, e.ref ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance_after
FROM e JOIN public.fin_accounts a ON a.id = e.account_id;
REVOKE ALL ON public.fin_cash_ledger FROM anon;
GRANT SELECT ON public.fin_cash_ledger TO authenticated, service_role;

-- Approved rule (owner, 2026-12-06), replacing the COD-only wording.
UPDATE public.cfo_knowledge SET active = false
WHERE active AND topic = 'Collections' AND rule LIKE 'COD cash = collected amount minus%';
INSERT INTO public.cfo_knowledge (topic, rule, source)
SELECT 'Collections', 'There is no "other" payment method: every order that is not Kashier is cash. Its collection goes into the cash account on the collection date, minus the shipping cost recorded on that order (first payment only). Kashier transfers, when they arrive, go into the cash account (recorded as kashier_settlement on the payout date). Packaging and product costs are never deducted from collections.', 'owner 2026-12-06'
WHERE NOT EXISTS (SELECT 1 FROM public.cfo_knowledge WHERE rule LIKE 'There is no "other" payment method%');

NOTIFY pgrst, 'reload schema';
