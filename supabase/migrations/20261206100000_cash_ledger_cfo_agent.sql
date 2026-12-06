-- Automatic cash balance + operational AI CFO foundation (owner, 2026-12-06).
-- Cash:
-- * COD collections are net of the shipping cost recorded on that order (first payment
--   only; skipped when shipping for that order was recorded as its own cash movement).
-- * The account flagged receives_collections gets COD collections automatically from
--   collections_from (collections on/before the opening date are already inside the
--   opening balance). Undated owner-confirmed history never enters a balance.
-- * Kashier: unchanged rules; money enters an account only through the recorded deposit.
-- * Expenses paid from an account and supplier payments create one cash movement each
--   (keyed, never twice). Cheques reduce cash only when cleared.
-- * fin_cash_ledger = opening + automatic collections + recorded movements, with the
--   running balance per account; fin_cash_position reads its balances from it.
-- AI CFO: conversations, proposed actions (executed only after in-chat approval, with
-- audit, before/after and reversal), editable business rules, task inbox, monitoring.

-- 1. Accounts / movements / expenses ---------------------------------------------
ALTER TABLE public.fin_accounts
  ADD COLUMN IF NOT EXISTS receives_collections boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS collections_from date;
UPDATE public.fin_accounts SET receives_collections = true, collections_from = DATE '2026-12-06'
WHERE id = '000913bc-92bc-4fc8-a33b-1b56f32012f3';
CREATE UNIQUE INDEX IF NOT EXISTS fin_accounts_one_collections_account ON public.fin_accounts((receives_collections)) WHERE receives_collections;

ALTER TABLE public.fin_cash_transactions DROP CONSTRAINT IF EXISTS fin_cash_transactions_category_check;
ALTER TABLE public.fin_cash_transactions ADD CONSTRAINT fin_cash_transactions_category_check CHECK (category IN
  ('customer_collection','courier_settlement','kashier_settlement','supplier_payment','expense','salary','refund_payout','owner','transfer','shipping','other'));
