-- Phase 02A — Data integrity & financial foundation
--
-- Additive and idempotent: only ADD COLUMN IF NOT EXISTS / CREATE ... IF NOT
-- EXISTS. No existing column is renamed, retyped or dropped, and no existing
-- row is changed except new columns receiving their defaults.
--
-- NOTE: migration files pushed through GitHub are not applied to the live
-- database automatically (15 earlier files never were). Apply this one
-- deliberately, after a backup, as described in the Phase 02A report.

-- 1. Sync checkpoint columns (first defined in 20260623013000, never applied live).
ALTER TABLE public.shopify_sync_settings
  ADD COLUMN IF NOT EXISTS last_successful_orders_sync_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_orders_sync_cursor timestamptz,
  ADD COLUMN IF NOT EXISTS last_sync_mode text;

-- 2. Order line identity, quantities and cost provenance.
--    Snapshot columns repeat 20260707110000 (never applied live).
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS shopify_order_id text,
  ADD COLUMN IF NOT EXISTS shopify_line_item_id text,
  ADD COLUMN IF NOT EXISTS shopify_admin_graphql_api_id text,
  ADD COLUMN IF NOT EXISTS shopify_variant_id text,
  ADD COLUMN IF NOT EXISTS shopify_product_id text,
  ADD COLUMN IF NOT EXISTS barcode text,
  ADD COLUMN IF NOT EXISTS product_type text,
  ADD COLUMN IF NOT EXISTS image_url text,
  ADD COLUMN IF NOT EXISTS original_quantity integer,
  ADD COLUMN IF NOT EXISTS refunded_quantity integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cost_source text,
  ADD COLUMN IF NOT EXISTS cost_set_at timestamptz,
  ADD COLUMN IF NOT EXISTS cogs_quantity integer,
  ADD COLUMN IF NOT EXISTS line_status text NOT NULL DEFAULT 'active';

