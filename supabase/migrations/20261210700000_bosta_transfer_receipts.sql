-- Bosta transfer receipts (owner 2026-12-10): prepare each transfer from Bosta's own receipt so
-- the owner only presses «تأكيد استلام التحويل». The approved accounting is unchanged.
-- * bosta_payouts now holds what Bosta REPORTS for a transfer (its cash-out receipt): amount,
--   date, cash collected, Bosta fees, pickup fees, other charges/credits, and where it came from
--   (bosta_api = read by the sync with the API key; bosta_dashboard_verified = read from the
--   owner's Bosta wallet receipt; manual_from_bosta_receipt = typed by the owner from the receipt).
-- * bosta_payout_summary compares it with the shipments: expected after charges, gap, whether the
--   receipt's collected/fees match the known shipments, and ready_to_confirm.
-- * The owner's confirmation stays separate (bosta_receipts.received_amount) and is never automatic;
--   the Bosta-reported amount is frozen on the receipt for audit.

ALTER TABLE public.bosta_payouts ADD COLUMN IF NOT EXISTS collected numeric(12,2);
ALTER TABLE public.bosta_payouts ADD COLUMN IF NOT EXISTS bosta_fees numeric(12,2);
ALTER TABLE public.bosta_payouts ADD COLUMN IF NOT EXISTS pickup_fees numeric(12,2);
ALTER TABLE public.bosta_payouts ADD COLUMN IF NOT EXISTS other_charges numeric(12,2);
ALTER TABLE public.bosta_payouts ADD COLUMN IF NOT EXISTS other_credits numeric(12,2);
ALTER TABLE public.bosta_payouts ADD COLUMN IF NOT EXISTS parts jsonb;
ALTER TABLE public.bosta_payouts ADD COLUMN IF NOT EXISTS consistent boolean;
ALTER TABLE public.bosta_payouts ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE public.bosta_payouts ADD COLUMN IF NOT EXISTS fetched_at timestamptz;
ALTER TABLE public.bosta_payouts ADD COLUMN IF NOT EXISTS note text;
ALTER TABLE public.bosta_payouts ADD COLUMN IF NOT EXISTS recorded_by uuid;
ALTER TABLE public.bosta_receipts ADD COLUMN IF NOT EXISTS bosta_reported_amount numeric(12,2);

CREATE OR REPLACE VIEW public.bosta_payout_summary
WITH (security_invoker = true) AS
WITH g AS (
  SELECT l.cashout_ref AS reference, max(l.cashout_date) AS payout_date, max(l.cashout_amount) AS bosta_amount,
         count(*) FILTER (WHERE l.scope <> 'previous') AS window_lines,
         count(*) AS lines,
         count(*) FILTER (WHERE l.category = 'cod') AS cod_orders,
         count(*) FILTER (WHERE l.scope = 'unmatched') AS unmatched_lines,
         count(*) FILTER (WHERE l.order_id IS NOT NULL AND l.receipt_id IS NULL) AS open_lines,
         coalesce(sum(l.cod_due), 0) AS gross_cod,
         coalesce(sum(l.fee) FILTER (WHERE l.category = 'cod'), 0) AS fees_cod,
         coalesce(sum(l.fee) FILTER (WHERE l.category <> 'cod'), 0) AS fees_other,
         coalesce(sum(l.expected_net), 0) AS expected_transfer,
         coalesce(sum(l.deducted_in_cash_earlier), 0) AS previously_deducted,
         coalesce(sum(l.collected_in_cash_earlier), 0) AS previously_collected,
         bool_and(l.fee_final) AS fees_final,
         max(l.receipt_id::text) AS receipt_id
  FROM public.bosta_collection_lines l
  WHERE l.cashout_ref IS NOT NULL AND l.scope <> 'not_picked'
  GROUP BY l.cashout_ref
)
SELECT g.*, p.description, r.received_amount, r.received_date, r.other_charges, r.confirmed_by_name,
       g.previously_deducted - g.previously_collected AS reconciliation_adjustment,
       CASE WHEN r.id IS NULL THEN NULL ELSE r.received_amount + g.previously_deducted - g.previously_collected END AS balance_impact,
       CASE WHEN r.id IS NULL THEN NULL ELSE r.received_amount + r.other_charges - g.expected_transfer END AS difference,
       CASE WHEN g.open_lines = g.lines - g.unmatched_lines AND r.id IS NULL THEN 'pending'
            WHEN g.open_lines > 0 THEN 'partial'
            WHEN NOT coalesce(g.fees_final, false) THEN 'received'
            WHEN abs(r.received_amount + r.other_charges - g.expected_transfer) < 0.5 THEN 'matched'
            ELSE 'discrepancy' END AS status,
       -- what Bosta itself reports for this transfer (its receipt), kept apart from what the owner confirms
       p.amount AS reported_amount, p.payout_date AS reported_date, p.collected AS reported_collected,
       p.bosta_fees AS reported_fees, p.pickup_fees AS reported_pickup_fees,
       p.other_charges AS reported_other_charges, p.other_credits AS reported_other_credits,
       p.source AS report_source, p.consistent AS report_consistent, p.fetched_at AS report_fetched_at,
       x.charges_net AS reported_charges_net,
       g.expected_transfer - x.charges_net AS expected_after_charges,
       CASE WHEN p.amount IS NULL THEN NULL ELSE p.amount - (g.expected_transfer - x.charges_net) END AS reported_gap,
       (p.amount IS NOT NULL AND abs(coalesce(p.collected, -1) - g.gross_cod) < 0.01
        AND abs(coalesce(p.bosta_fees, -1) - (g.fees_cod + g.fees_other)) < 0.01) AS report_shipments_complete,
       (r.id IS NULL AND g.open_lines = g.lines - g.unmatched_lines AND g.unmatched_lines = 0
        AND p.amount IS NOT NULL AND coalesce(p.consistent, false) AND coalesce(g.fees_final, false)
        AND abs(coalesce(p.collected, -1) - g.gross_cod) < 0.01
        AND abs(coalesce(p.bosta_fees, -1) - (g.fees_cod + g.fees_other)) < 0.01
        AND abs(p.amount - (g.expected_transfer - x.charges_net)) < 0.5) AS ready_to_confirm
FROM g
LEFT JOIN public.bosta_payouts p ON p.reference = g.reference
LEFT JOIN public.bosta_receipts r ON r.payout_ref = g.reference AND r.voided_at IS NULL
CROSS JOIN LATERAL (SELECT coalesce(p.pickup_fees, 0) + coalesce(p.other_charges, 0) - coalesce(p.other_credits, 0) AS charges_net) x
WHERE g.window_lines > 0;
REVOKE ALL ON public.bosta_payout_summary FROM anon;
GRANT SELECT ON public.bosta_payout_summary TO authenticated, service_role;

-- Freeze what Bosta reported next to what the owner confirmed.
CREATE OR REPLACE FUNCTION public.bosta_receipts_reported_trg() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.payout_ref IS NOT NULL AND NEW.bosta_reported_amount IS NULL THEN
    SELECT amount INTO NEW.bosta_reported_amount FROM public.bosta_payouts WHERE reference = NEW.payout_ref;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS bosta_receipts_reported ON public.bosta_receipts;
CREATE TRIGGER bosta_receipts_reported BEFORE INSERT ON public.bosta_receipts
  FOR EACH ROW EXECUTE FUNCTION public.bosta_receipts_reported_trg();

-- Fallback when the API cannot read a receipt: the owner types Bosta's receipt figures once.
-- Never overwrites figures read from Bosta's API, never touches a confirmed transfer.
CREATE OR REPLACE FUNCTION public.bosta_record_transfer_report(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_ref text := nullif(trim(p->>'reference'), '');
  v_amount numeric := nullif(p->>'amount', '')::numeric;
  v_collected numeric := nullif(p->>'collected', '')::numeric;
  v_fees numeric := nullif(p->>'bosta_fees', '')::numeric;
  v_pickup numeric := coalesce(nullif(p->>'pickup_fees', '')::numeric, 0);
  v_other numeric := coalesce(nullif(p->>'other_charges', '')::numeric, 0);
  v_credits numeric := coalesce(nullif(p->>'other_credits', '')::numeric, 0);
  v_existing public.bosta_payouts;
BEGIN
  IF NOT public.can_finance(v_uid) THEN RAISE EXCEPTION 'not allowed'; END IF;
  IF v_ref IS NULL OR v_amount IS NULL OR v_amount < 0 THEN RAISE EXCEPTION 'reference and amount are required'; END IF;
  IF EXISTS (SELECT 1 FROM public.bosta_receipts WHERE payout_ref = v_ref AND voided_at IS NULL) THEN
    RAISE EXCEPTION 'this transfer is already confirmed';
  END IF;
  SELECT * INTO v_existing FROM public.bosta_payouts WHERE reference = v_ref;
  IF FOUND AND v_existing.source = 'bosta_api' THEN RAISE EXCEPTION 'Bosta already reported this transfer through the API'; END IF;
  INSERT INTO public.bosta_payouts AS b (reference, payout_date, amount, collected, bosta_fees, pickup_fees, other_charges,
    other_credits, consistent, source, fetched_at, note, recorded_by, seen_at)
  VALUES (v_ref, nullif(p->>'date', '')::date, v_amount, v_collected, v_fees, v_pickup, v_other, v_credits,
    CASE WHEN v_collected IS NULL OR v_fees IS NULL THEN NULL
         ELSE abs(v_collected + v_credits - v_fees - v_pickup - v_other - v_amount) < 0.01 END,
    'manual_from_bosta_receipt', now(), nullif(p->>'note', ''), v_uid, now())
  ON CONFLICT (reference) DO UPDATE SET payout_date = EXCLUDED.payout_date, amount = EXCLUDED.amount,
    collected = EXCLUDED.collected, bosta_fees = EXCLUDED.bosta_fees, pickup_fees = EXCLUDED.pickup_fees,
    other_charges = EXCLUDED.other_charges, other_credits = EXCLUDED.other_credits, consistent = EXCLUDED.consistent,
    source = EXCLUDED.source, fetched_at = EXCLUDED.fetched_at, note = EXCLUDED.note, recorded_by = EXCLUDED.recorded_by;
  INSERT INTO public.bosta_collection_audit (actor, actor_name, action, details)
  VALUES (v_uid, (SELECT coalesce(nullif(full_name, ''), email) FROM public.profiles WHERE id = v_uid),
    'record_transfer_report', jsonb_build_object('before', to_jsonb(v_existing), 'after', p));
  RETURN jsonb_build_object('ok', true);
END $$;
REVOKE ALL ON FUNCTION public.bosta_record_transfer_report(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bosta_record_transfer_report(jsonb) TO authenticated, service_role;

-- Today's transfer: figures read from the owner's Bosta wallet cash-out receipt for THUCOD10DEC26
-- on 2026-12-10 (and confirmed by the owner in the brief). No bank details stored.
INSERT INTO public.bosta_payouts AS b (reference, payout_date, amount, description, method, collected, bosta_fees, pickup_fees,
  other_charges, other_credits, parts, consistent, source, fetched_at, note, seen_at)
VALUES ('THUCOD10DEC26', DATE '2026-12-10', 6243.72, 'THUCOD10DEC26', 'Bank transfer', 7000, 686.28, 70, 0, 0,
  '{"cash_collection_cycle":{"amount":7000,"orders":3},"bosta_fees_cycle":{"amount":686.28,"orders":3},"pickup_fees":{"amount":70,"orders":2}}'::jsonb,
  true, 'bosta_dashboard_verified', now(), 'Read from the Bosta wallet cash-out receipt on 2026-12-10; figures confirmed by the owner.', now())
ON CONFLICT (reference) DO UPDATE SET payout_date = EXCLUDED.payout_date, amount = EXCLUDED.amount,
  collected = EXCLUDED.collected, bosta_fees = EXCLUDED.bosta_fees, pickup_fees = EXCLUDED.pickup_fees,
  other_charges = EXCLUDED.other_charges, other_credits = EXCLUDED.other_credits, parts = EXCLUDED.parts,
  consistent = EXCLUDED.consistent, source = EXCLUDED.source, fetched_at = EXCLUDED.fetched_at, note = EXCLUDED.note
WHERE b.source IS DISTINCT FROM 'bosta_api';

NOTIFY pgrst, 'reload schema';
