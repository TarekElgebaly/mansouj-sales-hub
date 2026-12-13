-- Bosta: shipments the customer paid to Bosta ONLINE (owner 2026-12-13).
-- Bosta reports cod 0 for them (wallet.cashCycle.cod 0, only fees) and puts the payment under
-- paymentInfo.{amount, method, capturedStatus} (seen on 8116119090 / 5733447439: method "flash",
-- capturedStatus "SUCCEEDED"). They were classified zero_cod (= paid directly to Mansouj) and collected
-- by the Shopify archive, although Bosta still owes the money.
--   * bosta_deliveries keeps Bosta's payment method / status / online amount (raw, from the details).
--   * bosta_line_core.cod = what Bosta owes for a delivered shipment: Bosta's COD, else the online amount,
--     else the COD the shipment was sent/linked with (bosta_shipments.cod_amount). The last case without
--     online info is flagged needs_cod_review until the owner says "paid to me directly"
--     (bosta_mark_paid_direct, audited), which moves it back to zero_cod.
--   * Everything downstream (bosta_receipt_orders, fin_collections, fin_receivables, receipts) keeps
--     reading bosta_line_core.cod, so such an order leaves the archive collection and stays owed by Bosta
--     until a confirmed transfer. Columns are only appended; no existing column changes.

ALTER TABLE public.bosta_deliveries
  ADD COLUMN IF NOT EXISTS payment_method text,
  ADD COLUMN IF NOT EXISTS payment_status text,
  ADD COLUMN IF NOT EXISTS online_amount numeric(12,2),
  ADD COLUMN IF NOT EXISTS online_paid boolean,
  ADD COLUMN IF NOT EXISTS paid_direct_at timestamptz,
  ADD COLUMN IF NOT EXISTS paid_direct_by uuid,
  ADD COLUMN IF NOT EXISTS paid_direct_by_name text;

