ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS is_shopify_archived boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS shopify_archived_at timestamptz;