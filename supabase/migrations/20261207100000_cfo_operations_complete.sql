-- AI CFO operations: knowledge history, richer task inbox with reminders/watch rules,
-- technical tasks, reports, audit fields, price checks on supplier lines,
-- Shopify-safe receipt reversal. Owner brief 2026-12-07. No new schedules: monitoring
-- runs inside the existing 30-min order-sync workflow (fin_monitor_run).

-- 1. Knowledge: status, timestamps, change history ---------------------------------
ALTER TABLE public.cfo_knowledge
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS supplier_id uuid REFERENCES public.fin_suppliers(id) ON DELETE SET NULL;
ALTER TABLE public.cfo_knowledge DROP CONSTRAINT IF EXISTS cfo_knowledge_status_check;
ALTER TABLE public.cfo_knowledge ADD CONSTRAINT cfo_knowledge_status_check CHECK (status IN ('approved','retired'));
UPDATE public.cfo_knowledge SET status = 'retired' WHERE NOT active AND status = 'approved';

CREATE TABLE IF NOT EXISTS public.cfo_knowledge_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  knowledge_id uuid NOT NULL REFERENCES public.cfo_knowledge(id) ON DELETE CASCADE,
  change text NOT NULL,
  old_rule text,
  new_rule text,
  old_active boolean,
  new_active boolean,
  changed_by uuid DEFAULT auth.uid(),
  changed_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.cfo_knowledge_history TO authenticated;
GRANT ALL ON public.cfo_knowledge_history TO service_role;
ALTER TABLE public.cfo_knowledge_history ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cfo_knowledge_history finance read" ON public.cfo_knowledge_history;
CREATE POLICY "cfo_knowledge_history finance read" ON public.cfo_knowledge_history FOR SELECT TO authenticated
  USING (public.can_finance(auth.uid()));

CREATE OR REPLACE FUNCTION public.cfo_knowledge_log()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.cfo_knowledge_history (knowledge_id, change, new_rule, new_active, changed_by) VALUES (NEW.id, 'created', NEW.rule, NEW.active, auth.uid());
  ELSIF NEW.rule IS DISTINCT FROM OLD.rule OR NEW.active IS DISTINCT FROM OLD.active OR NEW.topic IS DISTINCT FROM OLD.topic THEN
    NEW.updated_at := now();
    NEW.status := CASE WHEN NEW.active THEN 'approved' ELSE 'retired' END;
    INSERT INTO public.cfo_knowledge_history (knowledge_id, change, old_rule, new_rule, old_active, new_active, changed_by)
    VALUES (NEW.id, CASE WHEN NEW.rule IS DISTINCT FROM OLD.rule THEN 'edited' WHEN NEW.active THEN 'reactivated' ELSE 'retired' END, OLD.rule, NEW.rule, OLD.active, NEW.active, auth.uid());
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS cfo_knowledge_log_ins ON public.cfo_knowledge;
CREATE TRIGGER cfo_knowledge_log_ins AFTER INSERT ON public.cfo_knowledge FOR EACH ROW EXECUTE FUNCTION public.cfo_knowledge_log();
DROP TRIGGER IF EXISTS cfo_knowledge_log_upd ON public.cfo_knowledge;
CREATE TRIGGER cfo_knowledge_log_upd BEFORE UPDATE ON public.cfo_knowledge FOR EACH ROW EXECUTE FUNCTION public.cfo_knowledge_log();
REVOKE ALL ON FUNCTION public.cfo_knowledge_log() FROM PUBLIC;

-- 2. Task inbox: priority, category, related record, snooze, recurrence, history ---
ALTER TABLE public.cfo_tasks
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'medium',
  ADD COLUMN IF NOT EXISTS category text,
  ADD COLUMN IF NOT EXISTS related_type text,
  ADD COLUMN IF NOT EXISTS related_id text,
  ADD COLUMN IF NOT EXISTS related_label text,
  ADD COLUMN IF NOT EXISTS snoozed_until date,
  ADD COLUMN IF NOT EXISTS recurrence text,
  ADD COLUMN IF NOT EXISTS recommended_action text,
  ADD COLUMN IF NOT EXISTS details jsonb,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE public.cfo_tasks DROP CONSTRAINT IF EXISTS cfo_tasks_status_check;
