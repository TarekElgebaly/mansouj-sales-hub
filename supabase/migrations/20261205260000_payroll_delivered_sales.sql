-- Owner rule (2026-12-05): Karim's 3.5% is on sales the customers actually received.
-- Base for month M = orders placed in month M-1 that were delivered (status Delivered,
-- or archived in Shopify = delivered and paid), excluding cancelled orders, minus any
-- refunds on those orders (returns are not counted). Orders still New/Shipped are not
-- counted until they are delivered.

ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_pay_basis_check;
ALTER TABLE public.employees ADD CONSTRAINT employees_pay_basis_check
  CHECK (pay_basis IN ('fixed','pct_prev_month_net_sales','pct_prev_month_delivered_sales'));
UPDATE public.employees SET pay_basis = 'pct_prev_month_delivered_sales'
WHERE id = '2ea5c8a2-8043-499e-b98f-4b8129ab70e3';

CREATE OR REPLACE FUNCTION public.fin_delivered_sales(p_from date, p_to date)
RETURNS numeric LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  SELECT coalesce(sum(greatest(f.gross_sales - coalesce(r.refunded, 0), 0)), 0)
  FROM public.fin_order_facts f
  JOIN public.orders o ON o.id = f.order_id
  LEFT JOIN (SELECT order_id, sum(amount_refunded) AS refunded FROM public.order_refunds GROUP BY order_id) r ON r.order_id = f.order_id
  WHERE f.order_date BETWEEN p_from AND p_to
    AND NOT f.is_cancelled
    AND (o.order_status = 'Delivered' OR coalesce(o.is_shopify_archived, false))
    AND coalesce(o.refund_status, 'none') <> 'full';
$fn$;
REVOKE ALL ON FUNCTION public.fin_delivered_sales(date, date) FROM PUBLIC;
DO $$ BEGIN
  GRANT EXECUTE ON FUNCTION public.fin_delivered_sales(date, date) TO authenticated, service_role;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.fin_payroll_month(p_month date)
RETURNS TABLE (employee_id uuid, name text, role text, sort_order integer, pay_basis text, pay_rate numeric,
               basis_month date, basis_net_sales numeric, amount numeric)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  WITH m AS (SELECT date_trunc('month', p_month)::date AS start),
  prev AS (SELECT (start - interval '1 month')::date AS start, (start - 1) AS stop FROM m),
  b AS (SELECT prev.start, public.fin_net_sales(prev.start, prev.stop) AS net,
               public.fin_delivered_sales(prev.start, prev.stop) AS delivered FROM prev)
  SELECT e.id, e.name, e.role, e.sort_order, e.pay_basis, e.pay_rate,
         CASE WHEN e.pay_basis <> 'fixed' THEN b.start END,
         CASE e.pay_basis WHEN 'pct_prev_month_net_sales' THEN round(b.net, 2)
                          WHEN 'pct_prev_month_delivered_sales' THEN round(b.delivered, 2) END,
         CASE e.pay_basis
           WHEN 'pct_prev_month_net_sales' THEN round(greatest(b.net, 0) * coalesce(e.pay_rate, 0), 2)
           WHEN 'pct_prev_month_delivered_sales' THEN round(greatest(b.delivered, 0) * coalesce(e.pay_rate, 0), 2)
           ELSE e.monthly_salary END
  FROM public.employees e, b
  WHERE e.active
  ORDER BY e.sort_order NULLS LAST, e.created_at;
$fn$;

NOTIFY pgrst, 'reload schema';
