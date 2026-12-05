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
  ADD COLUMN IF NOT EXISTS cost_set_at timestamptz;

COMMENT ON COLUMN public.order_items.cost_source IS
  'historical_preserved | shopify_cost_at_order_time | current_cost_backfill | missing. NULL = saved before Phase 02A (provenance unknown).';

-- One row per Shopify line per order: repeated syncs cannot duplicate a line.
CREATE UNIQUE INDEX IF NOT EXISTS order_items_order_line_unique
  ON public.order_items(order_id, shopify_line_item_id)
  WHERE shopify_line_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS order_items_shopify_order_idx ON public.order_items(shopify_order_id);
CREATE INDEX IF NOT EXISTS order_items_shopify_variant_idx ON public.order_items(shopify_variant_id);

-- 3. Order refund summary (the refunds themselves live in order_refunds).
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS original_total_price numeric(12,2),
  ADD COLUMN IF NOT EXISTS total_refunded numeric(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS refund_status text NOT NULL DEFAULT 'none';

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

ALTER TABLE public.shopify_order_sync_failures ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "sync failures read ops" ON public.shopify_order_sync_failures;
CREATE POLICY "sync failures read ops" ON public.shopify_order_sync_failures
  FOR SELECT TO authenticated
  USING (public.can_ops(auth.uid()));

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
  (SELECT max(shopify_created_at) FROM public.orders) AS newest_order_at;

-- 7. Scheduled reconciliation every 15 minutes (fallback to webhooks).
--    Scheduled only when the shared secret exists in Supabase Vault under
--    'order_sync_cron_secret' (create it separately; never commit it).
DO $$
DECLARE
  has_secret boolean := false;
BEGIN
  BEGIN
    SELECT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'order_sync_cron_secret')
      INTO has_secret;
  EXCEPTION WHEN OTHERS THEN
    has_secret := false;
  END;

  IF NOT has_secret THEN
    RAISE NOTICE 'order_sync_cron_secret not in Vault: order reconciliation job not scheduled';
    RETURN;
  END IF;

  BEGIN
    PERFORM cron.unschedule('shopify-order-reconciliation')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'shopify-order-reconciliation');
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  PERFORM cron.schedule(
    'shopify-order-reconciliation',
    '*/15 * * * *',
    $cmd$
      SELECT net.http_post(
        url := 'https://project--54c2d0ec-24bc-4ff6-b063-403855dbdef4.lovable.app/api/shopify/sync-orders',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-order-sync-secret',
          (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'order_sync_cron_secret')
        ),
        body := '{"mode":"incremental"}'::jsonb,
        timeout_milliseconds := 120000
      );
    $cmd$
  );
END $$;

NOTIFY pgrst, 'reload schema';
