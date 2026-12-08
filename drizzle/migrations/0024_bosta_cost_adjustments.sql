-- Owner decision 2026-12-08: after an order is archived (collected), its collection amount
-- and date never change. A verified Bosta cost that differs from the shipping already
-- deducted is posted only as a dated adjustment (the difference), once.

CREATE TABLE IF NOT EXISTS public.fin_shipping_cost_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  shipment_id uuid REFERENCES public.bosta_shipments(id) ON DELETE SET NULL,
  entry_date date NOT NULL DEFAULT (now() AT TIME ZONE 'Africa/Cairo')::date,
  amount numeric(12,2) NOT NULL,          -- + more shipping cost, - less
  effective_total numeric(12,2) NOT NULL, -- order shipping cost after this adjustment
  source text NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fin_shipping_cost_adjustments_order_idx ON public.fin_shipping_cost_adjustments (order_id);
GRANT SELECT ON public.fin_shipping_cost_adjustments TO authenticated;
GRANT ALL ON public.fin_shipping_cost_adjustments TO service_role;
ALTER TABLE public.fin_shipping_cost_adjustments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "shipping cost adjustments read" ON public.fin_shipping_cost_adjustments;
CREATE POLICY "shipping cost adjustments read" ON public.fin_shipping_cost_adjustments FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);

ALTER TABLE public.bosta_cost_updates ADD COLUMN IF NOT EXISTS mode text;
UPDATE public.bosta_cost_updates SET mode = CASE WHEN applied_to_order THEN 'order' ELSE 'none' END WHERE mode IS NULL;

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
  -- The order's own cost must still be the default or the value Bosta set; a hand edit wins.
  SELECT actual_cost INTO v_last FROM public.bosta_cost_updates
  WHERE shipment_id = s.id AND applied_to_order AND mode = 'order' ORDER BY id DESC LIMIT 1;
  v_ok := v_prev IS NOT DISTINCT FROM coalesce(v_last, s.previous_shipping_cost);
  -- Owner rule 2026-12-08: once collected (archived), the collection amount and date stay
  -- as recorded; a different verified cost is posted only as a dated adjustment.
  v_collected := s.cost_trigger = 'delivered' AND o.first_archived_at IS NOT NULL;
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