ALTER TABLE public.fin_cash_transactions
  ADD COLUMN IF NOT EXISTS expense_id uuid,
  ADD COLUMN IF NOT EXISTS cfo_action_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS fin_cash_txn_expense_key ON public.fin_cash_transactions(expense_id) WHERE expense_id IS NOT NULL;

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS paid_from_account_id uuid REFERENCES public.fin_accounts(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS cfo_action_id uuid;
ALTER TABLE public.expenses DROP CONSTRAINT IF EXISTS expenses_category_check;
ALTER TABLE public.expenses ADD CONSTRAINT expenses_category_check CHECK (category IN
  ('Rent','Electricity','Advertising','Software','Shipping','Packaging','Salaries','Utilities','Maintenance','Fees','Other'));
ALTER TABLE public.fin_supplier_payments ADD COLUMN IF NOT EXISTS cfo_action_id uuid;
ALTER TABLE public.fin_purchases ADD COLUMN IF NOT EXISTS cfo_action_id uuid;

CREATE OR REPLACE FUNCTION public.fin_sync_expense_cash()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.fin_cash_transactions SET status = 'ignored' WHERE expense_id = OLD.id;
    RETURN OLD;
  END IF;
  IF NEW.paid_from_account_id IS NOT NULL THEN
    INSERT INTO public.fin_cash_transactions (account_id, txn_date, amount, category, description, source, status, expense_id, cfo_action_id)
    VALUES (NEW.paid_from_account_id, NEW.expense_date, -NEW.amount, 'expense',
            NEW.category || coalesce(' · ' || NEW.description, ''), 'manual', 'matched', NEW.id, NEW.cfo_action_id)
    ON CONFLICT (expense_id) WHERE expense_id IS NOT NULL
    DO UPDATE SET account_id = EXCLUDED.account_id, txn_date = EXCLUDED.txn_date, amount = EXCLUDED.amount,
                  description = EXCLUDED.description, status = 'matched';
  ELSE
    UPDATE public.fin_cash_transactions SET status = 'ignored' WHERE expense_id = NEW.id;
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS fin_expense_cash ON public.expenses;
CREATE TRIGGER fin_expense_cash AFTER INSERT OR UPDATE OR DELETE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION public.fin_sync_expense_cash();

-- 2. Collections net of shipping ---------------------------------------------------
DROP VIEW IF EXISTS public.fin_collections;
CREATE VIEW public.fin_collections
WITH (security_invoker = true) AS
WITH first_pay AS (SELECT order_id, min(processed_at) AS first_at FROM public.fin_collected_payments GROUP BY order_id),
-- shipping already recorded as its own cash movement for that order: never deduct it twice
ship_recorded AS (SELECT DISTINCT order_id FROM public.fin_cash_transactions WHERE category = 'shipping' AND status <> 'ignored' AND order_id IS NOT NULL),
pay AS (SELECT p.*, row_number() OVER (PARTITION BY p.order_id ORDER BY p.processed_at, p.shopify_transaction_id) AS rn FROM public.fin_collected_payments p)
-- a) payments on their own dates
SELECT o.id AS order_id, o.order_number, o.order_date, 'payment'::text AS basis,
       CASE WHEN lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END AS channel,
       (p.processed_at AT TIME ZONE 'Africa/Cairo')::date AS collected_date,
       p.amount AS gross, 0::numeric AS fees,
       p.amount - CASE WHEN p.rn = 1 AND lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' AND NOT EXISTS (SELECT 1 FROM ship_recorded s WHERE s.order_id = o.id) THEN coalesce(o.shipping_cost, 0) ELSE 0 END AS net,
       'collected'::text AS collection_status,
       (CASE WHEN p.rn = 1 AND lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' AND NOT EXISTS (SELECT 1 FROM ship_recorded s WHERE s.order_id = o.id) THEN coalesce(o.shipping_cost, 0) ELSE 0 END)::numeric AS shipping
FROM pay p JOIN public.orders o ON o.id = p.order_id
UNION ALL
-- b) money refunded after the customer had paid, on the refund date
SELECT o.id, o.order_number, o.order_date, 'refund',
       CASE WHEN lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END,
       (r.refund_processed_at AT TIME ZONE 'Africa/Cairo')::date,
       -r.amount_refunded, 0::numeric, -r.amount_refunded, 'collected', 0::numeric
FROM public.order_refunds r
JOIN first_pay fp ON fp.order_id = r.order_id
JOIN public.orders o ON o.id = r.order_id
WHERE r.amount_refunded > 0 AND r.refund_processed_at IS NOT NULL AND r.refund_processed_at >= fp.first_at
  AND NOT ('shopify_store_credit' = ANY (coalesce(r.gateways, '{}'::text[])))
UNION ALL
-- c) archived with no payment transaction on record: previous rule on the FIRST archive date
SELECT o.id, o.order_number, o.order_date,
       CASE WHEN o.payments_synced_at IS NULL THEN 'archive' ELSE 'archive_no_payment_record' END,
       CASE WHEN lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END,
       (o.first_archived_at AT TIME ZONE 'Africa/Cairo')::date,
       coalesce(o.total_selling_price, 0), 0::numeric,
       coalesce(o.total_selling_price, 0) - CASE WHEN lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' AND NOT EXISTS (SELECT 1 FROM ship_recorded s WHERE s.order_id = o.id) THEN coalesce(o.shipping_cost, 0) ELSE 0 END,
       'collected',
       (CASE WHEN lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' AND NOT EXISTS (SELECT 1 FROM ship_recorded s WHERE s.order_id = o.id) THEN coalesce(o.shipping_cost, 0) ELSE 0 END)::numeric
FROM public.orders o
WHERE o.first_archived_at IS NOT NULL AND o.order_status <> 'Cancelled'
  AND lower(coalesce(o.payment_gateway,'')) NOT LIKE '%kashier%'
  AND coalesce(o.total_selling_price, 0) > 0
  AND NOT EXISTS (SELECT 1 FROM first_pay fp WHERE fp.order_id = o.id)
UNION ALL
-- d) Kashier settlement (unchanged)
SELECT k.order_id, k.order_number, k.paid_date, 'kashier_payout', 'kashier', k.expected_payout_date,
       k.amount_paid, k.fee + k.fee_vat, k.net, k.collection_status, 0::numeric
