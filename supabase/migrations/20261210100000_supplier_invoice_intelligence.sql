-- Supplier invoice intelligence (owner request 2026-12-09):
-- * fin_supplier_size_rules: owner-approved conversion of a supplier's product + size to
--   one verified Mansouj SKU (e.g. Cloudy microfiber 250×270 = our 240×260). Applied
--   deterministically before matching; the SKU must still exist once in live inventory.
-- * fin_supplier_approved_prices: the owner-approved unit cost per supplier and SKU. Used
--   only to FLAG differences on new invoices; never applied silently.
-- Rows are written only after the owner approves (AI CFO propose_* action or Suppliers UI).

CREATE TABLE IF NOT EXISTS public.fin_supplier_size_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id uuid NOT NULL REFERENCES public.fin_suppliers(id) ON DELETE CASCADE,
  product_keyword text NOT NULL,
  from_size text,
  to_size text,
  sku text NOT NULL,
  note text,
  active boolean NOT NULL DEFAULT true,
  approved_at timestamptz NOT NULL DEFAULT now(),
  cfo_action_id uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS fin_supplier_size_rules_key
  ON public.fin_supplier_size_rules(supplier_id, lower(product_keyword), coalesce(from_size, '*'))
  WHERE active;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_supplier_size_rules TO authenticated;
GRANT ALL ON public.fin_supplier_size_rules TO service_role;
ALTER TABLE public.fin_supplier_size_rules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_supplier_size_rules finance" ON public.fin_supplier_size_rules;
CREATE POLICY "fin_supplier_size_rules finance" ON public.fin_supplier_size_rules FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

CREATE TABLE IF NOT EXISTS public.fin_supplier_approved_prices (
  supplier_id uuid NOT NULL REFERENCES public.fin_suppliers(id) ON DELETE CASCADE,
  sku text NOT NULL,
  unit_cost numeric(14,4) NOT NULL CHECK (unit_cost > 0),
  note text,
  approved_at timestamptz NOT NULL DEFAULT now(),
  cfo_action_id uuid,
  PRIMARY KEY (supplier_id, sku)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_supplier_approved_prices TO authenticated;
GRANT ALL ON public.fin_supplier_approved_prices TO service_role;
ALTER TABLE public.fin_supplier_approved_prices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_supplier_approved_prices finance" ON public.fin_supplier_approved_prices;
CREATE POLICY "fin_supplier_approved_prices finance" ON public.fin_supplier_approved_prices FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

-- Owner-approved Cloudy rules (2026-12-08/09). Mansouj sells feather duvets only in 240×260.
INSERT INTO public.fin_supplier_size_rules (supplier_id, product_keyword, from_size, to_size, sku, note)
SELECT s.id, v.kw, v.fs, v.ts, v.sku, 'owner approved 2026-12-09'
FROM public.fin_suppliers s
CROSS JOIN (VALUES
  ('ميكروفايبر', '240x260', '240x260', 'Duvet-240'),
  ('ميكروفايبر', '250x270', '240x260', 'Duvet-240'),
  ('ميكروفايبر', '230x250', '220x240', 'Duvet-220'),
  ('ميكروفايبر', '190x250', '180x240', 'Duvet-180'),
  ('microfiber', '240x260', '240x260', 'Duvet-240'),
  ('microfiber', '250x270', '240x260', 'Duvet-240'),
  ('microfiber', '230x250', '220x240', 'Duvet-220'),
  ('microfiber', '190x250', '180x240', 'Duvet-180'),
  ('ريش', NULL, '240x260', 'Duvet-F240'),
  ('feather', NULL, '240x260', 'Duvet-F240')
) AS v(kw, fs, ts, sku)
WHERE s.name = 'Cloudy'
ON CONFLICT DO NOTHING;

INSERT INTO public.fin_supplier_approved_prices (supplier_id, sku, unit_cost, note)
SELECT s.id, 'Duvet-240', 3097, 'owner approved 2026-12-09 (large microfiber duvet)'
FROM public.fin_suppliers s WHERE s.name = 'Cloudy'
ON CONFLICT (supplier_id, sku) DO NOTHING;

NOTIFY pgrst, 'reload schema';
