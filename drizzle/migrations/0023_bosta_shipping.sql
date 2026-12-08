-- Bosta integration and cancelled-orders shipping loss.
--
-- Owner-approved rules (2026-12-08)
-- - Bosta never changes order status, archive, collections, payments, cash income,
--   inventory, refunds or returns. Events are stored and used ONLY to sync shipping cost.
-- - Default shipping stays 200. Only when Bosta confirms delivery (state 45) or the
--   customer's refusal (state 47, exception 8) is the verified actual cost fetched and
--   applied. Missing cost = stays 200 and "pending", retried; never zero, never guessed.
-- - Cancelled-orders shipping loss is one figure per order, kept as dated delta entries
--   (fin_shipping_loss_entries). It reduces the displayed cash once; a later verified cost
--   adds only the difference; a Bosta settlement deduction reconciles it (no second entry).

-- ---------------------------------------------------------------- settings
CREATE TABLE IF NOT EXISTS public.bosta_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  -- Field paths in Bosta's delivery details that hold the ACTUAL charged fees. Empty until
  -- verified against real deliveries of this account (see probe); until then costs stay pending.
  cost_fields text[] NOT NULL DEFAULT '{}',
  return_fields text[] NOT NULL DEFAULT '{}',
  probe jsonb,
  probe_at timestamptz,
  locations_refreshed_at timestamptz,
  package_type text NOT NULL DEFAULT 'Small',
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.bosta_settings (id) VALUES (true) ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------- shipments
CREATE TABLE IF NOT EXISTS public.bosta_shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'submitting'
    CHECK (status IN ('submitting','created','failed','unknown','voided')),
  bosta_delivery_id text,
  tracking_number text,
  business_reference text,
  cod_amount numeric(12,2),
  error text,
  request jsonb,
  response jsonb,
  submitted_by uuid,
  submitted_by_name text,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  created_in_bosta_at timestamptz,
  -- latest Bosta state (information only; never mapped to order status)
  last_state integer,
  last_state_at timestamptz,
  last_exception_code integer,
  delivered_at timestamptz,
  refused_at timestamptz,
  returned_at timestamptz,
  -- cost sync
  cost_status text NOT NULL DEFAULT 'none' CHECK (cost_status IN ('none','pending','verified','conflict')),
  cost_trigger text CHECK (cost_trigger IN ('delivered','refused')),
  previous_shipping_cost numeric(12,2),
  actual_shipping_cost numeric(12,2),
  return_charge numeric(12,2),
  cost_source text,
  cost_checked_at timestamptz,
  cost_attempts integer NOT NULL DEFAULT 0,
  cost_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS bosta_shipments_active_uq ON public.bosta_shipments (order_id)
  WHERE status IN ('submitting','created','unknown');
CREATE UNIQUE INDEX IF NOT EXISTS bosta_shipments_delivery_uq ON public.bosta_shipments (bosta_delivery_id)
  WHERE bosta_delivery_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS bosta_shipments_tracking_idx ON public.bosta_shipments (tracking_number);
CREATE INDEX IF NOT EXISTS bosta_shipments_pending_idx ON public.bosta_shipments (cost_status) WHERE cost_status = 'pending';