CREATE OR REPLACE VIEW public.bosta_line_core
WITH (security_invoker = true) AS
WITH st AS (SELECT collections_from, coalesce(collections_cutover_at, now()) AS cutover, baseline_at FROM public.bosta_settings LIMIT 1),
d0 AS (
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
                       WHERE p.order_id = d.order_id AND p.processed_at < (SELECT cutover FROM st)))) AS collected_before_cutover,
         coalesce(d.cod, 0) AS bosta_cod,
         -- what Bosta owes for a delivered shipment (gross). Mirrors bostaExpected() in src/lib/bosta.ts.
         CASE WHEN d.state IS DISTINCT FROM 45 OR d.paid_direct_at IS NOT NULL OR coalesce(d.cod, 0) > 0 THEN coalesce(d.cod, 0)
              WHEN coalesce(d.online_paid, false) THEN coalesce(nullif(d.online_amount, 0), s.cod_amount, 0)
              ELSE coalesce(s.cod_amount, 0) END AS eff_cod,
         (d.state = 45 AND d.paid_direct_at IS NULL AND coalesce(d.cod, 0) = 0 AND NOT coalesce(d.online_paid, false)
          AND coalesce(s.cod_amount, 0) > 0) AS needs_cod_review,
         CASE WHEN d.paid_direct_at IS NOT NULL THEN 'paid_direct'
              WHEN d.state IS DISTINCT FROM 45 OR coalesce(d.cod, 0) > 0 THEN 'bosta'
              WHEN coalesce(d.online_paid, false) AND coalesce(nullif(d.online_amount, 0), s.cod_amount, 0) > 0 THEN 'online'
              WHEN NOT coalesce(d.online_paid, false) AND coalesce(s.cod_amount, 0) > 0 THEN 'sent_cod'
              ELSE 'bosta' END AS expected_source
  FROM public.bosta_deliveries d
  LEFT JOIN public.orders o ON o.id = d.order_id
  LEFT JOIN public.bosta_shipments s ON s.id = d.shipment_id
),
dd AS (
  SELECT d0.*,
         coalesce(d0.kind = 'in_transit'
          OR d0.terminal_date >= (SELECT collections_from FROM st)
          OR (d0.deposited_at AT TIME ZONE 'Africa/Cairo')::date >= (SELECT collections_from FROM st), false) AS in_window,
         c.scope_at_close AS closure_scope,
         -- closed under the owner-approved opening baseline: listed at the reset, or first seen after it but
         -- finished before it
         (c.tracking_number IS NOT NULL
          OR ((SELECT baseline_at FROM st) IS NOT NULL AND d0.kind IN ('delivered', 'unsuccessful')
              AND d0.terminal_at < (SELECT baseline_at FROM st) AND d0.created_at >= (SELECT baseline_at FROM st))) AS baseline_closed
  FROM d0
  LEFT JOIN public.bosta_baseline_closures c ON c.tracking_number = d0.tracking_number
),
sc AS (
  SELECT dd.*,
         CASE WHEN dd.kind = 'not_picked' THEN 'not_picked'
              WHEN NOT dd.in_window THEN 'previous'
              WHEN dd.order_id IS NULL THEN 'unmatched'
              WHEN dd.kind = 'delivered' AND dd.collected_before_cutover AND dd.eff_cod > 0 THEN 'collected_earlier'
              WHEN dd.kind = 'in_transit' THEN 'in_transit'
              ELSE 'workflow' END AS scope0
  FROM dd
)
SELECT d.tracking_number, d.bosta_delivery_id, d.order_id, d.order_number, d.customer_full_name,
       d.payment_gateway, d.order_status, d.shipment_id, d.match_status, d.match_note, d.type_code,
       d.state, d.exception_code, d.kind, d.created_in_bosta_at, d.terminal_at, d.terminal_date,
       d.eff_cod AS cod,
       CASE WHEN d.kind = 'delivered' THEN d.eff_cod ELSE 0 END AS cod_due,
       d.fee_actual IS NOT NULL AS fee_final,
       coalesce(d.fee_actual, 200)::numeric(12,2) AS fee,
       (CASE WHEN d.kind = 'delivered' THEN d.eff_cod ELSE 0 END - coalesce(d.fee_actual, 200))::numeric(12,2) AS expected_net,
       d.fee_breakdown, d.wallet_net, d.deposited_at, d.cashout_ref,
       coalesce(d.cashout_date, p.payout_date) AS cashout_date,
       p.amount AS cashout_amount,
       d.total_selling_price,
       (d.kind = 'delivered' AND d.eff_cod > 0 AND d.order_id IS NOT NULL
        AND abs(d.eff_cod - coalesce(d.total_selling_price, 0)) > 1) AS cod_differs_from_order,
       CASE WHEN d.baseline_closed THEN 'baseline_closed' ELSE d.scope0 END AS scope,
       d.detail_checked_at, d.updated_at,
       CASE d.kind WHEN 'delivered' THEN CASE WHEN d.eff_cod > 0 THEN 'cod' ELSE 'zero_cod' END
                   WHEN 'unsuccessful' THEN 'returned' ELSE d.kind END AS category,
       d.in_window,
       (d.deposited_at AT TIME ZONE 'Africa/Cairo')::date AS deposited_date,
       d.first_archived_at,
       -- the scope that decides money (Shopify archive collection vs Bosta receivable), frozen at the reset
       CASE WHEN NOT d.baseline_closed THEN NULL ELSE coalesce(d.closure_scope, d.scope0) END AS scope_at_close,
       d.bosta_cod, d.payment_method, d.payment_status, d.online_paid, d.online_amount,
       d.needs_cod_review, d.expected_source, d.paid_direct_at
FROM sc d
LEFT JOIN public.bosta_payouts p ON p.reference = d.cashout_ref;

REVOKE ALL ON public.bosta_line_core FROM anon;
GRANT SELECT ON public.bosta_line_core TO authenticated, service_role;

