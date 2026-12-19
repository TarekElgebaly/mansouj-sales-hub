-- Customer Growth & Retention — foundation (owner brief 2026-12-19).
-- Read-only towards orders / finance / Shopify sync: nothing existing is altered.
--   * cg_orders / cg_order_items: slim copy of the Shopify order history (ids, customer id, contact,
--     totals, cancel/refund state, line items). The app's `orders` table only holds 2026; retention
--     must know earlier purchases before calling a customer "new".
--   * Identity: Shopify customer id first, normalized phone second (one hop each way), manual merges in
--     cg_identity_overrides (audited, reversible). Names alone never merge.
--   * cg_refresh() rebuilds cg_purchases / cg_purchase_items / cg_customers (a few thousand rows), so
--     dashboards never rescan the order history per KPI.
--   * Two bases everywhere: 'shopify' (recorded, not cancelled / fully refunded / test) and
--     'operational' (app status when the order exists in `orders`; Shopify fulfilment as a PROXY before).
--   * A purchase "occasion" = one Cairo day per customer: several orders on one day are one purchase.
--   * All access through SECURITY DEFINER functions that check cg_can(); tables have RLS with no
--     policies for signed-in users. Phone/e-mail need 'pii', profit needs 'profit'.

-- Egyptian mobiles collapse to their last 10 digits (01001234567 = +201001234567 = 1001234567).
CREATE OR REPLACE FUNCTION public.cg_phone_norm(p text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN d IS NULL OR length(d) < 8 THEN NULL
    WHEN length(d) = 12 AND d LIKE '201%' THEN right(d, 10)
    WHEN length(d) = 11 AND d LIKE '01%' THEN right(d, 10)
    WHEN length(d) = 10 AND d LIKE '1%' THEN d
    ELSE 'i' || d END
  FROM (SELECT regexp_replace(regexp_replace(coalesce(p, ''), '\D', '', 'g'), '^00', '') AS d) x
$$;

-- ---------------------------------------------------------------- tables
CREATE TABLE IF NOT EXISTS public.cg_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  emergency_pause boolean NOT NULL DEFAULT true,
  activation_baseline_at timestamptz,
  history_checkpoint timestamptz,
  history_cursor text,
  history_complete_at timestamptz,
  history_orders_seen integer NOT NULL DEFAULT 0,
  last_sync_at timestamptz,
  last_sync_error text,
  last_refresh_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO public.cg_settings (id, config, activation_baseline_at)
VALUES (1, jsonb_build_object(
  'high_value_min', 5000, 'vip_min', 10000,
  'at_risk_days', 180, 'inactive_days', 365,
  'second_purchase_ready_from_days', 30, 'second_purchase_ready_to_days', 120,
  'promo_max_7d', 1, 'promo_max_30d', 3,
  'quiet_from_hour', 21, 'quiet_to_hour', 10,
  'attribution_window_days', 14), now())
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.cg_orders (
  shopify_order_id text PRIMARY KEY,
  order_number text,
  shopify_created_at timestamptz NOT NULL,
  shopify_updated_at timestamptz,
  shopify_customer_id text,
  phone text,
  phone_norm text GENERATED ALWAYS AS (public.cg_phone_norm(phone)) STORED,
  email text,
  customer_name text,
  city text,
  province text,
  cancelled_at timestamptz,
  is_test boolean NOT NULL DEFAULT false,
  financial_status text,
  fulfillment_status text,
  total_price numeric(12,2) NOT NULL DEFAULT 0,
  current_total_price numeric(12,2),
  total_refunded numeric(12,2) NOT NULL DEFAULT 0,
  total_discounts numeric(12,2) NOT NULL DEFAULT 0,
  discount_codes text[] NOT NULL DEFAULT '{}',
  source_name text,
  tags text[] NOT NULL DEFAULT '{}',
  email_marketing_state text,
  synced_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cg_orders_customer_idx ON public.cg_orders (shopify_customer_id);
CREATE INDEX IF NOT EXISTS cg_orders_phone_idx ON public.cg_orders (phone_norm);

CREATE TABLE IF NOT EXISTS public.cg_order_items (
  shopify_line_item_id text PRIMARY KEY,
  shopify_order_id text NOT NULL REFERENCES public.cg_orders(shopify_order_id) ON DELETE CASCADE,
  shopify_product_id text,
  shopify_variant_id text,
  sku text,
  title text,
  variant_title text,
  product_type text,
  quantity integer NOT NULL DEFAULT 0,
  current_quantity integer,
  unit_price numeric(12,2) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS cg_order_items_order_idx ON public.cg_order_items (shopify_order_id);

CREATE TABLE IF NOT EXISTS public.cg_identity_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_key text NOT NULL,
  to_key text NOT NULL,
  reason text,
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS cg_identity_overrides_active ON public.cg_identity_overrides (from_key) WHERE voided_at IS NULL;

CREATE TABLE IF NOT EXISTS public.cg_purchases (
  order_key text PRIMARY KEY,
  shopify_order_id text,
  order_id uuid,
  order_number text,
  customer_key text NOT NULL,
  purchased_at timestamptz NOT NULL,
  order_date date NOT NULL,
  in_app boolean NOT NULL,
  shopify_ok boolean NOT NULL,
  op_status text NOT NULL,
  gross numeric(12,2) NOT NULL DEFAULT 0,
  refunded numeric(12,2) NOT NULL DEFAULT 0,
  net_revenue numeric(12,2) NOT NULL DEFAULT 0,
  discounts numeric(12,2) NOT NULL DEFAULT 0,
  has_discount boolean NOT NULL DEFAULT false,
  profit numeric(12,2),
  collected_at timestamptz,
  payment_gateway text,
  city text,
  governorate text,
  categories text[] NOT NULL DEFAULT '{}',
  fabrics text[] NOT NULL DEFAULT '{}',
  seq_shopify integer,
  seq_op integer
);
CREATE INDEX IF NOT EXISTS cg_purchases_customer_idx ON public.cg_purchases (customer_key, order_date);
CREATE INDEX IF NOT EXISTS cg_purchases_date_idx ON public.cg_purchases (order_date);

CREATE TABLE IF NOT EXISTS public.cg_purchase_items (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_key text NOT NULL,
  customer_key text NOT NULL,
  shopify_product_id text,
  sku text,
  title text,
  category text,
  fabric text,
  size text,
  color text,
  quantity integer NOT NULL DEFAULT 0,
  unit_price numeric(12,2) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS cg_purchase_items_order_idx ON public.cg_purchase_items (order_key);
CREATE INDEX IF NOT EXISTS cg_purchase_items_customer_idx ON public.cg_purchase_items (customer_key);

CREATE TABLE IF NOT EXISTS public.cg_customers (
  customer_key text PRIMARY KEY,
  shopify_customer_ids text[] NOT NULL DEFAULT '{}',
  phones text[] NOT NULL DEFAULT '{}',
  phone text,
  email text,
  name text,
  city text,
  governorate text,
  email_marketing_state text,
  identity_flag text,
  s_orders integer NOT NULL DEFAULT 0,
  s_occasions integer NOT NULL DEFAULT 0,
  s_first date,
  s_last date,
  s_revenue numeric(14,2) NOT NULL DEFAULT 0,
  o_orders integer NOT NULL DEFAULT 0,
  o_occasions integer NOT NULL DEFAULT 0,
  o_first date,
  o_last date,
  o_revenue numeric(14,2) NOT NULL DEFAULT 0,
  o_profit numeric(14,2),
  o_profit_orders integer NOT NULL DEFAULT 0,
  collected_revenue numeric(14,2) NOT NULL DEFAULT 0,
  pending_orders integer NOT NULL DEFAULT 0,
  cancelled_orders integer NOT NULL DEFAULT 0,
  refunded_orders integer NOT NULL DEFAULT 0,
  discount_orders integer NOT NULL DEFAULT 0,
  categories text[] NOT NULL DEFAULT '{}',
  fabrics text[] NOT NULL DEFAULT '{}',
  first_categories text[] NOT NULL DEFAULT '{}',
  avg_interval_days numeric(8,1),
  r_score integer, f_score integer, m_score integer,
  rfm_segment text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cg_customers_last_idx ON public.cg_customers (o_last);

GRANT ALL ON public.cg_settings, public.cg_orders, public.cg_order_items, public.cg_identity_overrides,
  public.cg_purchases, public.cg_purchase_items, public.cg_customers TO service_role;

ALTER TABLE public.cg_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cg_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cg_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cg_identity_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cg_purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cg_purchase_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cg_customers ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------- helpers
CREATE OR REPLACE FUNCTION public.cg_can(p text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
      AND CASE p
        WHEN 'view'   THEN ur.role::text IN ('admin', 'operations', 'finance')
        WHEN 'pii'    THEN ur.role::text IN ('admin', 'operations')
        WHEN 'profit' THEN ur.role::text IN ('admin', 'finance')
        WHEN 'manage' THEN ur.role::text = 'admin'
        ELSE false END)
$$;

CREATE OR REPLACE FUNCTION public.cg_category(p_type text, p_title text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN t ~ 'pillow\s*protector' THEN 'Pillow Protectors'
    WHEN t ~ 'mattress\s*protector|m-protector' THEN 'Mattress Protectors'
    WHEN t ~ 'topper' THEN 'Mattress Toppers'
    WHEN t ~ 'duvet\s*cover' THEN 'Duvet Covers'
    WHEN t ~ 'bamboo' AND t ~ 'comforter|duvet' THEN 'Bamboo Comforters'
    WHEN t ~ 'duvet|comforter' THEN 'Duvets'
    WHEN t ~ 'coverlet' THEN 'Coverlets'
    WHEN t ~ 'throw' THEN 'Throws'
    WHEN t ~ 'fitted|bed\s*sheet|flat\s*sheet' THEN 'Bed Sheets'
    WHEN t ~ 'pillow\s*case|pillowcase' THEN 'Pillowcases'
    WHEN t ~ 'pillow' THEN 'Pillows'
    WHEN nullif(btrim(coalesce(p_type, '')), '') IS NOT NULL THEN
      CASE WHEN p_type = 'Coverlet' THEN 'Coverlets' ELSE p_type END
    ELSE 'Other' END
  FROM (SELECT lower(coalesce(p_title, '')) AS t) x
$$;

CREATE OR REPLACE FUNCTION public.cg_fabric(p_title text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN t ~ 'jers' THEN 'Jersey'
    WHEN t ~ 'percale' THEN 'Percale'
    WHEN t ~ 'sateen|satin' THEN 'Sateen'
    WHEN t ~ 'bamboo' THEN 'Bamboo'
    WHEN t ~ 'microfib' THEN 'Microfiber'
    WHEN t ~ 'feather|down' THEN 'Feather'
    WHEN t ~ 'handmade|hand made|coverlet|throw' THEN 'Handmade'
    WHEN t ~ 'linen' THEN 'Linen'
    ELSE NULL END
  FROM (SELECT lower(coalesce(p_title, '')) AS t) x
$$;

-- ---------------------------------------------------------------- refresh
CREATE OR REPLACE FUNCTION public.cg_refresh()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_cfg jsonb;
  v_today date := (now() AT TIME ZONE 'Africa/Cairo')::date;
  v_purchases integer; v_customers integer;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.cg_can('view') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('cg_refresh'));
  SELECT config INTO v_cfg FROM public.cg_settings WHERE id = 1;

  CREATE TEMP TABLE _cg_base ON COMMIT DROP AS
  SELECT coalesce(h.shopify_order_id, o.shopify_order_id, 'app:' || o.id::text) AS order_key,
         coalesce(h.shopify_order_id, o.shopify_order_id) AS shopify_order_id,
         o.id AS order_id,
         coalesce(o.order_number, h.order_number) AS order_number,
         h.shopify_customer_id AS cid,
         coalesce(public.cg_phone_norm(o.phone), h.phone_norm) AS phone_norm,
         coalesce(nullif(o.phone, ''), h.phone) AS phone,
         h.email,
         coalesce(nullif(nullif(o.customer_full_name, ''), 'Unknown'), h.customer_name) AS name,
         coalesce(nullif(o.city, ''), h.city) AS city,
         coalesce(nullif(o.area, ''), h.province) AS governorate,
         h.email_marketing_state,
         coalesce(h.shopify_created_at, o.shopify_created_at, o.order_date::timestamptz) AS purchased_at,
         (o.id IS NOT NULL) AS in_app,
         coalesce(h.is_test, false) AS is_test,
         coalesce(h.total_price, o.original_total_price, o.total_selling_price, 0) AS gross,
         coalesce(CASE WHEN o.id IS NOT NULL THEN o.total_refunded END, h.total_refunded, 0) AS refunded,
         coalesce(h.total_discounts, 0) AS discounts,
         (coalesce(h.total_discounts, 0) > 0 OR coalesce(array_length(h.discount_codes, 1), 0) > 0) AS has_discount,
         CASE WHEN o.id IS NOT NULL AND o.order_status <> 'Cancelled' THEN o.net_profit END AS profit,
         o.first_archived_at AS collected_at,
         o.payment_gateway,
         CASE WHEN h.shopify_order_id IS NULL THEN o.order_status <> 'Cancelled' AND coalesce(o.refund_status, 'none') <> 'full'
              ELSE h.cancelled_at IS NULL AND NOT (h.total_price > 0 AND h.total_refunded >= h.total_price) END AS shopify_ok,
         CASE WHEN o.id IS NOT NULL THEN
                CASE WHEN o.order_status = 'Cancelled' THEN 'cancelled'
                     WHEN coalesce(o.refund_status, 'none') = 'full' THEN 'refunded'
                     WHEN coalesce(o.rto, false) THEN 'failed'
                     WHEN o.order_status = 'Delivered' OR coalesce(o.delivered, false) OR o.first_archived_at IS NOT NULL THEN 'successful'
                     ELSE 'pending' END
              ELSE
                CASE WHEN h.cancelled_at IS NOT NULL THEN 'cancelled'
                     WHEN h.total_price > 0 AND h.total_refunded >= h.total_price THEN 'refunded'
                     WHEN upper(coalesce(h.fulfillment_status, '')) = 'FULFILLED'
                       OR upper(coalesce(h.financial_status, '')) IN ('PAID', 'PARTIALLY_REFUNDED') THEN 'successful'
                     ELSE 'unverified' END
         END AS op_status
  FROM public.cg_orders h
  FULL OUTER JOIN public.orders o ON o.shopify_order_id = h.shopify_order_id;
  DELETE FROM _cg_base WHERE is_test;

  -- identity: Shopify id <-> phone, one hop each way, then manual overrides
  CREATE TEMP TABLE _cg_key ON COMMIT DROP AS
  WITH ph AS (SELECT phone_norm, min(cid) AS pcid FROM _cg_base WHERE phone_norm IS NOT NULL AND cid IS NOT NULL GROUP BY 1),
  k1 AS (SELECT b.order_key, b.cid,
                coalesce(ph.pcid, b.cid, 'p:' || b.phone_norm, 'o:' || b.order_key) AS k
         FROM _cg_base b LEFT JOIN ph ON ph.phone_norm = b.phone_norm),
  cm AS (SELECT cid, min(k) AS k FROM k1 WHERE cid IS NOT NULL GROUP BY 1)
  SELECT k1.order_key, coalesce(ov.to_key, ov2.to_key, cm.k, k1.k) AS customer_key
  FROM k1
  LEFT JOIN cm ON cm.cid = k1.cid
  LEFT JOIN public.cg_identity_overrides ov ON ov.from_key = coalesce(cm.k, k1.k) AND ov.voided_at IS NULL
  LEFT JOIN public.cg_identity_overrides ov2 ON ov2.from_key = k1.cid AND ov2.voided_at IS NULL;

  DELETE FROM public.cg_purchase_items WHERE true;
  DELETE FROM public.cg_purchases WHERE true;
  DELETE FROM public.cg_customers WHERE true;

  INSERT INTO public.cg_purchase_items (order_key, customer_key, shopify_product_id, sku, title, category, fabric, size, color, quantity, unit_price)
  SELECT b.order_key, k.customer_key, i.shopify_product_id, i.sku, i.product_name,
         public.cg_category(i.product_type, i.product_name), public.cg_fabric(i.product_name),
         i.size, i.color, greatest(i.quantity - coalesce(i.refunded_quantity, 0), 0), coalesce(i.unit_selling_price, 0)
  FROM _cg_base b JOIN _cg_key k USING (order_key)
  JOIN public.order_items i ON i.order_id = b.order_id
  WHERE b.in_app
  UNION ALL
  SELECT b.order_key, k.customer_key, i.shopify_product_id, i.sku, i.title,
         public.cg_category(i.product_type, i.title), public.cg_fabric(i.title),
         NULL, i.variant_title, coalesce(i.current_quantity, i.quantity), i.unit_price
  FROM _cg_base b JOIN _cg_key k USING (order_key)
  JOIN public.cg_order_items i ON i.shopify_order_id = b.shopify_order_id
  WHERE NOT b.in_app;

  INSERT INTO public.cg_purchases (order_key, shopify_order_id, order_id, order_number, customer_key, purchased_at, order_date,
    in_app, shopify_ok, op_status, gross, refunded, net_revenue, discounts, has_discount, profit, collected_at,
    payment_gateway, city, governorate, categories, fabrics, seq_shopify, seq_op)
  SELECT b.order_key, b.shopify_order_id, b.order_id, b.order_number, k.customer_key, b.purchased_at,
         (b.purchased_at AT TIME ZONE 'Africa/Cairo')::date,
         b.in_app, b.shopify_ok, b.op_status, b.gross, b.refunded, greatest(b.gross - b.refunded, 0), b.discounts, b.has_discount,
         b.profit, b.collected_at, b.payment_gateway, b.city, b.governorate,
         coalesce((SELECT array_agg(DISTINCT pi.category ORDER BY pi.category) FROM public.cg_purchase_items pi WHERE pi.order_key = b.order_key AND pi.quantity > 0), '{}'),
         coalesce((SELECT array_agg(DISTINCT pi.fabric ORDER BY pi.fabric) FROM public.cg_purchase_items pi WHERE pi.order_key = b.order_key AND pi.quantity > 0 AND pi.fabric IS NOT NULL), '{}'),
         NULL, NULL
  FROM _cg_base b JOIN _cg_key k USING (order_key);

  UPDATE public.cg_purchases p SET seq_shopify = s.seq
  FROM (SELECT order_key, dense_rank() OVER (PARTITION BY customer_key ORDER BY order_date) AS seq
        FROM public.cg_purchases WHERE shopify_ok) s WHERE s.order_key = p.order_key;
  UPDATE public.cg_purchases p SET seq_op = s.seq
  FROM (SELECT order_key, dense_rank() OVER (PARTITION BY customer_key ORDER BY order_date) AS seq
        FROM public.cg_purchases WHERE op_status = 'successful') s WHERE s.order_key = p.order_key;

  INSERT INTO public.cg_customers (customer_key, shopify_customer_ids, phones, phone, email, name, city, governorate,
    email_marketing_state, identity_flag,
    s_orders, s_occasions, s_first, s_last, s_revenue,
    o_orders, o_occasions, o_first, o_last, o_revenue, o_profit, o_profit_orders, collected_revenue,
    pending_orders, cancelled_orders, refunded_orders, discount_orders, categories, fabrics, first_categories, avg_interval_days)
  SELECT k.customer_key,
         coalesce(array_agg(DISTINCT b.cid) FILTER (WHERE b.cid IS NOT NULL), '{}'),
         coalesce(array_agg(DISTINCT b.phone_norm) FILTER (WHERE b.phone_norm IS NOT NULL), '{}'),
         (array_agg(b.phone ORDER BY b.purchased_at DESC) FILTER (WHERE b.phone IS NOT NULL))[1],
         (array_agg(b.email ORDER BY b.purchased_at DESC) FILTER (WHERE b.email IS NOT NULL))[1],
         (array_agg(b.name ORDER BY b.in_app DESC, b.purchased_at DESC) FILTER (WHERE b.name IS NOT NULL))[1],
         (array_agg(b.city ORDER BY b.purchased_at DESC) FILTER (WHERE b.city IS NOT NULL))[1],
         (array_agg(b.governorate ORDER BY b.purchased_at DESC) FILTER (WHERE b.governorate IS NOT NULL))[1],
         (array_agg(b.email_marketing_state ORDER BY b.purchased_at DESC) FILTER (WHERE b.email_marketing_state IS NOT NULL))[1],
         CASE WHEN count(DISTINCT b.cid) > 1 AND count(DISTINCT lower(split_part(btrim(b.name), ' ', 1))) > 1 THEN 'review_merged_by_phone'
              WHEN count(DISTINCT b.cid) > 1 THEN 'merged_by_phone'
              WHEN count(b.cid) = 0 AND count(b.phone_norm) = 0 THEN 'unidentified'
              WHEN count(b.cid) = 0 THEN 'phone_only' END,
         count(*) FILTER (WHERE p.shopify_ok), count(DISTINCT p.order_date) FILTER (WHERE p.shopify_ok),
         min(p.order_date) FILTER (WHERE p.shopify_ok), max(p.order_date) FILTER (WHERE p.shopify_ok),
         coalesce(sum(p.net_revenue) FILTER (WHERE p.shopify_ok), 0),
         count(*) FILTER (WHERE p.op_status = 'successful'), count(DISTINCT p.order_date) FILTER (WHERE p.op_status = 'successful'),
         min(p.order_date) FILTER (WHERE p.op_status = 'successful'), max(p.order_date) FILTER (WHERE p.op_status = 'successful'),
         coalesce(sum(p.net_revenue) FILTER (WHERE p.op_status = 'successful'), 0),
         sum(p.profit) FILTER (WHERE p.op_status = 'successful' AND p.profit IS NOT NULL),
         count(*) FILTER (WHERE p.op_status = 'successful' AND p.profit IS NOT NULL),
         coalesce(sum(p.net_revenue) FILTER (WHERE p.op_status = 'successful' AND p.collected_at IS NOT NULL), 0),
         count(*) FILTER (WHERE p.op_status IN ('pending', 'unverified')),
         count(*) FILTER (WHERE p.op_status IN ('cancelled', 'failed')),
         count(*) FILTER (WHERE p.op_status = 'refunded'),
         count(*) FILTER (WHERE p.op_status = 'successful' AND p.has_discount),
         '{}', '{}', '{}', NULL
  FROM _cg_base b JOIN _cg_key k USING (order_key) JOIN public.cg_purchases p USING (order_key)
  GROUP BY k.customer_key;

  UPDATE public.cg_customers c SET
    categories = coalesce(x.cats, '{}'), fabrics = coalesce(x.fabs, '{}'), first_categories = coalesce(x.first_cats, '{}')
  FROM (
    SELECT p.customer_key,
           array_agg(DISTINCT cat ORDER BY cat) AS cats,
           (SELECT array_agg(DISTINCT f ORDER BY f) FROM public.cg_purchases p2, unnest(p2.fabrics) f
             WHERE p2.customer_key = p.customer_key AND p2.op_status = 'successful') AS fabs,
           array_agg(DISTINCT cat ORDER BY cat) FILTER (WHERE p.seq_op = 1) AS first_cats
    FROM public.cg_purchases p LEFT JOIN LATERAL unnest(p.categories) cat ON true
    WHERE p.op_status = 'successful' AND cat IS NOT NULL
    GROUP BY p.customer_key) x
  WHERE x.customer_key = c.customer_key;

  UPDATE public.cg_customers c SET avg_interval_days = CASE WHEN c.o_occasions > 1
    THEN round((c.o_last - c.o_first)::numeric / (c.o_occasions - 1), 1) END;

  -- RFM on the operational basis. Frequency is scored on fixed steps: most bedding customers buy once.
  UPDATE public.cg_customers c SET r_score = x.r, f_score = x.f, m_score = x.m,
    rfm_segment = CASE
      WHEN x.days > coalesce((v_cfg->>'inactive_days')::int, 365) THEN 'Inactive'
      WHEN x.days > coalesce((v_cfg->>'at_risk_days')::int, 180) AND (x.f >= 3 OR x.m >= 4) THEN 'At risk'
      WHEN x.days > coalesce((v_cfg->>'at_risk_days')::int, 180) THEN 'Needs attention'
      WHEN x.f >= 4 AND x.m >= 4 THEN 'Champions'
      WHEN x.f >= 4 THEN 'Loyal'
      WHEN x.f = 3 THEN 'Potential loyal'
      WHEN x.m >= 5 THEN 'High value'
      WHEN x.days <= 60 THEN 'Recent'
      ELSE 'Needs attention' END
  FROM (SELECT customer_key, (v_today - o_last) AS days,
               6 - ntile(5) OVER (ORDER BY (v_today - o_last)) AS r,
               CASE WHEN o_occasions >= 4 THEN 5 WHEN o_occasions = 3 THEN 4 WHEN o_occasions = 2 THEN 3 ELSE 1 END AS f,
               ntile(5) OVER (ORDER BY o_revenue) AS m
        FROM public.cg_customers WHERE o_occasions > 0) x
  WHERE x.customer_key = c.customer_key;

  UPDATE public.cg_settings SET last_refresh_at = now() WHERE id = 1;
  SELECT count(*) INTO v_purchases FROM public.cg_purchases;
  SELECT count(*) INTO v_customers FROM public.cg_customers;
  RETURN jsonb_build_object('purchases', v_purchases, 'customers', v_customers, 'refreshed_at', now());
END $$;

-- ---------------------------------------------------------------- qualifying purchases
CREATE OR REPLACE FUNCTION public.cg_q(p_basis text)
RETURNS TABLE (order_key text, order_number text, customer_key text, order_date date, seq integer,
               net_revenue numeric, profit numeric, collected boolean, in_app boolean, has_discount boolean,
               categories text[], fabrics text[], governorate text, payment_gateway text)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT p.order_key, p.order_number, p.customer_key, p.order_date,
         CASE WHEN p_basis = 'shopify' THEN p.seq_shopify ELSE p.seq_op END,
         p.net_revenue, p.profit, p.collected_at IS NOT NULL, p.in_app, p.has_discount,
         p.categories, p.fabrics, p.governorate, p.payment_gateway
  FROM public.cg_purchases p
  WHERE CASE WHEN p_basis = 'shopify' THEN p.shopify_ok ELSE p.op_status = 'successful' END
$$;

-- Headline figures for one period. p_filters keys: category, fabric, governorate, gateway, discount ('used'|'none').
-- Filters narrow the purchases counted IN the period; new/returning always uses the full history.
CREATE OR REPLACE FUNCTION public.cg_period_kpis(p_from date, p_to date, p_basis text, p_filters jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public AS $$
  WITH q AS (SELECT * FROM public.cg_q(p_basis)),
  f AS (SELECT min(order_date) AS first_date, customer_key FROM q GROUP BY customer_key),
  inp AS (
    SELECT q.*, f.first_date FROM q JOIN f USING (customer_key)
    WHERE q.order_date BETWEEN p_from AND p_to
      AND (p_filters->>'category' IS NULL OR p_filters->>'category' = ANY (q.categories))
      AND (p_filters->>'fabric' IS NULL OR p_filters->>'fabric' = ANY (q.fabrics))
      AND (p_filters->>'governorate' IS NULL OR q.governorate = p_filters->>'governorate')
      AND (p_filters->>'gateway' IS NULL OR q.payment_gateway = p_filters->>'gateway')
      AND (p_filters->>'discount' IS NULL OR (p_filters->>'discount' = 'used') = q.has_discount)),
  c AS (SELECT customer_key, min(first_date) AS first_date, count(*) AS orders, count(DISTINCT order_date) AS occasions,
               sum(net_revenue) AS revenue, bool_or(seq > 1) AS has_repeat_order
        FROM inp GROUP BY customer_key)
  SELECT jsonb_build_object(
    'from', p_from, 'to', p_to,
    'customers', (SELECT count(*) FROM c),
    'new_customers', (SELECT count(*) FROM c WHERE first_date >= p_from),
    'returning_customers', (SELECT count(*) FROM c WHERE first_date < p_from),
    'returning_rate', (SELECT round(100.0 * count(*) FILTER (WHERE first_date < p_from) / nullif(count(*), 0), 1) FROM c),
    'shopify_style_returning_customers', (SELECT count(*) FROM c WHERE has_repeat_order),
    'shopify_style_returning_rate', (SELECT round(100.0 * count(*) FILTER (WHERE has_repeat_order) / nullif(count(*), 0), 1) FROM c),
    'orders', (SELECT count(*) FROM inp),
    'occasions', (SELECT coalesce(sum(occasions), 0) FROM c),
    'purchase_frequency', (SELECT round(sum(occasions)::numeric / nullif(count(*), 0), 2) FROM c),
    'net_revenue', (SELECT coalesce(sum(net_revenue), 0) FROM inp),
    'new_customer_revenue', (SELECT coalesce(sum(net_revenue), 0) FROM inp WHERE first_date >= p_from),
    'returning_customer_revenue', (SELECT coalesce(sum(net_revenue), 0) FROM inp WHERE first_date < p_from),
    'first_order_revenue', (SELECT coalesce(sum(net_revenue), 0) FROM inp WHERE seq = 1),
    'repeat_order_revenue', (SELECT coalesce(sum(net_revenue), 0) FROM inp WHERE seq > 1),
    'repeat_orders', (SELECT count(*) FROM inp WHERE seq > 1),
    'repeat_revenue_share', (SELECT round(100.0 * sum(net_revenue) FILTER (WHERE seq > 1) / nullif(sum(net_revenue), 0), 1) FROM inp),
    'collected_revenue', (SELECT coalesce(sum(net_revenue) FILTER (WHERE collected), 0) FROM inp),
    'aov', (SELECT round(sum(net_revenue) / nullif(count(*), 0), 0) FROM inp),
    'aov_new', (SELECT round(sum(net_revenue) / nullif(count(*), 0), 0) FROM inp WHERE first_date >= p_from),
    'aov_returning', (SELECT round(sum(net_revenue) / nullif(count(*), 0), 0) FROM inp WHERE first_date < p_from),
    'aov_discount', (SELECT round(sum(net_revenue) / nullif(count(*), 0), 0) FROM inp WHERE has_discount),
    'aov_full_price', (SELECT round(sum(net_revenue) / nullif(count(*), 0), 0) FROM inp WHERE NOT has_discount),
    'profit', CASE WHEN public.cg_can('profit') THEN (SELECT jsonb_build_object(
        'total', coalesce(sum(profit), 0),
        'repeat', coalesce(sum(profit) FILTER (WHERE seq > 1), 0),
        'new', coalesce(sum(profit) FILTER (WHERE seq = 1), 0),
        'orders_with_profit', count(profit), 'orders_without_profit', count(*) - count(profit)) FROM inp) END)
$$;

CREATE OR REPLACE FUNCTION public.cg_retention(p_from date, p_to date, p_basis text DEFAULT 'operational', p_filters jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Africa/Cairo')::date;
  v_days integer := (p_to - p_from) + 1;
  v_cfg jsonb;
  v jsonb;
BEGIN
  IF NOT public.cg_can('view') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT config INTO v_cfg FROM public.cg_settings WHERE id = 1;

  WITH q AS MATERIALIZED (SELECT * FROM public.cg_q(p_basis)),
  occ AS MATERIALIZED (  -- one row per customer purchase occasion
    SELECT customer_key, order_date, seq, sum(net_revenue) AS revenue,
           lag(order_date) OVER (PARTITION BY customer_key ORDER BY order_date) AS prev_date
    FROM q GROUP BY customer_key, order_date, seq),
  cust AS MATERIALIZED (
    SELECT customer_key, min(order_date) AS first_date, max(order_date) AS last_date, count(*) AS occasions,
           min(order_date) FILTER (WHERE seq = 2) AS second_date, sum(revenue) AS revenue
    FROM occ GROUP BY customer_key),
  gaps AS (SELECT seq, (order_date - prev_date) AS d FROM occ WHERE prev_date IS NOT NULL),
  win AS (SELECT w FROM unnest(ARRAY[7, 14, 30, 45, 60, 90, 180, 365]) w),
  conv AS (
    SELECT w,
      count(*) FILTER (WHERE c.first_date <= v_today - w) AS eligible,
      count(*) FILTER (WHERE c.first_date <= v_today - w AND c.second_date IS NOT NULL AND c.second_date - c.first_date <= w) AS converted,
      count(*) FILTER (WHERE c.first_date BETWEEN p_from AND p_to AND c.first_date <= v_today - w) AS eligible_scope,
      count(*) FILTER (WHERE c.first_date BETWEEN p_from AND p_to AND c.first_date <= v_today - w
                       AND c.second_date IS NOT NULL AND c.second_date - c.first_date <= w) AS converted_scope
    FROM win CROSS JOIN cust c GROUP BY w),
  months AS (
    SELECT to_char(o.order_date, 'YYYY-MM') AS m,
           count(DISTINCT o.customer_key) AS customers,
           count(DISTINCT o.customer_key) FILTER (WHERE c.first_date >= date_trunc('month', o.order_date)::date) AS new_customers,
           count(DISTINCT o.customer_key) FILTER (WHERE c.first_date < date_trunc('month', o.order_date)::date) AS returning_customers,
           sum(o.revenue) AS revenue, coalesce(sum(o.revenue) FILTER (WHERE o.seq > 1), 0) AS repeat_revenue
    FROM occ o JOIN cust c USING (customer_key)
    WHERE o.order_date >= (date_trunc('month', v_today) - interval '23 months')::date
    GROUP BY 1),
  -- win-back: inactive (no purchase for inactive_days) at the start of the period, bought in it
  wb AS (
    SELECT count(*) AS eligible,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM occ o WHERE o.customer_key = x.customer_key AND o.order_date BETWEEN p_from AND p_to)) AS reactivated
    FROM (SELECT customer_key, max(order_date) AS last_before FROM occ WHERE order_date < p_from GROUP BY 1) x
    WHERE x.last_before < p_from - coalesce((v_cfg->>'inactive_days')::int, 365)),
  xs AS (  -- cross-category: later purchase contains a category the first purchase did not
    SELECT count(DISTINCT q1.customer_key) AS repeaters,
           count(DISTINCT q1.customer_key) FILTER (WHERE EXISTS (
             SELECT 1 FROM q q2, unnest(q2.categories) cat
             WHERE q2.customer_key = q1.customer_key AND q2.seq > 1 AND NOT (cat = ANY (fc.cats)))) AS cross_category
    FROM q q1
    JOIN (SELECT customer_key, array_agg(DISTINCT cat) AS cats FROM q, unnest(categories) cat WHERE seq = 1 GROUP BY 1) fc USING (customer_key)
    WHERE q1.seq > 1)
  SELECT jsonb_build_object(
    'basis', p_basis, 'today', v_today,
    'period', public.cg_period_kpis(p_from, p_to, p_basis, p_filters),
    'previous', public.cg_period_kpis(p_from - v_days, p_from - 1, p_basis, p_filters),
    'last_year', public.cg_period_kpis((p_from - interval '1 year')::date, (p_to - interval '1 year')::date, p_basis, p_filters),
    'lifetime', (SELECT jsonb_build_object(
        'customers', count(*),
        'repeat_customers', count(*) FILTER (WHERE occasions >= 2),
        'repeat_rate', round(100.0 * count(*) FILTER (WHERE occasions >= 2) / nullif(count(*), 0), 1),
        'avg_revenue', round(avg(revenue), 0),
        'purchase_frequency', round(avg(occasions), 2),
        'distribution', jsonb_build_object(
          '1', count(*) FILTER (WHERE occasions = 1), '2', count(*) FILTER (WHERE occasions = 2),
          '3', count(*) FILTER (WHERE occasions = 3), '4', count(*) FILTER (WHERE occasions = 4),
          '5', count(*) FILTER (WHERE occasions = 5), '6-10', count(*) FILTER (WHERE occasions BETWEEN 6 AND 10),
          '10+', count(*) FILTER (WHERE occasions > 10)),
        'first_purchase', min(first_date), 'last_purchase', max(last_date)) FROM cust),
    'acquired_in_period', (SELECT jsonb_build_object(
        'customers', count(*), 'repeat_customers', count(*) FILTER (WHERE occasions >= 2),
        'repeat_rate', round(100.0 * count(*) FILTER (WHERE occasions >= 2) / nullif(count(*), 0), 1),
        'avg_revenue', round(avg(revenue), 0)) FROM cust WHERE first_date BETWEEN p_from AND p_to),
    'first_to_second', (SELECT jsonb_agg(jsonb_build_object('days', w, 'eligible', eligible, 'converted', converted,
        'rate', round(100.0 * converted / nullif(eligible, 0), 1),
        'eligible_scope', eligible_scope, 'converted_scope', converted_scope,
        'rate_scope', round(100.0 * converted_scope / nullif(eligible_scope, 0), 1)) ORDER BY w) FROM conv),
    'subsequent', (SELECT jsonb_agg(jsonb_build_object('from', n, 'reached', reached, 'converted', converted,
        'rate', round(100.0 * converted / nullif(reached, 0), 1)) ORDER BY n)
      FROM (SELECT n, count(*) FILTER (WHERE occasions >= n) AS reached, count(*) FILTER (WHERE occasions >= n + 1) AS converted
            FROM generate_series(1, 5) n CROSS JOIN cust GROUP BY n) s),
    'intervals', (SELECT jsonb_build_object(
        'count', count(*), 'mean', round(avg(d), 1),
        'median', percentile_cont(0.5) WITHIN GROUP (ORDER BY d),
        'first_to_second_median', percentile_cont(0.5) WITHIN GROUP (ORDER BY d) FILTER (WHERE seq = 2),
        'first_to_second_mean', round(avg(d) FILTER (WHERE seq = 2), 1),
        'second_to_third_median', percentile_cont(0.5) WITHIN GROUP (ORDER BY d) FILTER (WHERE seq = 3),
        'later_median', percentile_cont(0.5) WITHIN GROUP (ORDER BY d) FILTER (WHERE seq > 3),
        'p25', percentile_cont(0.25) WITHIN GROUP (ORDER BY d), 'p75', percentile_cont(0.75) WITHIN GROUP (ORDER BY d),
        'buckets', jsonb_build_object(
          '1-14', count(*) FILTER (WHERE d <= 14), '15-30', count(*) FILTER (WHERE d BETWEEN 15 AND 30),
          '31-60', count(*) FILTER (WHERE d BETWEEN 31 AND 60), '61-90', count(*) FILTER (WHERE d BETWEEN 61 AND 90),
          '91-180', count(*) FILTER (WHERE d BETWEEN 91 AND 180), '181-365', count(*) FILTER (WHERE d BETWEEN 181 AND 365),
          '365+', count(*) FILTER (WHERE d > 365))) FROM gaps),
    'months', (SELECT jsonb_agg(to_jsonb(months) ORDER BY m) FROM months),
    'win_back', (SELECT jsonb_build_object('eligible', eligible, 'reactivated', reactivated,
        'rate', round(100.0 * reactivated / nullif(eligible, 0), 1),
        'inactive_days', coalesce((v_cfg->>'inactive_days')::int, 365)) FROM wb),
    'cross_sell', (SELECT jsonb_build_object('repeaters', repeaters, 'cross_category', cross_category,
        'rate', round(100.0 * cross_category / nullif(repeaters, 0), 1)) FROM xs),
    'coverage', (SELECT jsonb_build_object(
        'history_orders', (SELECT count(*) FROM public.cg_orders),
        'history_complete_at', s.history_complete_at, 'last_refresh_at', s.last_refresh_at,
        'earliest_purchase', (SELECT min(order_date) FROM public.cg_purchases),
        'app_orders_from', (SELECT min(order_date) FROM public.cg_purchases WHERE in_app),
        'proxy_orders', (SELECT count(*) FROM public.cg_purchases WHERE NOT in_app AND op_status = 'successful'))
      FROM public.cg_settings s WHERE s.id = 1)
  ) INTO v;
  RETURN v;
END $$;

-- Monthly acquisition cohorts. Cells after the current month are omitted (unavailable, not zero).
CREATE OR REPLACE FUNCTION public.cg_cohorts(p_basis text DEFAULT 'operational', p_months integer DEFAULT 18)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb; v_this date := date_trunc('month', (now() AT TIME ZONE 'Africa/Cairo'))::date;
BEGIN
  IF NOT public.cg_can('view') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  WITH q AS MATERIALIZED (SELECT customer_key, order_date, net_revenue, profit FROM public.cg_q(p_basis)),
  f AS (SELECT customer_key, date_trunc('month', min(order_date))::date AS cohort FROM q GROUP BY 1),
  a AS (
    SELECT f.cohort,
           (extract(year FROM age(date_trunc('month', q.order_date), f.cohort)) * 12
            + extract(month FROM age(date_trunc('month', q.order_date), f.cohort)))::int AS k,
           q.customer_key, q.net_revenue, q.profit
    FROM q JOIN f USING (customer_key)
    WHERE f.cohort >= (v_this - make_interval(months => p_months - 1))::date),
  cell AS (SELECT cohort, k, count(DISTINCT customer_key) AS active, sum(net_revenue) AS revenue, sum(profit) AS profit FROM a GROUP BY 1, 2),
  size AS (SELECT cohort, active AS customers, revenue AS first_revenue FROM cell WHERE k = 0),
  grid AS (SELECT s.cohort, s.customers, s.first_revenue, g.k
           FROM size s CROSS JOIN LATERAL generate_series(0,
             (extract(year FROM age(v_this, s.cohort)) * 12 + extract(month FROM age(v_this, s.cohort)))::int) g(k)),
  cum AS (SELECT g.cohort, g.k,
                 (SELECT count(DISTINCT a.customer_key) FROM a WHERE a.cohort = g.cohort AND a.k BETWEEN 1 AND g.k) AS cum_repeaters,
                 (SELECT coalesce(sum(a.net_revenue), 0) FROM a WHERE a.cohort = g.cohort AND a.k <= g.k) AS cum_revenue
          FROM grid g)
  SELECT jsonb_build_object('basis', p_basis, 'current_month', v_this, 'cohorts', coalesce(jsonb_agg(row ORDER BY row->>'cohort'), '[]'::jsonb))
  INTO v
  FROM (
    SELECT jsonb_build_object('cohort', to_char(g.cohort, 'YYYY-MM'), 'customers', g.customers, 'first_revenue', g.first_revenue,
      'cells', jsonb_agg(jsonb_build_object(
        'k', g.k, 'active', coalesce(c.active, 0),
        'active_rate', round(100.0 * coalesce(c.active, 0) / nullif(g.customers, 0), 1),
        'cum_repeaters', cum.cum_repeaters,
        'cum_rate', round(100.0 * cum.cum_repeaters / nullif(g.customers, 0), 1),
        'revenue', coalesce(c.revenue, 0),
        'revenue_rate', round(100.0 * coalesce(c.revenue, 0) / nullif(g.first_revenue, 0), 1),
        'cum_revenue_per_customer', round(cum.cum_revenue / nullif(g.customers, 0), 0),
        'profit', CASE WHEN public.cg_can('profit') THEN c.profit END) ORDER BY g.k)) AS row
    FROM grid g
    LEFT JOIN cell c ON c.cohort = g.cohort AND c.k = g.k
    JOIN cum ON cum.cohort = g.cohort AND cum.k = g.k
    GROUP BY g.cohort, g.customers, g.first_revenue) r;
  RETURN v;
END $$;

-- Customer list. p_filters: segment, governorate, category, fabric, min_orders, max_orders, min_spend, max_spend,
-- last_before, last_after, first_from, first_to, purchased_from, purchased_to, discount ('only'|'never'), flag.
CREATE OR REPLACE FUNCTION public.cg_customer_list(p_filters jsonb DEFAULT '{}'::jsonb, p_search text DEFAULT NULL,
  p_sort text DEFAULT 'last', p_limit integer DEFAULT 50, p_offset integer DEFAULT 0, p_basis text DEFAULT 'operational')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb; v_pii boolean := public.cg_can('pii'); v_profit boolean := public.cg_can('profit');
  v_q text := nullif(lower(btrim(coalesce(p_search, ''))), '');
  v_qd text := nullif(regexp_replace(coalesce(p_search, ''), '\D', '', 'g'), '');
  v_today date := (now() AT TIME ZONE 'Africa/Cairo')::date;
BEGIN
  IF NOT public.cg_can('view') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  WITH base AS (
    SELECT c.*,
           CASE WHEN p_basis = 'shopify' THEN c.s_occasions ELSE c.o_occasions END AS occ,
           CASE WHEN p_basis = 'shopify' THEN c.s_orders ELSE c.o_orders END AS ord,
           CASE WHEN p_basis = 'shopify' THEN c.s_revenue ELSE c.o_revenue END AS rev,
           CASE WHEN p_basis = 'shopify' THEN c.s_first ELSE c.o_first END AS first_d,
           CASE WHEN p_basis = 'shopify' THEN c.s_last ELSE c.o_last END AS last_d
    FROM public.cg_customers c),
  f AS (
    SELECT * FROM base b
    WHERE (p_filters ? 'include_no_purchase' OR b.occ > 0)
      AND (p_filters->>'segment' IS NULL OR b.rfm_segment = p_filters->>'segment')
      AND (p_filters->>'governorate' IS NULL OR b.governorate = p_filters->>'governorate')
      AND (p_filters->>'category' IS NULL OR p_filters->>'category' = ANY (b.categories))
      AND (p_filters->>'not_category' IS NULL OR NOT (p_filters->>'not_category' = ANY (b.categories)))
      AND (p_filters->>'fabric' IS NULL OR p_filters->>'fabric' = ANY (b.fabrics))
      AND (p_filters->>'not_fabric' IS NULL OR NOT (p_filters->>'not_fabric' = ANY (b.fabrics)))
      AND (p_filters->>'min_orders' IS NULL OR b.occ >= (p_filters->>'min_orders')::int)
      AND (p_filters->>'max_orders' IS NULL OR b.occ <= (p_filters->>'max_orders')::int)
      AND (p_filters->>'min_spend' IS NULL OR b.rev >= (p_filters->>'min_spend')::numeric)
      AND (p_filters->>'max_spend' IS NULL OR b.rev <= (p_filters->>'max_spend')::numeric)
      AND (p_filters->>'last_before' IS NULL OR b.last_d < (p_filters->>'last_before')::date)
      AND (p_filters->>'last_after' IS NULL OR b.last_d >= (p_filters->>'last_after')::date)
      AND (p_filters->>'first_from' IS NULL OR b.first_d >= (p_filters->>'first_from')::date)
      AND (p_filters->>'first_to' IS NULL OR b.first_d <= (p_filters->>'first_to')::date)
      AND (p_filters->>'discount' IS NULL
           OR (p_filters->>'discount' = 'only' AND b.o_orders > 0 AND b.discount_orders = b.o_orders)
           OR (p_filters->>'discount' = 'never' AND b.discount_orders = 0))
      AND (p_filters->>'flag' IS NULL OR b.identity_flag = p_filters->>'flag')
      AND (NOT (p_filters ? 'multi_category') OR cardinality(b.categories) >= 2)
      AND (NOT (p_filters ? 'single_category') OR cardinality(b.categories) = 1)
      AND (p_filters->>'purchased_from' IS NULL OR EXISTS (
            SELECT 1 FROM public.cg_q(p_basis) q WHERE q.customer_key = b.customer_key
              AND q.order_date BETWEEN (p_filters->>'purchased_from')::date AND coalesce((p_filters->>'purchased_to')::date, v_today)))
      AND (v_q IS NULL OR lower(coalesce(b.name, '')) LIKE '%' || v_q || '%'
           OR (v_pii AND v_qd IS NOT NULL AND length(v_qd) >= 4 AND EXISTS (SELECT 1 FROM unnest(b.phones) ph WHERE ph LIKE '%' || right(v_qd, 10) || '%'))
           OR (v_pii AND lower(coalesce(b.email, '')) LIKE '%' || v_q || '%')
           OR b.customer_key = btrim(p_search))),
  page AS (
    SELECT * FROM f
    ORDER BY CASE WHEN p_sort = 'spend' THEN f.rev END DESC NULLS LAST,
             CASE WHEN p_sort = 'orders' THEN f.occ END DESC NULLS LAST,
             CASE WHEN p_sort = 'first' THEN f.first_d END DESC NULLS LAST,
             f.last_d DESC NULLS LAST, f.customer_key
    LIMIT least(greatest(p_limit, 1), 5000) OFFSET greatest(p_offset, 0))
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM f),
    'total_revenue', (SELECT coalesce(sum(rev), 0) FROM f),
    'pii', v_pii,
    'rows', coalesce((SELECT jsonb_agg(jsonb_build_object(
      'key', customer_key, 'name', name,
      'phone', CASE WHEN v_pii THEN phone END, 'email', CASE WHEN v_pii THEN email END,
      'city', city, 'governorate', governorate,
      'orders', ord, 'occasions', occ, 'revenue', rev, 'aov', round(rev / nullif(ord, 0), 0),
      'profit', CASE WHEN v_profit THEN o_profit END,
      'first', first_d, 'last', last_d, 'days_since', v_today - last_d,
      'segment', rfm_segment, 'categories', categories, 'fabrics', fabrics,
      'discount_orders', discount_orders, 'flag', identity_flag,
      'pending', pending_orders, 'email_marketing', email_marketing_state)) FROM page), '[]'::jsonb))
  INTO v;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.cg_customer_profile(p_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb; v_pii boolean := public.cg_can('pii'); v_profit boolean := public.cg_can('profit');
  v_today date := (now() AT TIME ZONE 'Africa/Cairo')::date;
BEGIN
  IF NOT public.cg_can('view') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT jsonb_build_object(
    'customer', (SELECT to_jsonb(c) - 'phone' - 'phones' - 'email' - 'o_profit'
        || jsonb_build_object('phone', CASE WHEN v_pii THEN c.phone END, 'phones', CASE WHEN v_pii THEN to_jsonb(c.phones) END,
             'email', CASE WHEN v_pii THEN c.email END, 'o_profit', CASE WHEN v_profit THEN c.o_profit END,
             'days_since', v_today - c.o_last)
      FROM public.cg_customers c WHERE c.customer_key = p_key),
    'orders', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'order_key', p.order_key, 'order_id', p.order_id, 'order_number', p.order_number, 'date', p.order_date,
        'status', p.op_status, 'in_app', p.in_app, 'shopify_ok', p.shopify_ok,
        'gross', p.gross, 'refunded', p.refunded, 'net', p.net_revenue, 'discounts', p.discounts,
        'profit', CASE WHEN v_profit THEN p.profit END, 'collected_at', p.collected_at,
        'gateway', p.payment_gateway, 'seq', p.seq_op,
        'items', coalesce((SELECT jsonb_agg(jsonb_build_object('title', i.title, 'category', i.category, 'fabric', i.fabric,
                   'size', i.size, 'color', i.color, 'qty', i.quantity, 'price', i.unit_price, 'sku', i.sku))
                 FROM public.cg_purchase_items i WHERE i.order_key = p.order_key), '[]'::jsonb)) ORDER BY p.purchased_at DESC)
      FROM public.cg_purchases p WHERE p.customer_key = p_key), '[]'::jsonb),
    'preferences', (SELECT jsonb_build_object(
        'sizes', (SELECT jsonb_agg(jsonb_build_object('value', size, 'qty', n) ORDER BY n DESC) FROM (
            SELECT i.size, sum(i.quantity) AS n FROM public.cg_purchase_items i JOIN public.cg_purchases p USING (order_key)
            WHERE i.customer_key = p_key AND p.op_status = 'successful' AND i.size IS NOT NULL GROUP BY 1) s),
        'colors', (SELECT jsonb_agg(jsonb_build_object('value', color, 'qty', n) ORDER BY n DESC) FROM (
            SELECT i.color, sum(i.quantity) AS n FROM public.cg_purchase_items i JOIN public.cg_purchases p USING (order_key)
            WHERE i.customer_key = p_key AND p.op_status = 'successful' AND i.color IS NOT NULL AND i.color <> 'Default Title' GROUP BY 1) s),
        'fabrics', (SELECT jsonb_agg(jsonb_build_object('value', fabric, 'qty', n) ORDER BY n DESC) FROM (
            SELECT i.fabric, sum(i.quantity) AS n FROM public.cg_purchase_items i JOIN public.cg_purchases p USING (order_key)
            WHERE i.customer_key = p_key AND p.op_status = 'successful' AND i.fabric IS NOT NULL GROUP BY 1) s),
        'categories', (SELECT jsonb_agg(jsonb_build_object('value', category, 'qty', n) ORDER BY n DESC) FROM (
            SELECT i.category, sum(i.quantity) AS n FROM public.cg_purchase_items i JOIN public.cg_purchases p USING (order_key)
            WHERE i.customer_key = p_key AND p.op_status = 'successful' GROUP BY 1) s),
        'price_min', (SELECT min(i.unit_price) FROM public.cg_purchase_items i JOIN public.cg_purchases p USING (order_key)
            WHERE i.customer_key = p_key AND p.op_status = 'successful' AND i.unit_price > 0),
        'price_max', (SELECT max(i.unit_price) FROM public.cg_purchase_items i JOIN public.cg_purchases p USING (order_key)
            WHERE i.customer_key = p_key AND p.op_status = 'successful')))
  ) INTO v;
  RETURN v;
END $$;

-- Product intelligence: retention by first-purchase category / fabric / product, next-purchase transitions,
-- same-order pairs. Correlation only; sample sizes included.
CREATE OR REPLACE FUNCTION public.cg_product_intel(p_basis text DEFAULT 'operational')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb; v_today date := (now() AT TIME ZONE 'Africa/Cairo')::date; v_profit boolean := public.cg_can('profit');
BEGIN
  IF NOT public.cg_can('view') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  WITH q AS MATERIALIZED (SELECT * FROM public.cg_q(p_basis)),
  cust AS MATERIALIZED (
    SELECT customer_key, min(order_date) AS first_date, count(DISTINCT order_date) AS occasions,
           min(order_date) FILTER (WHERE seq = 2) AS second_date, sum(net_revenue) AS revenue, sum(profit) AS profit
    FROM q GROUP BY 1),
  it AS MATERIALIZED (
    SELECT q.customer_key, q.seq, q.order_key, i.category, i.fabric, i.title, i.quantity, i.unit_price
    FROM q JOIN public.cg_purchase_items i USING (order_key) WHERE i.quantity > 0),
  dims AS (
    SELECT DISTINCT 'category' AS dim, customer_key, category AS val FROM it WHERE seq = 1
    UNION SELECT DISTINCT 'fabric', customer_key, fabric FROM it WHERE seq = 1 AND fabric IS NOT NULL
    UNION SELECT DISTINCT 'product', customer_key, title FROM it WHERE seq = 1 AND title IS NOT NULL),
  byfirst AS (
    SELECT d.dim, d.val, count(*) AS customers,
           count(*) FILTER (WHERE c.occasions >= 2) AS repeaters,
           count(*) FILTER (WHERE c.first_date <= v_today - 90) AS matured_90,
           count(*) FILTER (WHERE c.first_date <= v_today - 90 AND c.second_date - c.first_date <= 90) AS repeat_90,
           round(avg(c.revenue), 0) AS avg_ltv,
           round(avg(c.profit), 0) AS avg_profit,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY (c.second_date - c.first_date)) FILTER (WHERE c.second_date IS NOT NULL) AS median_days_to_second
    FROM dims d JOIN cust c USING (customer_key) GROUP BY 1, 2),
  trans AS (
    SELECT a.category AS from_cat, b.category AS to_cat, count(DISTINCT a.customer_key) AS customers
    FROM (SELECT DISTINCT customer_key, category FROM it WHERE seq = 1) a
    JOIN (SELECT DISTINCT customer_key, category FROM it WHERE seq = 2) b USING (customer_key)
    GROUP BY 1, 2),
  ftrans AS (
    SELECT a.fabric AS from_fabric, b.fabric AS to_fabric, count(DISTINCT a.customer_key) AS customers
    FROM (SELECT DISTINCT customer_key, fabric FROM it WHERE seq = 1 AND fabric IS NOT NULL) a
    JOIN (SELECT DISTINCT customer_key, fabric FROM it WHERE seq > 1 AND fabric IS NOT NULL) b USING (customer_key)
    GROUP BY 1, 2),
  pairs AS (
    SELECT a.category AS a, b.category AS b, count(DISTINCT a.order_key) AS orders
    FROM (SELECT DISTINCT order_key, category FROM it) a
    JOIN (SELECT DISTINCT order_key, category FROM it) b ON b.order_key = a.order_key AND a.category < b.category
    GROUP BY 1, 2),
  cats AS (
    SELECT category, count(DISTINCT customer_key) AS customers, count(DISTINCT order_key) AS orders,
           sum(quantity) AS units, sum(quantity * unit_price) AS sales,
           count(DISTINCT customer_key) FILTER (WHERE seq > 1) AS repeat_buyers
    FROM it GROUP BY 1)
  SELECT jsonb_build_object('basis', p_basis,
    'by_first', (SELECT jsonb_agg(jsonb_build_object('dim', dim, 'value', val, 'customers', customers, 'repeaters', repeaters,
        'repeat_rate', round(100.0 * repeaters / nullif(customers, 0), 1),
        'matured_90', matured_90, 'repeat_90', repeat_90, 'repeat_90_rate', round(100.0 * repeat_90 / nullif(matured_90, 0), 1),
        'avg_ltv', avg_ltv, 'avg_profit', CASE WHEN v_profit THEN avg_profit END,
        'median_days_to_second', median_days_to_second) ORDER BY customers DESC)
      FROM byfirst WHERE dim <> 'product' OR customers >= 5),
    'transitions', (SELECT jsonb_agg(to_jsonb(trans) ORDER BY customers DESC) FROM trans),
    'fabric_transitions', (SELECT jsonb_agg(to_jsonb(ftrans) ORDER BY customers DESC) FROM ftrans),
    'pairs', (SELECT jsonb_agg(to_jsonb(pairs) ORDER BY orders DESC) FROM pairs),
    'categories', (SELECT jsonb_agg(to_jsonb(cats) ORDER BY customers DESC) FROM cats)) INTO v;
  RETURN v;
