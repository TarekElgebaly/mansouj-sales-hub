-- Bosta opening baseline (owner instruction 2026-12-10 21:00 Cairo): a clean start for the Bosta workflow.
-- * Every finished Bosta shipment that is still open at the reset (not settled in a confirmed transfer) and every
--   open transfer is CLOSED under an owner-approved opening baseline — not marked received or paid.
-- * No money moves: no cash transaction, expense, adjustment or reversal is created, changed or deleted.
--   What decides money (Shopify archive collection vs Bosta receivable, receivables exclusions) is frozen as it was
--   at the reset (scope_at_close), so the cash ledger is identical before and after.
-- * Shipments not finished at the reset (in transit / not picked up) stay in the workflow and follow the approved
--   rules when they finish after it. A shipment first seen after the reset but finished before it is closed too.
-- * Closed shipments and transfers cannot be confirmed later (trigger) and the sync leaves them alone (app code).
-- * History is kept: closure rows snapshot each item; nothing is deleted.

ALTER TABLE public.bosta_settings ADD COLUMN IF NOT EXISTS baseline_at timestamptz;
ALTER TABLE public.bosta_settings ADD COLUMN IF NOT EXISTS baseline_note text;

CREATE TABLE IF NOT EXISTS public.bosta_baseline_closures (
  tracking_number text PRIMARY KEY,
  closed_at timestamptz NOT NULL,
  scope_at_close text NOT NULL,
  category text,
  order_id uuid,
  order_number text,
  cashout_ref text,
  cod numeric(12,2),
  fee numeric(12,2),
  fee_final boolean,
  expected_net numeric(12,2),
  deducted_in_cash_earlier numeric(12,2),
  expense_status text,
  snapshot jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS public.bosta_payout_closures (
  reference text PRIMARY KEY,
  closed_at timestamptz NOT NULL,
  status_at_close text NOT NULL,
  snapshot jsonb NOT NULL
);
ALTER TABLE public.bosta_baseline_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bosta_payout_closures ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bosta baseline closures read" ON public.bosta_baseline_closures;
CREATE POLICY "bosta baseline closures read" ON public.bosta_baseline_closures FOR SELECT USING (public.can_finance(auth.uid()));
DROP POLICY IF EXISTS "bosta payout closures read" ON public.bosta_payout_closures;
CREATE POLICY "bosta payout closures read" ON public.bosta_payout_closures FOR SELECT USING (public.can_finance(auth.uid()));
REVOKE ALL ON public.bosta_baseline_closures, public.bosta_payout_closures FROM anon;
GRANT SELECT ON public.bosta_baseline_closures, public.bosta_payout_closures TO authenticated;
GRANT ALL ON public.bosta_baseline_closures, public.bosta_payout_closures TO service_role;

-- 1) Take the baseline from the current (unchanged) views.
DO $$
DECLARE v_at timestamptz := now();
BEGIN
  IF (SELECT baseline_at FROM public.bosta_settings LIMIT 1) IS NOT NULL THEN
    RAISE NOTICE 'baseline already taken'; RETURN;
  END IF;
  INSERT INTO public.bosta_baseline_closures (tracking_number, closed_at, scope_at_close, category, order_id, order_number,
    cashout_ref, cod, fee, fee_final, expected_net, deducted_in_cash_earlier, expense_status, snapshot)
  SELECT l.tracking_number, v_at, l.scope, l.category, l.order_id, l.order_number, l.cashout_ref, l.cod, l.fee, l.fee_final,
         l.expected_net, l.deducted_in_cash_earlier, l.expense_status, to_jsonb(l)
  FROM public.bosta_collection_lines l
  WHERE l.kind IN ('delivered', 'unsuccessful') AND l.receipt_id IS NULL;

  INSERT INTO public.bosta_payout_closures (reference, closed_at, status_at_close, snapshot)
  SELECT s.reference, v_at, s.status, to_jsonb(s)
  FROM public.bosta_payout_summary s
  WHERE s.status IN ('pending', 'partial', 'discrepancy', 'received');

  UPDATE public.bosta_settings SET baseline_at = v_at,
    baseline_note = 'Owner-approved opening baseline (2026-12-10): historical Bosta operations closed, not marked received or paid; new workflow from this time.';
  INSERT INTO public.bosta_collection_audit (actor, actor_name, action, receipt_id, details)
  VALUES (NULL, 'owner instruction', 'opening_baseline', NULL, jsonb_build_object(
    'baseline_at', v_at,
    'closed_shipments', (SELECT count(*) FROM public.bosta_baseline_closures),
    'closed_transfers', (SELECT coalesce(jsonb_agg(reference), '[]'::jsonb) FROM public.bosta_payout_closures),
    'cash_balance', (SELECT coalesce(sum(amount), 0) FROM public.fin_cash_ledger)));
