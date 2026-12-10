-- Bosta collections fixes (2026-12-10, after the first live sync):
-- * Bosta keeps shipments that were created but never picked up ("New", states 10/11/20).
--   They are not in transit and not receivables: scope 'not_picked' (no effect on cash,
--   receivables or collections until Bosta picks them up).
-- * wallet.cashout.amount on a delivery is not the payout's transfer amount (verified live:
--   WEDCOD09DEC26 shows 118,332.82 there vs 14,360.50 transferred), so it is not used as
--   the payout amount; only Bosta's cashout list (bosta_payouts) may supply it.
CREATE OR REPLACE VIEW public.bosta_line_core
WITH (security_invoker = true) AS
WITH st AS (SELECT collections_from, coalesce(collections_cutover_at, now()) AS cutover FROM public.bosta_settings LIMIT 1),
d AS (
  SELECT d.*, o.order_number, o.customer_full_name, o.payment_gateway, o.order_status,
         o.first_archived_at, o.total_selling_price,
         CASE WHEN d.state = 45 THEN 'delivered'
              WHEN d.state IN (46, 48, 49, 100, 101) THEN 'unsuccessful'
              WHEN d.state IS NULL OR d.state IN (10, 11, 20) THEN 'not_picked'
              ELSE 'in_transit' END AS kind,
         (d.terminal_at AT TIME ZONE 'Africa/Cairo')::date AS terminal_date,
         coalesce(d.fees, CASE WHEN s.cost_status = 'verified' THEN s.actual_shipping_cost END) AS fee_actual,
         (d.order_id IS NOT NULL AND (
            o.first_archived_at < (SELECT cutover FROM st)
            OR EXISTS (SELECT 1 FROM public.fin_collected_payments p
                       WHERE p.order_id = d.order_id AND p.processed_at < (SELECT cutover FROM st)))) AS collected_before_cutover
  FROM public.bosta_deliveries d
  LEFT JOIN public.orders o ON o.id = d.order_id
  LEFT JOIN public.bosta_shipments s ON s.id = d.shipment_id
)
SELECT d.tracking_number, d.bosta_delivery_id, d.order_id, d.order_number, d.customer_full_name,
       d.payment_gateway, d.order_status, d.shipment_id, d.match_status, d.match_note, d.type_code,
       d.state, d.exception_code, d.kind, d.created_in_bosta_at, d.terminal_at, d.terminal_date,
       coalesce(d.cod, 0) AS cod,
       CASE WHEN d.kind = 'delivered' THEN coalesce(d.cod, 0) ELSE 0 END AS cod_due,
       d.fee_actual IS NOT NULL AS fee_final,
       coalesce(d.fee_actual, 200)::numeric(12,2) AS fee,
       (CASE WHEN d.kind = 'delivered' THEN coalesce(d.cod, 0) ELSE 0 END - coalesce(d.fee_actual, 200))::numeric(12,2) AS expected_net,
       d.fee_breakdown, d.wallet_net, d.deposited_at, d.cashout_ref,
       coalesce(d.cashout_date, p.payout_date) AS cashout_date,
       p.amount AS cashout_amount,
       d.total_selling_price,
       (d.kind = 'delivered' AND coalesce(d.cod, 0) > 0 AND d.order_id IS NOT NULL
        AND abs(coalesce(d.cod, 0) - coalesce(d.total_selling_price, 0)) > 1) AS cod_differs_from_order,
       CASE WHEN d.kind IN ('delivered', 'unsuccessful') AND d.terminal_date < (SELECT collections_from FROM st) THEN 'previous'
            WHEN d.kind = 'not_picked' THEN 'not_picked'
            WHEN d.order_id IS NULL THEN 'unmatched'
            WHEN d.collected_before_cutover AND coalesce(d.cod, 0) > 0 THEN 'previous'
            WHEN d.kind = 'in_transit' THEN 'in_transit'
            ELSE 'workflow' END AS scope,
       d.detail_checked_at, d.updated_at
FROM d
LEFT JOIN public.bosta_payouts p ON p.reference = d.cashout_ref;
REVOKE ALL ON public.bosta_line_core FROM anon;
GRANT SELECT ON public.bosta_line_core TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
