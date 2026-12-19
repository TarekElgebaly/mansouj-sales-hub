# Customer Growth & Retention — implementation progress

Owner brief: 2026-12-19 ("MANSOUJ — CUSTOMER GROWTH & RETENTION SYSTEM"). Module route: `/growth?tab=…`.

## Audit findings (2026-12-19)

- The app's `orders` table holds 1,628 orders, effectively 2026 only. Shopify holds 5,031 orders from
  2024-01-08 (3,418 before 2026) and 6,839 customers. Retention needs the earlier history.
- `orders` has no Shopify customer id or e-mail; `customers` (2,881 rows) has duplicates and is not used.
- Shopify returns customer id, phone, e-mail and e-mail marketing state for old orders.
- App token scopes include `read_all_orders` and `read_customers`.
- No messaging channel (WhatsApp/SMS/e-mail) is integrated in the app. Nothing can be sent.
- Roles in use: admin, operations, viewer. Recurring work = the `shopify-order-sync` App Workflow.

## Phase 1 — built (code on branch, NOT yet applied/published)

- Migration `supabase/migrations/20261220100000_customer_growth_foundation.sql` (tables `cg_*`, functions
  `cg_refresh`, `cg_retention`, `cg_cohorts`, `cg_customer_list`, `cg_customer_profile`,
  `cg_product_intel`, `cg_segments`, `cg_data_quality`, `cg_save_settings`, `cg_can`).
- History import `src/lib/growth-sync.server.ts`, route `POST /api/growth/sync`, workflow step
  `customer-growth` (read-only, resumable, job lease `customer_growth`).
- Screens: Overview, Retention Analytics (clickable KPI reports, first→second windows, intervals,
  cohorts), Customer Profiles (list, search, export, 360 profile), Customer Segments (+RFM),
  Product Intelligence, Opportunities, Settings (thresholds, data quality, history import). Arabic/English.
- Tested: migration + functions on a local Postgres 16 with a copy of the 2026 orders; unit tests
  `src/test/growth.test.ts`; screens checked in a browser with those figures.

## To go live

1. Lovable applies the migration exactly as written, then publishes.
2. Settings → "Import Shopify history" (reads ~5,000 orders, read-only), then verify figures vs Shopify Analytics.

## Not built yet

Customer Journey + journey builder, Next Best Action / product recommendations, Campaigns & Automations,
message templates/queue/consent/suppression, feedback module, Performance/attribution/A-B tests,
AI assistant tools, daily briefing + task inbox, saved filter sets, manual identity merge UI
(table `cg_identity_overrides` exists), filters by size/colour/thread count/channel/campaign.

## Known limits

- Before the app's records (pre-2026) "successful" = Shopify fulfilled/paid (proxy, not verified delivery);
  no profit or collection date exists for those orders.
- Exchanges and duplicate orders cannot be told apart reliably; several orders on one Cairo day count
  as one purchase occasion.
- Net sales include shipping charged to the customer (order total − refunds).