END $$;

-- Dynamic segments (rules documented in `rule`) + cross-sell opportunities. Counts only; lists come
-- from cg_customer_list with the returned `filters`.
CREATE OR REPLACE FUNCTION public.cg_segments()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb; v_cfg jsonb; v_today date := (now() AT TIME ZONE 'Africa/Cairo')::date;
  v_hv numeric; v_vip numeric; v_risk int; v_inactive int; v_r1 int; v_r2 int; v_aov numeric;
BEGIN
  IF NOT public.cg_can('view') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT config INTO v_cfg FROM public.cg_settings WHERE id = 1;
  v_hv := coalesce((v_cfg->>'high_value_min')::numeric, 5000); v_vip := coalesce((v_cfg->>'vip_min')::numeric, 10000);
  v_risk := coalesce((v_cfg->>'at_risk_days')::int, 180); v_inactive := coalesce((v_cfg->>'inactive_days')::int, 365);
  v_r1 := coalesce((v_cfg->>'second_purchase_ready_from_days')::int, 30); v_r2 := coalesce((v_cfg->>'second_purchase_ready_to_days')::int, 120);
  SELECT round(avg(net_revenue), 0) INTO v_aov FROM public.cg_purchases WHERE op_status = 'successful' AND order_date >= v_today - 365;

  WITH c AS (SELECT * FROM public.cg_customers WHERE o_occasions > 0),
  seg(id, title, title_ar, rule, n, revenue, filters) AS (
    SELECT 'first_time', 'One successful purchase', 'عميل اشترى مرة واحدة', 'Exactly 1 successful purchase occasion', count(*) FILTER (WHERE o_occasions = 1), sum(o_revenue) FILTER (WHERE o_occasions = 1), jsonb_build_object('max_orders', 1) FROM c
    UNION ALL SELECT 'returning', 'Returning customers', 'عملاء رجعوا اشتروا', '2 or more purchase occasions', count(*) FILTER (WHERE o_occasions >= 2), sum(o_revenue) FILTER (WHERE o_occasions >= 2), jsonb_build_object('min_orders', 2) FROM c
    UNION ALL SELECT 'high_frequency', 'High-frequency customers', 'عملاء متكررين', '3 or more purchase occasions', count(*) FILTER (WHERE o_occasions >= 3), sum(o_revenue) FILTER (WHERE o_occasions >= 3), jsonb_build_object('min_orders', 3) FROM c
    UNION ALL SELECT 'high_value', 'High value (EGP ' || v_hv || '–' || (v_vip - 1) || ')', 'قيمة عالية', 'Lifetime net spend between high_value_min and vip_min', count(*) FILTER (WHERE o_revenue >= v_hv AND o_revenue < v_vip), sum(o_revenue) FILTER (WHERE o_revenue >= v_hv AND o_revenue < v_vip), jsonb_build_object('min_spend', v_hv, 'max_spend', v_vip - 0.01) FROM c
    UNION ALL SELECT 'vip', 'VIP (EGP ' || v_vip || '+)', 'VIP', 'Lifetime net spend at or above vip_min', count(*) FILTER (WHERE o_revenue >= v_vip), sum(o_revenue) FILTER (WHERE o_revenue >= v_vip), jsonb_build_object('min_spend', v_vip) FROM c
    UNION ALL SELECT 'potential_vip', 'Potential VIP', 'VIP محتمل', 'Spend within 30% below vip_min and bought in the last at_risk_days', count(*) FILTER (WHERE o_revenue >= v_vip * 0.7 AND o_revenue < v_vip AND o_last >= v_today - v_risk), sum(o_revenue) FILTER (WHERE o_revenue >= v_vip * 0.7 AND o_revenue < v_vip AND o_last >= v_today - v_risk), jsonb_build_object('min_spend', v_vip * 0.7, 'max_spend', v_vip - 0.01, 'last_after', v_today - v_risk) FROM c
    UNION ALL SELECT 'ready_second', 'Likely ready for a second purchase', 'جاهز للشراء التاني', 'One purchase, ' || v_r1 || '–' || v_r2 || ' days ago', count(*) FILTER (WHERE o_occasions = 1 AND o_last BETWEEN v_today - v_r2 AND v_today - v_r1), sum(o_revenue) FILTER (WHERE o_occasions = 1 AND o_last BETWEEN v_today - v_r2 AND v_today - v_r1), jsonb_build_object('max_orders', 1, 'last_after', v_today - v_r2, 'last_before', v_today - v_r1 + 1) FROM c
    UNION ALL SELECT 'multi_category', 'Bought multiple categories', 'اشترى أكتر من فئة', '2 or more product categories', count(*) FILTER (WHERE cardinality(categories) >= 2), sum(o_revenue) FILTER (WHERE cardinality(categories) >= 2), jsonb_build_object('multi_category', true) FROM c
    UNION ALL SELECT 'full_price', 'Full-price customers', 'بيشتري بالسعر الكامل', 'No successful order used a discount', count(*) FILTER (WHERE discount_orders = 0), sum(o_revenue) FILTER (WHERE discount_orders = 0), jsonb_build_object('discount', 'never') FROM c
    UNION ALL SELECT 'discount_only', 'Discount-driven customers', 'بيشتري بالخصم بس', 'Every successful order used a discount', count(*) FILTER (WHERE discount_orders = o_orders), sum(o_revenue) FILTER (WHERE discount_orders = o_orders), jsonb_build_object('discount', 'only') FROM c
    UNION ALL SELECT 'at_risk', 'At risk of inactivity', 'معرض للتوقف', 'Last purchase ' || v_risk || '–' || v_inactive || ' days ago', count(*) FILTER (WHERE o_last < v_today - v_risk AND o_last >= v_today - v_inactive), sum(o_revenue) FILTER (WHERE o_last < v_today - v_risk AND o_last >= v_today - v_inactive), jsonb_build_object('last_before', v_today - v_risk, 'last_after', v_today - v_inactive) FROM c
    UNION ALL SELECT 'inactive', 'Inactive', 'غير نشط', 'No purchase for more than ' || v_inactive || ' days', count(*) FILTER (WHERE o_last < v_today - v_inactive), sum(o_revenue) FILTER (WHERE o_last < v_today - v_inactive), jsonb_build_object('last_before', v_today - v_inactive) FROM c
    UNION ALL SELECT 'inactive_high_value', 'High-value customers gone quiet', 'قيمة عالية وتوقف', 'Spend ≥ high_value_min and no purchase for more than at_risk_days', count(*) FILTER (WHERE o_revenue >= v_hv AND o_last < v_today - v_risk), sum(o_revenue) FILTER (WHERE o_revenue >= v_hv AND o_last < v_today - v_risk), jsonb_build_object('min_spend', v_hv, 'last_before', v_today - v_risk) FROM c
  ),
  opp(id, title, title_ar, rule, n, unit_value, filters) AS (
    SELECT 'sheets_no_protector', 'Bought fitted sheets, no mattress protector', 'اشترى ملايات من غير واقي مرتبة', 'Has Bed Sheets, never Mattress Protectors',
           count(*) FILTER (WHERE 'Bed Sheets' = ANY (categories) AND NOT ('Mattress Protectors' = ANY (categories))),
           (SELECT round(avg(unit_price), 0) FROM public.cg_purchase_items WHERE category = 'Mattress Protectors' AND unit_price > 0),
           jsonb_build_object('category', 'Bed Sheets', 'not_category', 'Mattress Protectors') FROM c
    UNION ALL SELECT 'sheets_no_pillowcases', 'Bought fitted sheets, no extra pillowcases', 'اشترى ملايات من غير أكياس مخدات إضافية', 'Has Bed Sheets, never standalone Pillowcases',
           count(*) FILTER (WHERE 'Bed Sheets' = ANY (categories) AND NOT ('Pillowcases' = ANY (categories))),
           (SELECT round(avg(unit_price), 0) FROM public.cg_purchase_items WHERE category = 'Pillowcases' AND unit_price > 0),
           jsonb_build_object('category', 'Bed Sheets', 'not_category', 'Pillowcases') FROM c
    UNION ALL SELECT 'cover_no_duvet', 'Bought a duvet cover, no duvet', 'اشترى كفر لحاف من غير لحاف', 'Has Duvet Covers, never Duvets',
           count(*) FILTER (WHERE 'Duvet Covers' = ANY (categories) AND NOT ('Duvets' = ANY (categories))),
           (SELECT round(avg(unit_price), 0) FROM public.cg_purchase_items WHERE category = 'Duvets' AND unit_price > 0),
           jsonb_build_object('category', 'Duvet Covers', 'not_category', 'Duvets') FROM c
    UNION ALL SELECT 'duvet_no_cover', 'Bought a duvet, no duvet cover', 'اشترى لحاف من غير كفر', 'Has Duvets, never Duvet Covers',
           count(*) FILTER (WHERE 'Duvets' = ANY (categories) AND NOT ('Duvet Covers' = ANY (categories))),
           (SELECT round(avg(unit_price), 0) FROM public.cg_purchase_items WHERE category = 'Duvet Covers' AND unit_price > 0),
           jsonb_build_object('category', 'Duvets', 'not_category', 'Duvet Covers') FROM c
    UNION ALL SELECT 'coverlet_no_sheets', 'Bought a handmade coverlet, no fitted sheets', 'اشترى كوفرليه من غير ملايات', 'Has Coverlets, never Bed Sheets',
           count(*) FILTER (WHERE 'Coverlets' = ANY (categories) AND NOT ('Bed Sheets' = ANY (categories))),
           (SELECT round(avg(unit_price), 0) FROM public.cg_purchase_items WHERE category = 'Bed Sheets' AND unit_price > 0),
           jsonb_build_object('category', 'Coverlets', 'not_category', 'Bed Sheets') FROM c
    UNION ALL SELECT 'pillows_no_protector', 'Bought pillows, no pillow protector', 'اشترى مخدات من غير واقي مخدة', 'Has Pillows, never Pillow Protectors',
           count(*) FILTER (WHERE 'Pillows' = ANY (categories) AND NOT ('Pillow Protectors' = ANY (categories))),
           (SELECT round(avg(unit_price), 0) FROM public.cg_purchase_items WHERE category = 'Pillow Protectors' AND unit_price > 0),
           jsonb_build_object('category', 'Pillows', 'not_category', 'Pillow Protectors') FROM c
    UNION ALL SELECT 'jersey_no_percale', 'Jersey customers who never tried Percale', 'عملاء چيرسي ماجربوش بيركال', 'Has Jersey, never Percale',
           count(*) FILTER (WHERE 'Jersey' = ANY (fabrics) AND NOT ('Percale' = ANY (fabrics))),
           (SELECT round(avg(unit_price), 0) FROM public.cg_purchase_items WHERE fabric = 'Percale' AND category = 'Bed Sheets' AND unit_price > 0),
           jsonb_build_object('fabric', 'Jersey', 'not_fabric', 'Percale') FROM c
    UNION ALL SELECT 'single_category', 'Bought only one product category', 'اشترى فئة واحدة بس', 'Exactly one category across all purchases',
           count(*) FILTER (WHERE cardinality(categories) = 1), v_aov, jsonb_build_object('single_category', true) FROM c
  )
  SELECT jsonb_build_object(
    'config', v_cfg, 'today', v_today,
    'segments', (SELECT jsonb_agg(jsonb_build_object('id', id, 'title', title, 'title_ar', title_ar, 'rule', rule,
        'customers', n, 'revenue', coalesce(revenue, 0), 'filters', filters)) FROM seg),
    'rfm', (SELECT jsonb_agg(jsonb_build_object('segment', rfm_segment, 'customers', n, 'revenue', revenue, 'avg_days', avg_days) ORDER BY n DESC)
            FROM (SELECT rfm_segment, count(*) AS n, sum(o_revenue) AS revenue, round(avg(v_today - o_last), 0) AS avg_days FROM c GROUP BY 1) r),
    'opportunities', (SELECT jsonb_agg(jsonb_build_object('id', id, 'title', title, 'title_ar', title_ar, 'rule', rule,
        'customers', n, 'unit_value', unit_value, 'addressable_value', n * coalesce(unit_value, 0), 'filters', filters) ORDER BY n * coalesce(unit_value, 0) DESC) FROM opp),
    'governorates', (SELECT jsonb_agg(g ORDER BY g) FROM (SELECT DISTINCT governorate AS g FROM c WHERE governorate IS NOT NULL) x)
  ) INTO v;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.cg_data_quality()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb;