CREATE OR REPLACE VIEW public.bosta_collection_lines
WITH (security_invoker = true) AS
WITH ri AS (
  SELECT i.tracking_number, i.receipt_id, i.allocated_amount, r.received_date, r.received_amount,
         r.payout_ref AS receipt_payout_ref, r.transfer_ref
  FROM public.bosta_receipt_items i JOIN public.bosta_receipts r ON r.id = i.receipt_id
  WHERE NOT i.voided AND r.voided_at IS NULL
),
rs AS (
  SELECT r.id, r.received_amount + r.other_charges - coalesce(sum(l.expected_net), 0) AS difference,
         bool_and(l.fee_final) AS all_final
  FROM public.bosta_receipts r
  JOIN public.bosta_receipt_items i ON i.receipt_id = r.id AND NOT i.voided
  JOIN public.bosta_line_core l ON l.tracking_number = i.tracking_number
  WHERE r.voided_at IS NULL GROUP BY r.id
),
ded AS (SELECT order_id, sum(amount) AS amount FROM public.fin_order_shipping_deductions GROUP BY order_id),
leg AS (SELECT order_id, sum(gross) AS gross FROM public.fin_order_legacy_cod GROUP BY order_id),
lastline AS (
  SELECT DISTINCT ON (order_id) order_id, tracking_number FROM public.bosta_line_core
  WHERE order_id IS NOT NULL ORDER BY order_id, terminal_at DESC NULLS FIRST, tracking_number
)
SELECT l.tracking_number, l.bosta_delivery_id, l.order_id, l.order_number, l.customer_full_name, l.payment_gateway, l.order_status, l.shipment_id, l.match_status, l.match_note, l.type_code, l.state, l.exception_code, l.kind, l.created_in_bosta_at, l.terminal_at, l.terminal_date, l.cod, l.cod_due, l.fee_final, l.fee, l.expected_net, l.fee_breakdown, l.wallet_net, l.deposited_at, l.cashout_ref, l.cashout_date, l.cashout_amount, l.total_selling_price, l.cod_differs_from_order, l.scope, l.detail_checked_at, l.updated_at, l.category, l.in_window, l.deposited_date, l.first_archived_at,
       CASE WHEN ll.tracking_number IS NOT NULL THEN coalesce(ded.amount, 0) ELSE 0 END::numeric(12,2) AS deducted_in_cash_earlier,
       CASE WHEN l.cod_due > 0 THEN least(l.cod_due, coalesce(leg.gross, 0)) ELSE 0 END::numeric(12,2) AS collected_in_cash_earlier,
       ri.receipt_id, ri.received_date, ri.allocated_amount AS received_amount, ri.transfer_ref,
       CASE WHEN ri.receipt_id IS NULL THEN NULL ELSE rs.difference END::numeric(12,2) AS receipt_difference,
       CASE WHEN l.scope <> 'workflow' THEN l.scope
            WHEN l.category <> 'cod' THEN l.category
            WHEN ri.receipt_id IS NULL THEN CASE WHEN l.fee_final THEN 'pending' ELSE 'estimated' END
            WHEN NOT rs.all_final THEN 'received'
            WHEN abs(rs.difference) < 0.5 THEN 'matched'
            ELSE 'discrepancy' END AS collection_status,
       CASE WHEN ri.receipt_id IS NOT NULL THEN 'settled'
            WHEN l.scope = 'baseline_closed' THEN 'closed_baseline'
            WHEN l.cashout_ref IS NOT NULL THEN 'in_transfer'
            ELSE 'awaiting' END AS settlement_status,
       CASE WHEN ri.receipt_id IS NOT NULL AND rs.all_final AND abs(rs.difference) >= 0.5 THEN 'investigate'
            WHEN ri.receipt_id IS NOT NULL AND l.fee_final THEN 'reconciled'
            WHEN ri.receipt_id IS NOT NULL THEN 'settled'
            WHEN l.scope = 'baseline_closed' THEN 'closed_baseline'
            WHEN CASE WHEN ll.tracking_number IS NOT NULL THEN coalesce(ded.amount, 0) ELSE 0 END <> 0 THEN 'recorded'
            ELSE 'awaiting' END AS expense_status,
       l.bosta_cod, l.payment_method, l.payment_status, l.online_paid, l.online_amount,
       l.needs_cod_review, l.expected_source, l.paid_direct_at
