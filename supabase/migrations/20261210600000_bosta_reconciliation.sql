-- Bosta reconciliation (owner's final rules, 2026-12-10). Supersedes the earlier receipt model:
-- * Shopify stays the source of order value and of archive-based collection. Zero-COD Bosta
--   orders (customer paid Mansouj directly) keep the archive collection net of their actual
--   shipping; they are never Bosta receivables and never need a receipt confirmation.
-- * COD orders: Bosta receivable (COD − actual fees) once delivered; archiving adds no cash;
--   a prepaid part (order paid beyond Bosta's COD) is still collected by Shopify payment/archive.
-- * A Bosta transfer is confirmed by the owner with the ACTUAL bank amount (one cash movement).
--   Linked reconciliation entries, each backed by an existing ledger record, make the books
--   whole without inventing a deposit:
--     + shipping of the transfer's orders already deducted earlier (fin_bosta_fee_offsets)
--     − COD of the transfer's orders already recognised by Shopify archive (fin_bosta_cod_reversals)
--   Other Bosta charges in the transfer (e.g. daily pickup fees) are entered by the owner and
--   recorded as a Shipping expense with no second cash movement.
-- * Window: delivered/returned on or after 2026-12-09 (Cairo) OR settled into Bosta's wallet on or
--   after that date (so today's transfer with an 8-Dec delivery is covered).
-- No receipts exist yet in production; earlier receipt columns stay for compatibility.

CREATE OR REPLACE VIEW public.bosta_line_core
WITH (security_invoker = true) AS
WITH st AS (SELECT collections_from, coalesce(collections_cutover_at, now()) AS cutover FROM public.bosta_settings LIMIT 1),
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
          OR (d0.deposited_at AT TIME ZONE 'Africa/Cairo')::date >= (SELECT collections_from FROM st), false) AS in_window
  FROM d0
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
       CASE WHEN d.kind = 'not_picked' THEN 'not_picked'
            WHEN NOT d.in_window THEN 'previous'
            WHEN d.order_id IS NULL THEN 'unmatched'
            WHEN d.kind = 'delivered' AND d.collected_before_cutover AND coalesce(d.cod, 0) > 0 THEN 'collected_earlier'
            WHEN d.kind = 'in_transit' THEN 'in_transit'
            ELSE 'workflow' END AS scope,
       d.detail_checked_at, d.updated_at,
       CASE d.kind WHEN 'delivered' THEN CASE WHEN coalesce(d.cod, 0) > 0 THEN 'cod' ELSE 'zero_cod' END
                   WHEN 'unsuccessful' THEN 'returned' ELSE d.kind END AS category,
       d.in_window,
       (d.deposited_at AT TIME ZONE 'Africa/Cairo')::date AS deposited_date,
       d.first_archived_at
FROM dd d
LEFT JOIN public.bosta_payouts p ON p.reference = d.cashout_ref;

REVOKE ALL ON public.bosta_line_core FROM anon;
GRANT SELECT ON public.bosta_line_core TO authenticated, service_role;

-- Orders whose COD Bosta collects (in transit or delivered in the window): with Bosta's COD.
CREATE OR REPLACE VIEW public.bosta_receipt_orders
WITH (security_invoker = true) AS
SELECT order_id, sum(cod) AS cod FROM public.bosta_line_core
WHERE order_id IS NOT NULL AND cod > 0 AND scope IN ('workflow', 'in_transit')
  AND coalesce(type_code, 10) IN (10, 30)
GROUP BY order_id;
REVOKE ALL ON public.bosta_receipt_orders FROM anon;
GRANT SELECT ON public.bosta_receipt_orders TO authenticated, service_role;

ALTER TABLE public.bosta_receipts ADD COLUMN IF NOT EXISTS other_charges numeric(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.bosta_receipts ADD COLUMN IF NOT EXISTS other_charges_note text;
ALTER TABLE public.bosta_receipts ADD COLUMN IF NOT EXISTS expense_id uuid;
ALTER TABLE public.bosta_receipts ADD COLUMN IF NOT EXISTS previously_deducted numeric(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.bosta_receipts ADD COLUMN IF NOT EXISTS previously_collected numeric(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.bosta_receipt_items ADD COLUMN IF NOT EXISTS scope text;
ALTER TABLE public.bosta_receipt_items ADD COLUMN IF NOT EXISTS category text;

-- Copied from 20261210400000; changes: (f) only for COD orders of this workflow, (g) prepaid part.
CREATE OR REPLACE VIEW public.fin_collections
WITH (security_invoker = true) AS
WITH first_pay AS (SELECT order_id, min(processed_at) AS first_at FROM public.fin_collected_payments GROUP BY order_id),
ship_recorded AS (SELECT DISTINCT order_id FROM public.fin_cash_transactions WHERE category = 'shipping' AND status <> 'ignored' AND order_id IS NOT NULL),
pay AS (SELECT p.*, row_number() OVER (PARTITION BY p.order_id ORDER BY p.processed_at, p.shopify_transaction_id) AS rn FROM public.fin_collected_payments p)
SELECT o.id AS order_id, o.order_number, o.order_date, 'payment'::text AS basis,
       CASE WHEN lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%' THEN 'cod' ELSE 'other' END AS channel,
       (p.processed_at AT TIME ZONE 'Africa/Cairo')::date AS collected_date,
       p.amount AS gross, 0::numeric AS fees,
       p.amount - CASE WHEN p.rn = 1 AND lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%' AND NOT EXISTS (SELECT 1 FROM ship_recorded s WHERE s.order_id = o.id) THEN coalesce(o.shipping_cost, 0) ELSE 0 END AS net,
       'collected'::text AS collection_status,
       (CASE WHEN p.rn = 1 AND lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%' AND NOT EXISTS (SELECT 1 FROM ship_recorded s WHERE s.order_id = o.id) THEN coalesce(o.shipping_cost, 0) ELSE 0 END)::numeric AS shipping
FROM pay p JOIN public.orders o ON o.id = p.order_id
WHERE NOT EXISTS (SELECT 1 FROM public.bosta_receipt_orders b WHERE b.order_id = o.id)
UNION ALL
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
  AND NOT EXISTS (SELECT 1 FROM public.bosta_receipt_orders b WHERE b.order_id = o.id)
UNION ALL
SELECT k.order_id, k.order_number, k.paid_date, 'kashier_payout', 'kashier', k.expected_payout_date,
       k.amount_paid, k.fee + k.fee_vat, k.net, k.collection_status, 0::numeric
FROM public.fin_kashier_orders k
WHERE k.expected_payout_date <= current_date
UNION ALL
SELECT o.id, o.order_number, o.order_date, 'owner_historical',
       CASE WHEN lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%' THEN 'cod' ELSE 'other' END,
       NULL::date, coalesce(o.total_selling_price, 0), 0::numeric, coalesce(o.total_selling_price, 0),
       'owner_confirmed_historical', 0::numeric
FROM public.fin_historical_collected h JOIN public.orders o ON o.id = h.order_id
WHERE o.first_archived_at IS NULL
UNION ALL
-- f) Bosta COD received, on the confirmed transfer date (reporting; cash = the transfer movement)
SELECT ri.order_id, o.order_number, o.order_date, 'bosta_receipt', 'cod', r.received_date,
       ri.cod, 0::numeric, ri.allocated_amount, 'collected', ri.fee
FROM public.bosta_receipt_items ri
JOIN public.bosta_receipts r ON r.id = ri.receipt_id AND r.voided_at IS NULL
JOIN public.orders o ON o.id = ri.order_id
WHERE NOT ri.voided AND ri.kind = 'delivered' AND ri.cod > 0 AND coalesce(ri.scope, 'workflow') = 'workflow'
UNION ALL
-- g) part of a Bosta-COD order paid outside Bosta (deposit / mixed payment): collected by the
--    Shopify payments as before, never counted again by the transfer
SELECT o.id, o.order_number, o.order_date, 'bosta_prepaid_portion',
       CASE WHEN lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%' THEN 'cod' ELSE 'other' END,
       coalesce((fp.first_at AT TIME ZONE 'Africa/Cairo')::date, (o.first_archived_at AT TIME ZONE 'Africa/Cairo')::date),
       x.amt, 0::numeric, x.amt, 'collected', 0::numeric
FROM public.bosta_receipt_orders b
JOIN public.orders o ON o.id = b.order_id
LEFT JOIN first_pay fp ON fp.order_id = o.id
CROSS JOIN LATERAL (SELECT CASE WHEN fp.order_id IS NOT NULL
                                THEN (SELECT sum(amount) FROM public.fin_collected_payments p WHERE p.order_id = o.id) - b.cod
                                WHEN o.first_archived_at IS NOT NULL AND o.order_status <> 'Cancelled'
                                THEN coalesce(o.total_selling_price, 0) - b.cod
                                ELSE 0 END AS amt) x
WHERE x.amt > 0.5;
REVOKE ALL ON public.fin_collections FROM anon;
GRANT SELECT ON public.fin_collections TO authenticated, service_role;

-- COD already recognised by the previous (Shopify archive) rule, per ledger-visible record.
CREATE OR REPLACE VIEW public.fin_order_legacy_cod
WITH (security_invoker = true) AS
WITH acc AS (
  SELECT min(coalesce(collections_from, opening_date + 1)) AS from_date
  FROM public.fin_accounts WHERE receives_collections AND active
)
SELECT c.order_id, c.collected_date AS entry_date, c.gross, c.basis,
       c.order_id::text || ':' || c.basis || ':' || c.collected_date || ':' || c.gross AS ref
FROM public.fin_collections c, acc
WHERE c.channel = 'cod' AND c.collection_status = 'collected' AND c.collected_date IS NOT NULL
  AND c.basis IN ('payment', 'archive', 'archive_no_payment_record') AND c.collected_date >= acc.from_date
  AND NOT EXISTS (SELECT 1 FROM public.fin_cash_transactions t WHERE t.order_id = c.order_id
                  AND t.status <> 'ignored' AND t.category = 'courier_settlement');
REVOKE ALL ON public.fin_order_legacy_cod FROM anon;
GRANT SELECT ON public.fin_order_legacy_cod TO authenticated, service_role;

DROP VIEW IF EXISTS public.bosta_payout_summary;
DROP VIEW IF EXISTS public.bosta_receipt_summary;
DROP VIEW IF EXISTS public.bosta_collection_lines;

CREATE VIEW public.bosta_collection_lines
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
SELECT l.*,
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
            WHEN l.cashout_ref IS NOT NULL THEN 'in_transfer'
            ELSE 'awaiting' END AS settlement_status,
       CASE WHEN ri.receipt_id IS NOT NULL AND rs.all_final AND abs(rs.difference) >= 0.5 THEN 'investigate'
            WHEN ri.receipt_id IS NOT NULL AND l.fee_final THEN 'reconciled'
            WHEN ri.receipt_id IS NOT NULL THEN 'settled'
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

-- Transfers (Bosta cashouts) touching the window, with the full reconciliation.
CREATE VIEW public.bosta_payout_summary
WITH (security_invoker = true) AS
WITH g AS (
  SELECT l.cashout_ref AS reference, max(l.cashout_date) AS payout_date, max(l.cashout_amount) AS bosta_amount,
         count(*) FILTER (WHERE l.scope <> 'previous') AS window_lines,
         count(*) AS lines,
         count(*) FILTER (WHERE l.category = 'cod') AS cod_orders,
         count(*) FILTER (WHERE l.scope = 'unmatched') AS unmatched_lines,
         count(*) FILTER (WHERE l.order_id IS NOT NULL AND l.receipt_id IS NULL) AS open_lines,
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
       CASE WHEN g.open_lines = g.lines - g.unmatched_lines AND r.id IS NULL THEN 'pending'
            WHEN g.open_lines > 0 THEN 'partial'
            WHEN NOT coalesce(g.fees_final, false) THEN 'received'
            WHEN abs(r.received_amount + r.other_charges - g.expected_transfer) < 0.5 THEN 'matched'
            ELSE 'discrepancy' END AS status
FROM g
LEFT JOIN public.bosta_payouts p ON p.reference = g.reference
LEFT JOIN public.bosta_receipts r ON r.payout_ref = g.reference AND r.voided_at IS NULL
WHERE g.window_lines > 0;
REVOKE ALL ON public.bosta_payout_summary FROM anon;
GRANT SELECT ON public.bosta_payout_summary TO authenticated, service_role;

CREATE VIEW public.bosta_receipt_summary
WITH (security_invoker = true) AS
SELECT r.*, a.name AS account_name, x.orders, x.expected_now, x.fees_final,
       r.received_amount + r.other_charges - x.expected_now AS difference
FROM public.bosta_receipts r
JOIN public.fin_accounts a ON a.id = r.account_id
CROSS JOIN LATERAL (
  SELECT count(*) AS orders, coalesce(sum(l.expected_net), 0) AS expected_now, bool_and(l.fee_final) AS fees_final
  FROM public.bosta_receipt_items i JOIN public.bosta_line_core l ON l.tracking_number = i.tracking_number
  WHERE i.receipt_id = r.id AND NOT i.voided) x;
REVOKE ALL ON public.bosta_receipt_summary FROM anon;
GRANT SELECT ON public.bosta_receipt_summary TO authenticated, service_role;

-- COD of a confirmed transfer's order that the previous rule had already put in cash: taken
-- out once (the transfer movement carries Bosta's actual amount instead).
CREATE OR REPLACE VIEW public.fin_bosta_cod_reversals
WITH (security_invoker = true) AS
WITH firstr AS (
  SELECT DISTINCT ON (i.order_id) i.order_id, i.cod, r.id AS receipt_id, r.received_date, r.payout_ref
  FROM public.bosta_receipt_items i JOIN public.bosta_receipts r ON r.id = i.receipt_id
  WHERE NOT i.voided AND r.voided_at IS NULL AND i.order_id IS NOT NULL AND i.kind = 'delivered' AND i.cod > 0
  ORDER BY i.order_id, r.confirmed_at
),
leg AS (SELECT order_id, sum(gross) AS gross, max(entry_date) AS last_date FROM public.fin_order_legacy_cod GROUP BY order_id)
SELECT f.order_id, f.receipt_id, f.payout_ref, greatest(leg.last_date, f.received_date) AS entry_date,
       -least(f.cod, leg.gross) AS amount, leg.last_date AS recognised_on,
       'bostacod:' || f.receipt_id || ':' || f.order_id AS ref
FROM firstr f JOIN leg ON leg.order_id = f.order_id
WHERE leg.gross > 0;
REVOKE ALL ON public.fin_bosta_cod_reversals FROM anon;
GRANT SELECT ON public.fin_bosta_cod_reversals TO authenticated, service_role;

-- ---------------------------------------------------------------- ledger
CREATE OR REPLACE VIEW public.fin_cash_ledger
WITH (security_invoker = true) AS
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
    AND c.basis <> 'bosta_receipt'
    AND c.collected_date >= coalesce(a.collections_from, a.opening_date + 1)
    AND NOT EXISTS (SELECT 1 FROM manual_collected m WHERE m.order_id = c.order_id)
  UNION ALL
  SELECT t.account_id, t.txn_date, 2, t.category, t.amount,
         coalesce(t.counterparty || ' · ', '') || coalesce(t.description, ''), t.id::text, t.order_id, o.order_number
  FROM public.fin_cash_transactions t
  JOIN public.fin_accounts a ON a.id = t.account_id
  LEFT JOIN public.orders o ON o.id = t.order_id
  WHERE t.status <> 'ignored' AND (a.opening_date IS NULL OR t.txn_date >= a.opening_date)
  UNION ALL
  SELECT a.id, l.entry_date, 3, 'cancelled_shipping_loss', -l.amount,
         'Cancelled orders shipping loss ' || o.order_number || ' (' || l.source || ')',
         'shiploss:' || l.id, l.order_id, o.order_number
  FROM public.fin_shipping_loss_entries l
  JOIN public.orders o ON o.id = l.order_id
  JOIN public.fin_accounts a ON a.receives_collections AND a.active
  WHERE l.entry_date >= coalesce(a.collections_from, a.opening_date + 1)
  UNION ALL
  SELECT a.id, j.entry_date, 3, 'shipping_cost_adjustment', -j.amount,
         'Shipping cost adjustment ' || o.order_number || ' (' || j.source || ')',
         'shipadj:' || j.id, j.order_id, o.order_number
  FROM public.fin_shipping_cost_adjustments j
  JOIN public.orders o ON o.id = j.order_id
  JOIN public.fin_accounts a ON a.receives_collections AND a.active
  WHERE j.entry_date >= coalesce(a.collections_from, a.opening_date + 1)
  UNION ALL
  SELECT a.id, k.entry_date, 3, 'prepaid_order_shipping', -k.amount,
         'Shipping (Kashier order) ' || o.order_number || ' (' || k.source || ')',
         'prepship:' || k.id, k.order_id, o.order_number
  FROM public.fin_prepaid_shipping_entries k
  JOIN public.orders o ON o.id = k.order_id
  JOIN public.fin_accounts a ON a.receives_collections AND a.active
  WHERE k.entry_date >= coalesce(a.collections_from, a.opening_date + 1)
  UNION ALL
  -- Bosta payout confirmed: shipping deducted earlier for this order is given back once,
  -- because the payout amount already has Bosta's actual fee taken out.
  SELECT a.id, f.entry_date, 3, 'bosta_fee_offset', f.amount,
         'Shipping already deducted on ' || f.deducted_on || ', settled in Bosta transfer ' || coalesce(f.payout_ref, 'manual') || ' ' || o.order_number,
         f.ref, f.order_id, o.order_number
  FROM public.fin_bosta_fee_offsets f
  JOIN public.orders o ON o.id = f.order_id
  JOIN public.fin_accounts a ON a.receives_collections AND a.active
  UNION ALL
  -- Bosta transfer confirmed: COD of an order already counted by the Shopify archive rule is
  -- taken out once (the transfer movement carries Bosta's actual amount for it).
  SELECT a.id, v.entry_date, 3, 'bosta_cod_already_collected', v.amount,
         'COD already counted on ' || v.recognised_on || ', received in Bosta transfer ' || coalesce(v.payout_ref, 'manual') || ' ' || o.order_number,
         v.ref, v.order_id, o.order_number
  FROM public.fin_bosta_cod_reversals v
  JOIN public.orders o ON o.id = v.order_id
  JOIN public.fin_accounts a ON a.receives_collections AND a.active
)
SELECT e.*, a.name AS account,
       sum(e.amount) OVER (PARTITION BY e.account_id ORDER BY e.entry_date, e.seq, e.ref ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance_after
FROM e JOIN public.fin_accounts a ON a.id = e.account_id;
REVOKE ALL ON public.fin_cash_ledger FROM anon;
GRANT SELECT ON public.fin_cash_ledger TO authenticated, service_role;

-- ---------------------------------------------------------------- summary
DROP FUNCTION IF EXISTS public.bosta_collections_summary();
CREATE OR REPLACE FUNCTION public.bosta_collections_summary(p_from date DEFAULT NULL, p_to date DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH w AS (SELECT * FROM public.bosta_collection_lines),
cod_open AS (SELECT * FROM w WHERE scope = 'workflow' AND category = 'cod' AND receipt_id IS NULL),
fee_open AS (SELECT * FROM w WHERE scope = 'workflow' AND category IN ('zero_cod', 'returned') AND receipt_id IS NULL),
per AS (SELECT * FROM w WHERE kind IN ('delivered', 'unsuccessful') AND scope <> 'not_picked'
        AND (p_from IS NULL OR terminal_date >= p_from) AND (p_to IS NULL OR terminal_date <= p_to)),
rc AS (SELECT * FROM public.bosta_receipt_summary WHERE voided_at IS NULL)
SELECT jsonb_build_object(
  'collections_from', (SELECT collections_from FROM public.bosta_settings LIMIT 1),
  'current', jsonb_build_object(
    'outstanding_cod_net', (SELECT coalesce(sum(expected_net), 0) FROM cod_open),
    'outstanding_cod_gross', (SELECT coalesce(sum(cod_due), 0) FROM cod_open),
    'outstanding_cod_orders', (SELECT count(*) FROM cod_open),
    'outstanding_cod_estimated_fees', (SELECT count(*) FROM cod_open WHERE NOT fee_final),
    'outstanding_shipping_fees', (SELECT coalesce(sum(fee), 0) FROM fee_open),
    'outstanding_shipping_fee_orders', (SELECT count(*) FROM fee_open),
    'outstanding_fees_already_deducted_in_cash', (SELECT coalesce(sum(deducted_in_cash_earlier), 0) FROM fee_open),
    'in_transit_cod', (SELECT coalesce(sum(cod), 0) FROM w WHERE kind = 'in_transit' AND cod > 0),
    'in_transit_orders', (SELECT count(*) FROM w WHERE kind = 'in_transit'),
    'unmatched_shipments', (SELECT count(*) FROM w WHERE scope = 'unmatched'),
    'open_transfers', (SELECT count(*) FROM public.bosta_payout_summary WHERE status IN ('pending', 'partial')),
    'open_transfers_expected', (SELECT coalesce(sum(expected_transfer), 0) FROM public.bosta_payout_summary WHERE status IN ('pending', 'partial')),
    'confirmed_transfers_total', (SELECT coalesce(sum(received_amount), 0) FROM rc),
    'confirmed_transfers', (SELECT count(*) FROM rc),
    'discrepancies', (SELECT count(*) FROM rc WHERE coalesce(fees_final, false) AND abs(difference) >= 0.5),
    'discrepancy_amount', (SELECT coalesce(sum(difference), 0) FROM rc WHERE coalesce(fees_final, false) AND abs(difference) >= 0.5)),
  'period', jsonb_build_object(
    'from', p_from, 'to', p_to,
    'shipping_expenses', (SELECT coalesce(sum(fee), 0) FROM per)
       + (SELECT coalesce(sum(other_charges), 0) FROM rc WHERE (p_from IS NULL OR received_date >= p_from) AND (p_to IS NULL OR received_date <= p_to)),
    'shipment_fees', (SELECT coalesce(sum(fee), 0) FROM per),
    'other_bosta_charges', (SELECT coalesce(sum(other_charges), 0) FROM rc WHERE (p_from IS NULL OR received_date >= p_from) AND (p_to IS NULL OR received_date <= p_to)),
    'estimated_fee_shipments', (SELECT count(*) FROM per WHERE NOT fee_final),
    'delivered_orders', (SELECT count(*) FROM per WHERE kind = 'delivered'),
    'avg_shipping_per_delivered', (SELECT round(avg(fee), 2) FROM per WHERE kind = 'delivered'),
    'returned_refused_expenses', (SELECT coalesce(sum(fee), 0) FROM per WHERE kind = 'unsuccessful'),
    'returned_refused_shipments', (SELECT count(*) FROM per WHERE kind = 'unsuccessful'),
    'received', (SELECT coalesce(sum(received_amount), 0) FROM rc WHERE (p_from IS NULL OR received_date >= p_from) AND (p_to IS NULL OR received_date <= p_to))),
  'last_sync', (SELECT collections_sync FROM public.bosta_settings LIMIT 1),
  'note', 'current.* are balances now (not limited by the period). outstanding_cod_net = COD of delivered Bosta COD orders minus Bosta fees (200 estimate until final), not confirmed as received: not cash. Zero-COD / refused shipments are not receivables; their fees are outstanding_shipping_fees until Bosta deducts them in a confirmed transfer.'
);
$fn$;
GRANT EXECUTE ON FUNCTION public.bosta_collections_summary(date, date) TO authenticated, service_role;

-- ---------------------------------------------------------------- transfer confirmation
DROP FUNCTION IF EXISTS public.bosta_receipt_preview(text[], text, numeric, date, uuid);
CREATE OR REPLACE FUNCTION public.bosta_receipt_preview(
  p_trackings text[], p_payout_ref text, p_amount numeric, p_date date, p_account uuid,
  p_other_charges numeric DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_errors text[] := '{}';
  v_trk text[];
  v_items jsonb;
  v_cnt int;
  v_expected numeric := 0;
  v_cod numeric := 0;
  v_fees_cod numeric := 0;
  v_fees_other numeric := 0;
  v_deducted numeric := 0;
  v_collected numeric := 0;
  v_balance numeric;
  v_coll_acc boolean;
  v_other numeric := coalesce(p_other_charges, 0);
BEGIN
  IF NOT public.can_finance(auth.uid()) THEN RAISE EXCEPTION 'not allowed'; END IF;
  IF p_payout_ref IS NOT NULL THEN
    SELECT count(*) INTO v_cnt FROM public.bosta_collection_lines WHERE cashout_ref = p_payout_ref AND scope = 'unmatched';
    IF v_cnt > 0 THEN v_errors := v_errors || (v_cnt || ' shipment(s) in this transfer are not linked to an order: link them first'); END IF;
    SELECT array_agg(tracking_number) INTO v_trk FROM public.bosta_collection_lines
    WHERE cashout_ref = p_payout_ref AND scope NOT IN ('unmatched', 'not_picked');
  ELSE
    v_trk := (SELECT array_agg(DISTINCT x) FROM unnest(coalesce(p_trackings, '{}')) x);
  END IF;
  IF coalesce(array_length(v_trk, 1), 0) = 0 THEN v_errors := v_errors || 'no shipments selected'::text; END IF;
  SELECT count(*) INTO v_cnt FROM unnest(coalesce(v_trk, '{}')) t
  WHERE NOT EXISTS (SELECT 1 FROM public.bosta_collection_lines l WHERE l.tracking_number = t
                    AND l.order_id IS NOT NULL AND l.kind IN ('delivered', 'unsuccessful'));
  IF v_cnt > 0 THEN v_errors := v_errors || (v_cnt || ' shipment(s) are not finished Bosta shipments linked to an order'); END IF;
  SELECT count(*) INTO v_cnt FROM public.bosta_collection_lines l
  WHERE l.tracking_number = ANY (coalesce(v_trk, '{}')) AND l.receipt_id IS NOT NULL;
  IF v_cnt > 0 THEN v_errors := v_errors || (v_cnt || ' shipment(s) were already settled in a confirmed transfer'); END IF;

  SELECT coalesce(sum(expected_net), 0), coalesce(sum(cod_due), 0),
         coalesce(sum(fee) FILTER (WHERE category = 'cod'), 0), coalesce(sum(fee) FILTER (WHERE category <> 'cod'), 0),
         coalesce(sum(deducted_in_cash_earlier), 0), coalesce(sum(collected_in_cash_earlier), 0),
         coalesce(jsonb_agg(jsonb_build_object('tracking', tracking_number, 'order_number', order_number,
           'customer', customer_full_name, 'category', category, 'scope', scope, 'order_value', total_selling_price,
           'cod', cod_due, 'fee', fee, 'fee_final', fee_final, 'expected_net', expected_net,
           'deducted_in_cash_earlier', deducted_in_cash_earlier, 'collected_in_cash_earlier', collected_in_cash_earlier)
           ORDER BY category, order_number), '[]'::jsonb)
    INTO v_expected, v_cod, v_fees_cod, v_fees_other, v_deducted, v_collected, v_items
  FROM public.bosta_collection_lines WHERE tracking_number = ANY (coalesce(v_trk, '{}')) AND order_id IS NOT NULL;

  IF p_amount IS NULL OR p_amount < 0 THEN v_errors := v_errors || 'enter the actual amount received'::text; END IF;
  IF v_other < 0 THEN v_errors := v_errors || 'other charges cannot be negative'::text; END IF;
  IF p_date IS NULL THEN v_errors := v_errors || 'enter the receipt date'::text; END IF;
  IF p_date > (now() AT TIME ZONE 'Africa/Cairo')::date THEN v_errors := v_errors || 'receipt date is in the future'::text; END IF;
  IF p_account IS NULL OR NOT EXISTS (SELECT 1 FROM public.fin_accounts WHERE id = p_account AND active) THEN
    v_errors := v_errors || 'choose the receiving account'::text;
  END IF;
  SELECT coalesce(sum(amount), 0) INTO v_balance FROM public.fin_cash_ledger WHERE account_id = p_account;
  SELECT EXISTS (SELECT 1 FROM public.fin_accounts WHERE id = p_account AND receives_collections AND active) INTO v_coll_acc;
  RETURN jsonb_build_object(
    'ok', coalesce(array_length(v_errors, 1), 0) = 0,
    'errors', to_jsonb(v_errors),
    'trackings', to_jsonb(coalesce(v_trk, '{}')),
    'items', v_items,
    'gross_cod', v_cod,
    'fees_cod_orders', v_fees_cod,
    'fees_other_orders', v_fees_other,
    'expected_transfer', v_expected,
    'expected_total', v_expected,
    'actual', p_amount,
    'other_charges', v_other,
    'difference', coalesce(p_amount, 0) + v_other - v_expected,
    'previously_deducted_shipping', v_deducted,
    'previously_collected_cod', v_collected,
    'reconciliation_adjustment', v_deducted - v_collected,
    'bank_receipt', coalesce(p_amount, 0),
    'balance_impact', coalesce(p_amount, 0) + v_deducted - v_collected,
    'balance_before', v_balance,
    'balance_after', v_balance + coalesce(p_amount, 0) + CASE WHEN v_coll_acc THEN v_deducted - v_collected ELSE 0 END,
    'adjustments_account_note', CASE WHEN v_coll_acc THEN NULL ELSE 'reconciliation entries post to the collections account' END,
    'all_fees_final', NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) x WHERE NOT (x->>'fee_final')::boolean)
  );
END $$;
REVOKE ALL ON FUNCTION public.bosta_receipt_preview(text[], text, numeric, date, uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bosta_receipt_preview(text[], text, numeric, date, uuid, numeric) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.bosta_confirm_receipt(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  v_key text := nullif(p->>'idem_key', '');
  v_existing uuid;
  v_prev jsonb;
  v_amount numeric := nullif(p->>'amount', '')::numeric;
  v_other numeric := coalesce(nullif(p->>'other_charges', '')::numeric, 0);
  v_date date := nullif(p->>'date', '')::date;
  v_account uuid := nullif(p->>'account_id', '')::uuid;
  v_payout text := nullif(p->>'payout_ref', '');
  v_trk text[];
  v_rid uuid;
  v_txn uuid;
  v_exp uuid;
  v_n int;
  v_after numeric;
BEGIN
  IF NOT public.can_finance(v_uid) AND v_uid IS NOT NULL THEN RAISE EXCEPTION 'not allowed'; END IF;
  IF v_key IS NULL THEN RAISE EXCEPTION 'idem_key required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('bosta_receipt'));
  SELECT id INTO v_existing FROM public.bosta_receipts WHERE idem_key = v_key;
  IF FOUND THEN RETURN jsonb_build_object('ok', true, 'receipt_id', v_existing, 'duplicate', true); END IF;

  SELECT array_agg(x) INTO v_trk FROM jsonb_array_elements_text(coalesce(p->'trackings', '[]')) x;
  v_prev := public.bosta_receipt_preview(v_trk, v_payout, v_amount, v_date, v_account, v_other);
  IF NOT (v_prev->>'ok')::boolean THEN
    RAISE EXCEPTION 'cannot confirm: %', (SELECT string_agg(e, '; ') FROM jsonb_array_elements_text(v_prev->'errors') e);
  END IF;
  IF p ? 'expected_total' AND abs((p->>'expected_total')::numeric - (v_prev->>'expected_transfer')::numeric) > 0.01 THEN
    RAISE EXCEPTION 'the expected amount changed since you opened this (new: %). Refresh and check again.', v_prev->>'expected_transfer';
  END IF;
  IF p ? 'expected_adjustment' AND abs((p->>'expected_adjustment')::numeric - (v_prev->>'reconciliation_adjustment')::numeric) > 0.01 THEN
    RAISE EXCEPTION 'the reconciliation changed since you opened this (new: %). Refresh and check again.', v_prev->>'reconciliation_adjustment';
  END IF;
  SELECT array_agg(x) INTO v_trk FROM jsonb_array_elements_text(v_prev->'trackings') x;
  v_n := array_length(v_trk, 1);
  SELECT coalesce(nullif(full_name, ''), email) INTO v_name FROM public.profiles WHERE id = v_uid;

  -- the bank movement: exactly the amount that arrived
  IF v_amount <> 0 THEN
    INSERT INTO public.fin_cash_transactions (account_id, txn_date, amount, category, description, counterparty,
      external_ref, source, status, created_by, cfo_action_id)
    VALUES (v_account, v_date, v_amount, 'courier_settlement',
      'Bosta transfer ' || coalesce(v_payout, 'manual') || ' · ' || v_n || ' shipment(s)',
      'Bosta', coalesce(nullif(p->>'transfer_ref', ''), v_payout), 'bosta_receipt', 'matched', v_uid,
      nullif(p->>'cfo_action_id', '')::uuid)
    RETURNING id INTO v_txn;
  END IF;
  -- other Bosta charges inside the transfer (e.g. pickup fees): a Shipping expense, no second cash movement
  IF v_other > 0 THEN
    INSERT INTO public.expenses (expense_date, category, amount, description, paid_from_account_id, cfo_action_id)
    VALUES (v_date, 'Shipping', v_other,
      'Bosta charges deducted in transfer ' || coalesce(v_payout, 'manual') || coalesce(' · ' || nullif(p->>'other_charges_note', ''), ''),
      NULL, nullif(p->>'cfo_action_id', '')::uuid)
    RETURNING id INTO v_exp;
  END IF;

  INSERT INTO public.bosta_receipts (idem_key, received_date, account_id, received_amount, previous_portion, cash_amount,
    expected_at_confirm, payout_ref, transfer_ref, notes, cash_txn_id, confirmed_by, confirmed_by_name, cfo_action_id,
    other_charges, other_charges_note, expense_id, previously_deducted, previously_collected)
  VALUES (v_key, v_date, v_account, v_amount, 0, v_amount, (v_prev->>'expected_transfer')::numeric, v_payout,
    nullif(p->>'transfer_ref', ''), nullif(p->>'notes', ''), v_txn, v_uid, v_name, nullif(p->>'cfo_action_id', '')::uuid,
    v_other, nullif(p->>'other_charges_note', ''), v_exp,
    (v_prev->>'previously_deducted_shipping')::numeric, (v_prev->>'previously_collected_cod')::numeric)
  RETURNING id INTO v_rid;

  INSERT INTO public.bosta_receipt_items (receipt_id, tracking_number, order_id, kind, cod, fee, fee_final, expected_net,
    allocated_amount, scope, category)
  SELECT v_rid, l.tracking_number, l.order_id, l.kind, l.cod_due, l.fee, l.fee_final, l.expected_net,
         CASE WHEN v_n = 1 THEN v_amount ELSE l.expected_net END, l.scope, l.category
  FROM public.bosta_collection_lines l WHERE l.tracking_number = ANY (v_trk);

  SELECT coalesce(sum(amount), 0) INTO v_after FROM public.fin_cash_ledger WHERE account_id = v_account;
  INSERT INTO public.bosta_collection_audit (actor, actor_name, action, receipt_id, details)
  VALUES (v_uid, v_name, 'confirm_transfer', v_rid, jsonb_build_object(
    'before', jsonb_build_object('balance', v_prev->'balance_before'),
    'after', jsonb_build_object('balance', v_after),
    'bank_receipt', v_amount, 'other_charges', v_other, 'expense_id', v_exp,
    'expected_transfer', v_prev->'expected_transfer', 'difference', v_prev->'difference',
    'previously_deducted_shipping', v_prev->'previously_deducted_shipping',
    'previously_collected_cod', v_prev->'previously_collected_cod',
    'date', v_date, 'account_id', v_account, 'payout_ref', v_payout, 'items', v_prev->'items', 'cash_txn_id', v_txn));
  RETURN jsonb_build_object('ok', true, 'receipt_id', v_rid, 'cash_txn_id', v_txn, 'expense_id', v_exp,
    'balance_after', v_after, 'difference', v_prev->'difference');
END $$;
REVOKE ALL ON FUNCTION public.bosta_confirm_receipt(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bosta_confirm_receipt(jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.bosta_void_receipt(p_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  r public.bosta_receipts;
  v_before numeric;
  v_after numeric;
BEGIN
  IF NOT public.can_finance(v_uid) AND v_uid IS NOT NULL THEN RAISE EXCEPTION 'not allowed'; END IF;
  IF coalesce(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'reason required'; END IF;
  SELECT * INTO r FROM public.bosta_receipts WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'receipt not found'; END IF;
  IF r.voided_at IS NOT NULL THEN RETURN jsonb_build_object('ok', true, 'already_voided', true); END IF;
  SELECT coalesce(nullif(full_name, ''), email) INTO v_name FROM public.profiles WHERE id = v_uid;
  SELECT coalesce(sum(amount), 0) INTO v_before FROM public.fin_cash_ledger WHERE account_id = r.account_id;
  UPDATE public.bosta_receipts SET voided_at = now(), voided_by = v_uid, voided_by_name = v_name, void_reason = p_reason WHERE id = p_id;
  UPDATE public.bosta_receipt_items SET voided = true WHERE receipt_id = p_id;
  IF r.cash_txn_id IS NOT NULL THEN
    UPDATE public.fin_cash_transactions SET status = 'ignored' WHERE id = r.cash_txn_id;
  END IF;
  IF r.expense_id IS NOT NULL THEN
    DELETE FROM public.expenses WHERE id = r.expense_id;
  END IF;
  SELECT coalesce(sum(amount), 0) INTO v_after FROM public.fin_cash_ledger WHERE account_id = r.account_id;
  INSERT INTO public.bosta_collection_audit (actor, actor_name, action, receipt_id, details)
  VALUES (v_uid, v_name, 'void_transfer', p_id, jsonb_build_object('reason', p_reason,
    'before', jsonb_build_object('balance', v_before, 'received', r.received_amount, 'other_charges', r.other_charges),
    'after', jsonb_build_object('balance', v_after)));
  RETURN jsonb_build_object('ok', true, 'balance_before', v_before, 'balance_after', v_after);
END $$;
REVOKE ALL ON FUNCTION public.bosta_void_receipt(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bosta_void_receipt(uuid, text) TO authenticated, service_role;

-- Re-examine finished deliveries around the start date with the better matcher (products + phone).
UPDATE public.bosta_deliveries SET match_status = 'pending', match_note = NULL
WHERE order_id IS NULL AND match_status IN ('not_needed', 'ambiguous', 'unmatched')
  AND (terminal_at >= TIMESTAMPTZ '2026-12-06 22:00:00+00' OR deposited_at >= TIMESTAMPTZ '2026-12-08 22:00:00+00');

UPDATE public.cfo_knowledge SET active = false WHERE active AND rule LIKE 'Bosta (from 2026-12-09, Cairo)%';
INSERT INTO public.cfo_knowledge (topic, rule, source)
SELECT 'Collections', 'Bosta (final rules, owner 2026-12-10, from 2026-12-09 Cairo): Shopify is the source of order value and archive-based collection. Zero-COD Bosta orders (customer paid Mansouj directly, InstaPay/Kashier) are collected by the Shopify archive as before, net of their actual Bosta shipping; they are never Bosta receivables and need no receipt confirmation. COD orders are a Bosta receivable (COD − actual Bosta fees, 200 estimate until final) once delivered; archiving them adds no cash. Cash from Bosta changes only when the owner confirms a transfer with the ACTUAL bank amount; linked reconciliation entries then add back shipping of the transfer''s orders already deducted earlier and remove COD already counted by the archive rule, each tied to the original ledger record — never a fictitious deposit, never revenue. Other Bosta charges in a transfer (e.g. daily pickup fees) are a Shipping expense. Differences are kept for investigation, never written off.', 'owner 2026-12-10'
WHERE NOT EXISTS (SELECT 1 FROM public.cfo_knowledge WHERE rule LIKE 'Bosta (final rules, owner 2026-12-10%');

NOTIFY pgrst, 'reload schema';