FROM public.fin_kashier_orders k
WHERE k.expected_payout_date <= current_date
UNION ALL
-- e) owner-confirmed historical reconciliation (unchanged, undated)
SELECT o.id, o.order_number, o.order_date, 'owner_historical',
       CASE WHEN lower(coalesce(o.payment_gateway,'')) LIKE '%cash on delivery%' THEN 'cod' ELSE 'other' END,
       NULL::date, coalesce(o.total_selling_price, 0), 0::numeric, coalesce(o.total_selling_price, 0),
       'owner_confirmed_historical', 0::numeric
FROM public.fin_historical_collected h JOIN public.orders o ON o.id = h.order_id
WHERE o.first_archived_at IS NULL;
REVOKE ALL ON public.fin_collections FROM anon;
GRANT SELECT ON public.fin_collections TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.fin_collections_summary(p_from date, p_to date)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH c AS (SELECT * FROM public.fin_collections WHERE collected_date BETWEEN p_from AND p_to),
ok AS (SELECT * FROM c WHERE collection_status IN ('collected', 'owner_confirmed', 'bank_confirmed')),
k AS (SELECT count(DISTINCT collected_date) AS days FROM ok WHERE channel = 'kashier'),
cnt AS (SELECT channel, count(DISTINCT order_id) FILTER (WHERE net > 0) AS orders FROM ok GROUP BY channel)
SELECT jsonb_build_object(
  'from', p_from, 'to', p_to,
  'orders', (SELECT count(DISTINCT order_id) FILTER (WHERE net > 0) FROM ok),
  'cod', jsonb_build_object('orders', coalesce((SELECT orders FROM cnt WHERE channel = 'cod'), 0), 'amount', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'cod'), 'gross', (SELECT coalesce(sum(gross), 0) FROM ok WHERE channel = 'cod'), 'shipping', (SELECT coalesce(sum(shipping), 0) FROM ok WHERE channel = 'cod')),
  'other', jsonb_build_object('orders', coalesce((SELECT orders FROM cnt WHERE channel = 'other'), 0), 'amount', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'other')),
  'kashier', jsonb_build_object('orders', coalesce((SELECT orders FROM cnt WHERE channel = 'kashier'), 0),
     'paid_by_customers', (SELECT coalesce(sum(gross), 0) FROM ok WHERE channel = 'kashier'),
     'fees_incl_vat', (SELECT coalesce(sum(fees), 0) FROM ok WHERE channel = 'kashier'),
     'transfer_fees', (SELECT days * 5 FROM k),
     'net_received', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'kashier') - (SELECT days * 5 FROM k),
     'owner_confirmed_net', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'kashier' AND collection_status = 'owner_confirmed'),
     'bank_confirmed_net', (SELECT coalesce(sum(net), 0) FROM ok WHERE channel = 'kashier' AND collection_status = 'bank_confirmed'),
     'expected_unconfirmed', jsonb_build_object('orders', (SELECT count(*) FROM c WHERE channel = 'kashier' AND collection_status = 'expected_unconfirmed'),
                                                 'net', (SELECT coalesce(sum(net), 0) FROM c WHERE channel = 'kashier' AND collection_status = 'expected_unconfirmed')),
     'reported_missing', jsonb_build_object('orders', (SELECT count(*) FROM c WHERE channel = 'kashier' AND collection_status = 'reported_missing'),
                                             'net', (SELECT coalesce(sum(net), 0) FROM c WHERE channel = 'kashier' AND collection_status = 'reported_missing'))),
  'payments', jsonb_build_object(
     'payment_transactions', (SELECT count(*) FROM ok WHERE basis = 'payment'),
     'additional_payments_on_earlier_orders', (SELECT count(*) FROM ok o WHERE basis = 'payment'
         AND EXISTS (SELECT 1 FROM public.fin_collections e WHERE e.order_id = o.order_id AND e.basis = 'payment' AND e.collected_date < o.collected_date)),
     'refunds_paid_out', (SELECT coalesce(-sum(net), 0) FROM ok WHERE basis = 'refund'),
     'archive_rule_no_payment_record', (SELECT coalesce(sum(net), 0) FROM ok WHERE basis IN ('archive', 'archive_no_payment_record'))),
  'gross_collected', (SELECT coalesce(sum(gross), 0) FROM ok),
  'shipping_deducted', (SELECT coalesce(sum(shipping), 0) FROM ok),
  'cod_orders_without_shipping_cost', (SELECT count(DISTINCT ok.order_id) FROM ok JOIN public.orders o ON o.id = ok.order_id
       WHERE ok.channel = 'cod' AND ok.net > 0 AND ok.shipping = 0 AND coalesce(o.shipping_cost, 0) = 0),
  'kashier_fees', (SELECT coalesce(sum(fees), 0) FROM ok WHERE channel = 'kashier') + (SELECT days * 5 FROM k),
  'total_collected', (SELECT coalesce(sum(net), 0) FROM ok) - (SELECT days * 5 FROM k),
  'historical_owner_confirmed_undated', (SELECT jsonb_build_object('orders', count(*), 'amount', coalesce(sum(net), 0))
     FROM public.fin_collections WHERE collection_status = 'owner_confirmed_historical')
);
$fn$;
-- 3. Cash ledger ------------------------------------------------------------------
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
         CASE WHEN c.basis = 'refund' THEN 'Refund ' ELSE 'COD ' END || c.order_number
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
)
SELECT e.*, a.name AS account,
       sum(e.amount) OVER (PARTITION BY e.account_id ORDER BY e.entry_date, e.seq, e.ref ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance_after
FROM e JOIN public.fin_accounts a ON a.id = e.account_id;
REVOKE ALL ON public.fin_cash_ledger FROM anon;
GRANT SELECT ON public.fin_cash_ledger TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fin_cash_position()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
WITH acc AS (
  SELECT a.id, a.name, a.kind, a.opening_balance, a.opening_date,
         coalesce((SELECT sum(l.amount) FROM public.fin_cash_ledger l WHERE l.account_id = a.id), 0) AS balance
  FROM public.fin_accounts a WHERE a.active
),
rec AS (SELECT channel, sum(outstanding) AS amt, count(*) AS n FROM public.fin_receivables WHERE NOT shopify_archived GROUP BY channel),
arch AS (SELECT coalesce(sum(outstanding), 0) AS amt, count(*) AS n FROM public.fin_receivables WHERE shopify_archived),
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
  'unmatched_transactions', (SELECT count(*) FROM public.fin_cash_transactions WHERE status = 'unmatched')
);
$fn$;
-- 4. AI CFO: conversations, actions, knowledge, tasks -------------------------
CREATE TABLE IF NOT EXISTS public.cfo_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  title text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cfo_conversations TO authenticated;
GRANT ALL ON public.cfo_conversations TO service_role;
ALTER TABLE public.cfo_conversations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cfo_conversations own" ON public.cfo_conversations;
CREATE POLICY "cfo_conversations own" ON public.cfo_conversations FOR ALL TO authenticated
  USING (user_id = auth.uid() AND public.can_finance(auth.uid())) WITH CHECK (user_id = auth.uid() AND public.can_finance(auth.uid()));