FROM public.bosta_line_core l
LEFT JOIN ri ON ri.tracking_number = l.tracking_number
LEFT JOIN rs ON rs.id = ri.receipt_id
LEFT JOIN lastline ll ON ll.tracking_number = l.tracking_number
LEFT JOIN ded ON ded.order_id = l.order_id
LEFT JOIN leg ON leg.order_id = l.order_id;
REVOKE ALL ON public.bosta_collection_lines FROM anon;
GRANT SELECT ON public.bosta_collection_lines TO authenticated, service_role;

CREATE OR REPLACE VIEW public.bosta_payout_summary
WITH (security_invoker = true) AS
WITH g AS (
  SELECT l.cashout_ref AS reference, max(l.cashout_date) AS payout_date, max(l.cashout_amount) AS bosta_amount,
         count(*) FILTER (WHERE l.scope NOT IN ('previous', 'baseline_closed')) AS window_lines,
         count(*) FILTER (WHERE l.scope <> 'baseline_closed') AS lines,
         count(*) FILTER (WHERE l.category = 'cod') AS cod_orders,
         count(*) FILTER (WHERE l.scope = 'unmatched') AS unmatched_lines,
         count(*) FILTER (WHERE l.order_id IS NOT NULL AND l.receipt_id IS NULL AND l.scope <> 'baseline_closed') AS open_lines,
         coalesce(sum(l.cod_due), 0) AS gross_cod,
         coalesce(sum(l.fee) FILTER (WHERE l.category = 'cod'), 0) AS fees_cod,
         coalesce(sum(l.fee) FILTER (WHERE l.category <> 'cod'), 0) AS fees_other,
         coalesce(sum(l.expected_net), 0) AS expected_transfer,
         coalesce(sum(l.deducted_in_cash_earlier), 0) AS previously_deducted,
         coalesce(sum(l.collected_in_cash_earlier), 0) AS previously_collected,
         bool_and(l.fee_final) AS fees_final,
         max(l.receipt_id::text) AS receipt_id
  FROM public.bosta_collection_lines l
  WHERE l.cashout_ref IS NOT NULL AND l.scope <> 'not_picked'
  GROUP BY l.cashout_ref
)
SELECT g.*, p.description, r.received_amount, r.received_date, r.other_charges, r.confirmed_by_name,
       g.previously_deducted - g.previously_collected AS reconciliation_adjustment,
       CASE WHEN r.id IS NULL THEN NULL ELSE r.received_amount + g.previously_deducted - g.previously_collected END AS balance_impact,
       CASE WHEN r.id IS NULL THEN NULL ELSE r.received_amount + r.other_charges - g.expected_transfer END AS difference,
       CASE WHEN pc.reference IS NOT NULL THEN 'closed_baseline'
            WHEN g.open_lines = g.lines - g.unmatched_lines AND r.id IS NULL THEN 'pending'
            WHEN g.open_lines > 0 THEN 'partial'
            WHEN NOT coalesce(g.fees_final, false) THEN 'received'
            WHEN abs(r.received_amount + r.other_charges - g.expected_transfer) < 0.5 THEN 'matched'
            ELSE 'discrepancy' END AS status,
       -- what Bosta itself reports for this transfer (its receipt), kept apart from what the owner confirms
       p.amount AS reported_amount, p.payout_date AS reported_date, p.collected AS reported_collected,
       p.bosta_fees AS reported_fees, p.pickup_fees AS reported_pickup_fees,
       p.other_charges AS reported_other_charges, p.other_credits AS reported_other_credits,
       p.source AS report_source, p.consistent AS report_consistent, p.fetched_at AS report_fetched_at,
       x.charges_net AS reported_charges_net,
       g.expected_transfer - x.charges_net AS expected_after_charges,
       CASE WHEN p.amount IS NULL THEN NULL ELSE p.amount - (g.expected_transfer - x.charges_net) END AS reported_gap,
       (p.amount IS NOT NULL AND abs(coalesce(p.collected, -1) - g.gross_cod) < 0.01
        AND abs(coalesce(p.bosta_fees, -1) - (g.fees_cod + g.fees_other)) < 0.01) AS report_shipments_complete,
       (pc.reference IS NULL AND r.id IS NULL AND g.open_lines = g.lines - g.unmatched_lines AND g.unmatched_lines = 0
        AND p.amount IS NOT NULL AND coalesce(p.consistent, false) AND coalesce(g.fees_final, false)
        AND abs(coalesce(p.collected, -1) - g.gross_cod) < 0.01
        AND abs(coalesce(p.bosta_fees, -1) - (g.fees_cod + g.fees_other)) < 0.01
        AND abs(p.amount - (g.expected_transfer - x.charges_net)) < 0.5) AS ready_to_confirm,
       p.parts AS report_parts