-- Cash ledger: + shipping cost adjustments.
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
  UNION ALL
  -- Owner rule 2026-12-08: shipping lost on cancelled / refused orders reduces the cash shown,
  -- once per change (corrections post only the difference). A courier settlement that already
  -- deducted it is reconciled in fin_shipping_loss_settlements, never posted again.
  SELECT a.id, l.entry_date, 3, 'cancelled_shipping_loss', -l.amount,
         'Cancelled orders shipping loss ' || o.order_number || ' (' || l.source || ')',
         'shiploss:' || l.id, l.order_id, o.order_number
  FROM public.fin_shipping_loss_entries l
  JOIN public.orders o ON o.id = l.order_id
  JOIN public.fin_accounts a ON a.receives_collections AND a.active
  WHERE l.entry_date >= coalesce(a.collections_from, a.opening_date + 1)
  UNION ALL
  -- Verified Bosta cost differing from the shipping already deducted in a past collection:
  -- only the difference, on the date it was verified (the collection itself is untouched).
  SELECT a.id, j.entry_date, 3, 'shipping_cost_adjustment', -j.amount,
         'Shipping cost adjustment ' || o.order_number || ' (' || j.source || ')',
         'shipadj:' || j.id, j.order_id, o.order_number
  FROM public.fin_shipping_cost_adjustments j
  JOIN public.orders o ON o.id = j.order_id
  JOIN public.fin_accounts a ON a.receives_collections AND a.active
  WHERE j.entry_date >= coalesce(a.collections_from, a.opening_date + 1)
)
SELECT e.*, a.name AS account,
       sum(e.amount) OVER (PARTITION BY e.account_id ORDER BY e.entry_date, e.seq, e.ref ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance_after
FROM e JOIN public.fin_accounts a ON a.id = e.account_id;
REVOKE ALL ON public.fin_cash_ledger FROM anon;
GRANT SELECT ON public.fin_cash_ledger TO authenticated, service_role;

-- P&L: shipping cost adjustments by the date they were verified.
CREATE OR REPLACE FUNCTION public.fin_period_summary(p_from date, p_to date)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH f AS (
  SELECT * FROM public.fin_order_facts WHERE order_date BETWEEN p_from AND p_to
),
sales AS (
  SELECT
    count(*) FILTER (WHERE NOT is_cancelled) AS orders,
    count(*) FILTER (WHERE is_cancelled) AS cancelled_orders,
    coalesce(sum(gross_sales), 0) AS gross_sales,
    coalesce(sum(shopify_current_total), 0) AS shopify_current_total,
    coalesce(sum(cogs), 0) AS cogs,
    coalesce(sum(shipping_cost), 0) AS shipping_cost,
    coalesce(sum(packaging_cost), 0) AS packaging_cost,
    coalesce(sum(gateway_fee_estimate), 0) AS gateway_fee_estimate,
    count(*) FILTER (WHERE NOT is_cancelled AND cogs_quality = 'missing') AS orders_cost_missing,
    count(*) FILTER (WHERE NOT is_cancelled AND cogs_quality = 'estimated') AS orders_cost_estimated,
    count(*) FILTER (WHERE NOT is_cancelled AND cogs_quality = 'unverified') AS orders_cost_unverified,
    count(*) FILTER (WHERE NOT is_cancelled AND shipping_is_default_estimate) AS orders_shipping_default
  FROM f
),
refunds AS (
  SELECT
    coalesce(sum(r.amount_refunded) FILTER (WHERE NOT ('shopify_store_credit' = ANY (r.gateways))), 0) AS money,
    coalesce(sum(r.amount_refunded) FILTER (WHERE 'shopify_store_credit' = ANY (r.gateways)), 0) AS store_credit,
    coalesce(sum(r.amount_refunded) FILTER (WHERE r.refunded_quantity = 0), 0) AS without_items,
    count(*) FILTER (WHERE r.amount_refunded > 0) AS count
  FROM public.order_refunds r
  WHERE (r.refund_processed_at AT TIME ZONE 'Africa/Cairo')::date BETWEEN p_from AND p_to
),
expenses AS (
  SELECT coalesce(sum(amt), 0) AS total,
         coalesce(jsonb_object_agg(category, amt) FILTER (WHERE category IS NOT NULL), '{}'::jsonb) AS by_category
  FROM (SELECT category, sum(amount) AS amt FROM public.expenses
        WHERE expense_date BETWEEN p_from AND p_to GROUP BY category) e
),
months AS (
  SELECT count(*) AS n,
         count(*) FILTER (WHERE NOT EXISTS (
           SELECT 1 FROM public.expenses x
           WHERE date_trunc('month', x.expense_date) = m.month)) AS without_expenses
  FROM (SELECT generate_series(date_trunc('month', p_from::timestamp), date_trunc('month', p_to::timestamp), interval '1 month') AS month) m
),
payroll AS (
  SELECT public.fin_payroll_period(p_from, p_to) AS total
),
ship_adj AS (
  SELECT coalesce(sum(amount), 0) AS total FROM public.fin_shipping_cost_adjustments
  WHERE entry_date BETWEEN p_from AND p_to
),
cancel_loss AS (
  SELECT coalesce(sum(shipping_charge), 0) AS shipping, coalesce(sum(return_charge), 0) AS returns,
         count(*) AS orders
  FROM public.fin_cancellation_shipping_losses WHERE loss_date BETWEEN p_from AND p_to
)
SELECT jsonb_build_object(
  'period', jsonb_build_object('from', p_from, 'to', p_to, 'months', (SELECT n FROM months)),
  'sales_by_order_date', jsonb_build_object(
    'orders', s.orders,
    'cancelled_orders', s.cancelled_orders,
    'gross_sales', s.gross_sales,
    'shopify_current_total', s.shopify_current_total,
    'note', 'shopify_current_total is Shopify''s current order total, not authoritative net revenue'),
  'refunds_by_refund_date', jsonb_build_object(
    'money_refunded', r.money,
    'store_credit_issued', r.store_credit,
    'refunds_without_items', r.without_items,
    'count', r.count),
  'costs_by_order_date', jsonb_build_object(
    'cogs', s.cogs,
    'shipping', s.shipping_cost,
    'packaging', s.packaging_cost,
    'gateway_fees_estimate', s.gateway_fee_estimate,
    'cancellation_shipping_losses', cl.shipping + cl.returns,
    'shipping_cost_adjustments', sa.total,
    'cancellation_shipping_losses_orders', cl.orders),
  'gross_profit_shopify_basis', s.shopify_current_total - s.cogs,
  'contribution_profit_shopify_basis',
     s.shopify_current_total - s.cogs - s.shipping_cost - s.packaging_cost - s.gateway_fee_estimate
     - cl.shipping - cl.returns - sa.total,
  'operating_expenses', jsonb_build_object(
    'recorded_expenses', e.total,
    'by_category', e.by_category,
    'payroll_estimate', p.total,
    'payroll_note', 'per month: fixed salaries + Karim 3.5% of previous month net sales; salary history is not recorded'),
  'net_business_profit_shopify_basis',
     s.shopify_current_total - s.cogs - s.shipping_cost - s.packaging_cost - s.gateway_fee_estimate
     - cl.shipping - cl.returns - sa.total - e.total - p.total,
  'data_quality', jsonb_build_object(
    'orders_cost_missing', s.orders_cost_missing,
    'orders_cost_estimated', s.orders_cost_estimated,
    'orders_cost_unverified', s.orders_cost_unverified,
    'orders_shipping_default_200', s.orders_shipping_default,
    'months_without_any_expense', (SELECT without_expenses FROM months),
    'gateway_fees_are_estimates', true,
    'net_sales_rule_pending', 'store credit and refunds without items are reported separately until the owner approves a net-sales rule')
)
FROM sales s, refunds r, expenses e, payroll p, cancel_loss cl, ship_adj sa;
$fn$;

INSERT INTO public.cfo_knowledge (topic, rule, source)
SELECT 'Shipping', 'After an order is archived (collected), its collection amount and date never change. If Bosta later verifies a different shipping cost, only the difference is recorded as a shipping cost adjustment on the date it was verified (cash and P&L), once.', 'owner 2026-12-08'
WHERE NOT EXISTS (SELECT 1 FROM public.cfo_knowledge WHERE rule LIKE 'After an order is archived (collected), its collection amount%');

NOTIFY pgrst, 'reload schema';