CREATE TABLE IF NOT EXISTS public.cfo_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.cfo_conversations(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant')),
  content text NOT NULL,
  meta jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cfo_messages_conv_idx ON public.cfo_messages(conversation_id, created_at);
GRANT SELECT, INSERT ON public.cfo_messages TO authenticated;
GRANT ALL ON public.cfo_messages TO service_role;
ALTER TABLE public.cfo_messages ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cfo_messages own" ON public.cfo_messages;
CREATE POLICY "cfo_messages own" ON public.cfo_messages FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.cfo_conversations c WHERE c.id = conversation_id AND c.user_id = auth.uid()) AND public.can_finance(auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.cfo_conversations c WHERE c.id = conversation_id AND c.user_id = auth.uid()) AND public.can_finance(auth.uid()));

CREATE TABLE IF NOT EXISTS public.cfo_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid REFERENCES public.cfo_conversations(id) ON DELETE SET NULL,
  kind text NOT NULL,
  params jsonb NOT NULL,
  preview jsonb,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','executing','executed','failed','rejected','reversed')),
  dedupe_key text,
  before jsonb,
  after jsonb,
  result jsonb,
  error text,
  reversal_of uuid REFERENCES public.cfo_actions(id),
  created_by uuid DEFAULT auth.uid(),
  decided_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  executed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS cfo_actions_dedupe ON public.cfo_actions(dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('proposed','executing','executed');
GRANT SELECT, INSERT, UPDATE ON public.cfo_actions TO authenticated;
GRANT ALL ON public.cfo_actions TO service_role;
ALTER TABLE public.cfo_actions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cfo_actions finance" ON public.cfo_actions;
CREATE POLICY "cfo_actions finance" ON public.cfo_actions FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

CREATE TABLE IF NOT EXISTS public.cfo_knowledge (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic text NOT NULL,
  rule text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  approved_at timestamptz NOT NULL DEFAULT now(),
  approved_by uuid DEFAULT auth.uid(),
  source text
);
GRANT SELECT, INSERT, UPDATE ON public.cfo_knowledge TO authenticated;
GRANT ALL ON public.cfo_knowledge TO service_role;
ALTER TABLE public.cfo_knowledge ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cfo_knowledge finance" ON public.cfo_knowledge;
CREATE POLICY "cfo_knowledge finance" ON public.cfo_knowledge FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));
INSERT INTO public.cfo_knowledge (topic, rule, source)
SELECT v.t, v.r, 'owner decisions up to 2026-12-06' FROM (VALUES
 ('Collections', 'An order archived in Shopify = delivered AND paid. Cash collected = each successful Shopify payment on its own date; an extra payment after an edit/exchange on its own date; money refunds after payment on the refund date. Unarchive/re-archive never moves the original collection.'),
 ('Collections', 'COD cash = collected amount minus the shipping cost recorded on that order (first payment only). Packaging and product costs are never deducted from collections.'),
 ('Collections', 'Expected courier collections = shipped/delivered COD orders not yet archived. Unshipped, cancelled, fully returned and prepaid orders excluded.'),
 ('Kashier', 'Payout 2 business days after the order (Friday, Saturday and official holidays skipped). Fee 2.2% of the amount paid + 14% VAT on the fee; 5 EGP once per daily transfer. Payouts due on/before 2026-12-05 are owner-confirmed; later ones are confirmed only by a recorded deposit.'),
 ('Historical', 'One-time reconciliation (2026-12-05): non-Kashier orders Delivered and not archived on that date are collected, with no collection date (never invented, never part of a cash balance).'),
 ('Cash', 'Cash balance = opening balance (with its date) + automatic COD collections after that date + recorded movements (expenses paid, supplier payments, cleared cheques, salaries, refunds, transfers). Collections on/before the opening date are already inside the opening balance.'),
 ('Suppliers', 'Invoice, physical receipt and payment are separate events. Purchases are inventory, never operating expenses. A cheque settles the supplier balance when issued but reduces cash only when cleared. Opening balances not entered are unknown, not zero.'),
 ('Payroll', 'Order: Tarek, Arwa, Karim, Yara, Sayed, Hager, Aisha, Rent. Karim = 3.5% of the previous month''s delivered sales (orders of that month actually received; returns excluded), locked on day 10 (Cairo).'),
 ('Accounting', 'Net sales = gross sales − money refunds − store credit (refund date; cancelled excluded). COGS = recorded historical cost per sold line; historical costs are never overwritten. Inventory valued at replacement cost. Net profit is provisional when a month has no recorded expenses.'),
 ('Inventory', 'Shopify inventory changes only after the owner approves matched quantities and confirms physical receipt; each receipt line is pushed once. Selling prices are never changed automatically.')
) v(t, r)
WHERE NOT EXISTS (SELECT 1 FROM public.cfo_knowledge);