END $$;

-- 2) Views: closed items show as closed; money-deciding scope frozen at the reset.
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
                       WHERE p.order_id = d.order_id AND p.processed_at < (SELECT cutover FROM st)))) AS collected_before_cutover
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
              WHEN dd.kind = 'delivered' AND dd.collected_before_cutover AND coalesce(dd.cod, 0) > 0 THEN 'collected_earlier'
              WHEN dd.kind = 'in_transit' THEN 'in_transit'
              ELSE 'workflow' END AS scope0
  FROM dd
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
       CASE WHEN d.baseline_closed THEN 'baseline_closed' ELSE d.scope0 END AS scope,
       d.detail_checked_at, d.updated_at,
       CASE d.kind WHEN 'delivered' THEN CASE WHEN coalesce(d.cod, 0) > 0 THEN 'cod' ELSE 'zero_cod' END
                   WHEN 'unsuccessful' THEN 'returned' ELSE d.kind END AS category,
       d.in_window,
       (d.deposited_at AT TIME ZONE 'Africa/Cairo')::date AS deposited_date,
       d.first_archived_at,
       -- the scope that decides money (Shopify archive collection vs Bosta receivable), frozen at the reset
       CASE WHEN NOT d.baseline_closed THEN NULL ELSE coalesce(d.closure_scope, d.scope0) END AS scope_at_close
FROM sc d
LEFT JOIN public.bosta_payouts p ON p.reference = d.cashout_ref;

REVOKE ALL ON public.bosta_line_core FROM anon;
GRANT SELECT ON public.bosta_line_core TO authenticated, service_role;

CREATE OR REPLACE VIEW public.bosta_receipt_orders
WITH (security_invoker = true) AS
SELECT order_id, sum(cod) AS cod FROM public.bosta_line_core
WHERE order_id IS NOT NULL AND cod > 0 AND coalesce(scope_at_close, scope) IN ('workflow', 'in_transit')
  AND coalesce(type_code, 10) IN (10, 30)
GROUP BY order_id;
REVOKE ALL ON public.bosta_receipt_orders FROM anon;
GRANT SELECT ON public.bosta_receipt_orders TO authenticated, service_role;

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
            ELSE 'awaiting' END AS expense_status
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
        AND abs(p.amount - (g.expected_transfer - x.charges_net)) < 0.5) AS ready_to_confirm
FROM g
LEFT JOIN public.bosta_payouts p ON p.reference = g.reference
LEFT JOIN public.bosta_receipts r ON r.payout_ref = g.reference AND r.voided_at IS NULL
LEFT JOIN public.bosta_payout_closures pc ON pc.reference = g.reference
CROSS JOIN LATERAL (SELECT coalesce(p.pickup_fees, 0) + coalesce(p.other_charges, 0) - coalesce(p.other_credits, 0) AS charges_net) x
WHERE g.window_lines > 0 OR pc.reference IS NOT NULL;
REVOKE ALL ON public.bosta_payout_summary FROM anon;
GRANT SELECT ON public.bosta_payout_summary TO authenticated, service_role;

