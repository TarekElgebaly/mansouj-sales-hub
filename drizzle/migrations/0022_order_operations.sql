-- Order operations: customer confirmation calls, shift handover, follow-up cases,
-- structured cancellations, returns tracking, operational audit trail, dashboard
-- and cancellation analytics.
--
-- Rules
-- - Every write goes through SECURITY DEFINER functions that check roles on the
--   backend (can_write = admin/operations/finance/shipping; voiding = admin).
-- - Call attempts, notes and follow-up history are append-only.
-- - Shopify sync never touches these tables. orders.order_status keeps following
--   Shopify, except that an order cancelled through the app's cancellation form
--   stays Cancelled (see shopify-webhook.server.ts).
-- - Shipping on cancelled orders is an incurred cost (P&L), never a cash movement.
-- - No historical order is reclassified: cancelled orders without a form record are
--   reported as "unknown reason".

-- ---------------------------------------------------------------- settings
CREATE TABLE IF NOT EXISTS public.order_ops_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  attempts_per_day integer NOT NULL DEFAULT 3 CHECK (attempts_per_day BETWEEN 1 AND 12),
  max_attempts integer NOT NULL DEFAULT 12 CHECK (max_attempts BETWEEN 1 AND 30),
  min_gap_minutes integer NOT NULL DEFAULT 0 CHECK (min_gap_minutes BETWEEN 0 AND 1440),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.order_ops_settings (id) VALUES (true) ON CONFLICT DO NOTHING;
GRANT SELECT, UPDATE ON public.order_ops_settings TO authenticated;
GRANT ALL ON public.order_ops_settings TO service_role;
ALTER TABLE public.order_ops_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ops settings read" ON public.order_ops_settings;
CREATE POLICY "ops settings read" ON public.order_ops_settings FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "ops settings admin" ON public.order_ops_settings;
CREATE POLICY "ops settings admin" ON public.order_ops_settings FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));

CREATE OR REPLACE FUNCTION public.ops_user_name(p_uid uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(nullif(full_name, ''), email, 'user') FROM public.profiles WHERE id = p_uid
$$;

CREATE OR REPLACE FUNCTION public.ops_staff()
RETURNS TABLE (id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.id, coalesce(nullif(p.full_name, ''), p.email)
  FROM public.profiles p
  WHERE public.can_write(auth.uid()) AND public.can_write(p.id)
  ORDER BY 2
$$;
GRANT EXECUTE ON FUNCTION public.ops_staff() TO authenticated;

-- ---------------------------------------------------------------- per-order ops state
CREATE TABLE IF NOT EXISTS public.order_ops (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  assigned_to uuid,
  assigned_name text,
  callback_at timestamptz,
  confirmed_at timestamptz,
  confirmed_by uuid,
  needs_cancel_decision boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.order_contact_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  attempt_no integer NOT NULL CHECK (attempt_no >= 1),
  day_no integer NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('no_answer','switched_off','busy','callback','confirmed',
                                            'cancel_requested','wrong_number','other')),
  notes text,
  callback_at timestamptz,
  user_id uuid,
  user_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, attempt_no)
);
CREATE INDEX IF NOT EXISTS order_contact_attempts_order_idx ON public.order_contact_attempts (order_id, attempt_no DESC);
CREATE INDEX IF NOT EXISTS order_contact_attempts_user_idx ON public.order_contact_attempts (user_id, created_at);

CREATE TABLE IF NOT EXISTS public.order_followups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('no_response_after_confirm','no_response_courier','delivery_delayed',
    'reschedule','bad_address','courier_issue','considering_cancel','complaint','product_issue',
    'payment_issue','exchange_return','other')),
  description text,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','high','urgent')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','waiting_customer','waiting_courier','resolved')),
  assigned_to uuid,
  assigned_name text,
  next_followup_at timestamptz,
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid
);
CREATE INDEX IF NOT EXISTS order_followups_order_idx ON public.order_followups (order_id);
CREATE INDEX IF NOT EXISTS order_followups_open_idx ON public.order_followups (status) WHERE status <> 'resolved';

CREATE TABLE IF NOT EXISTS public.order_followup_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  followup_id uuid NOT NULL REFERENCES public.order_followups(id) ON DELETE CASCADE,
  body text NOT NULL,
  user_id uuid,
  user_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.order_cancellations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  stage text NOT NULL CHECK (stage IN ('before_shipping','after_shipping')),
  reason text NOT NULL CHECK (reason IN (
    'customer_cancelled_confirmation','no_answer_max_attempts','confirmed_then_cancelled',
    'product_unavailable','duplicate_order','incorrect_info','other_before',
    'cancelled_courier_on_way','refused_no_inspection','refused_after_inspection',
    'not_answering_courier','unavailable_at_address','bad_address','courier_failure','other_after')),
  reason_note text,
  previous_status text,
  previously_confirmed boolean NOT NULL DEFAULT false,
  physically_shipped boolean NOT NULL DEFAULT false,
  courier_attempted boolean,
  inspected text NOT NULL DEFAULT 'unknown' CHECK (inspected IN ('yes','no','unknown')),
  shipping_charge_applies boolean NOT NULL DEFAULT false,
  shipping_charge numeric(12,2) NOT NULL DEFAULT 0 CHECK (shipping_charge >= 0),
  return_charge numeric(12,2) NOT NULL DEFAULT 0 CHECK (return_charge >= 0),
  customer_paid numeric(12,2) NOT NULL DEFAULT 0 CHECK (customer_paid >= 0),
  refund_info text,
  notes text,
  user_id uuid,
  user_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by uuid,
  void_reason text
);
CREATE UNIQUE INDEX IF NOT EXISTS order_cancellations_active_uq ON public.order_cancellations (order_id) WHERE voided_at IS NULL;