FROM g
LEFT JOIN public.bosta_payouts p ON p.reference = g.reference
LEFT JOIN public.bosta_receipts r ON r.payout_ref = g.reference AND r.voided_at IS NULL
LEFT JOIN public.bosta_payout_closures pc ON pc.reference = g.reference
CROSS JOIN LATERAL (SELECT coalesce(p.pickup_fees, 0) + coalesce(p.other_charges, 0) - coalesce(p.other_credits, 0) AS charges_net) x
WHERE g.window_lines > 0 OR pc.reference IS NOT NULL;
REVOKE ALL ON public.bosta_payout_summary FROM anon;
GRANT SELECT ON public.bosta_payout_summary TO authenticated, service_role;

-- Owner: "this one was paid to me directly" for a shipment Bosta reports with COD 0 although it was sent
-- with a COD and Bosta shows no online payment. Moves it to zero_cod (archive collection applies again).
CREATE OR REPLACE FUNCTION public.bosta_mark_paid_direct(p_tracking text, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  l record;
  v_before numeric;
  v_after numeric;
BEGIN
  IF NOT coalesce(public.can_finance(v_uid), false) THEN RAISE EXCEPTION 'not allowed'; END IF;
  PERFORM 1 FROM public.bosta_deliveries WHERE tracking_number = p_tracking FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'shipment not found'; END IF;
  SELECT * INTO l FROM public.bosta_collection_lines WHERE tracking_number = p_tracking;
  IF l.paid_direct_at IS NOT NULL THEN RETURN jsonb_build_object('ok', true, 'already', true); END IF;
  IF l.receipt_id IS NOT NULL THEN RAISE EXCEPTION 'this shipment was already settled in a confirmed transfer'; END IF;
  IF l.scope = 'baseline_closed' OR NOT coalesce(l.needs_cod_review, false) THEN
    RAISE EXCEPTION 'this shipment is not waiting for this review';
  END IF;
  SELECT coalesce(nullif(full_name, ''), email) INTO v_name FROM public.profiles WHERE id = v_uid;
  SELECT coalesce(sum(amount), 0) INTO v_before FROM public.fin_cash_ledger;
  UPDATE public.bosta_deliveries
  SET paid_direct_at = now(), paid_direct_by = v_uid, paid_direct_by_name = v_name
  WHERE tracking_number = p_tracking;
  SELECT coalesce(sum(amount), 0) INTO v_after FROM public.fin_cash_ledger;
  INSERT INTO public.bosta_collection_audit (actor, actor_name, action, details)
  VALUES (v_uid, v_name, 'mark_paid_direct', jsonb_build_object(
    'tracking', p_tracking, 'order_id', l.order_id, 'order_number', l.order_number, 'note', nullif(p_note, ''),
    'before', jsonb_build_object('category', l.category, 'owed_by_bosta', l.cod_due, 'fee', l.fee, 'cash_total', v_before),
    'after', jsonb_build_object('category', 'zero_cod', 'owed_by_bosta', 0, 'cash_total', v_after)));
  RETURN jsonb_build_object('ok', true, 'cash_before', v_before, 'cash_after', v_after);
END $$;
REVOKE ALL ON FUNCTION public.bosta_mark_paid_direct(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bosta_mark_paid_direct(text, text) TO authenticated, service_role;
