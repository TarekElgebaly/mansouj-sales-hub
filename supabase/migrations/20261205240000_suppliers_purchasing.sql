-- Suppliers, purchasing & payables (extends fin_purchases; no duplicate payables system).
-- Rules:
-- * Three separate events: invoice (fin_purchases status 'open' = posted), physical
--   receipt (fin_inventory_receipts), payment (fin_supplier_payments).
-- * A cheque is a supplier payment with method 'cheque': it settles the supplier
--   balance when issued and is a cash obligation on its due date until cleared.
--   Invoices covered by payments/cheques are not obligations again (FIFO on
--   unallocated payments), so nothing is counted twice.
-- * Inventory purchases are a balance-sheet item, never an operating expense.
-- * Opening balances are NULL until the owner enters them (never invented).

-- 1. Suppliers ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fin_suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  name_ar text,
  phone text,
  payment_terms_days integer,
  opening_balance numeric(14,2),
  opening_date date,
  notes text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.fin_suppliers TO authenticated;
GRANT ALL ON public.fin_suppliers TO service_role;
ALTER TABLE public.fin_suppliers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_suppliers finance" ON public.fin_suppliers;
CREATE POLICY "fin_suppliers finance" ON public.fin_suppliers FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));
INSERT INTO public.fin_suppliers (name, name_ar) VALUES
  ('El Badrawy', 'البدراوي'), ('Cloudy', 'كلاودي'), ('Hegazy', 'حجازي')
ON CONFLICT (name) DO NOTHING;