-- fin_receivables: identical except that the Bosta exclusion uses the scope frozen at the reset.
CREATE OR REPLACE VIEW public.fin_receivables
WITH (security_invoker = true) AS
 SELECT f.order_id,
    f.order_number,
    f.order_date,
    f.order_status,
    'cod'::text AS channel,
    f.shopify_current_total AS expected,
    (COALESCE(c.received, (0)::numeric) +
        CASE
            WHEN (o.first_archived_at IS NOT NULL) THEN COALESCE(pp.paid, f.shopify_current_total)
            ELSE (0)::numeric
        END) AS received,
    ((f.shopify_current_total - COALESCE(c.received, (0)::numeric)) -
        CASE
            WHEN (o.first_archived_at IS NOT NULL) THEN COALESCE(pp.paid, f.shopify_current_total)
            ELSE (0)::numeric
        END) AS outstanding,
    false AS shopify_archived,
        CASE
            WHEN (o.first_archived_at IS NOT NULL) THEN 'additional_after_edit'::text
            WHEN (f.order_status = 'Shipped'::text) THEN 'in_transit'::text
            ELSE 'delivered_not_archived'::text
        END AS collection_status
   FROM (((public.fin_order_facts f
     JOIN public.orders o ON ((o.id = f.order_id)))
     LEFT JOIN ( SELECT fin_cash_transactions.order_id,
            sum(fin_cash_transactions.amount) AS received
           FROM public.fin_cash_transactions
          WHERE ((fin_cash_transactions.status = 'matched'::text) AND (fin_cash_transactions.order_id IS NOT NULL))
          GROUP BY fin_cash_transactions.order_id) c ON ((c.order_id = f.order_id)))
     LEFT JOIN ( SELECT fin_collected_payments.order_id,
            sum(fin_collected_payments.amount) AS paid
           FROM public.fin_collected_payments
          GROUP BY fin_collected_payments.order_id) pp ON ((pp.order_id = f.order_id)))
  WHERE ((NOT f.is_cancelled) AND (f.shopify_current_total > (0)::numeric) AND (COALESCE(o.refund_status, 'none'::text) <> 'full'::text) AND (lower(COALESCE(f.payment_gateway, ''::text)) !~~ '%kashier%'::text) AND (NOT COALESCE(o.is_shopify_archived, false)) AND (NOT (EXISTS ( SELECT 1
           FROM public.fin_historical_collected h
          WHERE (h.order_id = f.order_id)))) AND (NOT (EXISTS ( SELECT 1
           FROM public.bosta_line_core b
          WHERE ((b.order_id = f.order_id) AND (COALESCE(b.scope_at_close, b.scope) = ANY (ARRAY['workflow'::text, 'in_transit'::text])))))) AND ((f.order_status = ANY (ARRAY['Shipped'::text, 'Delivered'::text])) OR (o.first_archived_at IS NOT NULL)) AND (((f.shopify_current_total - COALESCE(c.received, (0)::numeric)) -
        CASE
            WHEN (o.first_archived_at IS NOT NULL) THEN COALESCE(pp.paid, f.shopify_current_total)
            ELSE (0)::numeric
        END) > 0.5))
UNION ALL
 SELECT k.order_id,
    k.order_number,
    k.paid_date AS order_date,
    k.order_status,
    'kashier'::text AS channel,
    k.net AS expected,
    0 AS received,
    k.net AS outstanding,
    false AS shopify_archived,
    k.collection_status
   FROM public.fin_kashier_orders k
  WHERE (k.collection_status = ANY (ARRAY['pending'::text, 'expected_unconfirmed'::text, 'reported_missing'::text]));
REVOKE ALL ON public.fin_receivables FROM anon;
GRANT SELECT ON public.fin_receivables TO authenticated, service_role;

-- 3) A closed shipment can never be settled in a transfer afterwards.
CREATE OR REPLACE FUNCTION public.bosta_receipt_items_not_closed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.bosta_line_core WHERE tracking_number = NEW.tracking_number AND scope = 'baseline_closed') THEN
    RAISE EXCEPTION 'shipment % is closed under the opening baseline (%) and cannot be confirmed in a transfer',
      NEW.tracking_number, (SELECT baseline_at FROM public.bosta_settings LIMIT 1);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS bosta_receipt_items_not_closed ON public.bosta_receipt_items;
CREATE TRIGGER bosta_receipt_items_not_closed BEFORE INSERT ON public.bosta_receipt_items
  FOR EACH ROW EXECUTE FUNCTION public.bosta_receipt_items_not_closed();

CREATE OR REPLACE FUNCTION public.bosta_receipts_not_closed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.payout_ref IS NOT NULL AND EXISTS (SELECT 1 FROM public.bosta_payout_closures WHERE reference = NEW.payout_ref) THEN
    RAISE EXCEPTION 'transfer % is closed under the opening baseline and cannot be confirmed', NEW.payout_ref;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS bosta_receipts_not_closed ON public.bosta_receipts;
CREATE TRIGGER bosta_receipts_not_closed BEFORE INSERT ON public.bosta_receipts
  FOR EACH ROW EXECUTE FUNCTION public.bosta_receipts_not_closed();

INSERT INTO public.cfo_knowledge (topic, rule, source)
SELECT 'Collections', 'Bosta opening baseline (owner 2026-12-10, see bosta_settings.baseline_at): every Bosta shipment finished before the baseline that was not settled in a confirmed transfer, and every open transfer then (incl. THUCOD10DEC26), is CLOSED under an owner-approved opening baseline — not received, not paid, no cash effect. Outstanding Bosta receivables, pending transfers and shipping-fee settlements restart from zero at the baseline; shipments finishing after it follow the approved Bosta rules. Never treat closed items as receivables or propose confirming them.', 'owner 2026-12-10'
WHERE NOT EXISTS (SELECT 1 FROM public.cfo_knowledge WHERE rule LIKE 'Bosta opening baseline (owner 2026-12-10%');

NOTIFY pgrst, 'reload schema';