DO $$ BEGIN
  ALTER TABLE public.order_items ADD CONSTRAINT order_items_cost_source_check
    CHECK (cost_source IS NULL OR cost_source IN
      ('verified_historical','recorded_unverified','current_cost_estimate','missing'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE public.order_items ADD CONSTRAINT order_items_line_status_check
    CHECK (line_status IN ('active','unmatched'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

COMMENT ON COLUMN public.order_items.cost_source IS
  'verified_historical (set only by approved manual verification) | recorded_unverified (stored before Phase 02A, accuracy unknown) | current_cost_estimate (product cost when the line was first saved; an estimate) | missing. NULL = not yet re-synced since Phase 02A.';
COMMENT ON COLUMN public.order_items.cogs_quantity IS
  'Units counted in cost of goods: current quantity plus units refunded without restock (not reversed until Phase 02B defines the rule).';
COMMENT ON COLUMN public.order_items.line_status IS
  'active | unmatched (stored row that matches no Shopify line; kept for review, never deleted by sync, excluded from cost).';

-- One row per Shopify line per order: repeated or concurrent syncs cannot
-- duplicate a line. Rows saved before Phase 02A have NULL ids and are not
-- affected (NULLs are distinct). Non-partial so the API can upsert on it.
CREATE UNIQUE INDEX IF NOT EXISTS order_items_order_line_key
  ON public.order_items(order_id, shopify_line_item_id);
CREATE INDEX IF NOT EXISTS order_items_shopify_order_idx ON public.order_items(shopify_order_id);
CREATE INDEX IF NOT EXISTS order_items_shopify_variant_idx ON public.order_items(shopify_variant_id);

-- 3. Order refund summary (the refunds themselves live in order_refunds).
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS original_total_price numeric(12,2),
  ADD COLUMN IF NOT EXISTS total_refunded numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS refund_status text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS shopify_updated_at timestamptz;

COMMENT ON COLUMN public.orders.total_selling_price IS
  'Shopify current_total_price. NOT authoritative net revenue: it can ignore refunds without items, exchanges and store credit (Phase 02B defines net sales).';
COMMENT ON COLUMN public.orders.shopify_updated_at IS
  'Shopify updated_at of the payload this saved state reflects; older payloads are ignored.';

DO $$ BEGIN
  ALTER TABLE public.orders
    ADD CONSTRAINT orders_refund_status_check CHECK (refund_status IN ('none','partial','full'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 4. Refunds: one row per Shopify refund, linked to the order, never deleted by sync.
CREATE TABLE IF NOT EXISTS public.order_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  shopify_refund_id text NOT NULL,
  shopify_order_id text NOT NULL,
  refund_created_at timestamptz,
  refund_processed_at timestamptz,
  amount_refunded numeric(12,2) NOT NULL DEFAULT 0,          -- successful refund transactions only
  amount_pending_or_failed numeric(12,2) NOT NULL DEFAULT 0, -- never counted as money returned
  gateways text[] NOT NULL DEFAULT '{}',
  transaction_ids text[] NOT NULL DEFAULT '{}',
  transactions jsonb NOT NULL DEFAULT '[]'::jsonb,
  line_items jsonb NOT NULL DEFAULT '[]'::jsonb,              -- line id, quantity, restock_type, subtotal
  refunded_quantity integer NOT NULL DEFAULT 0,
  restocked_quantity integer NOT NULL DEFAULT 0,
  note text,
  synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_refunds_shopify_refund_id_key UNIQUE (shopify_refund_id),
  CONSTRAINT order_refunds_amounts_nonnegative CHECK (amount_refunded >= 0 AND amount_pending_or_failed >= 0)
);
CREATE INDEX IF NOT EXISTS order_refunds_order_idx ON public.order_refunds(order_id);
CREATE INDEX IF NOT EXISTS order_refunds_processed_idx ON public.order_refunds(refund_processed_at);

GRANT SELECT ON public.order_refunds TO authenticated;
GRANT ALL ON public.order_refunds TO service_role;
ALTER TABLE public.order_refunds ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "order_refunds read finance ops" ON public.order_refunds;
CREATE POLICY "order_refunds read finance ops" ON public.order_refunds
  FOR SELECT TO authenticated
  USING (public.can_finance(auth.uid()) OR public.can_ops(auth.uid()));
-- No INSERT/UPDATE/DELETE policies: only the server (service role) writes refunds.

-- 5. Failed-order register for isolation and retries.
CREATE TABLE IF NOT EXISTS public.shopify_order_sync_failures (
  shopify_order_id text PRIMARY KEY,
  order_number text,
  last_error text,
  attempts integer NOT NULL DEFAULT 1,
  first_failed_at timestamptz NOT NULL DEFAULT now(),
  last_failed_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS shopify_order_sync_failures_open_idx
  ON public.shopify_order_sync_failures(last_failed_at) WHERE resolved_at IS NULL;

GRANT SELECT ON public.shopify_order_sync_failures TO authenticated;
GRANT ALL ON public.shopify_order_sync_failures TO service_role;
ALTER TABLE public.shopify_order_sync_failures ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "sync failures read ops" ON public.shopify_order_sync_failures;
CREATE POLICY "sync failures read ops" ON public.shopify_order_sync_failures
  FOR SELECT TO authenticated
  USING (public.can_ops(auth.uid()));

-- 5b. Short leases so a webhook, a manual sync and the scheduled job never
--     write the same order (or run the same sync) at the same time.
CREATE TABLE IF NOT EXISTS public.sync_leases (
  lease_key text PRIMARY KEY,
  holder text NOT NULL,
  expires_at timestamptz NOT NULL
);
REVOKE ALL ON public.sync_leases FROM anon, authenticated;
GRANT ALL ON public.sync_leases TO service_role;
ALTER TABLE public.sync_leases ENABLE ROW LEVEL SECURITY;
-- No policies: only the server (service role) uses leases, through the functions below.

CREATE OR REPLACE FUNCTION public.claim_sync_lease(p_key text, p_holder text, p_seconds integer)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
BEGIN
  INSERT INTO public.sync_leases(lease_key, holder, expires_at)
  VALUES (p_key, p_holder, now() + make_interval(secs => GREATEST(p_seconds, 1)))
  ON CONFLICT (lease_key) DO UPDATE
    SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
    WHERE public.sync_leases.expires_at < now() OR public.sync_leases.holder = EXCLUDED.holder;
  RETURN FOUND;
END
$fn$;

CREATE OR REPLACE FUNCTION public.release_sync_lease(p_key text, p_holder text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $fn$
  DELETE FROM public.sync_leases WHERE lease_key = p_key AND holder = p_holder;
$fn$;

REVOKE ALL ON FUNCTION public.claim_sync_lease(text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.release_sync_lease(text, text) FROM PUBLIC;
DO $$ BEGIN
  REVOKE ALL ON FUNCTION public.claim_sync_lease(text, text, integer) FROM anon, authenticated;
  REVOKE ALL ON FUNCTION public.release_sync_lease(text, text) FROM anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.claim_sync_lease(text, text, integer) TO service_role;
  GRANT EXECUTE ON FUNCTION public.release_sync_lease(text, text) TO service_role;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

-- 6. Monitoring: one row that says whether order sync is healthy.
CREATE OR REPLACE VIEW public.order_sync_health
WITH (security_invoker = true) AS
SELECT
  (SELECT max(started_at) FROM public.shopify_sync_runs WHERE sync_type = 'orders_incremental') AS last_run_at,
  (SELECT max(started_at) FROM public.shopify_sync_runs
     WHERE sync_type = 'orders_incremental' AND status = 'success') AS last_clean_run_at,
  (SELECT last_orders_sync_cursor FROM public.shopify_sync_settings WHERE id = 1) AS checkpoint,
  (SELECT count(*) FROM public.shopify_order_sync_failures WHERE resolved_at IS NULL) AS open_failures,
  (SELECT count(*) FROM public.shopify_order_sync_failures
     WHERE resolved_at IS NULL AND attempts >= 8) AS parked_failures,
  (SELECT max(shopify_created_at) FROM public.orders) AS newest_order_at,
  (SELECT expires_at FROM public.sync_leases WHERE lease_key = 'run:orders_sync' AND expires_at > now()) AS sync_running_until,
  (SELECT count(*) FROM public.order_items WHERE line_status = 'unmatched') AS unmatched_lines;
GRANT SELECT ON public.order_sync_health TO authenticated;
GRANT SELECT ON public.order_sync_health TO service_role;

-- 7. Scheduled reconciliation every hour at :07 (fallback to webhooks; Lovable
--    Cloud does not allow sub-hourly pg_cron jobs).
--    The shared secret is generated here, inside the database, and kept in
--    public.app_secrets behind RLS with no policies and no grants to anon or
--    authenticated. Nobody types or sees it: the job reads it from there and
--    the app checks it with the function below (service role only).
CREATE TABLE IF NOT EXISTS public.app_secrets (
  name text PRIMARY KEY,
  value text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.app_secrets FROM PUBLIC;
DO $$ BEGIN
  REVOKE ALL ON public.app_secrets FROM anon, authenticated;
  GRANT ALL ON public.app_secrets TO service_role;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;
ALTER TABLE public.app_secrets ENABLE ROW LEVEL SECURITY;
-- No policies at all: app users can never read or write it through the API.

INSERT INTO public.app_secrets (name, value)
VALUES ('order_sync_cron_secret',
        replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION public.verify_order_sync_secret(p_secret text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $fn$
DECLARE
  expected text;
BEGIN
  SELECT value INTO expected FROM public.app_secrets
  WHERE name = 'order_sync_cron_secret' LIMIT 1;
  RETURN expected IS NOT NULL AND p_secret IS NOT NULL AND length(p_secret) = length(expected)
    AND p_secret = expected;
END
$fn$;
REVOKE ALL ON FUNCTION public.verify_order_sync_secret(text) FROM PUBLIC;
DO $$ BEGIN
  REVOKE ALL ON FUNCTION public.verify_order_sync_secret(text) FROM anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.verify_order_sync_secret(text) TO service_role;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;

DO $$
BEGIN
  BEGIN
    PERFORM cron.unschedule('shopify-order-reconciliation')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'shopify-order-reconciliation');
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  PERFORM cron.schedule(
    'shopify-order-reconciliation',
    '7 * * * *',
    $cmd$
      SELECT net.http_post(
        url := 'https://project--54c2d0ec-24bc-4ff6-b063-403855dbdef4.lovable.app/api/shopify/sync-orders',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-order-sync-secret',
          (SELECT value FROM public.app_secrets WHERE name = 'order_sync_cron_secret')
        ),
        body := '{"mode":"incremental"}'::jsonb,
        timeout_milliseconds := 120000
      );
    $cmd$
  );
EXCEPTION WHEN invalid_schema_name OR undefined_function OR undefined_table THEN
  RAISE NOTICE 'pg_cron / pg_net not available: order reconciliation job not scheduled (%).', SQLERRM;
END $$;

NOTIFY pgrst, 'reload schema';