CREATE TABLE IF NOT EXISTS public.cfo_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info','warn','critical')),
  title text NOT NULL,
  detail text,
  amount numeric,
  due_date date,
  link text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','dismissed','resolved')),
  source text NOT NULL DEFAULT 'monitor',
  dedupe_key text,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid()
);
CREATE UNIQUE INDEX IF NOT EXISTS cfo_tasks_dedupe ON public.cfo_tasks(dedupe_key) WHERE dedupe_key IS NOT NULL;
GRANT SELECT, INSERT, UPDATE ON public.cfo_tasks TO authenticated;
GRANT ALL ON public.cfo_tasks TO service_role;
ALTER TABLE public.cfo_tasks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cfo_tasks finance" ON public.cfo_tasks;
CREATE POLICY "cfo_tasks finance" ON public.cfo_tasks FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

-- 5. Deterministic monitoring (run by the 30-min order-sync workflow; no AI) -----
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

  INSERT INTO public.cfo_tasks (kind, severity, title, detail, amount, due_date, link, dedupe_key, last_seen_at, source)
  SELECT kind, severity, title, detail, amount, due_date, link, dedupe_key, run_at, 'monitor' FROM _mon
  ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO UPDATE
    SET title = EXCLUDED.title, detail = EXCLUDED.detail, amount = EXCLUDED.amount, severity = EXCLUDED.severity, last_seen_at = run_at,
        status = CASE WHEN cfo_tasks.status = 'resolved' THEN 'open' ELSE cfo_tasks.status END;
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE public.cfo_tasks SET status = 'resolved' WHERE source = 'monitor' AND status = 'open' AND last_seen_at < run_at;
  RETURN jsonb_build_object('tasks', n, 'at', run_at);
