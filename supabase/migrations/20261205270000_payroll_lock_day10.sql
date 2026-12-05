-- Owner rule (2026-12-05): Karim's variable salary for month M is locked on day 10 of M.
-- Until the end of day 10 (Cairo) the figure is refreshed (every 30 min by the existing
-- order-sync App Workflow); from day 11 it is final and no longer changes, even if
-- more orders of month M-1 are delivered later. Applies from December 2026.

CREATE TABLE IF NOT EXISTS public.fin_payroll_snapshots (
  month date NOT NULL,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  basis_month date,
  basis_amount numeric(14,2),
  amount numeric(14,2) NOT NULL,
  final boolean NOT NULL DEFAULT false,
  taken_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (month, employee_id)
);
GRANT SELECT ON public.fin_payroll_snapshots TO authenticated;
GRANT ALL ON public.fin_payroll_snapshots TO service_role;
ALTER TABLE public.fin_payroll_snapshots ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "fin_payroll_snapshots finance read" ON public.fin_payroll_snapshots;
CREATE POLICY "fin_payroll_snapshots finance read" ON public.fin_payroll_snapshots FOR SELECT TO authenticated
  USING (public.can_finance(auth.uid()));

-- Live (unlocked) computation, previously fin_payroll_month.
CREATE OR REPLACE FUNCTION public.fin_payroll_month_live(p_month date)
RETURNS TABLE (employee_id uuid, basis_month date, basis_amount numeric, amount numeric)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  WITH m AS (SELECT date_trunc('month', p_month)::date AS start),
  prev AS (SELECT (start - interval '1 month')::date AS start, (start - 1) AS stop FROM m),
  b AS (SELECT prev.start, public.fin_net_sales(prev.start, prev.stop) AS net,
               public.fin_delivered_sales(prev.start, prev.stop) AS delivered FROM prev)
  SELECT e.id,
         CASE WHEN e.pay_basis <> 'fixed' THEN b.start END,
         CASE e.pay_basis WHEN 'pct_prev_month_net_sales' THEN round(b.net, 2)
                          WHEN 'pct_prev_month_delivered_sales' THEN round(b.delivered, 2) END,
         CASE e.pay_basis
           WHEN 'pct_prev_month_net_sales' THEN round(greatest(b.net, 0) * coalesce(e.pay_rate, 0), 2)
           WHEN 'pct_prev_month_delivered_sales' THEN round(greatest(b.delivered, 0) * coalesce(e.pay_rate, 0), 2)
           ELSE e.monthly_salary END
  FROM public.employees e, b
  WHERE e.active;
$fn$;

DROP FUNCTION IF EXISTS public.fin_payroll_month(date);
CREATE FUNCTION public.fin_payroll_month(p_month date)
RETURNS TABLE (employee_id uuid, name text, role text, sort_order integer, pay_basis text, pay_rate numeric,
               basis_month date, basis_net_sales numeric, amount numeric, locked boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $fn$
  SELECT e.id, e.name, e.role, e.sort_order, e.pay_basis, e.pay_rate,
         coalesce(s.basis_month, l.basis_month),
         coalesce(s.basis_amount, l.basis_amount),
         CASE WHEN e.pay_basis <> 'fixed' AND s.employee_id IS NOT NULL THEN s.amount ELSE l.amount END,
         coalesce(e.pay_basis <> 'fixed' AND s.final, false)
  FROM public.employees e
  JOIN public.fin_payroll_month_live(p_month) l ON l.employee_id = e.id
  LEFT JOIN public.fin_payroll_snapshots s ON s.employee_id = e.id AND s.month = date_trunc('month', p_month)::date
  ORDER BY e.sort_order NULLS LAST, e.created_at;
$fn$;

-- Called by the scheduled order sync (service role). Refreshes the current month's
-- variable salaries until day 10 (Cairo) and finalizes them from day 11.
CREATE OR REPLACE FUNCTION public.fin_payroll_snapshot()
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $fn$
DECLARE
  today date := (now() AT TIME ZONE 'Africa/Cairo')::date;
  m date := date_trunc('month', today)::date;
  n int := 0;
BEGIN
  IF m < DATE '2026-12-01' THEN RETURN jsonb_build_object('skipped', true); END IF;
  -- earlier months: whatever was snapshotted is final
  UPDATE public.fin_payroll_snapshots SET final = true WHERE month < m AND NOT final;
  INSERT INTO public.fin_payroll_snapshots (month, employee_id, basis_month, basis_amount, amount, final, taken_at)
  SELECT m, l.employee_id, l.basis_month, l.basis_amount, l.amount, extract(day FROM today) > 10, now()
  FROM public.fin_payroll_month_live(m) l
  JOIN public.employees e ON e.id = l.employee_id AND e.pay_basis <> 'fixed'
  ON CONFLICT (month, employee_id) DO UPDATE
    SET basis_month = EXCLUDED.basis_month, basis_amount = EXCLUDED.basis_amount, amount = EXCLUDED.amount,
        final = EXCLUDED.final, taken_at = EXCLUDED.taken_at
    WHERE NOT fin_payroll_snapshots.final AND extract(day FROM today) <= 10;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF extract(day FROM today) > 10 THEN
    UPDATE public.fin_payroll_snapshots SET final = true WHERE month = m AND NOT final;
  END IF;
  RETURN jsonb_build_object('month', m, 'rows', n, 'final', extract(day FROM today) > 10);
END
$fn$;

REVOKE ALL ON FUNCTION public.fin_payroll_month_live(date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fin_payroll_month(date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fin_payroll_snapshot() FROM PUBLIC;
DO $$ BEGIN
  GRANT EXECUTE ON FUNCTION public.fin_payroll_month_live(date) TO authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.fin_payroll_month(date) TO authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.fin_payroll_snapshot() TO service_role;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

-- First snapshot now (December, before day 10).
SELECT public.fin_payroll_snapshot();

NOTIFY pgrst, 'reload schema';
