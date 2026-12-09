-- Owner decision 2026-12-09: the shipping cost of Kashier (prepaid) orders is a real cash
-- outflow (the courier deducts it from its own settlement), so it leaves the cash balance
-- once, on the delivery date, from 2026-12-06 (when the cash engine starts). Kashier payouts,
-- fees and settlement dates are unchanged. COD orders keep their rule (collection net of
-- shipping). Later verified Bosta costs: before archive the order's shipping changes and only
-- the difference is posted here; after archive fin_shipping_cost_adjustments posts it.

CREATE TABLE IF NOT EXISTS public.fin_prepaid_shipping_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  entry_date date NOT NULL,
  amount numeric(12,2) NOT NULL,          -- change in shipping deducted (+ more)
  target_total numeric(12,2) NOT NULL,
  source text NOT NULL,                   -- delivered | shipping_changed | reversal
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fin_prepaid_shipping_entries_order_idx ON public.fin_prepaid_shipping_entries (order_id);
GRANT SELECT ON public.fin_prepaid_shipping_entries TO authenticated;
GRANT ALL ON public.fin_prepaid_shipping_entries TO service_role;
ALTER TABLE public.fin_prepaid_shipping_entries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "prepaid shipping read" ON public.fin_prepaid_shipping_entries;
CREATE POLICY "prepaid shipping read" ON public.fin_prepaid_shipping_entries FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);

-- Target for one order: its recorded shipping cost when it is a delivered, not cancelled
-- Kashier order delivered on/after 2026-12-06, unless that shipping was already recorded
-- as its own cash movement; otherwise 0.
CREATE OR REPLACE FUNCTION public.fin_sync_prepaid_shipping(p_order uuid)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  o public.orders;
  v_target numeric := 0;
  v_current numeric;
  v_delta numeric;
  v_date date;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order;
  IF NOT FOUND THEN RETURN 0; END IF;
  -- Delivery date = first archive date; an unarchived delivered order created before the
  -- cash engine started counts as delivered before it (no entry), otherwise today.
  v_date := coalesce((o.first_archived_at AT TIME ZONE 'Africa/Cairo')::date,
                     CASE WHEN o.order_date < DATE '2026-12-06' THEN o.order_date
                          ELSE (now() AT TIME ZONE 'Africa/Cairo')::date END);
  IF lower(coalesce(o.payment_gateway, '')) LIKE '%kashier%'
     AND o.order_status <> 'Cancelled'
     AND (o.order_status = 'Delivered' OR o.first_archived_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM public.fin_cash_transactions t
                     WHERE t.order_id = o.id AND t.category = 'shipping' AND t.status <> 'ignored') THEN
    v_target := coalesce(o.shipping_cost, 0);
  END IF;
  SELECT coalesce(sum(amount), 0) INTO v_current FROM public.fin_prepaid_shipping_entries WHERE order_id = p_order;
  -- Only orders delivered from 2026-12-06 start an entry; an existing entry always follows changes.
  IF v_current = 0 AND v_target > 0 AND v_date < DATE '2026-12-06' THEN RETURN 0; END IF;
  v_delta := round(v_target - v_current, 2);
  IF v_delta = 0 THEN RETURN 0; END IF;
  INSERT INTO public.fin_prepaid_shipping_entries (order_id, entry_date, amount, target_total, source, note)
  VALUES (p_order,
          CASE WHEN v_current = 0 THEN v_date ELSE (now() AT TIME ZONE 'Africa/Cairo')::date END,
          v_delta, v_target,
          CASE WHEN v_current = 0 THEN 'delivered' WHEN v_target = 0 THEN 'reversal' ELSE 'shipping_changed' END,
          CASE WHEN v_current = 0 THEN 'Kashier order delivered' ELSE 'shipping ' || v_current || ' -> ' || v_target END);
  RETURN v_delta;
END $$;
REVOKE ALL ON FUNCTION public.fin_sync_prepaid_shipping(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fin_sync_prepaid_shipping(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.orders_prepaid_shipping_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF lower(coalesce(NEW.payment_gateway, '')) LIKE '%kashier%'
     OR (TG_OP = 'UPDATE' AND lower(coalesce(OLD.payment_gateway, '')) LIKE '%kashier%') THEN
    PERFORM public.fin_sync_prepaid_shipping(NEW.id);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS orders_prepaid_shipping ON public.orders;
CREATE TRIGGER orders_prepaid_shipping
  AFTER INSERT OR UPDATE OF shipping_cost, order_status, first_archived_at, payment_gateway ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_prepaid_shipping_trg();

-- Cash ledger: + Kashier orders' shipping.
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
  UNION ALL
  -- Owner rule 2026-12-09: shipping of Kashier (prepaid) orders leaves cash once, on the
  -- delivery date (the courier deducts it from its settlement); corrections post the difference.
  SELECT a.id, k.entry_date, 3, 'prepaid_order_shipping', -k.amount,
         'Shipping (Kashier order) ' || o.order_number || ' (' || k.source || ')',
         'prepship:' || k.id, k.order_id, o.order_number
  FROM public.fin_prepaid_shipping_entries k
  JOIN public.orders o ON o.id = k.order_id
  JOIN public.fin_accounts a ON a.receives_collections AND a.active
  WHERE k.entry_date >= coalesce(a.collections_from, a.opening_date + 1)
)
SELECT e.*, a.name AS account,
       sum(e.amount) OVER (PARTITION BY e.account_id ORDER BY e.entry_date, e.seq, e.ref ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance_after
FROM e JOIN public.fin_accounts a ON a.id = e.account_id;
REVOKE ALL ON public.fin_cash_ledger FROM anon;
GRANT SELECT ON public.fin_cash_ledger TO authenticated, service_role;

-- Backfill from 2026-12-06 (owner decision).
SELECT public.fin_sync_prepaid_shipping(o.id)
FROM public.orders o
WHERE lower(coalesce(o.payment_gateway, '')) LIKE '%kashier%'
  AND o.order_status <> 'Cancelled'
  AND (o.order_status = 'Delivered' OR o.first_archived_at IS NOT NULL)
  AND coalesce((o.first_archived_at AT TIME ZONE 'Africa/Cairo')::date, o.order_date) >= DATE '2026-12-06';

INSERT INTO public.cfo_knowledge (topic, rule, source)
SELECT 'Shipping', 'Kashier (prepaid) orders: their shipping cost leaves cash once on the delivery date (from 2026-12-06), because the courier deducts it from its own settlement. Kashier payouts, fees and dates are unchanged; COD orders keep collection net of shipping.', 'owner 2026-12-09'
WHERE NOT EXISTS (SELECT 1 FROM public.cfo_knowledge WHERE rule LIKE 'Kashier (prepaid) orders: their shipping cost%');

NOTIFY pgrst, 'reload schema';