ALTER TABLE public.cfo_tasks ADD CONSTRAINT cfo_tasks_status_check CHECK (status IN ('open','in_progress','done','dismissed','resolved'));
ALTER TABLE public.cfo_tasks DROP CONSTRAINT IF EXISTS cfo_tasks_priority_check;
ALTER TABLE public.cfo_tasks ADD CONSTRAINT cfo_tasks_priority_check CHECK (priority IN ('high','medium','low'));
ALTER TABLE public.cfo_tasks DROP CONSTRAINT IF EXISTS cfo_tasks_recurrence_check;
ALTER TABLE public.cfo_tasks ADD CONSTRAINT cfo_tasks_recurrence_check CHECK (recurrence IS NULL OR recurrence IN ('daily','weekly','monthly'));
UPDATE public.cfo_tasks SET priority = CASE severity WHEN 'critical' THEN 'high' WHEN 'warn' THEN 'medium' ELSE 'low' END,
  category = coalesce(category, split_part(kind, ':', 1));

CREATE TABLE IF NOT EXISTS public.cfo_task_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES public.cfo_tasks(id) ON DELETE CASCADE,
  event text NOT NULL,
  note text,
  at timestamptz NOT NULL DEFAULT now(),
  by uuid DEFAULT auth.uid()
);
GRANT SELECT ON public.cfo_task_events TO authenticated;
GRANT ALL ON public.cfo_task_events TO service_role;
ALTER TABLE public.cfo_task_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cfo_task_events finance read" ON public.cfo_task_events;
CREATE POLICY "cfo_task_events finance read" ON public.cfo_task_events FOR SELECT TO authenticated
  USING (public.can_finance(auth.uid()));

-- history + recurring reminders: completing a recurring task creates the next one
CREATE OR REPLACE FUNCTION public.cfo_task_log()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE nxt date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.cfo_task_events (task_id, event, note) VALUES (NEW.id, 'created', NEW.source);
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.cfo_task_events (task_id, event, note) VALUES (NEW.id, NEW.status, NULL);
    IF NEW.status = 'done' AND OLD.status <> 'done' AND NEW.recurrence IS NOT NULL THEN
      nxt := coalesce(NEW.due_date, current_date) + CASE NEW.recurrence WHEN 'daily' THEN interval '1 day' WHEN 'weekly' THEN interval '7 days' ELSE interval '1 month' END;
      INSERT INTO public.cfo_tasks (kind, severity, priority, category, title, detail, amount, due_date, link, source, recurrence, related_type, related_id, related_label, recommended_action)
      VALUES (NEW.kind, NEW.severity, NEW.priority, NEW.category, NEW.title, NEW.detail, NEW.amount, nxt, NEW.link, NEW.source, NEW.recurrence, NEW.related_type, NEW.related_id, NEW.related_label, NEW.recommended_action);
    END IF;
  END IF;
  IF NEW.snoozed_until IS DISTINCT FROM OLD.snoozed_until AND NEW.snoozed_until IS NOT NULL THEN
    INSERT INTO public.cfo_task_events (task_id, event, note) VALUES (NEW.id, 'snoozed', NEW.snoozed_until::text);
  END IF;
  IF NEW.due_date IS DISTINCT FROM OLD.due_date AND OLD.due_date IS NOT NULL THEN
    INSERT INTO public.cfo_task_events (task_id, event, note) VALUES (NEW.id, 'rescheduled', OLD.due_date || ' → ' || NEW.due_date);
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS cfo_task_log_ins ON public.cfo_tasks;
CREATE TRIGGER cfo_task_log_ins AFTER INSERT ON public.cfo_tasks FOR EACH ROW EXECUTE FUNCTION public.cfo_task_log();
DROP TRIGGER IF EXISTS cfo_task_log_upd ON public.cfo_tasks;
CREATE TRIGGER cfo_task_log_upd AFTER UPDATE ON public.cfo_tasks FOR EACH ROW EXECUTE FUNCTION public.cfo_task_log();
REVOKE ALL ON FUNCTION public.cfo_task_log() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.cfo_tasks_touch()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $fn$
BEGIN
  NEW.updated_at := now();
  IF NEW.status IN ('done','dismissed','resolved') AND OLD.status NOT IN ('done','dismissed','resolved') THEN NEW.completed_at := now(); END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS cfo_tasks_touch ON public.cfo_tasks;
