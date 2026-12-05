-- Kashier settlement rules (owner, 2026-12-05):
-- * Money arrives 2 business days after the order (Cairo date). Friday, Saturday
--   and official holidays (fin_holidays, entered by the owner) are not business days.
-- * Fee per order: 2.2% of the full amount the customer paid, plus 14% VAT on that fee.
-- * Each settlement day Kashier sends ONE transfer and deducts 5 EGP from it.

CREATE TABLE IF NOT EXISTS public.fin_holidays (
  holiday_date date PRIMARY KEY,
  name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.fin_holidays TO authenticated;
GRANT ALL ON public.fin_holidays TO service_role;
ALTER TABLE public.fin_holidays ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_holidays finance" ON public.fin_holidays;
CREATE POLICY "fin_holidays finance" ON public.fin_holidays FOR ALL TO authenticated
  USING (public.can_finance(auth.uid())) WITH CHECK (public.can_finance(auth.uid()));

-- n-th business day after d (Fri/Sat and fin_holidays skipped).
CREATE OR REPLACE FUNCTION public.fin_add_business_days(d date, n integer)
RETURNS date LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  SELECT day FROM (
    SELECT d + i AS day, row_number() OVER (ORDER BY i) AS k
    FROM generate_series(1, 40) AS i
    WHERE extract(isodow FROM d + i) NOT IN (5, 6)
      AND NOT EXISTS (SELECT 1 FROM public.fin_holidays h WHERE h.holiday_date = d + i)
  ) b WHERE k = n;
$fn$;

-- One row per Kashier order: amount paid, fee, VAT, net and expected payout date.
CREATE OR REPLACE VIEW public.fin_kashier_orders
WITH (security_invoker = true) AS
SELECT o.id AS order_id, o.order_number,
  (o.shopify_created_at AT TIME ZONE 'Africa/Cairo')::date AS paid_date,
  public.fin_add_business_days((o.shopify_created_at AT TIME ZONE 'Africa/Cairo')::date, 2) AS expected_payout_date,
  coalesce(o.original_total_price, o.total_selling_price, 0) AS amount_paid,
  round(coalesce(o.original_total_price, o.total_selling_price, 0) * 0.022, 2) AS fee,
  round(round(coalesce(o.original_total_price, o.total_selling_price, 0) * 0.022, 2) * 0.14, 2) AS fee_vat,
  coalesce(o.original_total_price, o.total_selling_price, 0)
    - round(coalesce(o.original_total_price, o.total_selling_price, 0) * 0.022, 2)
    - round(round(coalesce(o.original_total_price, o.total_selling_price, 0) * 0.022, 2) * 0.14, 2) AS net,
  o.order_status, o.refund_status
FROM public.orders o
WHERE lower(coalesce(o.payment_gateway, '')) LIKE '%kashier%'
  AND o.order_status <> 'Cancelled'
  AND coalesce(o.original_total_price, o.total_selling_price, 0) > 0;
REVOKE ALL ON public.fin_kashier_orders FROM anon;
GRANT SELECT ON public.fin_kashier_orders TO authenticated, service_role;

-- One row per expected payout day: expected transfer vs money actually recorded
-- that day on Kashier accounts (or as kashier_settlement).
CREATE OR REPLACE VIEW public.fin_kashier_settlements
WITH (security_invoker = true) AS
WITH exp AS (
  SELECT expected_payout_date AS payout_date, count(*) AS orders, sum(amount_paid) AS gross,
         sum(fee) AS fees, sum(fee_vat) AS fee_vat, sum(net) AS net_orders
  FROM public.fin_kashier_orders GROUP BY 1
),
act AS (
  SELECT t.txn_date AS payout_date, sum(t.amount) AS received, count(*) AS transfers
  FROM public.fin_cash_transactions t LEFT JOIN public.fin_accounts a ON a.id = t.account_id
  WHERE t.status <> 'ignored' AND t.amount > 0 AND (t.category = 'kashier_settlement' OR a.kind = 'kashier')
  GROUP BY 1
)
SELECT coalesce(e.payout_date, a.payout_date) AS payout_date,
  coalesce(e.orders, 0) AS orders, coalesce(e.gross, 0) AS gross, coalesce(e.fees, 0) AS fees,
  coalesce(e.fee_vat, 0) AS fee_vat,
  CASE WHEN e.orders > 0 THEN 5 ELSE 0 END AS transfer_fee,
  coalesce(e.net_orders, 0) - CASE WHEN e.orders > 0 THEN 5 ELSE 0 END AS expected_transfer,
  a.received,
  CASE WHEN a.received IS NULL THEN NULL
       ELSE round(a.received - (coalesce(e.net_orders, 0) - CASE WHEN e.orders > 0 THEN 5 ELSE 0 END), 2) END AS difference,
  CASE WHEN a.received IS NULL AND coalesce(e.payout_date, a.payout_date) > current_date THEN 'upcoming'
       WHEN a.received IS NULL THEN 'not_recorded'
       WHEN abs(a.received - (coalesce(e.net_orders, 0) - CASE WHEN e.orders > 0 THEN 5 ELSE 0 END)) < 1 THEN 'matched'
       ELSE 'difference' END AS status
FROM exp e FULL JOIN act a ON a.payout_date = e.payout_date;
REVOKE ALL ON public.fin_kashier_settlements FROM anon;
GRANT SELECT ON public.fin_kashier_settlements TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.fin_add_business_days(date, integer) FROM PUBLIC;
DO $$ BEGIN
  GRANT EXECUTE ON FUNCTION public.fin_add_business_days(date, integer) TO authenticated, service_role;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;
NOTIFY pgrst, 'reload schema';