-- 2. Purchase invoices (extend fin_purchases) -----------------------------------
ALTER TABLE public.fin_purchases
  ADD COLUMN IF NOT EXISTS supplier_id uuid REFERENCES public.fin_suppliers(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS invoice_number text,
  ADD COLUMN IF NOT EXISTS subtotal numeric(14,2),
  ADD COLUMN IF NOT EXISTS discount_total numeric(14,2),
  ADD COLUMN IF NOT EXISTS tax_total numeric(14,2),
  ADD COLUMN IF NOT EXISTS payment_terms text,
  ADD COLUMN IF NOT EXISTS attachment_path text,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS extraction jsonb,
  ADD COLUMN IF NOT EXISTS posted_at timestamptz;
ALTER TABLE public.fin_purchases DROP CONSTRAINT IF EXISTS fin_purchases_status_check;
ALTER TABLE public.fin_purchases ADD CONSTRAINT fin_purchases_status_check CHECK (status IN ('draft','open','cancelled'));
CREATE UNIQUE INDEX IF NOT EXISTS fin_purchases_invoice_unique
  ON public.fin_purchases(supplier_id, lower(invoice_number))
  WHERE invoice_number IS NOT NULL AND status <> 'cancelled';
GRANT DELETE ON public.fin_purchases TO authenticated;

CREATE TABLE IF NOT EXISTS public.fin_purchase_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_id uuid NOT NULL REFERENCES public.fin_purchases(id) ON DELETE CASCADE,
  line_no integer,
  supplier_description text,
  sku text,
  inventory_item_id text,
  shopify_variant_id text,
  product_type text,
  size text,
  color text,
  quantity numeric(14,3) NOT NULL DEFAULT 0,
  unit_cost numeric(14,4),
  discount numeric(14,2) NOT NULL DEFAULT 0,
  tax numeric(14,2) NOT NULL DEFAULT 0,
  line_total numeric(14,2),
  match_status text NOT NULL DEFAULT 'unmatched' CHECK (match_status IN ('matched','ambiguous','unmatched','approved')),
  match_candidates jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fin_purchase_lines_purchase_idx ON public.fin_purchase_lines(purchase_id);
CREATE INDEX IF NOT EXISTS fin_purchase_lines_sku_idx ON public.fin_purchase_lines(sku);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_purchase_lines TO authenticated;
GRANT ALL ON public.fin_purchase_lines TO service_role;
ALTER TABLE public.fin_purchase_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_purchase_lines finance" ON public.fin_purchase_lines;
CREATE POLICY "fin_purchase_lines finance" ON public.fin_purchase_lines FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

-- Remembered supplier product names -> SKU (approved by the owner).
CREATE TABLE IF NOT EXISTS public.fin_supplier_sku_map (
  supplier_id uuid NOT NULL REFERENCES public.fin_suppliers(id) ON DELETE CASCADE,
  supplier_key text NOT NULL,
  sku text NOT NULL,
  inventory_item_id text,
  approved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (supplier_id, supplier_key)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_supplier_sku_map TO authenticated;
GRANT ALL ON public.fin_supplier_sku_map TO service_role;
ALTER TABLE public.fin_supplier_sku_map ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_supplier_sku_map finance" ON public.fin_supplier_sku_map;
CREATE POLICY "fin_supplier_sku_map finance" ON public.fin_supplier_sku_map FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

-- 3. Payments, cheques, allocations, credit notes --------------------------------
ALTER TABLE public.fin_cash_transactions ADD COLUMN IF NOT EXISTS supplier_payment_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS fin_cash_txn_supplier_payment_key
  ON public.fin_cash_transactions(supplier_payment_id) WHERE supplier_payment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.fin_supplier_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id uuid NOT NULL REFERENCES public.fin_suppliers(id) ON DELETE RESTRICT,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  method text NOT NULL DEFAULT 'bank' CHECK (method IN ('cash','bank','instapay','cheque','other')),
  status text NOT NULL DEFAULT 'paid' CHECK (status IN ('scheduled','paid','bounced','cancelled')),
  payment_date date,            -- date paid / cheque cleared
  due_date date,                -- cheque due date or scheduled transfer date
  issue_date date,              -- cheque issue date
  cheque_number text,
  bank text,
  account_id uuid REFERENCES public.fin_accounts(id) ON DELETE RESTRICT,
  reference text,
  notes text,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fin_supplier_payments_dates CHECK (status <> 'paid' OR payment_date IS NOT NULL),
  CONSTRAINT fin_supplier_payments_sched CHECK (status <> 'scheduled' OR due_date IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS fin_supplier_payments_supplier_idx ON public.fin_supplier_payments(supplier_id);
GRANT SELECT, INSERT, UPDATE ON public.fin_supplier_payments TO authenticated;
GRANT ALL ON public.fin_supplier_payments TO service_role;
ALTER TABLE public.fin_supplier_payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_supplier_payments finance" ON public.fin_supplier_payments;
CREATE POLICY "fin_supplier_payments finance" ON public.fin_supplier_payments FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

CREATE TABLE IF NOT EXISTS public.fin_payment_allocations (
  payment_id uuid NOT NULL REFERENCES public.fin_supplier_payments(id) ON DELETE CASCADE,
  purchase_id uuid NOT NULL REFERENCES public.fin_purchases(id) ON DELETE RESTRICT,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (payment_id, purchase_id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_payment_allocations TO authenticated;
GRANT ALL ON public.fin_payment_allocations TO service_role;
ALTER TABLE public.fin_payment_allocations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_payment_allocations finance" ON public.fin_payment_allocations;
CREATE POLICY "fin_payment_allocations finance" ON public.fin_payment_allocations FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

CREATE TABLE IF NOT EXISTS public.fin_supplier_credits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id uuid NOT NULL REFERENCES public.fin_suppliers(id) ON DELETE RESTRICT,
  purchase_id uuid REFERENCES public.fin_purchases(id) ON DELETE RESTRICT,
  credit_date date NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  kind text NOT NULL DEFAULT 'credit_note' CHECK (kind IN ('credit_note','purchase_return')),
  reference text,
  reason text,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_supplier_credits TO authenticated;
GRANT ALL ON public.fin_supplier_credits TO service_role;
ALTER TABLE public.fin_supplier_credits ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_supplier_credits finance" ON public.fin_supplier_credits;
CREATE POLICY "fin_supplier_credits finance" ON public.fin_supplier_credits FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

-- A paid supplier payment taken from a recorded account is also a cash movement
-- (once). If it stops being paid (bounced/cancelled), that movement is ignored.
CREATE OR REPLACE FUNCTION public.fin_sync_supplier_payment_cash()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $fn$
BEGIN
  IF NEW.status = 'paid' AND NEW.account_id IS NOT NULL THEN
    INSERT INTO public.fin_cash_transactions (account_id, txn_date, amount, category, description, counterparty, source, status, supplier_payment_id)
    SELECT NEW.account_id, NEW.payment_date, -NEW.amount, 'supplier_payment',
           coalesce(NEW.method || coalesce(' #' || NEW.cheque_number, ''), 'supplier payment'),
           (SELECT name FROM public.fin_suppliers WHERE id = NEW.supplier_id), 'manual', 'matched', NEW.id
    ON CONFLICT (supplier_payment_id) WHERE supplier_payment_id IS NOT NULL
    DO UPDATE SET account_id = EXCLUDED.account_id, txn_date = EXCLUDED.txn_date, amount = EXCLUDED.amount, status = 'matched';
  ELSE
    UPDATE public.fin_cash_transactions SET status = 'ignored' WHERE supplier_payment_id = NEW.id;
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS fin_supplier_payment_cash ON public.fin_supplier_payments;
CREATE TRIGGER fin_supplier_payment_cash AFTER INSERT OR UPDATE ON public.fin_supplier_payments
  FOR EACH ROW EXECUTE FUNCTION public.fin_sync_supplier_payment_cash();

-- 4. Physical receipts (separate from invoice and payment) ---------------------
CREATE TABLE IF NOT EXISTS public.fin_inventory_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_id uuid NOT NULL REFERENCES public.fin_purchases(id) ON DELETE RESTRICT,
  receipt_date date NOT NULL,
  status text NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','pushed','partially_pushed','cancelled')),
  update_costs boolean NOT NULL DEFAULT false,
  notes text,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.fin_inventory_receipts TO authenticated;
GRANT ALL ON public.fin_inventory_receipts TO service_role;
ALTER TABLE public.fin_inventory_receipts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_inventory_receipts finance" ON public.fin_inventory_receipts;
CREATE POLICY "fin_inventory_receipts finance" ON public.fin_inventory_receipts FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

CREATE TABLE IF NOT EXISTS public.fin_inventory_receipt_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL REFERENCES public.fin_inventory_receipts(id) ON DELETE CASCADE,
  purchase_line_id uuid NOT NULL REFERENCES public.fin_purchase_lines(id) ON DELETE RESTRICT,
  sku text NOT NULL,
  inventory_item_id text,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit_cost numeric(14,4),
  shopify_status text NOT NULL DEFAULT 'pending' CHECK (shopify_status IN ('pending','adjusted','failed','skipped')),
  shopify_adjusted_at timestamptz,
  shopify_error text
);
GRANT SELECT, INSERT, UPDATE ON public.fin_inventory_receipt_lines TO authenticated;
GRANT ALL ON public.fin_inventory_receipt_lines TO service_role;
ALTER TABLE public.fin_inventory_receipt_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_inventory_receipt_lines finance" ON public.fin_inventory_receipt_lines;
CREATE POLICY "fin_inventory_receipt_lines finance" ON public.fin_inventory_receipt_lines FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

-- 5. Invoice attachments (private bucket, finance only) -------------------------
INSERT INTO storage.buckets (id, name, public) VALUES ('supplier-invoices', 'supplier-invoices', false)
ON CONFLICT (id) DO NOTHING;
DROP POLICY IF EXISTS "supplier invoices finance read" ON storage.objects;
CREATE POLICY "supplier invoices finance read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'supplier-invoices' AND public.can_finance(auth.uid()));
DROP POLICY IF EXISTS "supplier invoices finance write" ON storage.objects;
CREATE POLICY "supplier invoices finance write" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'supplier-invoices' AND public.can_finance(auth.uid()));

-- 6. Read models -----------------------------------------------------------------
-- Open amount per posted invoice after allocations and linked credits, then FIFO
-- with each supplier's unallocated payments/credits (oldest due first). The opening
-- balance is treated as the oldest item.
CREATE OR REPLACE VIEW public.fin_supplier_open_items
WITH (security_invoker = true) AS
WITH items AS (
  SELECT s.id AS supplier_id, NULL::uuid AS purchase_id, 'opening'::text AS kind, NULL::text AS invoice_number,
         s.opening_date AS doc_date, NULL::date AS due_date, s.opening_balance AS amount, 0::numeric AS allocated
  FROM public.fin_suppliers s WHERE s.opening_balance IS NOT NULL AND s.opening_balance > 0
  UNION ALL
  SELECT p.supplier_id, p.id, 'invoice', p.invoice_number, p.purchase_date, coalesce(p.due_date, p.purchase_date), p.amount,
         coalesce((SELECT sum(a.amount) FROM public.fin_payment_allocations a JOIN public.fin_supplier_payments sp ON sp.id = a.payment_id
                   WHERE a.purchase_id = p.id AND sp.status IN ('paid','scheduled')), 0)
         + coalesce((SELECT sum(c.amount) FROM public.fin_supplier_credits c WHERE c.purchase_id = p.id), 0)
  FROM public.fin_purchases p WHERE p.status = 'open' AND p.supplier_id IS NOT NULL
),
pool AS (
  SELECT s.id AS supplier_id,
    coalesce((SELECT sum(sp.amount - coalesce(al.amt, 0)) FROM public.fin_supplier_payments sp
                LEFT JOIN (SELECT payment_id, sum(amount) AS amt FROM public.fin_payment_allocations GROUP BY payment_id) al ON al.payment_id = sp.id
                WHERE sp.supplier_id = s.id AND sp.status IN ('paid','scheduled')), 0)
    + coalesce((SELECT sum(c.amount) FROM public.fin_supplier_credits c WHERE c.supplier_id = s.id AND c.purchase_id IS NULL), 0) AS unallocated
  FROM public.fin_suppliers s
),
ordered AS (
  SELECT i.*, greatest(i.amount - i.allocated, 0) AS open_before_pool,
         sum(greatest(i.amount - i.allocated, 0)) OVER (PARTITION BY i.supplier_id ORDER BY i.due_date NULLS FIRST, i.doc_date NULLS FIRST, i.purchase_id NULLS FIRST
                                                     ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum
  FROM items i
)
SELECT o.supplier_id, s.name AS supplier, o.purchase_id, o.kind, o.invoice_number, o.doc_date, o.due_date, o.amount,
       greatest(0, least(o.open_before_pool, o.cum - coalesce(p.unallocated, 0))) AS open_amount
FROM ordered o JOIN public.fin_suppliers s ON s.id = o.supplier_id LEFT JOIN pool p ON p.supplier_id = o.supplier_id;
REVOKE ALL ON public.fin_supplier_open_items FROM anon;
GRANT SELECT ON public.fin_supplier_open_items TO authenticated, service_role;

-- Cash obligations: open invoice amounts by due date + scheduled payments/cheques by due date.
CREATE OR REPLACE VIEW public.fin_supplier_obligations
WITH (security_invoker = true) AS
  SELECT supplier_id, supplier, kind, purchase_id AS ref_id, invoice_number AS ref, due_date, open_amount AS amount
  FROM public.fin_supplier_open_items WHERE open_amount > 0.5
UNION ALL
  SELECT sp.supplier_id, s.name, CASE WHEN sp.method = 'cheque' THEN 'cheque' ELSE 'scheduled_payment' END, sp.id,
         coalesce(sp.cheque_number, sp.reference), sp.due_date, sp.amount
  FROM public.fin_supplier_payments sp JOIN public.fin_suppliers s ON s.id = sp.supplier_id
  WHERE sp.status = 'scheduled';
REVOKE ALL ON public.fin_supplier_obligations FROM anon;
GRANT SELECT ON public.fin_supplier_obligations TO authenticated, service_role;

-- Payables used by the cash position (same columns as before + kind, supplier_id).
CREATE OR REPLACE VIEW public.fin_payables
WITH (security_invoker = true) AS
SELECT o.ref_id AS purchase_id, o.supplier, NULL::date AS purchase_date, o.due_date, o.amount::numeric(14,2) AS amount,
       0::numeric AS paid, o.amount::numeric AS outstanding, o.kind, o.supplier_id
FROM public.fin_supplier_obligations o
UNION ALL
-- legacy purchases saved before suppliers existed (no supplier_id): unchanged rule
SELECT p.id, p.supplier, p.purchase_date, p.due_date, p.amount,
       coalesce(-sum(t.amount), 0), p.amount + coalesce(sum(t.amount), 0), 'invoice', NULL::uuid
FROM public.fin_purchases p
LEFT JOIN public.fin_cash_transactions t ON t.purchase_id = p.id AND t.status = 'matched'
WHERE p.status = 'open' AND p.supplier_id IS NULL
GROUP BY p.id
HAVING p.amount + coalesce(sum(t.amount), 0) > 0.5;
REVOKE ALL ON public.fin_payables FROM anon;
GRANT SELECT ON public.fin_payables TO authenticated, service_role;

-- Balance per supplier. opening_recorded = false means the opening balance is unknown.
CREATE OR REPLACE VIEW public.fin_supplier_balances
WITH (security_invoker = true) AS
SELECT s.id AS supplier_id, s.name, s.name_ar, s.active,
  s.opening_balance, (s.opening_balance IS NOT NULL) AS opening_recorded,
  coalesce((SELECT sum(amount) FROM public.fin_purchases p WHERE p.supplier_id = s.id AND p.status = 'open'), 0) AS invoices,
  coalesce((SELECT sum(amount) FROM public.fin_supplier_credits c WHERE c.supplier_id = s.id), 0) AS credits,
  coalesce((SELECT sum(amount) FROM public.fin_supplier_payments sp WHERE sp.supplier_id = s.id AND sp.status = 'paid'), 0) AS paid,
  coalesce((SELECT sum(amount) FROM public.fin_supplier_payments sp WHERE sp.supplier_id = s.id AND sp.status = 'scheduled'), 0) AS cheques_and_scheduled,
  coalesce(s.opening_balance, 0)
    + coalesce((SELECT sum(amount) FROM public.fin_purchases p WHERE p.supplier_id = s.id AND p.status = 'open'), 0)
    - coalesce((SELECT sum(amount) FROM public.fin_supplier_credits c WHERE c.supplier_id = s.id), 0)
    - coalesce((SELECT sum(amount) FROM public.fin_supplier_payments sp WHERE sp.supplier_id = s.id AND sp.status IN ('paid','scheduled')), 0) AS balance_owed,
  coalesce((SELECT sum(amount) FROM public.fin_supplier_obligations o WHERE o.supplier_id = s.id), 0) AS cash_obligations,
  coalesce((SELECT sum(amount) FROM public.fin_supplier_obligations o WHERE o.supplier_id = s.id AND o.due_date < current_date), 0) AS overdue,
  (SELECT min(due_date) FROM public.fin_supplier_obligations o WHERE o.supplier_id = s.id AND o.due_date >= current_date) AS next_due
FROM public.fin_suppliers s;
REVOKE ALL ON public.fin_supplier_balances FROM anon;
GRANT SELECT ON public.fin_supplier_balances TO authenticated, service_role;

-- Full supplier statement with running balance.
CREATE OR REPLACE VIEW public.fin_supplier_statement
WITH (security_invoker = true) AS
WITH e AS (
  SELECT s.id AS supplier_id, s.opening_date AS entry_date, 0 AS seq, 'opening'::text AS kind, NULL::text AS ref, s.opening_balance AS debit, 0::numeric AS credit, NULL::text AS status
  FROM public.fin_suppliers s WHERE s.opening_balance IS NOT NULL
  UNION ALL SELECT p.supplier_id, p.purchase_date, 1, 'invoice', p.invoice_number, p.amount, 0, NULL FROM public.fin_purchases p WHERE p.status = 'open' AND p.supplier_id IS NOT NULL
  UNION ALL SELECT c.supplier_id, c.credit_date, 2, c.kind, c.reference, 0, c.amount, NULL FROM public.fin_supplier_credits c
  UNION ALL SELECT sp.supplier_id, coalesce(sp.payment_date, sp.issue_date, sp.due_date), 3, CASE WHEN sp.method = 'cheque' THEN 'cheque' ELSE 'payment' END,
                   coalesce(sp.cheque_number, sp.reference), 0, sp.amount, sp.status
            FROM public.fin_supplier_payments sp WHERE sp.status IN ('paid','scheduled')
)
SELECT e.*, sum(e.debit - e.credit) OVER (PARTITION BY e.supplier_id ORDER BY e.entry_date NULLS FIRST, e.seq ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS running_balance
FROM e;
REVOKE ALL ON public.fin_supplier_statement FROM anon;
GRANT SELECT ON public.fin_supplier_statement TO authenticated, service_role;

-- Purchase cost history per SKU (posted invoices), with change vs previous purchase.
CREATE OR REPLACE VIEW public.fin_purchase_cost_history
WITH (security_invoker = true) AS
SELECT l.sku, p.purchase_date, s.name AS supplier, p.invoice_number, l.quantity,
  CASE WHEN l.quantity > 0 AND l.line_total IS NOT NULL THEN round(l.line_total / l.quantity, 2) ELSE l.unit_cost END AS unit_cost,
  lag(CASE WHEN l.quantity > 0 AND l.line_total IS NOT NULL THEN round(l.line_total / l.quantity, 2) ELSE l.unit_cost END)
    OVER (PARTITION BY l.sku ORDER BY p.purchase_date, p.created_at) AS previous_unit_cost
FROM public.fin_purchase_lines l
JOIN public.fin_purchases p ON p.id = l.purchase_id
LEFT JOIN public.fin_suppliers s ON s.id = p.supplier_id
WHERE p.status = 'open' AND l.sku IS NOT NULL;
REVOKE ALL ON public.fin_purchase_cost_history FROM anon;
GRANT SELECT ON public.fin_purchase_cost_history TO authenticated, service_role;

-- Received quantity per invoice line.
CREATE OR REPLACE VIEW public.fin_purchase_line_receipts
WITH (security_invoker = true) AS
SELECT l.id AS purchase_line_id, l.purchase_id, l.sku, l.quantity AS invoiced,
  coalesce((SELECT sum(rl.quantity) FROM public.fin_inventory_receipt_lines rl JOIN public.fin_inventory_receipts r ON r.id = rl.receipt_id
            WHERE rl.purchase_line_id = l.id AND r.status <> 'cancelled'), 0) AS received
FROM public.fin_purchase_lines l;
REVOKE ALL ON public.fin_purchase_line_receipts FROM anon;
GRANT SELECT ON public.fin_purchase_line_receipts TO authenticated, service_role;

-- Deterministic reminders (no AI): due within 7 days or overdue.
CREATE OR REPLACE FUNCTION public.fin_supplier_reminders()
RETURNS TABLE (due_date date, supplier text, kind text, ref text, amount numeric, days_left integer, level text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  SELECT o.due_date, o.supplier, o.kind, o.ref, o.amount, (o.due_date - current_date)::int,
         CASE WHEN o.due_date < current_date THEN 'overdue' WHEN o.due_date <= current_date + 3 THEN 'due_soon' ELSE 'upcoming' END
  FROM public.fin_supplier_obligations o
  WHERE o.due_date IS NOT NULL AND o.due_date <= current_date + 7
  ORDER BY o.due_date;
$fn$;
REVOKE ALL ON FUNCTION public.fin_supplier_reminders() FROM PUBLIC;
DO $$ BEGIN
  GRANT EXECUTE ON FUNCTION public.fin_supplier_reminders() TO authenticated, service_role;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

NOTIFY pgrst, 'reload schema';