CREATE TRIGGER cfo_tasks_touch BEFORE UPDATE ON public.cfo_tasks FOR EACH ROW EXECUTE FUNCTION public.cfo_tasks_touch();

-- 3. Watch rules (custom monitoring created from conversation) ---------------------
CREATE TABLE IF NOT EXISTS public.cfo_watch_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('cheque_before','kashier_delay','stock_below','cash_projection','supplier_delivery')),
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  title text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid()
);
GRANT SELECT, INSERT, UPDATE ON public.cfo_watch_rules TO authenticated;
GRANT ALL ON public.cfo_watch_rules TO service_role;
ALTER TABLE public.cfo_watch_rules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cfo_watch_rules finance" ON public.cfo_watch_rules;
CREATE POLICY "cfo_watch_rules finance" ON public.cfo_watch_rules FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

-- 4. Audit fields on actions --------------------------------------------------------
ALTER TABLE public.cfo_actions
  ADD COLUMN IF NOT EXISTS instruction text,
  ADD COLUMN IF NOT EXISTS raw_args jsonb,
  ADD COLUMN IF NOT EXISTS params_hash text,
  ADD COLUMN IF NOT EXISTS affected jsonb,
  ADD COLUMN IF NOT EXISTS verification jsonb;

-- 5. Reports (data snapshot from the engine; files are rendered on download) --------
CREATE TABLE IF NOT EXISTS public.cfo_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid REFERENCES public.cfo_conversations(id) ON DELETE SET NULL,
  kind text NOT NULL,
  params jsonb,
  title text NOT NULL,
  data jsonb NOT NULL,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON public.cfo_reports TO authenticated;
GRANT ALL ON public.cfo_reports TO service_role;
ALTER TABLE public.cfo_reports ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cfo_reports finance" ON public.cfo_reports;
CREATE POLICY "cfo_reports finance" ON public.cfo_reports FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

-- 6. Supplier lines: previous price comparison ------------------------------------
ALTER TABLE public.fin_purchase_lines
  ADD COLUMN IF NOT EXISTS previous_unit_cost numeric(14,4),
  ADD COLUMN IF NOT EXISTS previous_invoice text,
  ADD COLUMN IF NOT EXISTS price_change_pct numeric(8,2);

