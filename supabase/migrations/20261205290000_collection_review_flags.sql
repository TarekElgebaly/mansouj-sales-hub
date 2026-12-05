-- Only flag an unconfirmed first-archive date when it actually decides the
-- collection date (no payment transaction on record).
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
         CASE WHEN o.first_archived_source = 'stored_archive_date' AND o.payments_synced_at IS NOT NULL AND pay.order_id IS NULL THEN 'first_archive_date_not_confirmed_by_shopify_events' END
       ], NULL) AS flags
FROM public.orders o
LEFT JOIN pay ON pay.order_id = o.id
LEFT JOIN ref ON ref.order_id = o.id
LEFT JOIN arc ON arc.order_id = o.id
WHERE o.first_archived_at IS NOT NULL AND o.order_status <> 'Cancelled'
  AND lower(coalesce(o.payment_gateway, '')) NOT LIKE '%kashier%';
NOTIFY pgrst, 'reload schema';
