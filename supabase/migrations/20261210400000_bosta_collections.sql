-- Bosta collections & reconciliation (owner brief 2026-12-10, active from 2026-12-09 Cairo).
--
-- * bosta_deliveries mirrors what Bosta reports per delivery (no customer data): state, COD
--   actually collected, actual total Bosta fees (wallet.cashCycle.bosta_fees), Bosta's net,
--   and the cashout (payout) it was paid in. Filled by the 30-minute App Workflow.
-- * A delivered COD shipment (terminal on/after 2026-12-09) becomes a Bosta receivable:
--   COD − total Bosta fees (EGP 200 estimate until Bosta's final fees exist).
-- * Cash changes ONLY when the owner confirms a receipt (bosta_confirm_receipt): one cash
--   movement with the actual amount, linked to its orders/payout. Delivery, sync and Shopify
--   archiving never add cash for these orders (their archive/payment collection is suppressed).
-- * Bosta fees of prepaid / zero-COD / refused shipments keep the owner's existing rules
--   (deducted from cash on the delivery/refusal date). When the payout that nets those fees is
--   confirmed, those earlier deductions are offset in the ledger (fin_bosta_fee_offsets), so each
--   fee leaves cash exactly once.
-- * Orders delivered before 2026-12-09 and other couriers keep the previous workflow.
-- Kashier is not touched.

-- ---------------------------------------------------------------- settings
ALTER TABLE public.bosta_settings ADD COLUMN IF NOT EXISTS collections_from date NOT NULL DEFAULT DATE '2026-12-09';
ALTER TABLE public.bosta_settings ADD COLUMN IF NOT EXISTS collections_cutover_at timestamptz;
ALTER TABLE public.bosta_settings ADD COLUMN IF NOT EXISTS collections_sync jsonb;
UPDATE public.bosta_settings SET collections_cutover_at = now() WHERE collections_cutover_at IS NULL;

-- ---------------------------------------------------------------- tables
CREATE TABLE IF NOT EXISTS public.bosta_deliveries (
  tracking_number text PRIMARY KEY,
  bosta_delivery_id text,
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  shipment_id uuid REFERENCES public.bosta_shipments(id) ON DELETE SET NULL,
  match_status text NOT NULL DEFAULT 'pending',   -- pending | linked | unmatched | ambiguous
  match_note text,
  type_code int,
  state int,
  exception_code int,
  created_in_bosta_at timestamptz,
  terminal_at timestamptz,
  cod numeric(12,2),
  fees numeric(12,2),                              -- Bosta's actual total fees (null = not final yet)
  fee_breakdown jsonb,
  wallet_net numeric(12,2),                        -- Bosta's own net for this delivery (deposited_amt)
  deposited_at timestamptz,
  cashout_ref text,
  cashout_date date,
  cashout_amount numeric(12,2),
  detail_checked_at timestamptz,
  list_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bosta_deliveries_order_idx ON public.bosta_deliveries (order_id);
CREATE INDEX IF NOT EXISTS bosta_deliveries_cashout_idx ON public.bosta_deliveries (cashout_ref);

CREATE TABLE IF NOT EXISTS public.bosta_payouts (
  reference text PRIMARY KEY,
  payout_date date,
  amount numeric(12,2),
  description text,
  method text,
  seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.bosta_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idem_key text NOT NULL UNIQUE,
  received_date date NOT NULL,
  account_id uuid NOT NULL REFERENCES public.fin_accounts(id),
  received_amount numeric(12,2) NOT NULL,          -- what actually arrived
  previous_portion numeric(12,2) NOT NULL DEFAULT 0, -- part of the payout for pre-2026-12-09 deliveries (already in cash)
  cash_amount numeric(12,2) NOT NULL,              -- posted to cash = received − previous_portion
  expected_at_confirm numeric(12,2) NOT NULL,      -- items' expected net at confirmation
  payout_ref text,
  transfer_ref text,
  notes text,
  cash_txn_id uuid REFERENCES public.fin_cash_transactions(id),
  confirmed_by uuid,
  confirmed_by_name text,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by uuid,
  voided_by_name text,
  void_reason text,
  cfo_action_id uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS bosta_receipts_payout_key ON public.bosta_receipts (payout_ref)
  WHERE payout_ref IS NOT NULL AND voided_at IS NULL;

CREATE TABLE IF NOT EXISTS public.bosta_receipt_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL REFERENCES public.bosta_receipts(id) ON DELETE CASCADE,
  tracking_number text NOT NULL,
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  kind text NOT NULL,
  cod numeric(12,2) NOT NULL,
  fee numeric(12,2) NOT NULL,
  fee_final boolean NOT NULL,
  expected_net numeric(12,2) NOT NULL,
  allocated_amount numeric(12,2) NOT NULL,
  voided boolean NOT NULL DEFAULT false
);
-- one live confirmation per shipment: a second confirmation (double click, other user) fails
CREATE UNIQUE INDEX IF NOT EXISTS bosta_receipt_items_once ON public.bosta_receipt_items (tracking_number) WHERE NOT voided;
CREATE INDEX IF NOT EXISTS bosta_receipt_items_order_idx ON public.bosta_receipt_items (order_id);

CREATE TABLE IF NOT EXISTS public.bosta_collection_audit (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor uuid,
  actor_name text,
  action text NOT NULL,
  receipt_id uuid,
  details jsonb
);

GRANT SELECT ON public.bosta_deliveries, public.bosta_payouts, public.bosta_receipts,
  public.bosta_receipt_items, public.bosta_collection_audit TO authenticated;
GRANT ALL ON public.bosta_deliveries, public.bosta_payouts, public.bosta_receipts,
  public.bosta_receipt_items, public.bosta_collection_audit TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.bosta_collection_audit_id_seq TO service_role;

ALTER TABLE public.bosta_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bosta_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bosta_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bosta_receipt_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bosta_collection_audit ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bosta deliveries read" ON public.bosta_deliveries;
CREATE POLICY "bosta deliveries read" ON public.bosta_deliveries FOR SELECT TO authenticated USING (public.can_finance(auth.uid()));
DROP POLICY IF EXISTS "bosta payouts read" ON public.bosta_payouts;
CREATE POLICY "bosta payouts read" ON public.bosta_payouts FOR SELECT TO authenticated USING (public.can_finance(auth.uid()));
DROP POLICY IF EXISTS "bosta receipts read" ON public.bosta_receipts;
CREATE POLICY "bosta receipts read" ON public.bosta_receipts FOR SELECT TO authenticated USING (public.can_finance(auth.uid()));
DROP POLICY IF EXISTS "bosta receipt items read" ON public.bosta_receipt_items;
CREATE POLICY "bosta receipt items read" ON public.bosta_receipt_items FOR SELECT TO authenticated USING (public.can_finance(auth.uid()));
DROP POLICY IF EXISTS "bosta collection audit read" ON public.bosta_collection_audit;
CREATE POLICY "bosta collection audit read" ON public.bosta_collection_audit FOR SELECT TO authenticated USING (public.can_finance(auth.uid()));

-- receipt cash movements are tagged with their own source
ALTER TABLE public.fin_cash_transactions DROP CONSTRAINT IF EXISTS fin_cash_transactions_source_check;
ALTER TABLE public.fin_cash_transactions ADD CONSTRAINT fin_cash_transactions_source_check
  CHECK (source IN ('manual', 'bank_import', 'bosta_receipt'));

-- ---------------------------------------------------------------- core view
-- One row per Bosta delivery. scope:
--   previous   = finished before collections_from, or its collection was already recorded
--                (archive / Shopify payment) before the cutover → previous workflow, untouched
--   unmatched  = not linked to an order (never guessed)
--   in_transit = linked, not finished yet
--   workflow   = linked and finished on/after collections_from → handled here
CREATE OR REPLACE VIEW public.bosta_line_core
WITH (security_invoker = true) AS
WITH st AS (SELECT collections_from, coalesce(collections_cutover_at, now()) AS cutover FROM public.bosta_settings LIMIT 1),
d AS (
  SELECT d.*, o.order_number, o.customer_full_name, o.payment_gateway, o.order_status,
         o.first_archived_at, o.total_selling_price,
         CASE WHEN d.state = 45 THEN 'delivered'
              WHEN d.state IN (46, 48, 49, 100, 101) THEN 'unsuccessful'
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
       coalesce(p.amount, d.cashout_amount) AS cashout_amount,
       d.total_selling_price,
       (d.kind = 'delivered' AND coalesce(d.cod, 0) > 0 AND d.order_id IS NOT NULL
        AND abs(coalesce(d.cod, 0) - coalesce(d.total_selling_price, 0)) > 1) AS cod_differs_from_order,
       CASE WHEN d.kind <> 'in_transit' AND d.terminal_date < (SELECT collections_from FROM st) THEN 'previous'
            WHEN d.order_id IS NULL THEN 'unmatched'
            WHEN d.collected_before_cutover AND coalesce(d.cod, 0) > 0 THEN 'previous'
            WHEN d.kind = 'in_transit' THEN 'in_transit'
            ELSE 'workflow' END AS scope,
       d.detail_checked_at, d.updated_at
FROM d
LEFT JOIN public.bosta_payouts p ON p.reference = d.cashout_ref;
REVOKE ALL ON public.bosta_line_core FROM anon;
GRANT SELECT ON public.bosta_line_core TO authenticated, service_role;

-- Orders whose COD is collected by Bosta under this workflow: their Shopify archive /
-- payment never adds cash; the confirmed receipt does.
CREATE OR REPLACE VIEW public.bosta_receipt_orders
WITH (security_invoker = true) AS
SELECT DISTINCT order_id FROM public.bosta_line_core
WHERE order_id IS NOT NULL AND cod > 0 AND scope IN ('workflow', 'in_transit')
  AND coalesce(type_code, 10) IN (10, 30);
REVOKE ALL ON public.bosta_receipt_orders FROM anon;
GRANT SELECT ON public.bosta_receipt_orders TO authenticated, service_role;

-- ---------------------------------------------------------------- collections (same engine)
-- Copied from 20261206120000; changes: (a) and (c) skip Bosta-receipt orders, (f) added.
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
-- f) COD received from Bosta, on the confirmed receipt date (cash comes from the receipt's
--    own cash movement, so the ledger does not add these rows again)
SELECT ri.order_id, o.order_number, o.order_date, 'bosta_receipt', 'cod', r.received_date,
       ri.cod, 0::numeric, ri.allocated_amount, 'collected', ri.fee
FROM public.bosta_receipt_items ri
JOIN public.bosta_receipts r ON r.id = ri.receipt_id AND r.voided_at IS NULL
JOIN public.orders o ON o.id = ri.order_id
WHERE NOT ri.voided AND ri.kind = 'delivered' AND ri.cod > 0;
REVOKE ALL ON public.fin_collections FROM anon;
GRANT SELECT ON public.fin_collections TO authenticated, service_role;

-- ---------------------------------------------------------------- lines (full)
-- Earlier cash deductions of this order's shipping made by the previous rules (net-of-shipping
-- collection, Kashier delivery shipping, cancelled-shipping loss, later cost adjustments).
CREATE OR REPLACE VIEW public.fin_order_shipping_deductions
WITH (security_invoker = true) AS
WITH acc AS (
  SELECT min(coalesce(collections_from, opening_date + 1)) AS from_date
  FROM public.fin_accounts WHERE receives_collections AND active
)
SELECT c.order_id, c.collected_date AS entry_date, c.shipping AS amount, 'collection'::text AS source,
       c.order_id::text || ':' || c.basis || ':' || c.collected_date || ':' || c.gross AS ref
FROM public.fin_collections c, acc
WHERE c.channel = 'cod' AND c.collection_status = 'collected' AND c.collected_date IS NOT NULL
  AND c.basis NOT IN ('refund', 'bosta_receipt') AND c.shipping <> 0 AND c.collected_date >= acc.from_date
  AND NOT EXISTS (SELECT 1 FROM public.fin_cash_transactions t WHERE t.order_id = c.order_id
                  AND t.status <> 'ignored' AND t.category = 'courier_settlement')
UNION ALL
SELECT j.order_id, j.entry_date, j.amount, 'adjustment', j.id::text FROM public.fin_shipping_cost_adjustments j, acc WHERE j.entry_date >= acc.from_date
UNION ALL
SELECT l.order_id, l.entry_date, l.amount, 'cancelled_loss', l.id::text FROM public.fin_shipping_loss_entries l, acc WHERE l.entry_date >= acc.from_date
UNION ALL
SELECT k.order_id, k.entry_date, k.amount, 'prepaid_shipping', k.id::text FROM public.fin_prepaid_shipping_entries k, acc WHERE k.entry_date >= acc.from_date;
REVOKE ALL ON public.fin_order_shipping_deductions FROM anon;
GRANT SELECT ON public.fin_order_shipping_deductions TO authenticated, service_role;

CREATE OR REPLACE VIEW public.bosta_collection_lines
WITH (security_invoker = true) AS
WITH ri AS (
  SELECT i.tracking_number, i.receipt_id, i.allocated_amount, r.received_date, r.received_amount,
         r.payout_ref AS receipt_payout_ref, r.transfer_ref
  FROM public.bosta_receipt_items i JOIN public.bosta_receipts r ON r.id = i.receipt_id
  WHERE NOT i.voided AND r.voided_at IS NULL
),
rs AS (
  SELECT r.id, r.received_amount - r.previous_portion - coalesce(sum(l.expected_net), 0) AS difference,
         bool_and(l.fee_final) AS all_final
  FROM public.bosta_receipts r
  JOIN public.bosta_receipt_items i ON i.receipt_id = r.id AND NOT i.voided
  JOIN public.bosta_line_core l ON l.tracking_number = i.tracking_number
  WHERE r.voided_at IS NULL GROUP BY r.id
),
ded AS (SELECT order_id, sum(amount) AS amount FROM public.fin_order_shipping_deductions GROUP BY order_id),
lastline AS (
  SELECT DISTINCT ON (order_id) order_id, tracking_number FROM public.bosta_line_core
  WHERE order_id IS NOT NULL ORDER BY order_id, terminal_at DESC NULLS FIRST, tracking_number
)
SELECT l.*,
       CASE WHEN ll.tracking_number IS NOT NULL THEN coalesce(ded.amount, 0) ELSE 0 END::numeric(12,2) AS deducted_in_cash_earlier,
       ri.receipt_id, ri.received_date, ri.allocated_amount AS received_amount, ri.transfer_ref,
       CASE WHEN ri.receipt_id IS NULL THEN NULL ELSE rs.difference END::numeric(12,2) AS receipt_difference,
       CASE WHEN l.scope <> 'workflow' THEN l.scope
            WHEN ri.receipt_id IS NULL THEN CASE WHEN l.fee_final THEN 'pending' ELSE 'estimated' END
            WHEN NOT rs.all_final THEN 'received'
            WHEN abs(rs.difference) < 0.5 THEN 'matched'
            ELSE 'discrepancy' END AS collection_status
FROM public.bosta_line_core l
LEFT JOIN ri ON ri.tracking_number = l.tracking_number
LEFT JOIN rs ON rs.id = ri.receipt_id
LEFT JOIN lastline ll ON ll.tracking_number = l.tracking_number
LEFT JOIN ded ON ded.order_id = l.order_id;
REVOKE ALL ON public.bosta_collection_lines FROM anon;
GRANT SELECT ON public.bosta_collection_lines TO authenticated, service_role;

-- Payouts (Bosta cashouts) that contain at least one shipment of this workflow.
CREATE OR REPLACE VIEW public.bosta_payout_summary
WITH (security_invoker = true) AS
WITH g AS (
  SELECT l.cashout_ref AS reference, max(l.cashout_date) AS payout_date, max(l.cashout_amount) AS bosta_amount,
         count(*) FILTER (WHERE l.scope = 'workflow') AS workflow_lines,
         count(*) FILTER (WHERE l.scope = 'previous') AS previous_lines,
         count(*) FILTER (WHERE l.scope = 'unmatched') AS unmatched_lines,
         count(*) FILTER (WHERE l.scope = 'workflow' AND l.receipt_id IS NULL) AS open_lines,
         coalesce(sum(l.cod_due) FILTER (WHERE l.scope = 'workflow'), 0) AS cod,
         coalesce(sum(l.fee) FILTER (WHERE l.scope = 'workflow'), 0) AS fees,
         coalesce(sum(l.expected_net) FILTER (WHERE l.scope = 'workflow'), 0) AS expected_net,
         coalesce(sum(coalesce(l.wallet_net, l.expected_net)) FILTER (WHERE l.scope = 'previous'), 0) AS previous_portion,
         coalesce(sum(coalesce(l.wallet_net, l.expected_net)) FILTER (WHERE l.scope = 'unmatched'), 0) AS unmatched_amount,
         bool_and(l.fee_final) FILTER (WHERE l.scope = 'workflow') AS fees_final,
         max(l.receipt_id::text) FILTER (WHERE l.scope = 'workflow') AS receipt_id
  FROM public.bosta_collection_lines l
  WHERE l.cashout_ref IS NOT NULL
  GROUP BY l.cashout_ref
)
SELECT g.*, p.description, r.received_amount, r.received_date, r.confirmed_by_name,
       CASE WHEN r.id IS NULL THEN NULL ELSE r.received_amount - g.previous_portion - g.expected_net END AS difference,
       CASE WHEN g.open_lines = g.workflow_lines THEN 'pending'
            WHEN g.open_lines > 0 THEN 'partial'
            WHEN r.id IS NULL THEN 'received'
            WHEN NOT coalesce(g.fees_final, false) THEN 'received'
            WHEN abs(r.received_amount - g.previous_portion - g.expected_net) < 0.5 THEN 'matched'
            ELSE 'discrepancy' END AS status
FROM g
LEFT JOIN public.bosta_payouts p ON p.reference = g.reference
LEFT JOIN public.bosta_receipts r ON r.payout_ref = g.reference AND r.voided_at IS NULL
WHERE g.workflow_lines > 0;
REVOKE ALL ON public.bosta_payout_summary FROM anon;
GRANT SELECT ON public.bosta_payout_summary TO authenticated, service_role;

CREATE OR REPLACE VIEW public.bosta_receipt_summary
WITH (security_invoker = true) AS
SELECT r.*, a.name AS account_name,
       (SELECT count(*) FROM public.bosta_receipt_items i WHERE i.receipt_id = r.id AND NOT i.voided) AS orders,
       (SELECT coalesce(sum(l.expected_net), 0) FROM public.bosta_receipt_items i
          JOIN public.bosta_line_core l ON l.tracking_number = i.tracking_number
         WHERE i.receipt_id = r.id AND NOT i.voided) AS expected_now,
       r.received_amount - r.previous_portion - (SELECT coalesce(sum(l.expected_net), 0) FROM public.bosta_receipt_items i
          JOIN public.bosta_line_core l ON l.tracking_number = i.tracking_number
         WHERE i.receipt_id = r.id AND NOT i.voided) AS difference,
       (SELECT bool_and(l.fee_final) FROM public.bosta_receipt_items i
          JOIN public.bosta_line_core l ON l.tracking_number = i.tracking_number
         WHERE i.receipt_id = r.id AND NOT i.voided) AS fees_final
FROM public.bosta_receipts r JOIN public.fin_accounts a ON a.id = r.account_id;
REVOKE ALL ON public.bosta_receipt_summary FROM anon;
GRANT SELECT ON public.bosta_receipt_summary TO authenticated, service_role;

-- Offsets: once a confirmed Bosta payout has netted an order's fee, the earlier deductions of
-- that order's shipping (previous rules) are given back — dated on the later of the deduction
-- and the receipt — so the fee leaves cash exactly once (inside the payout).
CREATE OR REPLACE VIEW public.fin_bosta_fee_offsets
WITH (security_invoker = true) AS
WITH firstr AS (
  SELECT DISTINCT ON (i.order_id) i.order_id, r.id AS receipt_id, r.received_date, r.payout_ref
  FROM public.bosta_receipt_items i JOIN public.bosta_receipts r ON r.id = i.receipt_id
  WHERE NOT i.voided AND r.voided_at IS NULL AND i.order_id IS NOT NULL
  ORDER BY i.order_id, r.confirmed_at
)
SELECT d.order_id, f.receipt_id, f.payout_ref, greatest(d.entry_date, f.received_date) AS entry_date,
       d.amount, d.source, d.entry_date AS deducted_on, 'bostaoff:' || f.receipt_id || ':' || d.source || ':' || d.ref AS ref
FROM public.fin_order_shipping_deductions d JOIN firstr f ON f.order_id = d.order_id;
REVOKE ALL ON public.fin_bosta_fee_offsets FROM anon;
GRANT SELECT ON public.fin_bosta_fee_offsets TO authenticated, service_role;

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
         'Bosta fee settled in payout ' || coalesce(f.payout_ref, 'receipt') || ' — deducted earlier on ' || f.deducted_on || ' ' || o.order_number,
         f.ref, f.order_id, o.order_number
  FROM public.fin_bosta_fee_offsets f
  JOIN public.orders o ON o.id = f.order_id
  JOIN public.fin_accounts a ON a.receives_collections AND a.active
)
SELECT e.*, a.name AS account,
       sum(e.amount) OVER (PARTITION BY e.account_id ORDER BY e.entry_date, e.seq, e.ref ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance_after
FROM e JOIN public.fin_accounts a ON a.id = e.account_id;
REVOKE ALL ON public.fin_cash_ledger FROM anon;
GRANT SELECT ON public.fin_cash_ledger TO authenticated, service_role;

-- ---------------------------------------------------------------- receivables
-- Copied from 20261206120000; Bosta-workflow orders (in transit or delivered from
-- collections_from) are reported by the Bosta tab instead of here.
CREATE OR REPLACE VIEW public.fin_receivables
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
    AND NOT EXISTS (SELECT 1 FROM public.bosta_line_core b WHERE b.order_id = f.order_id AND b.scope IN ('workflow', 'in_transit'))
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

-- ---------------------------------------------------------------- Bosta summary
CREATE OR REPLACE FUNCTION public.bosta_collections_summary()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH w AS (SELECT * FROM public.bosta_collection_lines),
open AS (SELECT * FROM w WHERE scope = 'workflow' AND receipt_id IS NULL),
rc AS (SELECT * FROM public.bosta_receipt_summary WHERE voided_at IS NULL)
SELECT jsonb_build_object(
  'collections_from', (SELECT collections_from FROM public.bosta_settings LIMIT 1),
  'bosta_owes_net', (SELECT coalesce(sum(expected_net), 0) FROM open),
  'open_orders', (SELECT count(*) FROM open),
  'delivered_awaiting_cod', (SELECT coalesce(sum(cod_due), 0) FROM open WHERE kind = 'delivered' AND cod_due > 0),
  'delivered_awaiting_orders', (SELECT count(*) FROM open WHERE kind = 'delivered' AND cod_due > 0),
  'delivered_awaiting_net', (SELECT coalesce(sum(expected_net), 0) FROM open WHERE kind = 'delivered' AND cod_due > 0),
  'fees_to_be_deducted', (SELECT coalesce(sum(fee), 0) FROM open),
  'fees_already_deducted_in_cash', (SELECT coalesce(sum(deducted_in_cash_earlier), 0) FROM open),
  'estimated_fee_orders', (SELECT count(*) FROM open WHERE NOT fee_final),
  'in_transit_cod', (SELECT coalesce(sum(cod), 0) FROM w WHERE kind = 'in_transit' AND cod > 0),
  'in_transit_orders', (SELECT count(*) FROM w WHERE kind = 'in_transit'),
  'unmatched_shipments', (SELECT count(*) FROM w WHERE scope = 'unmatched' AND (kind = 'in_transit' OR terminal_date >= (SELECT collections_from FROM public.bosta_settings LIMIT 1))),
  'received_total', (SELECT coalesce(sum(received_amount), 0) FROM rc),
  'received_last_30_days', (SELECT coalesce(sum(received_amount), 0) FROM rc WHERE received_date >= current_date - 30),
  'receipts', (SELECT count(*) FROM rc),
  'discrepancies', (SELECT count(*) FROM rc WHERE coalesce(fees_final, false) AND abs(difference) >= 0.5),
  'discrepancy_amount', (SELECT coalesce(sum(difference), 0) FROM rc WHERE coalesce(fees_final, false) AND abs(difference) >= 0.5),
  'last_sync', (SELECT collections_sync FROM public.bosta_settings LIMIT 1),
  'note', 'bosta_owes_net = COD of delivered shipments minus all Bosta fees (estimated 200 until final), not yet confirmed as received. Not cash.'
);
$fn$;
GRANT EXECUTE ON FUNCTION public.bosta_collections_summary() TO authenticated, service_role;

-- Copied from 20261209100000 + 'bosta' block.
CREATE OR REPLACE FUNCTION public.fin_cash_position()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH acc AS (
  SELECT a.id, a.name, a.kind, a.opening_balance, a.opening_date,
         coalesce((SELECT sum(l.amount) FROM public.fin_cash_ledger l WHERE l.account_id = a.id), 0) AS balance
  FROM public.fin_accounts a WHERE a.active
),
rec AS (SELECT channel, sum(outstanding) AS amt, count(*) AS n FROM public.fin_receivables WHERE NOT shopify_archived GROUP BY channel),
arch AS (SELECT coalesce(sum(outstanding), 0) AS amt, count(*) AS n FROM public.fin_receivables WHERE shopify_archived),
sl AS (
  SELECT coalesce(sum(loss), 0) AS total, coalesce(sum(loss) FILTER (WHERE settled_on IS NULL), 0) AS outstanding,
         count(*) AS orders, count(*) FILTER (WHERE bosta_cost_status = 'pending') AS pending_actual
  FROM public.fin_cancelled_shipping_loss_orders
),
exp AS (
  SELECT coalesce(sum(amount), 0) / 3.0 AS avg_monthly FROM public.expenses
  WHERE expense_date >= (date_trunc('month', current_date) - interval '3 months')::date
    AND expense_date < date_trunc('month', current_date)::date
)
SELECT jsonb_build_object(
  'verified_cash', (SELECT coalesce(sum(balance), 0) FROM acc WHERE opening_balance IS NOT NULL AND opening_date IS NOT NULL),
  'accounts', coalesce((SELECT jsonb_agg(jsonb_build_object('name', name, 'kind', kind, 'balance', balance,
        'verified', opening_balance IS NOT NULL AND opening_date IS NOT NULL)) FROM acc), '[]'::jsonb),
  'accounts_without_opening_balance', (SELECT count(*) FROM acc WHERE opening_balance IS NULL OR opening_date IS NULL),
  'receivables', jsonb_build_object(
    'cod_with_couriers', coalesce((SELECT amt FROM rec WHERE channel = 'cod'), 0),
    'cod_orders', coalesce((SELECT n FROM rec WHERE channel = 'cod'), 0),
    'kashier_pending', coalesce((SELECT amt FROM rec WHERE channel = 'kashier'), 0),
    'other', coalesce((SELECT amt FROM rec WHERE channel = 'other'), 0),
    'marked_paid_in_shopify_unverified', (SELECT amt FROM arch),
    'marked_paid_in_shopify_orders', (SELECT n FROM arch),
    'note', 'cod_with_couriers excludes Bosta-workflow orders (see bosta); no matched cash record; Shopify-archived orders are marked paid but not verified'),
  'bosta', public.bosta_collections_summary(),
  'payables', jsonb_build_object(
    'total', (SELECT coalesce(sum(outstanding), 0) FROM public.fin_payables),
    'due_30_days', (SELECT coalesce(sum(outstanding), 0) FROM public.fin_payables
                    WHERE due_date IS NULL OR due_date <= current_date + 30)),
  'monthly_commitments', jsonb_build_object(
    'avg_recorded_expenses', (SELECT round(avg_monthly, 2) FROM exp),
    'payroll', public.fin_payroll_total(current_date)),
  'unmatched_transactions', (SELECT count(*) FROM public.fin_cash_transactions WHERE status = 'unmatched'),
  'cancelled_shipping_loss', (SELECT jsonb_build_object(
      'total', total, 'outstanding_not_yet_deducted_by_courier', outstanding, 'orders', orders,
      'orders_waiting_actual_bosta_cost', pending_actual,
      'recorded_cash_before_shipping_loss',
        (SELECT coalesce(sum(balance), 0) FROM acc WHERE opening_balance IS NOT NULL AND opening_date IS NOT NULL) + total,
      'note', 'verified_cash (available cash) already includes this deduction') FROM sl)
);
$fn$;

-- ---------------------------------------------------------------- confirm / void
CREATE OR REPLACE FUNCTION public.bosta_receipt_preview(
  p_trackings text[], p_payout_ref text, p_amount numeric, p_date date, p_account uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_errors text[] := '{}';
  v_trk text[];
  v_items jsonb;
  v_expected numeric := 0;
  v_previous numeric := 0;
  v_offsets numeric := 0;
  v_balance numeric;
  v_cash numeric;
  v_unmatched int := 0;
  v_cnt int;
BEGIN
  IF NOT public.can_finance(auth.uid()) THEN RAISE EXCEPTION 'not allowed'; END IF;
  IF p_payout_ref IS NOT NULL THEN
    SELECT array_agg(tracking_number) FILTER (WHERE scope = 'workflow'),
           coalesce(sum(coalesce(wallet_net, expected_net)) FILTER (WHERE scope = 'previous'), 0),
           count(*) FILTER (WHERE scope = 'unmatched')
      INTO v_trk, v_previous, v_unmatched
    FROM public.bosta_collection_lines WHERE cashout_ref = p_payout_ref;
    IF v_unmatched > 0 THEN
      v_errors := v_errors || (v_unmatched || ' shipment(s) in this payout are not linked to an order: link them first');
    END IF;
  ELSE
    v_trk := (SELECT array_agg(DISTINCT x) FROM unnest(coalesce(p_trackings, '{}')) x);
  END IF;
  IF coalesce(array_length(v_trk, 1), 0) = 0 THEN v_errors := v_errors || 'no shipments selected'::text; END IF;

  SELECT count(*) INTO v_cnt FROM unnest(coalesce(v_trk, '{}')) t
  WHERE NOT EXISTS (SELECT 1 FROM public.bosta_collection_lines l WHERE l.tracking_number = t AND l.scope = 'workflow');
  IF v_cnt > 0 THEN v_errors := v_errors || (v_cnt || ' shipment(s) are not delivered/finished Bosta shipments of this workflow'); END IF;
  SELECT count(*) INTO v_cnt FROM public.bosta_collection_lines l
  WHERE l.tracking_number = ANY (coalesce(v_trk, '{}')) AND l.receipt_id IS NOT NULL;
  IF v_cnt > 0 THEN v_errors := v_errors || (v_cnt || ' shipment(s) were already confirmed as received'); END IF;

  SELECT coalesce(sum(expected_net), 0), coalesce(sum(deducted_in_cash_earlier), 0),
         coalesce(jsonb_agg(jsonb_build_object('tracking', tracking_number, 'order_number', order_number,
           'kind', kind, 'cod', cod_due, 'fee', fee, 'fee_final', fee_final, 'expected_net', expected_net,
           'deducted_in_cash_earlier', deducted_in_cash_earlier) ORDER BY order_number), '[]'::jsonb)
    INTO v_expected, v_offsets, v_items
  FROM public.bosta_collection_lines WHERE tracking_number = ANY (coalesce(v_trk, '{}')) AND scope = 'workflow';

  IF p_payout_ref IS NULL AND coalesce(array_length(v_trk, 1), 0) > 0 AND NOT EXISTS (
       SELECT 1 FROM public.bosta_collection_lines WHERE tracking_number = ANY (v_trk) AND scope = 'workflow' AND cod_due > 0) THEN
    v_errors := v_errors || 'a manual batch needs at least one delivered COD order: add fee-only (prepaid/refused) shipments to the batch of the transfer that deducted their fees'::text;
  END IF;
  IF p_amount IS NULL OR p_amount < 0 THEN v_errors := v_errors || 'enter the actual amount received'::text; END IF;
  IF p_date IS NULL THEN v_errors := v_errors || 'enter the receipt date'::text; END IF;
  IF p_date > (now() AT TIME ZONE 'Africa/Cairo')::date THEN v_errors := v_errors || 'receipt date is in the future'::text; END IF;
  IF p_account IS NULL OR NOT EXISTS (SELECT 1 FROM public.fin_accounts WHERE id = p_account AND active) THEN
    v_errors := v_errors || 'choose the receiving account'::text;
  END IF;
  SELECT coalesce(sum(amount), 0) INTO v_balance FROM public.fin_cash_ledger WHERE account_id = p_account;
  v_cash := coalesce(p_amount, 0) - v_previous;
  RETURN jsonb_build_object(
    'ok', coalesce(array_length(v_errors, 1), 0) = 0,
    'errors', to_jsonb(v_errors),
    'trackings', to_jsonb(coalesce(v_trk, '{}')),
    'items', v_items,
    'expected_net', v_expected,
    'previous_portion', v_previous,
    'expected_total', v_expected + v_previous,
    'actual', p_amount,
    'difference', coalesce(p_amount, 0) - v_expected - v_previous,
    'cash_in', v_cash,
    'fees_deducted_earlier_returned', v_offsets,
    'balance_before', v_balance,
    'balance_after', v_balance + v_cash
      + CASE WHEN p_account IN (SELECT id FROM public.fin_accounts WHERE receives_collections AND active) THEN v_offsets ELSE 0 END,
    'all_fees_final', NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_items) x WHERE NOT (x->>'fee_final')::boolean)
  );