-- latest posted purchase price per SKU (optionally per supplier), excluding one invoice
CREATE OR REPLACE FUNCTION public.fin_last_purchase_price(p_sku text, p_supplier_id uuid DEFAULT NULL, p_exclude uuid DEFAULT NULL)
RETURNS TABLE (unit_cost numeric, purchase_date date, invoice_number text, supplier text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  SELECT CASE WHEN l.quantity > 0 AND l.line_total IS NOT NULL THEN round(l.line_total / l.quantity, 2) ELSE l.unit_cost END,
         p.purchase_date, p.invoice_number, s.name
  FROM public.fin_purchase_lines l JOIN public.fin_purchases p ON p.id = l.purchase_id
  LEFT JOIN public.fin_suppliers s ON s.id = p.supplier_id
  WHERE p.status = 'open' AND l.sku = p_sku AND (p_exclude IS NULL OR p.id <> p_exclude)
    AND (p_supplier_id IS NULL OR p.supplier_id = p_supplier_id)
  ORDER BY p.purchase_date DESC, p.created_at DESC LIMIT 1;
$fn$;
REVOKE ALL ON FUNCTION public.fin_last_purchase_price(text, uuid, uuid) FROM PUBLIC;
DO $$ BEGIN GRANT EXECUTE ON FUNCTION public.fin_last_purchase_price(text, uuid, uuid) TO authenticated, service_role; EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- 7. Receipt lines can be reversed in Shopify (negative adjustment, once) -----------
ALTER TABLE public.fin_inventory_receipt_lines DROP CONSTRAINT IF EXISTS fin_inventory_receipt_lines_shopify_status_check;
ALTER TABLE public.fin_inventory_receipt_lines ADD CONSTRAINT fin_inventory_receipt_lines_shopify_status_check
  CHECK (shopify_status IN ('pending','adjusted','failed','skipped','reversing','reversed'));

-- 8. Outstanding deliveries view ---------------------------------------------------
CREATE OR REPLACE VIEW public.fin_outstanding_deliveries
WITH (security_invoker = true) AS
SELECT p.id AS purchase_id, s.name AS supplier, p.invoice_number, p.purchase_date, r.sku, r.invoiced, r.received, r.invoiced - r.received AS outstanding
FROM public.fin_purchase_line_receipts r
JOIN public.fin_purchases p ON p.id = r.purchase_id AND p.status = 'open'
LEFT JOIN public.fin_suppliers s ON s.id = p.supplier_id
WHERE r.invoiced - r.received > 0.0001;
REVOKE ALL ON public.fin_outstanding_deliveries FROM anon;
GRANT SELECT ON public.fin_outstanding_deliveries TO authenticated, service_role;

-- 9. Possible duplicate cash movements -------------------------------------------
CREATE OR REPLACE VIEW public.fin_possible_duplicate_movements
WITH (security_invoker = true) AS
SELECT a.id, a.txn_date, a.amount, a.category, a.account_id, coalesce(a.counterparty, a.description) AS description,
       b.id AS duplicate_of, b.txn_date AS other_date
FROM public.fin_cash_transactions a
JOIN public.fin_cash_transactions b ON b.account_id = a.account_id AND b.amount = a.amount AND b.category = a.category
  AND b.id < a.id AND abs(b.txn_date - a.txn_date) <= 1 AND b.status <> 'ignored'
WHERE a.status <> 'ignored'
  AND a.supplier_payment_id IS NULL AND a.expense_id IS NULL;
REVOKE ALL ON public.fin_possible_duplicate_movements FROM anon;
GRANT SELECT ON public.fin_possible_duplicate_movements TO authenticated, service_role;

-- 10. Monitoring with watch rules, deliveries, duplicates, late courier collections
CREATE OR REPLACE FUNCTION public.fin_monitor_run()
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $fn$
DECLARE run_at timestamptz := now(); n int := 0; cash numeric; due7 numeric;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _mon (kind text, severity text, title text, detail text, amount numeric, due_date date, link text, dedupe_key text) ON COMMIT DROP;
  TRUNCATE _mon;
  -- supplier cheques / payments due in 7 days or overdue
  INSERT INTO _mon SELECT 'supplier_due', CASE WHEN r.level = 'overdue' THEN 'critical' ELSE 'warn' END,
         CASE WHEN r.kind = 'cheque' THEN 'شيك ' ELSE 'مستحق ' END || r.supplier || ' · ' || r.due_date,
         CASE WHEN r.level = 'overdue' THEN 'متأخر ' || (-r.days_left) || ' يوم' ELSE 'باقي ' || r.days_left || ' يوم' END,
         r.amount, r.due_date, '/ai-cfo?s=suppliers', 'supplier_due:' || r.kind || ':' || coalesce(r.ref, '') || ':' || r.due_date || ':' || r.amount
  FROM public.fin_supplier_reminders() r;
  -- Kashier payouts after 2026-12-05 not recorded / different / reported missing
  INSERT INTO _mon SELECT 'kashier', CASE WHEN k.status = 'reported_missing' THEN 'critical' ELSE 'warn' END,
         'تحويل كاشير ' || k.payout_date || ' ' || CASE k.status WHEN 'difference' THEN 'فيه فرق' WHEN 'reported_missing' THEN 'ناقص' ELSE 'مش متسجل' END,
         k.orders || ' أوردر', k.expected_transfer, k.payout_date, '/ai-cfo?s=cash&sub=kashier', 'kashier:' || k.payout_date || ':' || k.status
  FROM public.fin_kashier_settlements k
  WHERE k.payout_date > DATE '2026-12-05' AND k.payout_date < current_date AND k.status IN ('not_recorded','difference','reported_missing');
  -- cash shortage vs obligations due within 7 days
  SELECT coalesce(sum(amount), 0) INTO cash FROM public.fin_cash_ledger;
  SELECT coalesce(sum(amount), 0) INTO due7 FROM public.fin_supplier_obligations WHERE due_date <= current_date + 7;
  IF due7 > cash THEN
    INSERT INTO _mon VALUES ('cash_shortage', 'critical', 'الكاش مش مكفّي التزامات 7 أيام',
      'الكاش ' || round(cash) || ' · مستحق ' || round(due7), due7 - cash, current_date + 7, '/ai-cfo?s=cash', 'cash_shortage:' || current_date);
  END IF;
  -- order-level alerts from the engine (missing costs, etc.)
  INSERT INTO _mon SELECT 'alert:' || a.code, CASE a.severity WHEN 'high' THEN 'critical' WHEN 'medium' THEN 'warn' ELSE 'info' END,
         a.title_ar, a.count || ' · ' || a.title_en, a.impact, NULL, '/ai-cfo?s=audit', 'alert:' || a.code
  FROM public.fin_alerts() a WHERE coalesce(a.count, 0) > 0;
  -- out-of-stock items that sold in the last 30 days
  INSERT INTO _mon SELECT 'stock', 'warn', 'منتجات خلصت وبتتباع', count(*) || ' SKU', NULL, NULL, '/inventory', 'stock:out:' || current_date
  FROM public.inventory i
  WHERE NOT i.is_shopify_stale AND coalesce(i.available_quantity, i.current_inventory, 0) <= 0
    AND EXISTS (SELECT 1 FROM public.order_items oi JOIN public.orders o ON o.id = oi.order_id
                WHERE oi.sku = i.sku AND o.order_date >= current_date - 30 AND o.order_status <> 'Cancelled')
  HAVING count(*) > 0;
  -- unusual expenses: > 2x the category's 3-month average
  INSERT INTO _mon SELECT 'expense', 'warn', 'مصروف غير معتاد · ' || e.category, coalesce(e.description, '') || ' · ' || e.expense_date,
         e.amount, e.expense_date, '/ai-cfo?s=expenses', 'expense:' || e.id
  FROM public.expenses e
  WHERE e.expense_date >= current_date - 7
    AND e.amount > 2 * coalesce((SELECT avg(x.amount) FROM public.expenses x WHERE x.category = e.category AND x.id <> e.id
                                 AND x.expense_date >= current_date - 100), e.amount);
  -- collections needing review
  INSERT INTO _mon SELECT 'collection_review', 'info', 'أوردر محتاج مراجعة تحصيل ' || r.order_number, array_to_string(r.flags, ', '),
         r.order_value, NULL, '/ai-cfo?s=cash', 'collection_review:' || r.order_id
  FROM public.fin_collection_review r WHERE 'no_payment_record_archive_date_used' = ANY (r.flags) OR 'collected_differs_from_order_value' = ANY (r.flags);
  -- Shopify sync failures
  INSERT INTO _mon SELECT 'sync', 'warn', 'أوردرات فشلت مزامنتها من شوبيفاي', count(*) || ' أوردر', NULL, NULL, '/shopify-sync', 'sync_failures'
  FROM public.shopify_order_sync_failures WHERE resolved_at IS NULL HAVING count(*) > 0;

  -- outstanding supplier deliveries (invoice posted > 7 days, goods not all received)
  INSERT INTO _mon SELECT 'supplier_delivery', 'warn', 'بضاعة لسه ما وصلتش · ' || d.supplier || ' ' || coalesce(d.invoice_number, ''),
         sum(d.outstanding) || ' قطعة متبقية', NULL, min(d.purchase_date) + 7, '/ai-cfo?s=suppliers', 'delivery:' || d.purchase_id
  FROM public.fin_outstanding_deliveries d WHERE d.purchase_date <= current_date - 7
  GROUP BY d.purchase_id, d.supplier, d.invoice_number;
  -- possible duplicate cash movements
  INSERT INTO _mon SELECT 'duplicate', 'warn', 'حركة كاش ممكن تكون متكررة · ' || d.amount, d.description || ' · ' || d.txn_date,
         d.amount, d.txn_date, '/ai-cfo?s=cash&sub=cash', 'dup:' || d.id
  FROM public.fin_possible_duplicate_movements d;
  -- courier collections older than 10 days (shipped, not archived)
  INSERT INTO _mon SELECT 'courier', 'warn', 'تحصيلات شحن متأخرة (أكتر من 10 أيام)', count(*) || ' أوردر', sum(r.outstanding), NULL, '/ai-cfo?s=cash', 'courier_late:' || current_date
  FROM public.fin_receivables r WHERE r.channel = 'cod' AND r.order_date <= current_date - 10 HAVING count(*) > 0;
  -- owner watch rules
  INSERT INTO _mon SELECT 'watch:cheque', 'high_prio', 'تذكير: ' || CASE WHEN o.kind = 'cheque' THEN 'شيك ' ELSE 'مستحق ' END || o.supplier || ' يوم ' || o.due_date,
         'قبلها بـ ' || (w.params->>'days') || ' يوم', o.amount, o.due_date, '/ai-cfo?s=suppliers', 'watch:' || w.id || ':' || coalesce(o.ref_id::text, '') || ':' || o.due_date
  FROM public.cfo_watch_rules w JOIN public.fin_supplier_obligations o
    ON (w.params->>'supplier_id' IS NULL OR o.supplier_id::text = w.params->>'supplier_id')
   AND o.due_date IS NOT NULL AND o.due_date >= current_date AND o.due_date <= current_date + coalesce((w.params->>'days')::int, 7)
   AND (coalesce(w.params->>'only_cheques', 'false') = 'false' OR o.kind = 'cheque')
  WHERE w.active AND w.kind = 'cheque_before';
  INSERT INTO _mon SELECT 'watch:kashier', 'high_prio', 'تحويل كاشير متأخر ' || k.payout_date, k.orders || ' أوردر · ' || k.expected_transfer || ' ج',
         k.expected_transfer, k.payout_date, '/ai-cfo?s=cash&sub=kashier', 'watch:' || w.id || ':' || k.payout_date
  FROM public.cfo_watch_rules w JOIN public.fin_kashier_settlements k
    ON k.payout_date > DATE '2026-12-05' AND k.status IN ('not_recorded','reported_missing')
   AND k.payout_date <= current_date - coalesce((w.params->>'grace_days')::int, 0)
  WHERE w.active AND w.kind = 'kashier_delay';
  INSERT INTO _mon SELECT 'watch:stock', 'high_prio', 'مخزون قليل: ' || i.sku || ' (' || coalesce(i.available_quantity, i.current_inventory, 0) || ')',
         coalesce(i.product_name, '') || ' ' || coalesce(i.variant_name, '') || ' · الحد ' || (w.params->>'threshold'), NULL, NULL, '/inventory', 'watch:' || w.id || ':' || i.sku
  FROM public.cfo_watch_rules w JOIN public.inventory i ON NOT i.is_shopify_stale AND i.sku = w.params->>'sku'
   AND coalesce(i.available_quantity, i.current_inventory, 0) < coalesce((w.params->>'threshold')::numeric, 5)
  WHERE w.active AND w.kind = 'stock_below';
  INSERT INTO _mon SELECT 'watch:cash', 'high_prio', 'الكاش المتوقع مش مكفّي التزامات ' || (w.params->>'days') || ' يوم',
         'كاش ' || round(cash) || ' + متوقع ' || round(coalesce((SELECT sum(outstanding) FROM public.fin_receivables), 0)) || ' − التزامات ' ||
         round(coalesce((SELECT sum(amount) FROM public.fin_supplier_obligations WHERE due_date <= current_date + coalesce((w.params->>'days')::int, 30)), 0)),
         NULL, current_date + coalesce((w.params->>'days')::int, 30), '/ai-cfo?s=cash', 'watch:' || w.id || ':' || current_date
  FROM public.cfo_watch_rules w
  WHERE w.active AND w.kind = 'cash_projection'
    AND cash + coalesce((SELECT sum(outstanding) FROM public.fin_receivables), 0)
        < coalesce((SELECT sum(amount) FROM public.fin_supplier_obligations WHERE due_date <= current_date + coalesce((w.params->>'days')::int, 30)), 0);

  INSERT INTO public.cfo_tasks (kind, severity, priority, category, title, detail, amount, due_date, link, dedupe_key, last_seen_at, source)
  SELECT kind, CASE severity WHEN 'high_prio' THEN 'critical' ELSE severity END,
         CASE severity WHEN 'critical' THEN 'high' WHEN 'high_prio' THEN 'high' WHEN 'warn' THEN 'medium' ELSE 'low' END,
         split_part(kind, ':', 1), title, detail, amount, due_date, link, dedupe_key, run_at, 'monitor' FROM _mon
  ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO UPDATE
    SET title = EXCLUDED.title, detail = EXCLUDED.detail, amount = EXCLUDED.amount, severity = EXCLUDED.severity, last_seen_at = run_at,
        status = CASE WHEN cfo_tasks.status = 'resolved' THEN 'open' ELSE cfo_tasks.status END;
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE public.cfo_tasks SET status = 'resolved' WHERE source = 'monitor' AND status = 'open' AND last_seen_at < run_at;
  RETURN jsonb_build_object('tasks', n, 'at', run_at);
END
$fn$;

NOTIFY pgrst, 'reload schema';