END
$fn$;
REVOKE ALL ON FUNCTION public.fin_monitor_run() FROM PUBLIC;
DO $$ BEGIN GRANT EXECUTE ON FUNCTION public.fin_monitor_run() TO service_role; EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- 6. Daily CFO briefing (deterministic) ----------------------------------------
CREATE OR REPLACE FUNCTION public.fin_daily_briefing()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  WITH d AS (SELECT current_date AS today, date_trunc('month', current_date)::date AS m0)
  SELECT jsonb_build_object(
    'date', d.today,
    'cash_on_hand', (SELECT coalesce(sum(amount), 0) FROM public.fin_cash_ledger),
    'collected_yesterday', public.fin_collections_summary(d.today - 1, d.today - 1)->'total_collected',
    'collected_today', public.fin_collections_summary(d.today, d.today)->'total_collected',
    'collected_month_to_date', public.fin_collections_summary(d.m0, d.today)->'total_collected',
    'net_sales_month_to_date', public.fin_net_sales(d.m0, d.today),
    'expected_courier_collections', (SELECT coalesce(sum(outstanding), 0) FROM public.fin_receivables WHERE channel = 'cod'),
    'kashier_pending', (SELECT coalesce(sum(outstanding), 0) FROM public.fin_receivables WHERE channel = 'kashier'),
    'supplier_due_7_days', (SELECT coalesce(sum(amount), 0) FROM public.fin_supplier_obligations WHERE due_date <= d.today + 7),
    'supplier_overdue', (SELECT coalesce(sum(amount), 0) FROM public.fin_supplier_obligations WHERE due_date < d.today),
    'payroll_this_month', public.fin_payroll_total(d.today),
    'open_tasks', (SELECT count(*) FROM public.cfo_tasks WHERE status = 'open'),
    'top_tasks', coalesce((SELECT jsonb_agg(t ORDER BY t.sev DESC, t.due_date NULLS LAST) FROM (
        SELECT id, title, detail, amount, due_date, link, CASE severity WHEN 'critical' THEN 3 WHEN 'warn' THEN 2 ELSE 1 END AS sev
        FROM public.cfo_tasks WHERE status = 'open' ORDER BY 6 DESC, due_date NULLS LAST LIMIT 6) t), '[]'::jsonb))
  FROM d;
$fn$;
REVOKE ALL ON FUNCTION public.fin_daily_briefing() FROM PUBLIC;
DO $$ BEGIN GRANT EXECUTE ON FUNCTION public.fin_daily_briefing() TO authenticated, service_role; EXCEPTION WHEN undefined_object THEN NULL; END $$;

NOTIFY pgrst, 'reload schema';