CREATE TABLE IF NOT EXISTS public.order_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  cancellation_id uuid REFERENCES public.order_cancellations(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('failed_delivery','return','exchange','additional_purchase')),
  status text NOT NULL DEFAULT 'awaiting_return' CHECK (status IN
    ('awaiting_return','returned','sellable','damaged','discrepancy','not_applicable','closed')),
  notes text,
  restocked_at timestamptz,
  restocked_by uuid,
  restock_source text CHECK (restock_source IN ('shopify_refund','shopify_manual')),
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_returns_order_idx ON public.order_returns (order_id);

CREATE TABLE IF NOT EXISTS public.order_ops_audit (
  id bigserial PRIMARY KEY,
  order_id uuid,
  entity text NOT NULL,
  entity_id text,
  action text NOT NULL,
  before jsonb,
  after jsonb,
  user_id uuid,
  user_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_ops_audit_order_idx ON public.order_ops_audit (order_id, created_at DESC);

-- RLS: everyone signed in can read operational records (they hold no margins/costs
-- beyond the order's own shipping charge); writes only through the functions below.
GRANT SELECT ON public.order_ops TO authenticated;
GRANT ALL ON public.order_ops TO service_role;
ALTER TABLE public.order_ops ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ops read" ON public.order_ops;
CREATE POLICY "ops read" ON public.order_ops FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
GRANT SELECT ON public.order_contact_attempts TO authenticated;
GRANT ALL ON public.order_contact_attempts TO service_role;
ALTER TABLE public.order_contact_attempts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ops read" ON public.order_contact_attempts;
CREATE POLICY "ops read" ON public.order_contact_attempts FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
GRANT SELECT ON public.order_followups TO authenticated;
GRANT ALL ON public.order_followups TO service_role;
ALTER TABLE public.order_followups ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ops read" ON public.order_followups;
CREATE POLICY "ops read" ON public.order_followups FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
GRANT SELECT ON public.order_followup_notes TO authenticated;
GRANT ALL ON public.order_followup_notes TO service_role;
ALTER TABLE public.order_followup_notes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ops read" ON public.order_followup_notes;
CREATE POLICY "ops read" ON public.order_followup_notes FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
GRANT SELECT ON public.order_cancellations TO authenticated;
GRANT ALL ON public.order_cancellations TO service_role;
ALTER TABLE public.order_cancellations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ops read" ON public.order_cancellations;
CREATE POLICY "ops read" ON public.order_cancellations FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
GRANT SELECT ON public.order_returns TO authenticated;
GRANT ALL ON public.order_returns TO service_role;
ALTER TABLE public.order_returns ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ops read" ON public.order_returns;
CREATE POLICY "ops read" ON public.order_returns FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
GRANT SELECT ON public.order_ops_audit TO authenticated;
GRANT ALL ON public.order_ops_audit TO service_role;
ALTER TABLE public.order_ops_audit ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ops read" ON public.order_ops_audit;
CREATE POLICY "ops read" ON public.order_ops_audit FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
GRANT USAGE ON SEQUENCE public.order_ops_audit_id_seq TO service_role;

-- ---------------------------------------------------------------- audit trigger
CREATE OR REPLACE FUNCTION public.order_ops_audit_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_order uuid;
  v_new jsonb := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  v_old jsonb := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;
BEGIN
  IF TG_TABLE_NAME = 'order_followup_notes' THEN
    SELECT order_id INTO v_order FROM public.order_followups WHERE id = (coalesce(v_new, v_old)->>'followup_id')::uuid;
  ELSE
    v_order := (coalesce(v_new, v_old)->>'order_id')::uuid;
  END IF;
  IF TG_OP = 'UPDATE' AND v_new - 'updated_at' = v_old - 'updated_at' THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.order_ops_audit (order_id, entity, entity_id, action, before, after, user_id, user_name)
  VALUES (v_order, TG_TABLE_NAME, coalesce(v_new, v_old)->>CASE WHEN TG_TABLE_NAME = 'order_ops' THEN 'order_id' ELSE 'id' END,
          lower(TG_OP), v_old, v_new, auth.uid(), public.ops_user_name(auth.uid()));
  RETURN coalesce(NEW, OLD);
END $$;

DROP TRIGGER IF EXISTS order_ops_audit ON public.order_ops;
CREATE TRIGGER order_ops_audit AFTER INSERT OR UPDATE OR DELETE ON public.order_ops FOR EACH ROW EXECUTE FUNCTION public.order_ops_audit_trg();
DROP TRIGGER IF EXISTS order_contact_attempts_audit ON public.order_contact_attempts;
CREATE TRIGGER order_contact_attempts_audit AFTER INSERT OR UPDATE OR DELETE ON public.order_contact_attempts FOR EACH ROW EXECUTE FUNCTION public.order_ops_audit_trg();
DROP TRIGGER IF EXISTS order_followups_audit ON public.order_followups;
CREATE TRIGGER order_followups_audit AFTER INSERT OR UPDATE OR DELETE ON public.order_followups FOR EACH ROW EXECUTE FUNCTION public.order_ops_audit_trg();
DROP TRIGGER IF EXISTS order_followup_notes_audit ON public.order_followup_notes;
CREATE TRIGGER order_followup_notes_audit AFTER INSERT OR UPDATE OR DELETE ON public.order_followup_notes FOR EACH ROW EXECUTE FUNCTION public.order_ops_audit_trg();
DROP TRIGGER IF EXISTS order_cancellations_audit ON public.order_cancellations;
CREATE TRIGGER order_cancellations_audit AFTER INSERT OR UPDATE OR DELETE ON public.order_cancellations FOR EACH ROW EXECUTE FUNCTION public.order_ops_audit_trg();
DROP TRIGGER IF EXISTS order_returns_audit ON public.order_returns;
CREATE TRIGGER order_returns_audit AFTER INSERT OR UPDATE OR DELETE ON public.order_returns FOR EACH ROW EXECUTE FUNCTION public.order_ops_audit_trg();

-- ---------------------------------------------------------------- helpers
CREATE OR REPLACE FUNCTION public.ops_require_write() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_write(auth.uid()) THEN
    RAISE EXCEPTION 'غير مسموح: الصلاحية دي للموظفين المسؤولين عن الأوردرات فقط' USING ERRCODE = '42501';
  END IF;
  RETURN auth.uid();
END $$;

CREATE OR REPLACE FUNCTION public.ops_log_order_change(p_order uuid, p_action text, p_before jsonb, p_after jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.order_ops_audit (order_id, entity, entity_id, action, before, after, user_id, user_name)
  VALUES (p_order, 'orders', p_order::text, p_action, p_before, p_after, auth.uid(), public.ops_user_name(auth.uid()));
$$;

-- ---------------------------------------------------------------- record a call
-- p_expected_attempt must equal the next attempt number: a second employee pressing
-- the same button at the same time gets a clear "already recorded" error instead of
-- a duplicate or a skipped number.
CREATE OR REPLACE FUNCTION public.order_record_call(
  p_order uuid, p_expected_attempt integer, p_outcome text,
  p_notes text DEFAULT NULL, p_callback_at timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := public.ops_require_write();
  v_name text := public.ops_user_name(v_uid);
  s public.order_ops_settings;
  o public.orders;
  v_next integer;
  v_conf text;
  v_row public.order_contact_attempts;
BEGIN
  SELECT * INTO s FROM public.order_ops_settings WHERE id;
  SELECT * INTO o FROM public.orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الأوردر مش موجود'; END IF;
  IF o.confirmation_status = 'Confirmed' OR EXISTS (SELECT 1 FROM public.order_contact_attempts
       WHERE order_id = p_order AND outcome = 'confirmed') THEN
    RAISE EXCEPTION 'الأوردر متأكد بالفعل — مفيش مكالمات تأكيد تانية';
  END IF;
  IF o.order_status IN ('Cancelled','Delivered') THEN
    RAISE EXCEPTION 'الأوردر % — مينفعش نسجل مكالمة تأكيد', o.order_status;
  END IF;
  SELECT coalesce(max(attempt_no), 0) + 1 INTO v_next FROM public.order_contact_attempts WHERE order_id = p_order;
  IF p_expected_attempt IS DISTINCT FROM v_next THEN
    RAISE EXCEPTION 'المكالمة رقم % اتسجلت بالفعل من موظف تاني — حدّث الصفحة', p_expected_attempt USING ERRCODE = '40001';
  END IF;
  IF v_next > s.max_attempts THEN
    RAISE EXCEPTION 'خلصت المحاولات (%) — محتاج قرار إلغاء', s.max_attempts;
  END IF;
  IF p_outcome = 'other' AND coalesce(btrim(p_notes), '') = '' THEN
    RAISE EXCEPTION 'اكتب ملاحظة لنتيجة "أخرى"';
  END IF;
  IF p_outcome = 'callback' AND p_callback_at IS NULL THEN
    RAISE EXCEPTION 'حدد ميعاد معاودة الاتصال';
  END IF;

  INSERT INTO public.order_contact_attempts (order_id, attempt_no, day_no, outcome, notes, callback_at, user_id, user_name)
  VALUES (p_order, v_next, ((v_next - 1) / s.attempts_per_day) + 1, p_outcome, nullif(btrim(p_notes), ''),
          CASE WHEN p_outcome = 'callback' THEN p_callback_at END, v_uid, v_name)
  RETURNING * INTO v_row;

  v_conf := CASE p_outcome
    WHEN 'confirmed' THEN 'Confirmed'
    WHEN 'cancel_requested' THEN 'Cancel'
    WHEN 'wrong_number' THEN 'Wrong Number'
    WHEN 'callback' THEN 'Call Back'
    ELSE 'No Answer' END;
  IF v_conf IS DISTINCT FROM o.confirmation_status THEN
    UPDATE public.orders SET confirmation_status = v_conf WHERE id = p_order;
    PERFORM public.ops_log_order_change(p_order, 'confirmation_status',
      jsonb_build_object('confirmation_status', o.confirmation_status), jsonb_build_object('confirmation_status', v_conf));
  END IF;

  INSERT INTO public.order_ops (order_id, callback_at, confirmed_at, confirmed_by, needs_cancel_decision, updated_at)
  VALUES (p_order,
          CASE WHEN p_outcome = 'callback' THEN p_callback_at END,
          CASE WHEN p_outcome = 'confirmed' THEN now() END,
          CASE WHEN p_outcome = 'confirmed' THEN v_uid END,
          p_outcome = 'cancel_requested' OR (p_outcome NOT IN ('confirmed','callback') AND v_next >= s.max_attempts),
          now())
  ON CONFLICT (order_id) DO UPDATE SET
    callback_at = EXCLUDED.callback_at,
    confirmed_at = coalesce(public.order_ops.confirmed_at, EXCLUDED.confirmed_at),
    confirmed_by = coalesce(public.order_ops.confirmed_by, EXCLUDED.confirmed_by),
    needs_cancel_decision = EXCLUDED.needs_cancel_decision,
    updated_at = now();

  RETURN to_jsonb(v_row);
END $$;

CREATE OR REPLACE FUNCTION public.order_assign(p_order uuid, p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.ops_require_write();
  IF p_user IS NOT NULL AND NOT public.can_write(p_user) THEN RAISE EXCEPTION 'الموظف ده مالوش صلاحية أوردرات'; END IF;
  INSERT INTO public.order_ops (order_id, assigned_to, assigned_name) VALUES (p_order, p_user, public.ops_user_name(p_user))
  ON CONFLICT (order_id) DO UPDATE SET assigned_to = EXCLUDED.assigned_to, assigned_name = EXCLUDED.assigned_name, updated_at = now();
END $$;

-- ---------------------------------------------------------------- follow-ups
CREATE OR REPLACE FUNCTION public.order_followup_create(
  p_order uuid, p_category text, p_description text, p_priority text DEFAULT 'normal',
  p_assigned_to uuid DEFAULT NULL, p_next_at timestamptz DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := public.ops_require_write(); v_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.orders WHERE id = p_order) THEN RAISE EXCEPTION 'الأوردر مش موجود'; END IF;
  IF p_category = 'other' AND coalesce(btrim(p_description), '') = '' THEN RAISE EXCEPTION 'اكتب وصف المشكلة'; END IF;
  INSERT INTO public.order_followups (order_id, category, description, priority, assigned_to, assigned_name,
                                      next_followup_at, created_by, created_by_name)
  VALUES (p_order, p_category, nullif(btrim(p_description), ''), coalesce(p_priority, 'normal'), p_assigned_to,
          public.ops_user_name(p_assigned_to), p_next_at, v_uid, public.ops_user_name(v_uid))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.order_followup_update(
  p_id uuid, p_status text DEFAULT NULL, p_priority text DEFAULT NULL,
  p_assigned_to uuid DEFAULT NULL, p_clear_assignee boolean DEFAULT false,
  p_next_at timestamptz DEFAULT NULL, p_clear_next boolean DEFAULT false, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := public.ops_require_write(); f public.order_followups;
BEGIN
  SELECT * INTO f FROM public.order_followups WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'حالة المتابعة مش موجودة'; END IF;
  IF p_status = 'resolved' AND coalesce(btrim(p_note), '') = '' THEN RAISE EXCEPTION 'اكتب ملاحظة الحل قبل الإغلاق'; END IF;
  UPDATE public.order_followups SET
    status = coalesce(p_status, status),
    priority = coalesce(p_priority, priority),
    assigned_to = CASE WHEN p_clear_assignee THEN NULL ELSE coalesce(p_assigned_to, assigned_to) END,
    assigned_name = CASE WHEN p_clear_assignee THEN NULL WHEN p_assigned_to IS NOT NULL THEN public.ops_user_name(p_assigned_to) ELSE assigned_name END,
    next_followup_at = CASE WHEN p_clear_next THEN NULL ELSE coalesce(p_next_at, next_followup_at) END,
    resolved_at = CASE WHEN coalesce(p_status, status) = 'resolved' THEN coalesce(resolved_at, now()) ELSE NULL END,
    resolved_by = CASE WHEN coalesce(p_status, status) = 'resolved' THEN coalesce(resolved_by, v_uid) ELSE NULL END,
    updated_at = now()
  WHERE id = p_id;
  IF coalesce(btrim(p_note), '') <> '' THEN
    INSERT INTO public.order_followup_notes (followup_id, body, user_id, user_name)
    VALUES (p_id, btrim(p_note), v_uid, public.ops_user_name(v_uid));
  END IF;
END $$;

-- ---------------------------------------------------------------- cancellation
CREATE OR REPLACE FUNCTION public.order_cancel(p_order uuid, p jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := public.ops_require_write();
  o public.orders;
  v_reason text := p->>'reason';
  v_after boolean;
  v_shipped boolean;
  v_must_charge boolean;
  v_applies boolean;
  v_charge numeric;
  v_inspected text := coalesce(p->>'inspected', 'unknown');
  v_id uuid;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'الأوردر مش موجود'; END IF;
  IF EXISTS (SELECT 1 FROM public.order_cancellations WHERE order_id = p_order AND voided_at IS NULL) THEN
    RAISE EXCEPTION 'الأوردر عليه إلغاء متسجل بالفعل';
  END IF;
  IF o.order_status = 'Delivered' THEN
    RAISE EXCEPTION 'الأوردر اتسلم — سجّل مرتجع أو استبدال بدل الإلغاء عشان التحصيل الأصلي يفضل محفوظ';
  END IF;
  IF v_reason IS NULL THEN RAISE EXCEPTION 'لازم تختار سبب الإلغاء'; END IF;
  v_after := v_reason IN ('cancelled_courier_on_way','refused_no_inspection','refused_after_inspection',
                          'not_answering_courier','unavailable_at_address','bad_address','courier_failure','other_after');
  IF v_reason IN ('other_before','other_after') AND coalesce(btrim(p->>'reason_note'), '') = '' THEN
    RAISE EXCEPTION 'السبب "أخرى" محتاج ملاحظة';
  END IF;
  v_shipped := coalesce((p->>'physically_shipped')::boolean, v_after);
  IF v_after AND NOT v_shipped THEN RAISE EXCEPTION 'السبب ده معناه إن الأوردر خرج للشحن'; END IF;
  IF NOT v_after AND v_shipped THEN RAISE EXCEPTION 'الأوردر خرج للشحن — اختار سبب من أسباب ما بعد الشحن'; END IF;
  IF v_reason = 'refused_no_inspection' THEN v_inspected := 'no'; END IF;
  IF v_reason = 'refused_after_inspection' THEN v_inspected := 'yes'; END IF;

  -- Approved rule: once the order physically left, cancelling on the way or refusing
  -- (with or without inspection) recognises the shipping cost recorded on the order.
  v_must_charge := v_reason IN ('cancelled_courier_on_way','refused_no_inspection','refused_after_inspection');
  v_applies := v_must_charge OR (v_after AND coalesce((p->>'shipping_charge_applies')::boolean, false));
  v_charge := CASE WHEN NOT v_applies THEN 0
                   WHEN p ? 'shipping_charge' AND p->>'shipping_charge' <> '' THEN (p->>'shipping_charge')::numeric
                   ELSE coalesce(o.shipping_cost, 0) END;
  IF v_applies AND v_charge <= 0 THEN RAISE EXCEPTION 'اكتب مصاريف الشحن الفعلية (مفيش مصاريف متسجلة على الأوردر)'; END IF;

  INSERT INTO public.order_cancellations (order_id, stage, reason, reason_note, previous_status, previously_confirmed,
    physically_shipped, courier_attempted, inspected, shipping_charge_applies, shipping_charge, return_charge,
    customer_paid, refund_info, notes, user_id, user_name)
  VALUES (p_order, CASE WHEN v_after THEN 'after_shipping' ELSE 'before_shipping' END, v_reason,
    nullif(btrim(p->>'reason_note'), ''), o.order_status,
    o.confirmation_status = 'Confirmed' OR EXISTS (SELECT 1 FROM public.order_contact_attempts a WHERE a.order_id = p_order AND a.outcome = 'confirmed'),
    v_shipped, CASE WHEN v_after THEN coalesce((p->>'courier_attempted')::boolean, v_reason <> 'cancelled_courier_on_way') END,
    CASE WHEN v_after THEN v_inspected ELSE 'unknown' END, v_applies, v_charge,
    CASE WHEN v_after THEN coalesce(nullif(p->>'return_charge', '')::numeric, 0) ELSE 0 END,
    coalesce(nullif(p->>'customer_paid', '')::numeric, 0), nullif(btrim(p->>'refund_info'), ''),
    nullif(btrim(p->>'notes'), ''), v_uid, public.ops_user_name(v_uid))
  RETURNING id INTO v_id;

  IF v_shipped THEN
    INSERT INTO public.order_returns (order_id, cancellation_id, kind, status, created_by, created_by_name)
    VALUES (p_order, v_id, 'failed_delivery', 'awaiting_return', v_uid, public.ops_user_name(v_uid));
  END IF;

  IF o.order_status <> 'Cancelled' THEN
    UPDATE public.orders SET order_status = 'Cancelled', delivered = false WHERE id = p_order;
    PERFORM public.ops_log_order_change(p_order, 'order_status',
      jsonb_build_object('order_status', o.order_status), jsonb_build_object('order_status', 'Cancelled'));
  END IF;
  UPDATE public.order_ops SET needs_cancel_decision = false, updated_at = now() WHERE order_id = p_order;
  RETURN v_id;
END $$;

-- Admin-only correction: voids the form record (history kept). The order status is
-- not touched here; the next Shopify sync puts it back to Shopify's own status.
CREATE OR REPLACE FUNCTION public.order_cancel_void(p_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'إلغاء التسجيل للأدمن فقط' USING ERRCODE = '42501'; END IF;
  IF coalesce(btrim(p_reason), '') = '' THEN RAISE EXCEPTION 'اكتب سبب التصحيح'; END IF;
  UPDATE public.order_cancellations SET voided_at = now(), voided_by = auth.uid(), void_reason = p_reason
  WHERE id = p_id AND voided_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'التسجيل مش موجود أو اتلغى قبل كده'; END IF;
  UPDATE public.order_returns SET status = 'not_applicable', updated_at = now()
  WHERE cancellation_id = p_id AND status = 'awaiting_return';
END $$;

-- ---------------------------------------------------------------- returns
CREATE OR REPLACE FUNCTION public.order_return_create(p_order uuid, p_kind text, p_notes text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid uuid := public.ops_require_write(); v_id uuid;
BEGIN
  IF p_kind NOT IN ('return','exchange','additional_purchase') THEN RAISE EXCEPTION 'نوع غير معروف'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.orders WHERE id = p_order AND order_status = 'Delivered') THEN
    RAISE EXCEPTION 'المرتجع/الاستبدال بيتسجل على أوردر متسلم بس';
  END IF;
  INSERT INTO public.order_returns (order_id, kind, status, notes, created_by, created_by_name)
  VALUES (p_order, p_kind, CASE WHEN p_kind = 'additional_purchase' THEN 'not_applicable' ELSE 'awaiting_return' END,
          nullif(btrim(p_notes), ''), v_uid, public.ops_user_name(v_uid))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.order_return_update(p_id uuid, p_status text, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.order_returns;
BEGIN
  PERFORM public.ops_require_write();
  SELECT * INTO r FROM public.order_returns WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'المرتجع مش موجود'; END IF;
  IF r.restocked_at IS NOT NULL AND p_status <> r.status THEN RAISE EXCEPTION 'المنتجات رجعت المخزون بالفعل — الحالة مقفولة'; END IF;
  IF p_status = 'discrepancy' AND coalesce(btrim(p_note), '') = '' THEN RAISE EXCEPTION 'اكتب تفاصيل الفرق'; END IF;
  UPDATE public.order_returns SET status = p_status,
    notes = CASE WHEN coalesce(btrim(p_note), '') = '' THEN notes
                 ELSE concat_ws(E'\n', notes, to_char(now() AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD HH24:MI') || ' — ' || public.ops_user_name(auth.uid()) || ': ' || btrim(p_note)) END,
    updated_at = now()
  WHERE id = p_id;
END $$;

-- Restocking stays in Shopify (refund/return with restock). This only records that it
-- happened, once, after the goods were received and found sellable.
CREATE OR REPLACE FUNCTION public.order_return_mark_restocked(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.order_returns; v_src text;
BEGIN
  PERFORM public.ops_require_write();
  SELECT * INTO r FROM public.order_returns WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'المرتجع مش موجود'; END IF;
  IF r.status <> 'sellable' THEN RAISE EXCEPTION 'لازم المنتجات توصل المخزن وتتفحص "صالحة للبيع" الأول'; END IF;
  IF r.restocked_at IS NOT NULL THEN RAISE EXCEPTION 'متسجل إنها رجعت المخزون بالفعل'; END IF;
  v_src := CASE WHEN EXISTS (SELECT 1 FROM public.order_refunds f WHERE f.order_id = r.order_id AND f.restocked_quantity > 0)
                THEN 'shopify_refund' ELSE 'shopify_manual' END;
  UPDATE public.order_returns SET restocked_at = now(), restocked_by = auth.uid(), restock_source = v_src,
         status = 'closed', updated_at = now() WHERE id = p_id;
END $$;

GRANT EXECUTE ON FUNCTION public.order_record_call(uuid, integer, text, text, timestamptz),
  public.order_assign(uuid, uuid),
  public.order_followup_create(uuid, text, text, text, uuid, timestamptz),
  public.order_followup_update(uuid, text, text, uuid, boolean, timestamptz, boolean, text),
  public.order_cancel(uuid, jsonb), public.order_cancel_void(uuid, text),
  public.order_return_create(uuid, text, text), public.order_return_update(uuid, text, text),
  public.order_return_mark_restocked(uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.ops_log_order_change(uuid, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------- status guard
-- A signed-in user can only cancel through the form, and cannot silently "un-cancel"
-- an order the form cancelled (an admin voids the record instead). Shopify sync runs
-- as the service role (auth.uid() is null) and is not affected.
CREATE OR REPLACE FUNCTION public.orders_cancel_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_active boolean;
BEGIN
  IF auth.uid() IS NULL OR NEW.order_status IS NOT DISTINCT FROM OLD.order_status THEN RETURN NEW; END IF;
  v_active := EXISTS (SELECT 1 FROM public.order_cancellations WHERE order_id = NEW.id AND voided_at IS NULL);
  IF NEW.order_status = 'Cancelled' AND NOT v_active THEN
    RAISE EXCEPTION 'الإلغاء بيتسجل من استمارة الإلغاء (السبب ومصاريف الشحن)';
  END IF;
  IF OLD.order_status = 'Cancelled' AND v_active THEN
    RAISE EXCEPTION 'الأوردر ملغي باستمارة — الأدمن يلغي التسجيل الأول';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS orders_cancel_guard ON public.orders;
CREATE TRIGGER orders_cancel_guard BEFORE UPDATE OF order_status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_cancel_guard();

-- ---------------------------------------------------------------- workspace view
CREATE OR REPLACE VIEW public.order_ops_queue WITH (security_invoker = true) AS
WITH s AS (SELECT * FROM public.order_ops_settings WHERE id),
a AS (
  SELECT order_id, count(*) AS attempts, max(created_at) AS last_at,
         count(*) FILTER (WHERE (created_at AT TIME ZONE 'Africa/Cairo')::date = (now() AT TIME ZONE 'Africa/Cairo')::date) AS today,
         bool_or(outcome = 'confirmed') AS confirmed
  FROM public.order_contact_attempts GROUP BY order_id
),
la AS (
  SELECT DISTINCT ON (order_id) order_id, outcome, user_name, notes
  FROM public.order_contact_attempts ORDER BY order_id, attempt_no DESC
),
f AS (
  SELECT order_id, count(*) AS open_followups,
         count(*) FILTER (WHERE priority = 'urgent') AS urgent_followups,
         count(*) FILTER (WHERE next_followup_at < now()) AS overdue_followups
  FROM public.order_followups WHERE status <> 'resolved' GROUP BY order_id
),
c AS (SELECT order_id, reason, stage FROM public.order_cancellations WHERE voided_at IS NULL),
base AS (
  SELECT o.id AS order_id, o.order_number, o.order_date, o.shopify_created_at, o.customer_full_name, o.phone,
         o.second_phone, o.city, o.area, o.payment_gateway, o.shipping_company, o.order_status,
         o.confirmation_status, o.total_selling_price, o.created_at,
         coalesce(a.attempts, 0)::int AS attempts, a.last_at, la.outcome AS last_outcome, la.user_name AS last_by,
         la.notes AS last_notes, coalesce(a.today, 0)::int AS attempts_today,
         (coalesce(a.confirmed, false) OR o.confirmation_status = 'Confirmed') AS is_confirmed,
         x.assigned_to, x.assigned_name, x.callback_at, coalesce(x.needs_cancel_decision, false) AS needs_cancel_decision,
         coalesce(f.open_followups, 0)::int AS open_followups, coalesce(f.urgent_followups, 0)::int AS urgent_followups,
         coalesce(f.overdue_followups, 0)::int AS overdue_followups,
         c.reason AS cancel_reason, c.stage AS cancel_stage,
         s.max_attempts, s.attempts_per_day, s.min_gap_minutes
  FROM public.orders o
  CROSS JOIN s
  LEFT JOIN a ON a.order_id = o.id
  LEFT JOIN la ON la.order_id = o.id
  LEFT JOIN f ON f.order_id = o.id
  LEFT JOIN c ON c.order_id = o.id
  LEFT JOIN public.order_ops x ON x.order_id = o.id
)
SELECT b.*,
  greatest(b.max_attempts - b.attempts, 0) AS remaining_attempts,
  (b.order_status IN ('New','Ready') AND NOT b.is_confirmed AND b.cancel_reason IS NULL) AS in_confirmation,
  (b.is_confirmed AND b.order_status IN ('New','Ready','Shipped') AND b.cancel_reason IS NULL) AS in_shipping,
  CASE
    WHEN NOT (b.order_status IN ('New','Ready') AND NOT b.is_confirmed AND b.cancel_reason IS NULL) THEN NULL
    WHEN b.attempts >= b.max_attempts OR b.needs_cancel_decision THEN NULL
    WHEN b.last_outcome = 'callback' AND b.callback_at IS NOT NULL THEN b.callback_at
    WHEN b.attempts_today >= b.attempts_per_day THEN
      (((now() AT TIME ZONE 'Africa/Cairo')::date + 1)::timestamp AT TIME ZONE 'Africa/Cairo')
    WHEN b.last_at IS NULL THEN b.created_at
    ELSE b.last_at + make_interval(mins => b.min_gap_minutes)
  END AS next_contact_at
FROM base b;
GRANT SELECT ON public.order_ops_queue TO authenticated;

-- ---------------------------------------------------------------- dashboard
CREATE OR REPLACE FUNCTION public.order_ops_dashboard()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'awaiting_confirmation', count(*) FILTER (WHERE in_confirmation),
    'call_due_now', count(*) FILTER (WHERE in_confirmation AND next_contact_at <= now()),
    'call_today', count(*) FILTER (WHERE in_confirmation AND next_contact_at < (((now() AT TIME ZONE 'Africa/Cairo')::date + 1)::timestamp AT TIME ZONE 'Africa/Cairo')),
    'overdue_callbacks', count(*) FILTER (WHERE in_confirmation AND last_outcome = 'callback' AND callback_at < now()),
    'max_attempts', count(*) FILTER (WHERE in_confirmation AND (attempts >= max_attempts OR needs_cancel_decision)),
    'not_contacted_today', count(*) FILTER (WHERE in_confirmation AND attempts_today = 0),
    'unassigned', count(*) FILTER (WHERE in_confirmation AND assigned_to IS NULL),
    'confirmed_awaiting_shipping', count(*) FILTER (WHERE in_shipping AND order_status IN ('New','Ready')),
    'shipped', count(*) FILTER (WHERE in_shipping AND order_status = 'Shipped'),
    'open_followups', (SELECT count(*) FROM public.order_followups WHERE status <> 'resolved'),
    'urgent_followups', (SELECT count(*) FROM public.order_followups WHERE status <> 'resolved' AND priority = 'urgent'),
    'overdue_followups', (SELECT count(*) FROM public.order_followups WHERE status <> 'resolved' AND next_followup_at < now()),
    'unassigned_followups', (SELECT count(*) FROM public.order_followups WHERE status <> 'resolved' AND assigned_to IS NULL),
    'awaiting_return', (SELECT count(*) FROM public.order_returns WHERE status = 'awaiting_return'),
    'sellable_not_restocked', (SELECT count(*) FROM public.order_returns WHERE status = 'sellable' AND restocked_at IS NULL)
  )
  FROM public.order_ops_queue
  WHERE order_status IN ('New','Ready','Shipped');
$$;
GRANT EXECUTE ON FUNCTION public.order_ops_dashboard() TO authenticated;

-- ---------------------------------------------------------------- cancellation analytics
-- Denominator for rates: orders created (order_date) in the range. Old cancelled orders
-- without a form record are counted as "unknown reason" — never guessed.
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
  'shipping_losses', (SELECT coalesce(sum(shipping_charge), 0) FROM c),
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
GRANT EXECUTE ON FUNCTION public.order_cancellation_report(date, date, text, text, uuid, text, text) TO authenticated;

-- Shipping losses recognised on cancellations (incurred, by cancellation date in Cairo).
CREATE OR REPLACE VIEW public.fin_cancellation_shipping_losses WITH (security_invoker = true) AS
SELECT c.id, c.order_id, o.order_number, (c.created_at AT TIME ZONE 'Africa/Cairo')::date AS loss_date,
       c.reason, c.shipping_charge, c.return_charge, c.shipping_charge + c.return_charge AS total_loss
FROM public.order_cancellations c JOIN public.orders o ON o.id = c.order_id
WHERE c.voided_at IS NULL AND (c.shipping_charge > 0 OR c.return_charge > 0);
GRANT SELECT ON public.fin_cancellation_shipping_losses TO authenticated;

-- P&L: cancellation/refusal shipping is an incurred cost. fin_order_facts already
-- zeroes shipping on cancelled orders, so this is the only place it is counted.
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
    'cancellation_shipping_losses_orders', cl.orders),
  'gross_profit_shopify_basis', s.shopify_current_total - s.cogs,
  'contribution_profit_shopify_basis',
     s.shopify_current_total - s.cogs - s.shipping_cost - s.packaging_cost - s.gateway_fee_estimate
     - cl.shipping - cl.returns,
  'operating_expenses', jsonb_build_object(
    'recorded_expenses', e.total,
    'by_category', e.by_category,
    'payroll_estimate', p.total,
    'payroll_note', 'per month: fixed salaries + Karim 3.5% of previous month net sales; salary history is not recorded'),
  'net_business_profit_shopify_basis',
     s.shopify_current_total - s.cogs - s.shipping_cost - s.packaging_cost - s.gateway_fee_estimate
     - cl.shipping - cl.returns - e.total - p.total,
  'data_quality', jsonb_build_object(
    'orders_cost_missing', s.orders_cost_missing,
    'orders_cost_estimated', s.orders_cost_estimated,
    'orders_cost_unverified', s.orders_cost_unverified,
    'orders_shipping_default_200', s.orders_shipping_default,
    'months_without_any_expense', (SELECT without_expenses FROM months),
    'gateway_fees_are_estimates', true,
    'net_sales_rule_pending', 'store credit and refunds without items are reported separately until the owner approves a net-sales rule')
)
FROM sales s, refunds r, expenses e, payroll p, cancel_loss cl;
$fn$;

NOTIFY pgrst, 'reload schema';
