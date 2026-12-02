ALTER TABLE public.inventory DROP CONSTRAINT inventory_sku_key;
CREATE UNIQUE INDEX inventory_sku_active_key ON public.inventory (sku) WHERE NOT is_shopify_stale;
CREATE INDEX inventory_sku_idx ON public.inventory (sku);