BEGIN
  IF NOT public.cg_can('view') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT jsonb_build_object(
    'settings', (SELECT to_jsonb(s) FROM public.cg_settings s WHERE id = 1),
    'history_orders', (SELECT count(*) FROM public.cg_orders),
    'history_test_orders', (SELECT count(*) FROM public.cg_orders WHERE is_test),
    'history_range', (SELECT jsonb_build_object('from', min(shopify_created_at), 'to', max(shopify_created_at)) FROM public.cg_orders),
    'app_orders', (SELECT count(*) FROM public.orders),
    'app_orders_missing_from_history', (SELECT count(*) FROM public.orders o WHERE NOT EXISTS (SELECT 1 FROM public.cg_orders h WHERE h.shopify_order_id = o.shopify_order_id)),
    'purchases', (SELECT jsonb_build_object('all', count(*),
        'shopify_ok', count(*) FILTER (WHERE shopify_ok),
        'successful', count(*) FILTER (WHERE op_status = 'successful'),
        'successful_proxy', count(*) FILTER (WHERE op_status = 'successful' AND NOT in_app),
        'pending', count(*) FILTER (WHERE op_status = 'pending'),
        'unverified', count(*) FILTER (WHERE op_status = 'unverified'),
        'cancelled', count(*) FILTER (WHERE op_status = 'cancelled'),
        'failed', count(*) FILTER (WHERE op_status = 'failed'),
        'refunded', count(*) FILTER (WHERE op_status = 'refunded'),
        'partial_refund', count(*) FILTER (WHERE op_status = 'successful' AND refunded > 0),
        'without_profit', count(*) FILTER (WHERE op_status = 'successful' AND profit IS NULL),
        'without_items', count(*) FILTER (WHERE cardinality(categories) = 0),
        'not_collected', count(*) FILTER (WHERE op_status = 'successful' AND in_app AND collected_at IS NULL)) FROM public.cg_purchases),
    'customers', (SELECT jsonb_build_object('all', count(*),
        'with_successful_purchase', count(*) FILTER (WHERE o_occasions > 0),
        'shopify_identified', count(*) FILTER (WHERE cardinality(shopify_customer_ids) > 0),
        'phone_only', count(*) FILTER (WHERE identity_flag = 'phone_only'),
        'unidentified', count(*) FILTER (WHERE identity_flag = 'unidentified'),
        'merged_by_phone', count(*) FILTER (WHERE identity_flag = 'merged_by_phone'),
        'review_merged_by_phone', count(*) FILTER (WHERE identity_flag = 'review_merged_by_phone'),
        'no_phone', count(*) FILTER (WHERE cardinality(phones) = 0),
        'no_email', count(*) FILTER (WHERE email IS NULL),
        'email_subscribed', count(*) FILTER (WHERE upper(coalesce(email_marketing_state, '')) = 'SUBSCRIBED')) FROM public.cg_customers),
    'manual_merges', (SELECT count(*) FROM public.cg_identity_overrides WHERE voided_at IS NULL)
  ) INTO v;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION public.cg_save_settings(p_config jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v jsonb;
BEGIN
  IF NOT public.cg_can('manage') THEN RAISE EXCEPTION 'الإعدادات للأدمن فقط' USING ERRCODE = '42501'; END IF;
  UPDATE public.cg_settings SET config = config || coalesce(p_config, '{}'::jsonb), updated_at = now(), updated_by = auth.uid()
  WHERE id = 1 RETURNING config INTO v;
  RETURN v;
END $$;

REVOKE ALL ON FUNCTION public.cg_refresh() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cg_q(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cg_period_kpis(date, date, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cg_refresh() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cg_q(text), public.cg_period_kpis(date, date, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.cg_can(text), public.cg_retention(date, date, text, jsonb), public.cg_cohorts(text, integer),
  public.cg_customer_list(jsonb, text, text, integer, integer, text), public.cg_customer_profile(text),
  public.cg_product_intel(text), public.cg_segments(), public.cg_data_quality(), public.cg_save_settings(jsonb)
  TO authenticated, service_role;
