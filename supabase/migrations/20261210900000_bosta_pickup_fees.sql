-- Bosta Pickup Fees (owner rule 2026-12-10).
-- * Recorded only when an actual charge appears in Bosta's receipt (or the owner records it manually);
--   never a fixed fee, never computed from the number of orders, never allocated to orders.
-- * Category Shipping, subcategory "Bosta Pickup Fees".
-- * One pickup-fee expense per Bosta transfer: a manual entry for a transfer is reused by that transfer's
--   confirmation (never recorded twice); the confirmation refuses a different amount.
-- Only bosta_confirm_receipt / bosta_void_receipt change (the parts marked), plus the new manual entry function.

ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS subcategory text;
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS bosta_payout_ref text;
CREATE UNIQUE INDEX IF NOT EXISTS expenses_one_bosta_pickup_per_transfer
  ON public.expenses (bosta_payout_ref) WHERE subcategory = 'Bosta Pickup Fees' AND bosta_payout_ref IS NOT NULL;

ALTER TABLE public.bosta_receipts ADD COLUMN IF NOT EXISTS pickup_fees numeric(12,2) NOT NULL DEFAULT 0;
ALTER TABLE public.bosta_receipts ADD COLUMN IF NOT EXISTS pickup_expense_id uuid;
ALTER TABLE public.bosta_receipts ADD COLUMN IF NOT EXISTS pickup_expense_created boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.bosta_confirm_receipt(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  v_key text := nullif(p->>'idem_key', '');
  v_existing uuid;
  v_prev jsonb;
  v_amount numeric := nullif(p->>'amount', '')::numeric;
  v_other numeric := coalesce(nullif(p->>'other_charges', '')::numeric, 0);
  v_date date := nullif(p->>'date', '')::date;
  v_account uuid := nullif(p->>'account_id', '')::uuid;
  v_payout text := nullif(p->>'payout_ref', '');
  v_trk text[];
  v_rid uuid;
  v_txn uuid;
  v_exp uuid;
  v_n int;
  v_after numeric;
  v_pickup numeric;
  v_pick_exp uuid;
  v_pick_created boolean := false;
  v_rest numeric;
  m public.expenses;
BEGIN
  IF NOT public.can_finance(v_uid) AND v_uid IS NOT NULL THEN RAISE EXCEPTION 'not allowed'; END IF;
  IF v_key IS NULL THEN RAISE EXCEPTION 'idem_key required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('bosta_receipt'));
  SELECT id INTO v_existing FROM public.bosta_receipts WHERE idem_key = v_key;
  IF FOUND THEN RETURN jsonb_build_object('ok', true, 'receipt_id', v_existing, 'duplicate', true); END IF;

  SELECT array_agg(x) INTO v_trk FROM jsonb_array_elements_text(coalesce(p->'trackings', '[]')) x;
  v_prev := public.bosta_receipt_preview(v_trk, v_payout, v_amount, v_date, v_account, v_other);
  IF NOT (v_prev->>'ok')::boolean THEN
    RAISE EXCEPTION 'cannot confirm: %', (SELECT string_agg(e, '; ') FROM jsonb_array_elements_text(v_prev->'errors') e);
  END IF;
  IF p ? 'expected_total' AND abs((p->>'expected_total')::numeric - (v_prev->>'expected_transfer')::numeric) > 0.01 THEN
    RAISE EXCEPTION 'the expected amount changed since you opened this (new: %). Refresh and check again.', v_prev->>'expected_transfer';
  END IF;
  IF p ? 'expected_adjustment' AND abs((p->>'expected_adjustment')::numeric - (v_prev->>'reconciliation_adjustment')::numeric) > 0.01 THEN
    RAISE EXCEPTION 'the reconciliation changed since you opened this (new: %). Refresh and check again.', v_prev->>'reconciliation_adjustment';
  END IF;
  SELECT array_agg(x) INTO v_trk FROM jsonb_array_elements_text(v_prev->'trackings') x;
  v_n := array_length(v_trk, 1);
  SELECT coalesce(nullif(full_name, ''), email) INTO v_name FROM public.profiles WHERE id = v_uid;

  -- Bosta Pickup Fees (owner rule 2026-12-10): only an actual charge — the amount given, else one already
  -- recorded manually for this transfer, else the pickup fee on Bosta's own receipt. Never a fixed fee,
  -- never derived from the number of orders, never allocated to orders, never recorded twice.
  IF v_payout IS NOT NULL THEN
    SELECT * INTO m FROM public.expenses
    WHERE subcategory = 'Bosta Pickup Fees' AND bosta_payout_ref = v_payout FOR UPDATE;
  END IF;
  v_pickup := coalesce(nullif(p->>'pickup_fees', '')::numeric,
                       m.amount,
                       CASE WHEN v_payout IS NOT NULL THEN
                         (SELECT least(coalesce(b.pickup_fees, 0), v_other) FROM public.bosta_payouts b WHERE b.reference = v_payout)
                       END,
                       0);
  IF v_pickup < 0 OR v_pickup > v_other THEN
    RAISE EXCEPTION 'pickup fees (%) must be between 0 and the Bosta charges in this transfer (%)', v_pickup, v_other;
  END IF;
  IF m.id IS NOT NULL THEN
    IF m.paid_from_account_id IS NOT NULL THEN
      RAISE EXCEPTION 'the pickup fee for % is already recorded as paid from an account; it cannot also be deducted in the transfer', v_payout;
    END IF;
    IF abs(m.amount - v_pickup) >= 0.01 THEN
      RAISE EXCEPTION 'a pickup fee of % is already recorded for %; the confirmation says %. Correct one of them first.', m.amount, v_payout, v_pickup;
    END IF;
    IF EXISTS (SELECT 1 FROM public.bosta_receipts WHERE pickup_expense_id = m.id AND voided_at IS NULL) THEN
      RAISE EXCEPTION 'the pickup fee for % is already part of a confirmed transfer', v_payout;
    END IF;
  END IF;
  v_rest := v_other - v_pickup;

  -- the bank movement: exactly the amount that arrived
  IF v_amount <> 0 THEN
    INSERT INTO public.fin_cash_transactions (account_id, txn_date, amount, category, description, counterparty,
      external_ref, source, status, created_by, cfo_action_id)
    VALUES (v_account, v_date, v_amount, 'courier_settlement',
      'Bosta transfer ' || coalesce(v_payout, 'manual') || ' · ' || v_n || ' shipment(s)',
      'Bosta', coalesce(nullif(p->>'transfer_ref', ''), v_payout), 'bosta_receipt', 'matched', v_uid,
      nullif(p->>'cfo_action_id', '')::uuid)
    RETURNING id INTO v_txn;
  END IF;
  -- pickup fees inside the transfer: Shipping › Bosta Pickup Fees, no second cash movement
  IF m.id IS NOT NULL THEN
    v_pick_exp := m.id;
  ELSIF v_pickup > 0 THEN
    INSERT INTO public.expenses (expense_date, category, subcategory, bosta_payout_ref, amount, description, paid_from_account_id, cfo_action_id)
    VALUES (v_date, 'Shipping', 'Bosta Pickup Fees', v_payout, v_pickup,
      'Bosta Pickup Fees deducted in transfer ' || coalesce(v_payout, 'manual'), NULL, nullif(p->>'cfo_action_id', '')::uuid)
    RETURNING id INTO v_pick_exp;
    v_pick_created := true;
  END IF;
  -- any other Bosta charges inside the transfer: a Shipping expense, no second cash movement
  IF v_rest > 0 THEN
    INSERT INTO public.expenses (expense_date, category, amount, description, paid_from_account_id, cfo_action_id)
    VALUES (v_date, 'Shipping', v_rest,
      'Bosta charges deducted in transfer ' || coalesce(v_payout, 'manual') || coalesce(' · ' || nullif(p->>'other_charges_note', ''), ''),
      NULL, nullif(p->>'cfo_action_id', '')::uuid)
    RETURNING id INTO v_exp;
  END IF;

  INSERT INTO public.bosta_receipts (idem_key, received_date, account_id, received_amount, previous_portion, cash_amount,
    expected_at_confirm, payout_ref, transfer_ref, notes, cash_txn_id, confirmed_by, confirmed_by_name, cfo_action_id,
    other_charges, other_charges_note, expense_id, previously_deducted, previously_collected,
    pickup_fees, pickup_expense_id, pickup_expense_created)
  VALUES (v_key, v_date, v_account, v_amount, 0, v_amount, (v_prev->>'expected_transfer')::numeric, v_payout,
    nullif(p->>'transfer_ref', ''), nullif(p->>'notes', ''), v_txn, v_uid, v_name, nullif(p->>'cfo_action_id', '')::uuid,
    v_other, nullif(p->>'other_charges_note', ''), v_exp,
    (v_prev->>'previously_deducted_shipping')::numeric, (v_prev->>'previously_collected_cod')::numeric,
    v_pickup, v_pick_exp, v_pick_created)
  RETURNING id INTO v_rid;

  INSERT INTO public.bosta_receipt_items (receipt_id, tracking_number, order_id, kind, cod, fee, fee_final, expected_net,
    allocated_amount, scope, category)
  SELECT v_rid, l.tracking_number, l.order_id, l.kind, l.cod_due, l.fee, l.fee_final, l.expected_net,
         CASE WHEN v_n = 1 THEN v_amount ELSE l.expected_net END, l.scope, l.category
  FROM public.bosta_collection_lines l WHERE l.tracking_number = ANY (v_trk);

  SELECT coalesce(sum(amount), 0) INTO v_after FROM public.fin_cash_ledger WHERE account_id = v_account;
  INSERT INTO public.bosta_collection_audit (actor, actor_name, action, receipt_id, details)
  VALUES (v_uid, v_name, 'confirm_transfer', v_rid, jsonb_build_object(
    'before', jsonb_build_object('balance', v_prev->'balance_before'),
    'after', jsonb_build_object('balance', v_after),
    'bank_receipt', v_amount, 'other_charges', v_other, 'expense_id', v_exp,
    'pickup_fees', v_pickup, 'pickup_expense_id', v_pick_exp, 'pickup_expense_reused', (m.id IS NOT NULL),
    'expected_transfer', v_prev->'expected_transfer', 'difference', v_prev->'difference',
    'previously_deducted_shipping', v_prev->'previously_deducted_shipping',
    'previously_collected_cod', v_prev->'previously_collected_cod',
    'date', v_date, 'account_id', v_account, 'payout_ref', v_payout, 'items', v_prev->'items', 'cash_txn_id', v_txn));
  RETURN jsonb_build_object('ok', true, 'receipt_id', v_rid, 'cash_txn_id', v_txn, 'expense_id', v_exp,
    'pickup_fees', v_pickup, 'pickup_expense_id', v_pick_exp,
    'balance_after', v_after, 'difference', v_prev->'difference');
END $$;
REVOKE ALL ON FUNCTION public.bosta_confirm_receipt(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bosta_confirm_receipt(jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.bosta_void_receipt(p_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  r public.bosta_receipts;
  v_before numeric;
  v_after numeric;
BEGIN
  IF NOT public.can_finance(v_uid) AND v_uid IS NOT NULL THEN RAISE EXCEPTION 'not allowed'; END IF;
  IF coalesce(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'reason required'; END IF;
  SELECT * INTO r FROM public.bosta_receipts WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'receipt not found'; END IF;
  IF r.voided_at IS NOT NULL THEN RETURN jsonb_build_object('ok', true, 'already_voided', true); END IF;
  SELECT coalesce(nullif(full_name, ''), email) INTO v_name FROM public.profiles WHERE id = v_uid;
  SELECT coalesce(sum(amount), 0) INTO v_before FROM public.fin_cash_ledger WHERE account_id = r.account_id;
  UPDATE public.bosta_receipts SET voided_at = now(), voided_by = v_uid, voided_by_name = v_name, void_reason = p_reason WHERE id = p_id;
  UPDATE public.bosta_receipt_items SET voided = true WHERE receipt_id = p_id;
  IF r.cash_txn_id IS NOT NULL THEN
    UPDATE public.fin_cash_transactions SET status = 'ignored' WHERE id = r.cash_txn_id;
  END IF;
  IF r.expense_id IS NOT NULL THEN
    DELETE FROM public.expenses WHERE id = r.expense_id;
  END IF;
  -- a pickup fee created by this confirmation goes with it; one recorded manually stays (free for the re-confirmation)
  IF r.pickup_expense_id IS NOT NULL AND r.pickup_expense_created THEN
    DELETE FROM public.expenses WHERE id = r.pickup_expense_id;
  END IF;
  SELECT coalesce(sum(amount), 0) INTO v_after FROM public.fin_cash_ledger WHERE account_id = r.account_id;
  INSERT INTO public.bosta_collection_audit (actor, actor_name, action, receipt_id, details)
  VALUES (v_uid, v_name, 'void_transfer', p_id, jsonb_build_object('reason', p_reason,
    'before', jsonb_build_object('balance', v_before, 'received', r.received_amount, 'other_charges', r.other_charges,
                                 'pickup_fees', r.pickup_fees, 'pickup_expense_kept', (r.pickup_expense_id IS NOT NULL AND NOT r.pickup_expense_created)),
    'after', jsonb_build_object('balance', v_after)));
  RETURN jsonb_build_object('ok', true, 'balance_before', v_before, 'balance_after', v_after);
END $$;
REVOKE ALL ON FUNCTION public.bosta_void_receipt(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bosta_void_receipt(uuid, text) TO authenticated, service_role;


-- Manual pickup fee: either deducted inside a Bosta transfer (give the transfer reference; no cash movement)
-- or paid separately from an account (cash movement by the existing expense trigger). Finance users only.
CREATE OR REPLACE FUNCTION public.bosta_record_pickup_fee(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  v_amount numeric := nullif(p->>'amount', '')::numeric;
  v_date date := nullif(p->>'date', '')::date;
  v_ref text := nullif(trim(p->>'payout_ref'), '');
  v_acc uuid := nullif(p->>'paid_from_account_id', '')::uuid;
  v_note text := nullif(trim(p->>'note'), '');
  r public.bosta_receipts;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR NOT public.can_finance(v_uid) THEN RAISE EXCEPTION 'not allowed'; END IF;
  IF v_amount IS NULL OR v_amount <= 0 THEN RAISE EXCEPTION 'amount must be more than 0'; END IF;
  IF v_date IS NULL OR v_date > current_date THEN RAISE EXCEPTION 'a date (not in the future) is required'; END IF;
  IF (v_ref IS NULL) = (v_acc IS NULL) THEN
    RAISE EXCEPTION 'give either the Bosta transfer it was deducted from, or the account it was paid from (not both)';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('bosta_receipt'));
  IF v_ref IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.expenses WHERE subcategory = 'Bosta Pickup Fees' AND bosta_payout_ref = v_ref) THEN
      RAISE EXCEPTION 'a pickup fee is already recorded for transfer %', v_ref;
    END IF;
    SELECT * INTO r FROM public.bosta_receipts WHERE payout_ref = v_ref AND voided_at IS NULL LIMIT 1;
    IF FOUND AND r.other_charges > 0 THEN
      RAISE EXCEPTION 'transfer % was confirmed with % of Bosta charges already recorded; to change them, undo that confirmation and confirm again', v_ref, r.other_charges;
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM public.expenses WHERE subcategory = 'Bosta Pickup Fees' AND expense_date = v_date
               AND amount = v_amount AND paid_from_account_id = v_acc)
       AND coalesce((p->>'allow_same_day_duplicate')::boolean, false) = false THEN
      RAISE EXCEPTION 'the same pickup fee (% on %) is already recorded from this account', v_amount, v_date;
    END IF;
  END IF;
  SELECT coalesce(nullif(full_name, ''), email) INTO v_name FROM public.profiles WHERE id = v_uid;
  INSERT INTO public.expenses (expense_date, category, subcategory, bosta_payout_ref, amount, description, paid_from_account_id)
  VALUES (v_date, 'Shipping', 'Bosta Pickup Fees', v_ref, v_amount,
    'Bosta Pickup Fees' || CASE WHEN v_ref IS NOT NULL THEN ' deducted in transfer ' || v_ref ELSE ' (paid separately)' END
      || coalesce(' · ' || v_note, ''), v_acc)
  RETURNING id INTO v_id;
  INSERT INTO public.bosta_collection_audit (actor, actor_name, action, receipt_id, details)
  VALUES (v_uid, v_name, 'record_pickup_fee', NULL, jsonb_build_object('expense_id', v_id, 'amount', v_amount,
    'date', v_date, 'payout_ref', v_ref, 'paid_from_account_id', v_acc, 'note', v_note));
  RETURN jsonb_build_object('ok', true, 'expense_id', v_id);
END $$;
REVOKE ALL ON FUNCTION public.bosta_record_pickup_fee(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bosta_record_pickup_fee(jsonb) TO authenticated, service_role;

-- A pickup fee already confirmed inside a transfer as a plain "Bosta charges" expense (confirmed before
-- this change) is labelled as such when it equals the pickup fee on Bosta's own receipt. Amounts, dates and
-- cash are unchanged.
WITH x AS (
  SELECT r.id AS receipt_id, r.expense_id
  FROM public.bosta_receipts r
  JOIN public.bosta_payouts b ON b.reference = r.payout_ref
  WHERE r.voided_at IS NULL AND r.expense_id IS NOT NULL AND r.pickup_expense_id IS NULL
    AND coalesce(b.pickup_fees, 0) > 0 AND r.other_charges = b.pickup_fees
), e AS (
  UPDATE public.expenses ex SET subcategory = 'Bosta Pickup Fees', bosta_payout_ref = r.payout_ref
  FROM x JOIN public.bosta_receipts r ON r.id = x.receipt_id
  WHERE ex.id = x.expense_id
  RETURNING ex.id
)
UPDATE public.bosta_receipts r
SET pickup_fees = r.other_charges, pickup_expense_id = r.expense_id, pickup_expense_created = true, expense_id = NULL
FROM x WHERE r.id = x.receipt_id AND x.expense_id IN (SELECT id FROM e);

INSERT INTO public.cfo_knowledge (topic, rule, source)
SELECT 'Collections', 'Bosta Pickup Fees (owner 2026-12-10): a pickup fee is conditional (e.g. charged for two orders, not for three), so it is recorded only when an actual charge appears in Bosta''s receipt or the owner records it manually — never a fixed amount, never calculated from the number of orders, never allocated to orders. It is a Shipping expense, subcategory Bosta Pickup Fees, at most one per Bosta transfer; a manual entry for a transfer is reused when that transfer is confirmed, so it is never deducted twice.', 'owner 2026-12-10'
WHERE NOT EXISTS (SELECT 1 FROM public.cfo_knowledge WHERE rule LIKE 'Bosta Pickup Fees (owner 2026-12-10)%');

NOTIFY pgrst, 'reload schema';