CREATE TABLE IF NOT EXISTS public.bosta_events (
  id bigserial PRIMARY KEY,
  dedupe_key text NOT NULL UNIQUE,
  bosta_delivery_id text,
  tracking_number text,
  shipment_id uuid REFERENCES public.bosta_shipments(id) ON DELETE SET NULL,
  state integer,
  exception_code integer,
  event_at timestamptz,
  source text NOT NULL DEFAULT 'webhook' CHECK (source IN ('webhook','poll')),
  payload jsonb,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bosta_events_delivery_idx ON public.bosta_events (bosta_delivery_id);

CREATE TABLE IF NOT EXISTS public.bosta_cost_updates (
  id bigserial PRIMARY KEY,
  shipment_id uuid NOT NULL REFERENCES public.bosta_shipments(id) ON DELETE CASCADE,
  order_id uuid NOT NULL,
  trigger text NOT NULL,
  previous_cost numeric(12,2),
  actual_cost numeric(12,2),
  return_charge numeric(12,2),
  total_cost numeric(12,2),
  applied_to_order boolean NOT NULL,
  source text,
  bosta_reference text,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.bosta_locations (
  district_id text PRIMARY KEY,
  district_name text,
  district_name_ar text,
  zone_id text,
  zone_name text,
  city_id text NOT NULL,
  city_name text NOT NULL,
  city_name_ar text,
  drop_off boolean,
  refreshed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bosta_locations_city_idx ON public.bosta_locations (city_id);

-- Employee-confirmed mapping from the order's province/city text to a Bosta district.
CREATE TABLE IF NOT EXISTS public.bosta_location_map (
  match_key text PRIMARY KEY,
  district_id text NOT NULL,
  set_by uuid,
  set_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- shipping loss entries
CREATE TABLE IF NOT EXISTS public.fin_shipping_loss_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  entry_date date NOT NULL DEFAULT (now() AT TIME ZONE 'Africa/Cairo')::date,
  amount numeric(12,2) NOT NULL,              -- change in the order's recognised loss (+ more loss)
  target_total numeric(12,2) NOT NULL,        -- the order's loss after this entry
  source text NOT NULL,                       -- cancellation_form | bosta_pending | bosta_verified | reversal
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fin_shipping_loss_entries_order_idx ON public.fin_shipping_loss_entries (order_id, created_at);
CREATE INDEX IF NOT EXISTS fin_shipping_loss_entries_date_idx ON public.fin_shipping_loss_entries (entry_date);

CREATE TABLE IF NOT EXISTS public.fin_shipping_loss_settlements (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  settled_on date NOT NULL,
  note text,
  settled_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- grants + RLS
GRANT SELECT ON public.bosta_settings TO authenticated;
GRANT ALL ON public.bosta_settings TO service_role;
ALTER TABLE public.bosta_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bosta settings read" ON public.bosta_settings;
CREATE POLICY "bosta settings read" ON public.bosta_settings FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);

GRANT SELECT ON public.bosta_shipments TO authenticated;
GRANT ALL ON public.bosta_shipments TO service_role;
ALTER TABLE public.bosta_shipments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bosta shipments read" ON public.bosta_shipments;
CREATE POLICY "bosta shipments read" ON public.bosta_shipments FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);

GRANT SELECT ON public.bosta_events TO authenticated;
GRANT ALL ON public.bosta_events TO service_role;
GRANT USAGE ON SEQUENCE public.bosta_events_id_seq TO service_role;
ALTER TABLE public.bosta_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bosta events finance" ON public.bosta_events;
CREATE POLICY "bosta events finance" ON public.bosta_events FOR SELECT TO authenticated USING (public.can_finance(auth.uid()));

GRANT SELECT ON public.bosta_cost_updates TO authenticated;
GRANT ALL ON public.bosta_cost_updates TO service_role;
GRANT USAGE ON SEQUENCE public.bosta_cost_updates_id_seq TO service_role;
ALTER TABLE public.bosta_cost_updates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bosta cost updates read" ON public.bosta_cost_updates;
CREATE POLICY "bosta cost updates read" ON public.bosta_cost_updates FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);

GRANT SELECT ON public.bosta_locations TO authenticated;
GRANT ALL ON public.bosta_locations TO service_role;
ALTER TABLE public.bosta_locations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bosta locations read" ON public.bosta_locations;
CREATE POLICY "bosta locations read" ON public.bosta_locations FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);

GRANT SELECT ON public.bosta_location_map TO authenticated;
GRANT ALL ON public.bosta_location_map TO service_role;
ALTER TABLE public.bosta_location_map ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "bosta location map read" ON public.bosta_location_map;
CREATE POLICY "bosta location map read" ON public.bosta_location_map FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);

GRANT SELECT ON public.fin_shipping_loss_entries TO authenticated;
GRANT ALL ON public.fin_shipping_loss_entries TO service_role;
ALTER TABLE public.fin_shipping_loss_entries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "shipping loss entries read" ON public.fin_shipping_loss_entries;
CREATE POLICY "shipping loss entries read" ON public.fin_shipping_loss_entries FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);

GRANT SELECT ON public.fin_shipping_loss_settlements TO authenticated;
GRANT ALL ON public.fin_shipping_loss_settlements TO service_role;
ALTER TABLE public.fin_shipping_loss_settlements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "shipping loss settlements read" ON public.fin_shipping_loss_settlements;
CREATE POLICY "shipping loss settlements read" ON public.fin_shipping_loss_settlements FOR SELECT TO authenticated USING (public.can_finance(auth.uid()));