END $$;
REVOKE ALL ON FUNCTION public.bosta_receipt_preview(text[], text, numeric, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bosta_receipt_preview(text[], text, numeric, date, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.bosta_confirm_receipt(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  v_key text := nullif(p->>'idem_key', '');
  v_existing uuid;
  v_prev jsonb;
  v_amount numeric := nullif(p->>'amount', '')::numeric;
  v_date date := nullif(p->>'date', '')::date;
  v_account uuid := nullif(p->>'account_id', '')::uuid;
  v_payout text := nullif(p->>'payout_ref', '');
  v_trk text[];
  v_rid uuid;
  v_txn uuid;
  v_n int;
  v_after numeric;
BEGIN
  IF NOT public.can_finance(v_uid) AND v_uid IS NOT NULL THEN RAISE EXCEPTION 'not allowed'; END IF;
  IF v_key IS NULL THEN RAISE EXCEPTION 'idem_key required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('bosta_receipt'));
  SELECT id INTO v_existing FROM public.bosta_receipts WHERE idem_key = v_key;
  IF FOUND THEN RETURN jsonb_build_object('ok', true, 'receipt_id', v_existing, 'duplicate', true); END IF;

  SELECT array_agg(x) INTO v_trk FROM jsonb_array_elements_text(coalesce(p->'trackings', '[]')) x;
  v_prev := public.bosta_receipt_preview(v_trk, v_payout, v_amount, v_date, v_account);
  IF NOT (v_prev->>'ok')::boolean THEN
    RAISE EXCEPTION 'cannot confirm: %', (SELECT string_agg(e, '; ') FROM jsonb_array_elements_text(v_prev->'errors') e);
  END IF;
  IF p ? 'expected_total' AND abs((p->>'expected_total')::numeric - (v_prev->>'expected_total')::numeric) > 0.01 THEN
    RAISE EXCEPTION 'the expected amount changed since you opened this (new: %). Refresh and check again.', v_prev->>'expected_total';
  END IF;
  SELECT array_agg(x) INTO v_trk FROM jsonb_array_elements_text(v_prev->'trackings') x;
  v_n := array_length(v_trk, 1);
  SELECT coalesce(nullif(full_name, ''), email) INTO v_name FROM public.profiles WHERE id = v_uid;

  IF (v_prev->>'cash_in')::numeric <> 0 THEN
    INSERT INTO public.fin_cash_transactions (account_id, txn_date, amount, category, description, counterparty,
      external_ref, source, status, created_by, cfo_action_id)
    VALUES (v_account, v_date, (v_prev->>'cash_in')::numeric, 'courier_settlement',
      'Bosta ' || coalesce('payout ' || v_payout, 'collection') || ' · ' || v_n || ' order(s)'
        || CASE WHEN (v_prev->>'previous_portion')::numeric <> 0
                THEN ' · received ' || v_amount || ', of which ' || (v_prev->>'previous_portion') || ' for orders delivered before the Bosta workflow (already in cash)'
                ELSE '' END,
      'Bosta', coalesce(nullif(p->>'transfer_ref', ''), v_payout), 'bosta_receipt', 'matched', v_uid,
      nullif(p->>'cfo_action_id', '')::uuid)
    RETURNING id INTO v_txn;
  END IF;

  INSERT INTO public.bosta_receipts (idem_key, received_date, account_id, received_amount, previous_portion, cash_amount,
    expected_at_confirm, payout_ref, transfer_ref, notes, cash_txn_id, confirmed_by, confirmed_by_name, cfo_action_id)
  VALUES (v_key, v_date, v_account, v_amount, (v_prev->>'previous_portion')::numeric, (v_prev->>'cash_in')::numeric,
    (v_prev->>'expected_net')::numeric, v_payout, nullif(p->>'transfer_ref', ''), nullif(p->>'notes', ''), v_txn,
    v_uid, v_name, nullif(p->>'cfo_action_id', '')::uuid)
  RETURNING id INTO v_rid;

  INSERT INTO public.bosta_receipt_items (receipt_id, tracking_number, order_id, kind, cod, fee, fee_final, expected_net, allocated_amount)
  SELECT v_rid, l.tracking_number, l.order_id, l.kind, l.cod_due, l.fee, l.fee_final, l.expected_net,
         CASE WHEN v_n = 1 THEN (v_prev->>'cash_in')::numeric ELSE l.expected_net END
  FROM public.bosta_collection_lines l WHERE l.tracking_number = ANY (v_trk);

  SELECT coalesce(sum(amount), 0) INTO v_after FROM public.fin_cash_ledger WHERE account_id = v_account;
  INSERT INTO public.bosta_collection_audit (actor, actor_name, action, receipt_id, details)
  VALUES (v_uid, v_name, 'confirm_receipt', v_rid, jsonb_build_object(
    'before', jsonb_build_object('balance', v_prev->'balance_before', 'statuses', 'pending/estimated'),
    'after', jsonb_build_object('balance', v_after, 'cash_in', v_prev->'cash_in',
       'fees_deducted_earlier_returned', v_prev->'fees_deducted_earlier_returned'),
    'received', v_amount, 'expected_total', v_prev->'expected_total', 'difference', v_prev->'difference',
    'date', v_date, 'account_id', v_account, 'payout_ref', v_payout, 'items', v_prev->'items', 'cash_txn_id', v_txn));
  RETURN jsonb_build_object('ok', true, 'receipt_id', v_rid, 'cash_txn_id', v_txn, 'balance_after', v_after,
    'difference', v_prev->'difference');
END $$;
REVOKE ALL ON FUNCTION public.bosta_confirm_receipt(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bosta_confirm_receipt(jsonb) TO authenticated, service_role;

-- Safe correction: cancels a confirmation (the cash movement is set to ignored, never deleted).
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
  SELECT coalesce(sum(amount), 0) INTO v_after FROM public.fin_cash_ledger WHERE account_id = r.account_id;
  INSERT INTO public.bosta_collection_audit (actor, actor_name, action, receipt_id, details)
  VALUES (v_uid, v_name, 'void_receipt', p_id, jsonb_build_object('reason', p_reason,
    'before', jsonb_build_object('balance', v_before, 'received', r.received_amount),
    'after', jsonb_build_object('balance', v_after)));
  RETURN jsonb_build_object('ok', true, 'balance_before', v_before, 'balance_after', v_after);
END $$;
REVOKE ALL ON FUNCTION public.bosta_void_receipt(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bosta_void_receipt(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------- verified cost after archive
-- Copied from 20261209200000; change: an order whose COD Bosta collects under this workflow is
-- never "collected by archive", so a verified cost updates the order (P&L) and the receivable
-- instead of posting a cash adjustment (its cash comes only from the confirmed receipt).
CREATE OR REPLACE FUNCTION public.bosta_apply_cost(p_shipment uuid, p_shipping numeric, p_return numeric, p_source text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s public.bosta_shipments;
  o public.orders;
  v_prev numeric;
  v_last numeric;
  v_collected boolean;
  v_effective numeric;
  v_delta numeric;
  v_mode text;
  v_ok boolean;
BEGIN
  SELECT * INTO s FROM public.bosta_shipments WHERE id = p_shipment FOR UPDATE;
  IF NOT FOUND OR s.cost_trigger IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'no trigger'); END IF;
  UPDATE public.bosta_shipments SET cost_checked_at = now(), cost_attempts = cost_attempts + 1 WHERE id = s.id;
  IF p_shipping IS NULL OR p_shipping <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'pending');
  END IF;
  IF s.cost_status = 'verified' AND s.actual_shipping_cost IS NOT DISTINCT FROM p_shipping
     AND s.return_charge IS NOT DISTINCT FROM p_return THEN
    RETURN jsonb_build_object('ok', true, 'unchanged', true);
  END IF;
  SELECT * INTO o FROM public.orders WHERE id = s.order_id FOR UPDATE;
  v_prev := o.shipping_cost;
  SELECT actual_cost INTO v_last FROM public.bosta_cost_updates
  WHERE shipment_id = s.id AND applied_to_order AND mode = 'order' ORDER BY id DESC LIMIT 1;
  v_ok := v_prev IS NOT DISTINCT FROM coalesce(v_last, s.previous_shipping_cost);
  v_collected := s.cost_trigger = 'delivered' AND o.first_archived_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.bosta_receipt_orders b WHERE b.order_id = o.id);
  IF NOT v_ok THEN
    v_mode := 'none';
  ELSIF v_collected THEN
    v_mode := 'adjustment';
    SELECT o.shipping_cost + coalesce(sum(amount), 0) INTO v_effective
    FROM public.fin_shipping_cost_adjustments WHERE order_id = o.id;
    v_delta := round(p_shipping - v_effective, 2);
    IF v_delta <> 0 THEN
      INSERT INTO public.fin_shipping_cost_adjustments (order_id, shipment_id, amount, effective_total, source, note)
      VALUES (o.id, s.id, v_delta, p_shipping, coalesce(p_source, 'bosta'),
              'Bosta verified cost after collection: ' || v_effective || ' -> ' || p_shipping);
    END IF;
  ELSE
    v_mode := 'order';
    IF v_prev IS DISTINCT FROM p_shipping THEN
      UPDATE public.orders SET shipping_cost = p_shipping WHERE id = o.id;
    END IF;
  END IF;
  UPDATE public.bosta_shipments SET
    cost_status = CASE WHEN v_ok THEN 'verified' ELSE 'conflict' END,
    actual_shipping_cost = p_shipping, return_charge = p_return, cost_source = p_source,
    cost_verified_at = now(), updated_at = now()
  WHERE id = s.id;
  INSERT INTO public.bosta_cost_updates (shipment_id, order_id, trigger, previous_cost, actual_cost, return_charge, total_cost,
    applied_to_order, mode, source, bosta_reference, note)
  VALUES (s.id, s.order_id, s.cost_trigger, v_prev, p_shipping, p_return, p_shipping + coalesce(p_return, 0), v_ok, v_mode,
    p_source, coalesce(s.tracking_number, s.bosta_delivery_id),
    CASE v_mode WHEN 'none' THEN 'order shipping cost was edited by hand; not overwritten'
                WHEN 'adjustment' THEN 'order already collected: posted as a dated shipping cost adjustment' END);
  IF v_ok THEN
    PERFORM public.fin_sync_shipping_loss(s.order_id, 'Bosta verified cost');
  END IF;
  RETURN jsonb_build_object('ok', true, 'applied', v_ok, 'mode', v_mode, 'previous', v_prev, 'actual', p_shipping, 'return', p_return);
END $$;
REVOKE ALL ON FUNCTION public.bosta_apply_cost(uuid, numeric, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bosta_apply_cost(uuid, numeric, numeric, text) TO service_role;

-- ---------------------------------------------------------------- seed from known shipments
INSERT INTO public.bosta_deliveries (tracking_number, bosta_delivery_id, order_id, shipment_id, match_status, match_note,
  type_code, state, exception_code, created_in_bosta_at, terminal_at, cod)
SELECT s.tracking_number, s.bosta_delivery_id, s.order_id, s.id, 'linked', 'sent or linked in the app', 10,
       s.last_state, s.last_exception_code, s.created_in_bosta_at,
       CASE WHEN s.last_state = 45 THEN s.delivered_at WHEN s.last_state IN (46, 48, 49, 100, 101) THEN coalesce(s.returned_at, s.refused_at, s.last_state_at) END,
       s.cod_amount
FROM public.bosta_shipments s
WHERE s.status = 'created' AND s.tracking_number IS NOT NULL
ON CONFLICT (tracking_number) DO NOTHING;

INSERT INTO public.cfo_knowledge (topic, rule, source)
SELECT 'Collections', 'Bosta (from 2026-12-09, Cairo): a delivered Bosta COD shipment is money Bosta owes (COD − Bosta''s actual total fees; EGP 200 estimate until final). It is NOT cash: cash increases only when the owner confirms the receipt (amount, date, account) in Cash → Bosta; Shopify archiving never adds cash for these orders. Fees of prepaid / zero-COD / refused shipments stay deducted on the delivery/refusal date as before; when the payout that nets them is confirmed, those earlier deductions are offset so each fee leaves cash once. Differences are kept for investigation, never written off. Orders delivered before 2026-12-09 and other couriers keep the previous workflow.', 'owner 2026-12-10'
WHERE NOT EXISTS (SELECT 1 FROM public.cfo_knowledge WHERE rule LIKE 'Bosta (from 2026-12-09, Cairo)%');

NOTIFY pgrst, 'reload schema';