-- ---------------------------------------------------------------- COD to collect
-- Outstanding = current order total minus what the customer already paid (successful
-- sales/captures on any gateway, minus successful refunds). Never below zero.
CREATE OR REPLACE FUNCTION public.bosta_order_cod(p_order uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT greatest(round(coalesce(o.total_selling_price, 0) - coalesce((
    SELECT sum(CASE WHEN t.kind IN ('sale','capture') THEN t.amount WHEN t.kind = 'refund' THEN -t.amount ELSE 0 END)
    FROM public.order_payment_transactions t
    WHERE t.order_id = o.id AND t.status = 'success'), 0), 2), 0)
  FROM public.orders o WHERE o.id = p_order
$$;
REVOKE ALL ON FUNCTION public.bosta_order_cod(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bosta_order_cod(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------- claim before calling Bosta
-- Called by the server (service role) after it checked the employee's role. Locks the
-- order so two employees / double clicks / retries can never create two shipments.
CREATE OR REPLACE FUNCTION public.bosta_claim(p_order uuid, p_user uuid, p_user_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  o public.orders;
  v_active public.bosta_shipments;
  v_id uuid;
  v_cod numeric;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'code', 'not_found', 'error', 'الأوردر مش موجود'); END IF;
  SELECT * INTO v_active FROM public.bosta_shipments WHERE order_id = p_order AND status IN ('submitting','created','unknown') LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'duplicate', 'status', v_active.status,
      'tracking_number', v_active.tracking_number,
      'error', CASE v_active.status
        WHEN 'created' THEN 'اتبعت لبوسطة قبل كده — رقم التتبع ' || coalesce(v_active.tracking_number, '—')
        WHEN 'submitting' THEN 'جاري الإرسال من موظف تاني'
        ELSE 'نتيجة إرسال سابق مش مؤكدة — راجعها الأول' END);
  END IF;
  IF o.confirmation_status IS DISTINCT FROM 'Confirmed' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_confirmed', 'error', 'الأوردر لسه مش متأكد');
  END IF;
  IF o.order_status IN ('Cancelled','Delivered') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'bad_status', 'error', 'الأوردر ' || o.order_status);
  END IF;
  IF EXISTS (SELECT 1 FROM public.order_cancellations WHERE order_id = p_order AND voided_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'الأوردر عليه إلغاء متسجل');
  END IF;
  v_cod := public.bosta_order_cod(p_order);
  INSERT INTO public.bosta_shipments (order_id, status, business_reference, cod_amount, submitted_by, submitted_by_name)
  VALUES (p_order, 'submitting', o.order_number, v_cod, p_user, p_user_name)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object(
    'ok', true, 'shipment_id', v_id, 'cod', v_cod,
    'order', jsonb_build_object('id', o.id, 'order_number', o.order_number, 'name', o.customer_full_name,
      'phone', o.phone, 'second_phone', o.second_phone, 'province', o.area, 'city', o.city,
      'address', o.full_address, 'notes', concat_ws(' · ', nullif(o.shipping_notes, ''), nullif(o.confirm_note, '')),
      'total', o.total_selling_price, 'payment_gateway', o.payment_gateway),
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object('name', coalesce(i.product_name, i.sku), 'sku', i.sku, 'qty', i.quantity))
                       FROM public.order_items i WHERE i.order_id = o.id), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.bosta_mark_result(
  p_id uuid, p_status text, p_delivery_id text, p_tracking text, p_error text, p_request jsonb, p_response jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_status NOT IN ('created','failed','unknown') THEN RAISE EXCEPTION 'bad status'; END IF;
  UPDATE public.bosta_shipments SET
    status = p_status,
    bosta_delivery_id = coalesce(p_delivery_id, bosta_delivery_id),
    tracking_number = coalesce(p_tracking, tracking_number),
    error = p_error,
    request = coalesce(p_request, request),
    response = coalesce(p_response, response),
    created_in_bosta_at = CASE WHEN p_status = 'created' THEN coalesce(created_in_bosta_at, now()) ELSE created_in_bosta_at END,
    updated_at = now()
  WHERE id = p_id AND status IN ('submitting','unknown');
  IF NOT FOUND THEN RAISE EXCEPTION 'الشحنة مش في حالة تسمح بالتحديث'; END IF;
  -- Information only: remember the courier on the order (no status change).
  IF p_status = 'created' THEN
    UPDATE public.orders SET shipping_company = 'Bosta'
    WHERE id = (SELECT order_id FROM public.bosta_shipments WHERE id = p_id) AND shipping_company IS DISTINCT FROM 'Bosta';
  END IF;
END $$;

-- ---------------------------------------------------------------- shipping loss engine
-- One deterministic target per order; only the difference is ever posted.
CREATE OR REPLACE FUNCTION public.fin_shipping_loss_target(p_order uuid)
RETURNS TABLE (total numeric, source text, shipping numeric, return_charge numeric, pending boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH s AS (
    SELECT * FROM public.bosta_shipments
    WHERE order_id = p_order AND status = 'created' AND cost_trigger = 'refused'
    ORDER BY created_at DESC LIMIT 1
  ),
  c AS (
    SELECT * FROM public.order_cancellations
    WHERE order_id = p_order AND voided_at IS NULL AND shipping_charge_applies LIMIT 1
  ),
  o AS (SELECT shipping_cost FROM public.orders WHERE id = p_order)
  SELECT
    CASE
      WHEN (SELECT cost_status FROM s) = 'verified' THEN (SELECT actual_shipping_cost + coalesce(return_charge, (SELECT return_charge FROM c), 0) FROM s)
      WHEN EXISTS (SELECT 1 FROM c) THEN (SELECT shipping_charge + return_charge FROM c)
      WHEN EXISTS (SELECT 1 FROM s) THEN (SELECT coalesce(previous_shipping_cost, (SELECT shipping_cost FROM o), 0) FROM s)
      ELSE 0 END,
    CASE
      WHEN (SELECT cost_status FROM s) = 'verified' THEN 'bosta_verified'
      WHEN EXISTS (SELECT 1 FROM c) THEN CASE WHEN EXISTS (SELECT 1 FROM s) THEN 'bosta_pending' ELSE 'cancellation_form' END
      WHEN EXISTS (SELECT 1 FROM s) THEN 'bosta_pending'
      ELSE 'none' END,
    CASE
      WHEN (SELECT cost_status FROM s) = 'verified' THEN (SELECT actual_shipping_cost FROM s)
      WHEN EXISTS (SELECT 1 FROM c) THEN (SELECT shipping_charge FROM c)
      WHEN EXISTS (SELECT 1 FROM s) THEN (SELECT coalesce(previous_shipping_cost, (SELECT shipping_cost FROM o), 0) FROM s)
      ELSE 0 END,
    CASE
      WHEN (SELECT cost_status FROM s) = 'verified' THEN (SELECT coalesce(return_charge, (SELECT return_charge FROM c), 0) FROM s)
      WHEN EXISTS (SELECT 1 FROM c) THEN (SELECT return_charge FROM c)
      ELSE 0 END,
    EXISTS (SELECT 1 FROM s WHERE cost_status <> 'verified')
$$;

CREATE OR REPLACE FUNCTION public.fin_sync_shipping_loss(p_order uuid, p_note text DEFAULT NULL)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t record;
  v_current numeric;
  v_delta numeric;
BEGIN
  PERFORM 1 FROM public.orders WHERE id = p_order FOR UPDATE;
  SELECT * INTO t FROM public.fin_shipping_loss_target(p_order);
  SELECT coalesce(sum(amount), 0) INTO v_current FROM public.fin_shipping_loss_entries WHERE order_id = p_order;
  v_delta := round(coalesce(t.total, 0) - v_current, 2);
  IF v_delta = 0 THEN RETURN 0; END IF;
  INSERT INTO public.fin_shipping_loss_entries (order_id, amount, target_total, source, note)
  VALUES (p_order, v_delta, coalesce(t.total, 0),
          CASE WHEN coalesce(t.total, 0) = 0 THEN 'reversal' ELSE t.source END, p_note);
  RETURN v_delta;
END $$;
REVOKE ALL ON FUNCTION public.fin_sync_shipping_loss(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fin_shipping_loss_target(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fin_shipping_loss_target(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.order_cancellations_loss_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.fin_sync_shipping_loss(NEW.order_id,
    CASE WHEN TG_OP = 'INSERT' THEN 'cancellation form' ELSE 'cancellation form changed' END);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS order_cancellations_loss ON public.order_cancellations;
CREATE TRIGGER order_cancellations_loss AFTER INSERT OR UPDATE ON public.order_cancellations
  FOR EACH ROW EXECUTE FUNCTION public.order_cancellations_loss_trg();

-- Finance marks the loss of orders as already deducted by the courier (no cash effect).
CREATE OR REPLACE FUNCTION public.fin_shipping_loss_settle(p_orders uuid[], p_date date, p_note text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  IF NOT public.can_finance(auth.uid()) THEN RAISE EXCEPTION 'غير مسموح' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.fin_shipping_loss_settlements (order_id, settled_on, note, settled_by)
  SELECT u, coalesce(p_date, (now() AT TIME ZONE 'Africa/Cairo')::date), p_note, auth.uid()
  FROM unnest(p_orders) u
  WHERE EXISTS (SELECT 1 FROM public.fin_shipping_loss_entries e WHERE e.order_id = u)
  ON CONFLICT (order_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
GRANT EXECUTE ON FUNCTION public.fin_shipping_loss_settle(uuid[], date, text) TO authenticated;

-- ---------------------------------------------------------------- Bosta events
-- Stores every event once (dedupe), updates the shipment's latest Bosta state when the
-- event is newer, and flags delivery / customer refusal for cost sync. Nothing else.
CREATE OR REPLACE FUNCTION public.bosta_record_event(p jsonb, p_source text DEFAULT 'webhook')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_id text := nullif(p->>'_id', '');
  v_trk text := nullif(p->>'trackingNumber', '');
  v_state int := nullif(p->>'state', '')::int;
  v_exc int := nullif(p->>'exceptionCode', '')::int;
  v_ts timestamptz := CASE WHEN p->>'timeStamp' ~ '^\d{10,}$'
                           THEN to_timestamp((p->>'timeStamp')::bigint / 1000.0) ELSE now() END;
  v_key text;
  s public.bosta_shipments;
  v_new boolean;
  v_trigger text;
BEGIN
  v_key := concat_ws(':', coalesce(v_id, v_trk), v_state, coalesce(v_exc, -1), extract(epoch FROM v_ts)::bigint);
  SELECT * INTO s FROM public.bosta_shipments
  WHERE (v_id IS NOT NULL AND bosta_delivery_id = v_id) OR (v_trk IS NOT NULL AND tracking_number = v_trk)
  ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  INSERT INTO public.bosta_events (dedupe_key, bosta_delivery_id, tracking_number, shipment_id, state, exception_code, event_at, source, payload)
  VALUES (v_key, v_id, v_trk, s.id, v_state, v_exc, v_ts, p_source, p - 'receiver' - 'dropOffAddress')
  ON CONFLICT (dedupe_key) DO NOTHING;
  v_new := FOUND;
  IF s.id IS NULL OR NOT v_new OR v_state IS NULL THEN
    RETURN jsonb_build_object('matched', s.id IS NOT NULL, 'new', v_new, 'shipment_id', s.id);
  END IF;
  -- Older events never overwrite a newer state.
  IF s.last_state_at IS NULL OR v_ts >= s.last_state_at THEN
    UPDATE public.bosta_shipments SET last_state = v_state, last_state_at = v_ts, last_exception_code = v_exc, updated_at = now()
    WHERE id = s.id;
  END IF;
  IF v_state = 45 THEN
    v_trigger := 'delivered';
    UPDATE public.bosta_shipments SET delivered_at = coalesce(delivered_at, v_ts) WHERE id = s.id;
  ELSIF v_state = 47 AND v_exc = 8 THEN
    v_trigger := 'refused';
    UPDATE public.bosta_shipments SET refused_at = coalesce(refused_at, v_ts) WHERE id = s.id;
  ELSIF v_state = 46 THEN
    UPDATE public.bosta_shipments SET returned_at = coalesce(returned_at, v_ts) WHERE id = s.id;
  END IF;
  -- Delivery wins over an earlier refusal (re-attempt succeeded); a refusal never replaces a delivery.
  IF v_trigger = 'delivered' AND s.cost_trigger IS DISTINCT FROM 'delivered' THEN
    UPDATE public.bosta_shipments SET cost_trigger = 'delivered',
      cost_status = CASE WHEN cost_status = 'verified' THEN 'pending' ELSE 'pending' END,
      previous_shipping_cost = coalesce(previous_shipping_cost, (SELECT shipping_cost FROM public.orders WHERE id = s.order_id))
    WHERE id = s.id;
    PERFORM public.fin_sync_shipping_loss(s.order_id, 'Bosta: delivered after refusal');
  ELSIF v_trigger = 'refused' AND s.cost_trigger IS NULL THEN
    UPDATE public.bosta_shipments SET cost_trigger = 'refused', cost_status = 'pending',
      previous_shipping_cost = coalesce(previous_shipping_cost, (SELECT shipping_cost FROM public.orders WHERE id = s.order_id))
    WHERE id = s.id;
    PERFORM public.fin_sync_shipping_loss(s.order_id, 'Bosta: customer refused');
  ELSIF v_state = 46 AND s.cost_trigger = 'refused' AND s.cost_status = 'verified' THEN
    -- Returned to us: look again for a return charge.
    UPDATE public.bosta_shipments SET cost_status = 'pending' WHERE id = s.id;
  END IF;
  RETURN jsonb_build_object('matched', true, 'new', true, 'shipment_id', s.id, 'trigger', v_trigger);
END $$;

-- ---------------------------------------------------------------- apply a verified cost
-- p_shipping / p_return come only from configured, verified Bosta fee fields. NULL means
-- "not available yet": the cost stays as it is and remains pending.
CREATE OR REPLACE FUNCTION public.bosta_apply_cost(p_shipment uuid, p_shipping numeric, p_return numeric, p_source text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s public.bosta_shipments;
  o public.orders;
  v_prev numeric;
  v_apply boolean;
  v_last numeric;
BEGIN
  SELECT * INTO s FROM public.bosta_shipments WHERE id = p_shipment FOR UPDATE;
  IF NOT FOUND OR s.cost_trigger IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'no trigger'); END IF;
  UPDATE public.bosta_shipments SET cost_checked_at = now(), cost_attempts = cost_attempts + 1 WHERE id = s.id;
  IF p_shipping IS NULL OR p_shipping <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'pending');
  END IF;
  SELECT * INTO o FROM public.orders WHERE id = s.order_id FOR UPDATE;
  v_prev := o.shipping_cost;
  -- Only replace a cost that is still the default or the value Bosta set last time; a cost an
  -- employee edited by hand is not overwritten (flagged as conflict instead).
  SELECT actual_cost INTO v_last FROM public.bosta_cost_updates
  WHERE shipment_id = s.id AND applied_to_order ORDER BY id DESC LIMIT 1;
  v_apply := v_prev IS NOT DISTINCT FROM coalesce(v_last, s.previous_shipping_cost);
  IF s.cost_status = 'verified' AND s.actual_shipping_cost IS NOT DISTINCT FROM p_shipping
     AND s.return_charge IS NOT DISTINCT FROM p_return THEN
    RETURN jsonb_build_object('ok', true, 'unchanged', true);
  END IF;
  IF v_apply AND v_prev IS DISTINCT FROM p_shipping THEN
    UPDATE public.orders SET shipping_cost = p_shipping WHERE id = o.id;
  END IF;
  UPDATE public.bosta_shipments SET
    cost_status = CASE WHEN v_apply THEN 'verified' ELSE 'conflict' END,
    actual_shipping_cost = p_shipping, return_charge = p_return, cost_source = p_source,
    cost_verified_at = now(), updated_at = now()
  WHERE id = s.id;
  INSERT INTO public.bosta_cost_updates (shipment_id, order_id, trigger, previous_cost, actual_cost, return_charge, total_cost,
    applied_to_order, source, bosta_reference, note)
  VALUES (s.id, s.order_id, s.cost_trigger, v_prev, p_shipping, p_return, p_shipping + coalesce(p_return, 0), v_apply,
    p_source, coalesce(s.tracking_number, s.bosta_delivery_id),
    CASE WHEN v_apply THEN NULL ELSE 'order shipping cost was edited by hand; not overwritten' END);
  IF v_apply THEN
    PERFORM public.fin_sync_shipping_loss(s.order_id, 'Bosta verified cost');
  END IF;
  RETURN jsonb_build_object('ok', true, 'applied', v_apply, 'previous', v_prev, 'actual', p_shipping, 'return', p_return);
END $$;

REVOKE ALL ON FUNCTION public.bosta_claim(uuid, uuid, text), public.bosta_mark_result(uuid, text, text, text, text, jsonb, jsonb),
  public.bosta_record_event(jsonb, text), public.bosta_apply_cost(uuid, numeric, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bosta_claim(uuid, uuid, text), public.bosta_mark_result(uuid, text, text, text, text, jsonb, jsonb),
  public.bosta_record_event(jsonb, text), public.bosta_apply_cost(uuid, numeric, numeric, text), public.fin_sync_shipping_loss(uuid, text) TO service_role;

-- ---------------------------------------------------------------- views
CREATE OR REPLACE VIEW public.fin_cancelled_shipping_loss_orders WITH (security_invoker = true) AS
SELECT o.id AS order_id, o.order_number, o.order_status, o.customer_full_name,
       sum(e.amount) AS loss, min(e.entry_date) AS first_recognised, max(e.entry_date) AS last_change,
       (array_agg(e.source ORDER BY e.created_at DESC))[1] AS cost_source,
       c.reason AS cancellation_reason,
       b.tracking_number, b.actual_shipping_cost, b.return_charge AS bosta_return_charge, b.cost_status AS bosta_cost_status,
       st.settled_on
FROM public.fin_shipping_loss_entries e
JOIN public.orders o ON o.id = e.order_id
LEFT JOIN public.order_cancellations c ON c.order_id = o.id AND c.voided_at IS NULL
LEFT JOIN LATERAL (SELECT * FROM public.bosta_shipments s WHERE s.order_id = o.id AND s.status = 'created' ORDER BY s.created_at DESC LIMIT 1) b ON true
LEFT JOIN public.fin_shipping_loss_settlements st ON st.order_id = o.id
GROUP BY o.id, o.order_number, o.order_status, o.customer_full_name, c.reason, b.tracking_number, b.actual_shipping_cost,
         b.return_charge, b.cost_status, st.settled_on
HAVING sum(e.amount) <> 0;
GRANT SELECT ON public.fin_cancelled_shipping_loss_orders TO authenticated;

-- P&L by date: the dated entries (so a correction lands in the period it happened), for
-- orders that are Cancelled. A refused order not yet cancelled still carries its sale and its
-- own shipping in the order figures, so counting it here too would double the shipping.
-- (Cash is different: the loss leaves cash as soon as it is recognised.)
DROP VIEW IF EXISTS public.fin_cancellation_shipping_losses;
CREATE VIEW public.fin_cancellation_shipping_losses WITH (security_invoker = true) AS
SELECT e.id, e.order_id, o.order_number, e.entry_date AS loss_date,
       coalesce(c.reason, CASE WHEN e.source LIKE 'bosta%' THEN 'bosta_refusal' ELSE e.source END) AS reason,
       e.amount AS shipping_charge, 0::numeric AS return_charge, e.amount AS total_loss, e.source
FROM public.fin_shipping_loss_entries e
JOIN public.orders o ON o.id = e.order_id AND o.order_status = 'Cancelled'
LEFT JOIN public.order_cancellations c ON c.order_id = e.order_id AND c.voided_at IS NULL;
GRANT SELECT ON public.fin_cancellation_shipping_losses TO authenticated;

-- Cash ledger: + cancelled orders shipping loss entries.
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
)
SELECT e.*, a.name AS account,
       sum(e.amount) OVER (PARTITION BY e.account_id ORDER BY e.entry_date, e.seq, e.ref ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance_after
FROM e JOIN public.fin_accounts a ON a.id = e.account_id;
REVOKE ALL ON public.fin_cash_ledger FROM anon;
GRANT SELECT ON public.fin_cash_ledger TO authenticated, service_role;

-- Cash position: shows recorded cash, the loss and the available cash separately.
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
    'note', 'no matched cash record; Shopify-archived orders are marked paid but not verified'),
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

-- Analytics: shipping losses from the single per-order figure.
CREATE OR REPLACE FUNCTION public.order_cancellation_report(
  p_from date, p_to date, p_city text DEFAULT NULL, p_reason text DEFAULT NULL,
  p_user uuid DEFAULT NULL, p_shipping_company text DEFAULT NULL, p_sku text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
WITH o AS (
  SELECT o.* FROM public.orders o
  WHERE o.order_date BETWEEN p_from AND p_to
    AND (p_city IS NULL OR o.city = p_city)
    AND (p_shipping_company IS NULL OR coalesce(o.shipping_company, 'غير محدد') = p_shipping_company)
    AND (p_sku IS NULL OR EXISTS (SELECT 1 FROM public.order_items i WHERE i.order_id = o.id AND i.sku ILIKE '%' || p_sku || '%'))
),
c AS (
  SELECT c.*, o.order_number, o.phone, o.customer_full_name, coalesce(o.shipping_company, 'غير محدد') AS shipco
  FROM public.order_cancellations c JOIN o ON o.id = c.order_id
  WHERE c.voided_at IS NULL AND (p_reason IS NULL OR c.reason = p_reason) AND (p_user IS NULL OR c.user_id = p_user)
),
cancelled AS (SELECT * FROM o WHERE o.order_status = 'Cancelled'),
att AS (
  SELECT a.* FROM public.order_contact_attempts a JOIN o ON o.id = a.order_id
  WHERE (p_user IS NULL OR a.user_id = p_user)
),
conf AS (
  SELECT a.order_id, a.attempt_no, a.created_at, o.shopify_created_at, o.created_at AS o_created
  FROM public.order_contact_attempts a JOIN o ON o.id = a.order_id WHERE a.outcome = 'confirmed'
    AND (p_user IS NULL OR a.user_id = p_user)
),
contacted AS (SELECT DISTINCT order_id FROM att),
ret AS (SELECT r.* FROM public.order_returns r JOIN o ON o.id = r.order_id)
SELECT jsonb_build_object(
  'period', jsonb_build_object('from', p_from, 'to', p_to),
  'orders', (SELECT count(*) FROM o),
  'total_cancellations', (SELECT count(*) FROM cancelled),
  'cancellation_rate', round((SELECT count(*) FROM cancelled)::numeric / nullif((SELECT count(*) FROM o), 0), 4),
  'cancellations_with_recorded_reason', (SELECT count(*) FROM c),
  'cancellations_unknown_reason', (SELECT count(*) FROM cancelled x WHERE NOT EXISTS (SELECT 1 FROM public.order_cancellations y WHERE y.order_id = x.id AND y.voided_at IS NULL)),
  'before_confirmation', (SELECT count(*) FROM c WHERE stage = 'before_shipping' AND NOT previously_confirmed),
  'after_confirmation_before_shipping', (SELECT count(*) FROM c WHERE stage = 'before_shipping' AND previously_confirmed),
  'after_shipping', (SELECT count(*) FROM c WHERE stage = 'after_shipping'),
  'unreachable_max_attempts', (SELECT count(*) FROM c WHERE reason = 'no_answer_max_attempts'),
  'cancelled_courier_on_way', (SELECT count(*) FROM c WHERE reason = 'cancelled_courier_on_way'),
  'refused_no_inspection', (SELECT count(*) FROM c WHERE reason = 'refused_no_inspection'),
  'refused_after_inspection', (SELECT count(*) FROM c WHERE reason = 'refused_after_inspection'),
  'by_reason', (SELECT coalesce(jsonb_object_agg(reason, n), '{}') FROM (SELECT reason, count(*) n FROM c GROUP BY reason) t),
  'delivery_failures_by_company', (SELECT coalesce(jsonb_agg(jsonb_build_object('company', shipco, 'failures', n, 'shipped', shipped,
        'rate', round(n::numeric / nullif(shipped, 0), 4))), '[]')
     FROM (SELECT x.shipco, count(*) n,
                  (SELECT count(*) FROM o WHERE coalesce(o.shipping_company, 'غير محدد') = x.shipco
                     AND (o.order_status IN ('Shipped','Delivered') OR EXISTS (SELECT 1 FROM c c2 WHERE c2.order_id = o.id AND c2.physically_shipped))) shipped
           FROM c x WHERE x.stage = 'after_shipping' GROUP BY x.shipco) t),
  'returns_after_delivery', (SELECT count(*) FROM ret WHERE kind = 'return'),
  'exchanges_after_delivery', (SELECT count(*) FROM ret WHERE kind = 'exchange'),
  'awaiting_return', (SELECT count(*) FROM ret WHERE status = 'awaiting_return'),
  'shipping_losses', (SELECT coalesce(sum(l.loss), 0) FROM public.fin_cancelled_shipping_loss_orders l JOIN o ON o.id = l.order_id),
  'shipping_loss_orders', (SELECT coalesce(jsonb_agg(jsonb_build_object('order_number', l.order_number, 'reason', l.cancellation_reason,
        'loss', l.loss, 'source', l.cost_source, 'tracking', l.tracking_number) ORDER BY l.order_number), '[]')
     FROM public.fin_cancelled_shipping_loss_orders l JOIN o ON o.id = l.order_id),
  'return_shipping_charges', (SELECT coalesce(sum(return_charge), 0) FROM c),
  'top_refused_after_inspection_products', (SELECT coalesce(jsonb_agg(t ORDER BY t.qty DESC), '[]') FROM (
       SELECT i.sku, max(i.product_name) AS product, sum(i.quantity) AS qty, count(DISTINCT c.order_id) AS orders
       FROM c JOIN public.order_items i ON i.order_id = c.order_id
       WHERE c.reason = 'refused_after_inspection' GROUP BY i.sku ORDER BY 3 DESC LIMIT 10) t),
  'repeat_refusal_customers', (SELECT coalesce(jsonb_agg(t), '[]') FROM (
       SELECT phone, max(customer_full_name) AS customer, count(*) AS refusals, array_agg(order_number) AS orders
       FROM c WHERE stage = 'after_shipping' GROUP BY phone HAVING count(*) > 1 ORDER BY 3 DESC LIMIT 20) t),
  'contacted_orders', (SELECT count(*) FROM contacted),
  'confirmation_success_rate', round((SELECT count(DISTINCT order_id) FROM conf)::numeric / nullif((SELECT count(*) FROM contacted), 0), 4),
  'avg_attempts_to_confirm', (SELECT round(avg(attempt_no), 2) FROM conf),
  'avg_hours_to_confirm', (SELECT round(avg(extract(epoch FROM created_at - coalesce(shopify_created_at, o_created)) / 3600)::numeric, 1) FROM conf),
  'attempts_by_employee', (SELECT coalesce(jsonb_agg(t), '[]') FROM (
       SELECT coalesce(user_name, '—') AS employee, count(*) AS attempts,
              count(*) FILTER (WHERE outcome = 'confirmed') AS confirmations,
              count(DISTINCT order_id) AS orders_touched
       FROM att GROUP BY 1 ORDER BY 2 DESC) t),
  'notes', jsonb_build_array(
     'Rates use orders created in the period as the denominator.',
     'Employee confirmations credit the employee who logged the confirming call; shared orders appear under every employee who called.',
     'Cancelled orders without a form record are reported as unknown reason.')
);
$$;

NOTIFY pgrst, 'reload schema';

-- Approved rules for the AI CFO (owner 2026-12-08).
INSERT INTO public.cfo_knowledge (topic, rule, source)
SELECT 'Shipping', 'Default shipping cost is 200 per order. For orders shipped through Bosta, the verified actual Bosta cost replaces it only when Bosta confirms delivery or the customer''s refusal; until a verified cost exists it stays 200 (pending). Bosta never changes order status, collections, payments, inventory or cash income.', 'owner 2026-12-08'
WHERE NOT EXISTS (SELECT 1 FROM public.cfo_knowledge WHERE rule LIKE 'Default shipping cost is 200 per order. For orders shipped through Bosta%');
INSERT INTO public.cfo_knowledge (topic, rule, source)
SELECT 'Shipping', 'Cancelled Orders Shipping Loss: shipping lost on cancelled or refused orders that physically shipped is recognised once per order and deducted from the displayed cash (available cash). A later verified Bosta cost adjusts only the difference. When the courier deducts it in a settlement, it is reconciled (marked settled), never recorded or deducted again.', 'owner 2026-12-08'
WHERE NOT EXISTS (SELECT 1 FROM public.cfo_knowledge WHERE rule LIKE 'Cancelled Orders Shipping Loss:%');
