# Lovable chat history digest: "Mansouj Operation"

Source: the full chat of the Lovable project `54c2d0ec-24bc-4ff6-b063-403855dbdef4`, which is 344 messages (172 user, 172 assistant) from **2026-06-21** to **2026-12-13**. The raw extraction has every user message verbatim and a summary of each assistant reply. Its working copy is at `/tmp/claude-0/s/519348211401/scratchpad/lovable_history_raw.md`, which is scratch space and may be cleared. This document covers only what the chat says. Message numbers `[n]` refer to the chronological order in that extraction.

There are no chat messages between 2026-07-13 and 2026-09-01, or between 2026-09-01 and 2026-12-02. Work was also done outside Lovable, by Codex and then through GitHub PRs. From 2026-12-05 most features were written in GitHub, and Lovable was only asked to apply migrations and publish. For those features the chat has only the migration names and short descriptions; the code and `AGENTS.md` hold the details.

---

## 1. Business context and stack

- **Mansouj** is an Egyptian home-textiles brand selling bedding: Jersey/Percale fitted sheets with pillowcases, Sateen duvet cover sets in 400/600/1000 TC, Taji coverlets, mattress protectors and throws. The store is on Shopify at `mansoujj.myshopify.com` (two "j"s; `mansouj.myshopify.com` was a typo that broke install, [68–71]).
- The app was built to replace an Airtable base called "Sales Mansouj Primary" ([0], [2]). Its title is **"Mansouj Operation System"**, live at `https://mansouj-sales-hub.lovable.app`.
- Stack: Lovable, TanStack Start (Vite), and Lovable Cloud (Supabase Postgres with auth and RLS). Shopify is read through the Admin REST API (version `2025-07` as of July). AI runs through the Lovable AI Gateway.
- The owner/admin is Tarek Elgebaly. Signups are disabled and the app is invite-only ([23]).
- Currency is EGP. Day boundaries follow Cairo time (see the Collected Date and Orders Paid notes on UTC+3 vs UTC+2).
- In July the owner also used Codex, which pushed to GitHub `TarekElgebaly/mansouj-sales-hub`. That caused sync confusion with Lovable's internal repo ([146–155]). Lovable syncs only the `main` branch of the connected repo.

## 2. Roles and permissions

- There are five roles in `user_roles`: **admin, operations, finance, shipping, viewer** ([2], [7]). Helper SQL functions: `has_role`, `can_write`, `can_ops`, `can_finance`, `can_shipping`. They are SECURITY DEFINER; the linter warns about them, but the warning was accepted as intentional ([45]).
- Rules from security fixes in June ([11], [23], [45], [93], [97]):
  - Viewers are read-only.
  - `order_notes` insert requires `can_write`.
  - `order_activity` insert was first `can_ops` only. On 07-01 it was widened to admin, operations, finance and shipping so cost edits can be logged ([145]).
  - Expenses and employees (salaries) can be read only with `can_finance`.
  - `shopify_sync_settings` (which holds token fields) is service_role only and never readable by the frontend.
  - `migration_logs` and `order_activity` have admin-only update and delete.
  - The `/api/shopify/sync-orders` route and the other sync, backfill and repair endpoints are admin/operations only.
  - The Reset-all endpoint is admin only.
- Shipping and packaging cost editing:
  - Finance → Orders Profit: admin and finance can edit ([133]).
  - Orders page: admin, operations and finance can edit ([144–145]).
- All API routes return JSON errors (`{error:"Forbidden"}`), not plain text ([145]).
- The Finance section is behind an extra password screen, mentioned in [200] and [343].
- 06-24 owner instruction: "Stop making security/RLS changes for now" ([98]).

## 3. Phase-by-phase history

### Phase 1: Foundation (2026-06-21 → 06-22)
- **Original brief [0]:** tables Orders, Inventory, Finance, Sales Deals, Sales Reps and Areas. Airtable formulas:
  - Shipping defaults to 200 EGP per order.
  - Packaging is 110 EGP per item, or 0 if the SKU contains "pillowcase".
  - Profit = selling − items cost.
  - Net = profit − shipping − packaging.
  - Margin = net / selling.
- **Refined brief [2]:**
  - Navigation: Dashboard, Orders, Customers, Inventory, Areas, Finance, Shopify Sync, Airtable Import, Settings.
  - Confirmation statuses: Fresh Calls, Confirmed, No Answer, Call Back, Cancel, Wrong Number, Duplicate, Pending.
  - Order statuses: New, Ready, Uploaded to Shipping, Shipped, Delivered, Cancelled, Cancel with confirmation, RTO, On Hold.
  - A separate `order_items` table; multiple SKUs are never stored in one text field.
  - Customers are linked to orders. Inventory statuses: In Stock / Low / Out / Discontinued. Areas carry city, area, carrier and shipping cost.
  - Owner answers: connect the existing Shopify store, English by default, add auth and roles now ([4]).
- **MVP [7]:**
  - Dashboard with KPIs, a 7-day revenue chart and a status pie.
  - Orders with a table, Kanban view, search, filters, bulk status, CSV export and a slide-over detail panel.
  - Customers, Inventory (with a saved low-stock view), Areas and Finance pages.
  - Shopify Sync page, Airtable CSV import with a migration log, and Settings with "Make me admin".
- **Shopify orders:**
  - HMAC-verified webhooks `/api/public/shopify/webhooks/orders-create|orders-updated` ([9]).
  - `POST /api/shopify/sync-orders` ([13–15]):
    - Upserts on `shopify_order_id` and dedupes customers by phone.
    - Never writes the generated columns `orders.profit`, `orders.net_profit`, `order_items.total_selling_price` and `order_items.total_cost`.
    - Uses the exact labels "Fresh Calls"/"New"/"Shipped"/"Delivered"/"Cancelled".
    - Gives line items without a SKU the fallback SKU `shopify-variant-{variant_id}`.
    - Sets phone to `''` when missing.
  - A simple "New Order" form and a "Pull from Shopify" button ([17], [21]).
- **Finance → Orders Profit table [30–35]:**
  - Columns: Order Number, Selling Price, Order Cost, Gross Profit, Shipping, Packaging, Net Profit.
  - Gross = Selling − Cost; Net = Gross − Shipping − Packaging.
  - Totals row; green/red net; newest first; filters for date, status and city.
  - If cost is missing the cell stays blank and the order is excluded from profit.
  - Clicking the order number opens the shared order-details sheet.
- **Finance tabs [36–39]:** all inside Finance, never as separate sidebar pages.
  - *Orders Profit*, unchanged.
  - *Expenses*: manual add/edit/delete in the categories Rent, Electricity, Advertising, Software and Other. Advertising is variable and entered manually; nothing is hardcoded.
  - *Payroll*: seeded employees Aisha Gamal (Moderator 4,000), Mohamed Gad (Performance Marketing 25,000), Arwa Essam (Brand Manager 20,000), Noor Sharaawy (Content Creator 10,000) and Tarek Elgebaly (Manager 50,000). Inactive employees are excluded and there is no Design salary.
  - *Profit & Loss*: cards in the order **Profit** (orders net profit), **Operating Expenses** (payroll plus categories), **Net Profit** (Profit − OpEx). Breakdown by category with percentages.
- **Month and Year selector [40–43]:** `period-filter.tsx` (`PeriodProvider` / `usePeriod()`) is the primary filter for the whole Finance section.
- **Shopify audit and plan [46–51]:**
  - The owner wants read-only scopes: `read_orders, read_all_orders, read_products, read_inventory, read_locations, read_customers`.
  - Owner decision: **Shopify `InventoryItem.unitCost` is the source of truth for product cost** ([48]). The plan went to `.lovable/plan.md`.
- **Shopify OAuth install [56–71]:**
  - `/api/shopify/auth/start` and `/callback`, the `shopify_oauth_states` table, `/api/shopify/test-connection`, and `docs/shopify-auth-setup.md`.
  - Install state was consolidated into the `shopify_sync_settings` table.
  - OAuth was later removed. The owner says "Do not add OAuth back" from 06-23. The token comes from secrets (`SHOPIFY_ADMIN_ACCESS_TOKEN` / `SHOPIFY_ACCESS_TOKEN`).
- **Scope rule for the connection test [82]:** `write_products/inventory/locations/customers` satisfy the matching `read_` scope. `read_orders` and `read_all_orders` are strictly required.
- **Recurring build failures [58–101]:**
  - `as never` casts on `createFileRoute` ids.
  - Missing exports in `src/lib/shopify-auth.server.ts`.
  - Junk text in `src/routes/api/shopify/reset-and-sync-2026-orders.ts`.
  - A stale dev server returning 500 for `routeTree.gen.ts`.

### Phase 2: Products, inventory, cost and SKU remaps (2026-06-25)
- **Products, variants and inventory sync [102–103]:**
  - Tables `shopify_products`, `shopify_variants`, `shopify_inventory_items`, `shopify_locations` and `shopify_inventory_levels`, from migration `20260625090000_shopify_products_inventory_cost.sql`.
  - Unique Shopify ids; read access for admin/operations/finance; writes by service_role only.
  - Buttons "Sync Products" and "Sync Inventory & Cost".
  - By then the 2026 orders had been imported with "Reset & Sync 2026 Orders".
- **Backfill Order Item Costs [104–107]:**
  - `POST /api/shopify/backfill-order-item-costs` sets `order_items.unit_cost` only where it is null or 0, because there is no manual-override column.
  - Runs are logged in `shopify_sync_runs`.
  - 865 of 1,865 items did not match. Root cause: `order_items` has only sku, product_name, variant, color and size (no variant id or barcode), and historical SKUs use an older scheme (for example `Jer- PILLOW-W50` vs `Jer- PILLOW-WH50`, `JER 200 - BE`, `Sateen400wh`).
- **SKU remaps [108–117]:**
  - Table `shopify_sku_remaps`: old_sku, new_sku, shopify_variant_id, inventory_item_id, note, is_active; old_sku is unique among active rows.
  - Unmatched SKU Report: a dry run with `?dry_run=1`, grouped by SKU, with CSV export.
  - Per-row "Create remap" dialog with a searchable variant picker (`variant-picker.tsx`, `create-remap-dialog.tsx`, `unmatched-sku-report-section.tsx`).
  - **Auto-create exact remaps** (`/api/shopify/auto-remap-suggest`, `?apply=1`): exact normalized product title plus variant title; `*`, `×` and `x` count as equal only between digits. It acts only on a single match, shows a preview and asks for confirmation. It never runs the backfill automatically.
- **Recalculate Order Costs [118–119]:** `POST /api/shopify/recalculate-order-costs` sets `orders.items_cost = Σ qty × unit_cost`; profit and net are generated columns.
- **Bug fixed [122–127]:**
  - `processShopifyOrder` (`src/lib/shopify-webhook.server.ts`) deleted and re-inserted items with cost 0 on every sync.
  - It now resolves each item's cost in this order: variant id → exact SKU → normalized SKU → active remap → existing non-zero cost.
  - It recalculates `items_cost` only for affected orders.
  - Counters appear on the Orders and Shopify pages, with a warning when cost is missing.
- **UI fixes:**
  - `/shopify` lost its sidebar because it wasn't wrapped in `AppShell` ([121]).
  - The order drawer showed no items because of PostgREST's 1,000-row cap; items now load per order ([129]). `order-detail.tsx` shows the items table and a separate "Order Profit Summary".
  - Orders Profit rows expand to show line items ([131]).
- **Inline shipping and packaging edits [133]** in `orders-profit-tab.tsx`: values must be ≥ 0, and each change is logged to `order_activity` with action `update_costs`.
- **Orders page Month/Year filter [135]:** includes an "All months" option.

### Phase 3: Defaults, MESA intake, sync and workflow reorganization (2026-07-01 → 07-13)
- **Owner default (07-01) [142–143]: Shipping = 200 EGP and Packaging = 140 EGP per non-cancelled order.** 648 orders were updated. The 91 cancelled orders were left alone and stay editable.
- **Inventory cleanup [152–153]:**
  - One daily "Sync Inventory from Shopify" button.
  - Quantities `on_hand/available/committed/incoming`.
  - **Valuation uses On Hand only**: Total Cost = On Hand × Cost; Sale Value = On Hand × Sale Price.
  - Stale rows are excluded from totals; product status defaults to Active; CSV export added.
- **Unknown customers and deleted products [156–157]:**
  - Name fallback: Shopify customer → shipping → billing → default address → email → phone.
  - `/api/shopify/repair-unknown-customers`.
  - `is_shopify_stale` and `last_synced_at` on products and variants. Unseen rows are marked stale and never deleted.
  - Inventory match priority: inventory_item_id → variant id → product + variant → SKU.
- **Shopify redacts protected customer data** (name, phone, email, address) since about June 9 ([158]). This led to **MESA**, a third-party Shopify automation, pushing contact data:
  - `POST /api/orders/external-order-intake`, with header `x-order-intake-secret` compared timing-safe against `ORDER_INTAKE_SECRET`.
  - Fills only null, empty or "unknown" fields: `customer_full_name`, phone (prefers shipping_phone), city, area (= shipping_province) and full_address. It never touches financial, status or items fields.
  - Idempotent through message_id or a payload sha256.
  - Logs to `order_intake_logs`.
  - `GET /api/orders/external-order-intake-status`.
  - Settings card "External Order Data Intake" (`src/components/settings/order-intake-section.tsx`).
  - Status `pending_not_found` is retried later by `applyPendingIntake` in `src/lib/order-intake.server.ts`. It runs automatically after successful syncs and from `POST /api/orders/apply-pending-intake` ([164–167]).
  - MESA carries contact data only. It is **not** an order-event source ([186–188]).
- **Precedence flip [168–171]:** in `processShopifyOrder` and the customers upsert, **existing valid local contact fields always win** over Shopify's possibly redacted values. A one-time repair restored 87 orders from the intake logs. New counters include `customer_fields_preserved` and `still_unknown_count`.
- **Shopify Sync page reorganization [172–185]:**
  - *Daily Use* has two buttons:
    1. **Sync Inventory from Shopify** = `sync-products` → `sync-inventory-cost` → `refresh-inventory-source-of-truth`, plus read-only counts of missing sale prices and duplicate SKUs. Only the third step writes the `inventory` table.
    2. **Recalculate Finance Costs** = `force-update-order-item-costs`. It writes only `order_items.unit_cost` and `orders.items_cost`, and is **manual only, never triggered by the inventory sync**. `recalculate-order-costs` also rewrites packaging cost, so it was deliberately not used here.
  - *Connection*.
  - *Orders/Admin Sync*: "Full Backfill Orders" with a date-range picker, using sync mode `date_range`.
  - *Setup & Maintenance Tools*, with a Getting Started note and collapsible cards:
    - SKU Mapping: compact remap list with search, sort and pagination; Preview Unmatched SKUs; Auto-create Exact Remaps.
    - Historical Cost Repair: Backfill; Force Update, with the warning "may change historical profit".
    - Order Maintenance: Recalculate Order & Packaging Costs.
  - *Dangerous Tools*: admin only and collapsed; contains "Reset All Local Orders".
  - Removed from the UI but kept in code: Sync Products Only, Sync Inventory & Cost Only, Refresh Order Item Product Data, Refresh Inventory Source of Truth, Inventory Reconciliation, Reset & Sync 2026 Orders, Repair Missing Order Line Items.
- **Order sync modes [176–179]:**
  - `incremental` ("Sync Recent Orders", the only sync button on the Orders page), `full_backfill` (unused) and `date_range` (`created_at_min/max`).
  - New counters: `statuses_updated`, `cancelled_orders_updated`, `fulfillment_updates`.
  - `repairMissingOrderLineItems` (`src/lib/repair-missing-order-line-items.server.ts`) runs inside the incremental sync (limit 200) and the date_range sync.
  - The Orders page Advanced Tools section contains "Repair unknown customers".
- **Automatic inventory refresh from order activity [186–193]:**
  - New webhook handlers `orders-cancelled`, `fulfillments-create` and `fulfillments-update`, plus the existing create and update handlers.
  - Tables `inventory_refresh_queue` (partial unique index on pending or processing `inventory_item_id`, which makes it race-safe), `inventory_event_log` and `shopify_webhook_deliveries` (dedupe on `X-Shopify-Webhook-Id`).
  - `src/lib/inventory-refresh-queue.server.ts` uses batched read-only `inventory_levels.json` calls.
  - A pg_cron job `inventory-refresh-queue-flush` (every minute) calls `/api/public/inventory/flush-refresh-queue`, with an opportunistic flush after 10 seconds.
  - `POST /api/inventory/refresh-from-order-event`, protected by `INVENTORY_REFRESH_EVENT_SECRET`.
  - `sync-orders` always flushes the queue.
  - **Read-only toward Shopify.**
  - Caveat from 12-02 [215]: **no webhooks are registered in Shopify for this app and none have ever been received**. Orders arrive only through syncs.

### Phase 4: Collected Date (2026-09-01)
- **`orders.collected_at` [194–197]:**
  - Written **only by the app** when an order's status is changed to Delivered: in `order-detail.tsx` `save()` and in `orders.tsx` `bulkStatus`. If an order re-enters Delivered, the timestamp is overwritten.
  - Never written by Shopify sync or webhooks, by any trigger, or by a backfill. It was NULL for all orders at creation.
  - New date-scope mode `collected_date` (`src/lib/date-scope.ts`, `collectedDateInScope`, fixed UTC+3).
  - Orders page summary: "Collected Orders" and "Total Collected Value".
- **In Finance → Orders Profit [198–205]:** Collected Date filters the existing table and totals. The owner removed the separate summary card ([202]).
- **Fixes [196–197]:**
  - `sync-products` now passes `status=any`. Products were being dropped from the response and then marked stale.
  - The missing migration `20260709100000_inventory_quantity_breakout.sql` was applied, adding the on_hand columns on `shopify_inventory_levels`.
  - The Inventory page's sync button now runs `sync-products` first.
  - An "Unlisted" status filter was added.
- **Reported, not fixed [197]:** fully refunded orders #5567 and #5813 trip the "no line_items" guard, because `currentOrderTotal()` uses `||`, so `current_total_price: 0` falls through to the old total.

### Phase 5: Orders Paid, inventory SKU fix and payment gateway (2026-12-02)
- **`orders.is_shopify_archived` and `shopify_archived_at` [206–217]:** taken from `closed_at` in `processShopifyOrder`. There is a one-time catch-up endpoint `/api/shopify/backfill-archived-orders`, later changed to filter on `updated_at_min`.
- **"Orders Paid" filter in Orders Profit:** the rule changed several times on the same day.
  - Kashier OR archived → then cancelled orders excluded → then collected_at added → then [212] archived within the period, not cancelled, not Kashier → **final [228]: archived in Shopify within the selected period (by `shopify_archived_at`, on Cairo days) AND not cancelled; Kashier orders are included.**
  - The Date column shows the archive date, and rows are sorted by archive date descending.
  - Code: `src/lib/orders-paid.ts`, with tests in `src/test/orders-paid.test.ts`. Published as commit `44b46ff`.
  - This later became the `shopifyArchivedFields` / `orders-paid.ts` rule in AGENTS.md.
- **Owner policy (12-05, migration `20261205180000_archive_means_collected.sql`): Shopify archive = delivered and paid.**
- **Inventory SKU collision [220–227]:**
  - The refresh failed on `inventory_sku_key` with `JER - BL140`.
  - Fix: `inventory.sku` is now unique only among non-stale rows (partial index). The refresh releases stale rows first. A SKU held by another live variant is skipped and reported as `sku_conflicts_skipped`, never merged. The cost lookup by SKU prefers the live row.
  - The owner fixed three shared SKUs in Shopify: `JER - MG100`, `SATST-DU1000 - WH240/OF240` and `SAT-DU400 - GR210`.
- **Payment gateway [230–233]:**
  - The old rule `gateway ?? payment_gateway_names[0]` used the first attempt. For #6391 that was a failed Kashier attempt; the order was really paid COD.
  - New helper `src/lib/payment-gateway.ts`: successful transactions (largest amount) → latest pending sale → **last** name in `payment_gateway_names`.
  - The extra transactions call is made only for orders with more than one payment method.
  - **Owner rule: nothing before 2026-12-01 changes** (`TRANSACTION_GATEWAY_FROM_DATE`). Only #6391 was backfilled.
  - Historical mismatches are left as they are:
    - 12 orders wrongly marked Kashier, about EGP 1,519 in false fees.
    - 3 orders wrongly marked COD, about EGP 976 in missing fees.
    - 6 split-payment orders (#5032, #5071, #5909, #5938, #6014, #6154).

### Phase 6: GitHub-driven finance build-out; Lovable applies migrations (2026-12-05 → 12-13)
Platform rules learned from rejected migrations ([234–245], [278–281], [304–316]):
- Grant before enabling RLS, and enable RLS before creating policies.
- No tables outside `public`, no Vault writes, no `INSERT INTO storage.buckets` (use the Storage API), and no `auth.users` references.
- **No new pg_cron jobs, even hourly: recurring work must be an App Workflow.**
- Migrations are registered through the `drizzle/migrations` journal. A hand-added file is refused.

Migrations applied in order (names as given in the chat):
1. `20261205090000_phase02a_data_integrity.sql`: `order_refunds`, `shopify_order_sync_failures`, `sync_leases`, `app_secrets`.
2. `20261205120000_phase02b_financial_engine.sql`: one view and four read-only functions.
3. **App Workflow `shopify-order-sync`** ([248–249]), every 30 minutes (48 runs a day, overlap skipped). It runs `runOrderSync` in-process (`src/lib/order-sync.server.ts`). Later steps: `payroll-snapshot`, `payments-backfill` and `finance-monitor`.
4. `20261205150000_phase03_cfo.sql`, `20261205160000_phase03_receivables_paid_rule.sql`, `20261205170000_phase04_receivables_unverified.sql`.
5. CFO agent `src/routes/api/cfo/agent.ts` on `https://ai.gateway.lovable.dev/v1/chat/completions`. The model was `google/gemini-3.1-flash-lite`, and main then moved to `google/gemini-3.8-flash`. Estimated cost is about 0.02–0.026 credits per question ([254–258]).
6. `20261205180000_archive_means_collected.sql` (archive = delivered and paid).
7. `20261205190000_kashier_settlements.sql`: holidays table, function `fin_add_business_days`, view `fin_kashier_settlements`. Then `20261205200000_collections.sql`, `20261205210000_kashier_owner_confirmed.sql`, `20261205220000_cod_courier_rule.sql` (`fin_alerts`), and `20261205230000_historical_reconciliation.sql` (owner-approved one-time reconciliation covering 123 historical records).
8. `20261205240000_suppliers_purchasing.sql`: supplier tables, `fin_purchases`, `fin_supplier_reminders`, a private bucket `supplier-invoices`, the `read-excel-file` package, and routes `/api/cfo/invoice-file` and `/api/cfo/invoice-extract`.
9. Payroll: `20261205250000_payroll_rules.sql` adds `employees.sort_order/pay_basis/pay_rate` and updates `fin_period_summary`, `fin_cash_position` and `fin_forecast`. Then `20261205260000_payroll_delivered_sales.sql` (payroll basis based on delivered sales) and `20261205270000_payroll_lock_day10.sql` (`fin_payroll_snapshots`, locked on day 10).
10. `20261205280000_order_payment_events.sql`: `order_payment_transactions`, `order_archive_events`, `fin_collections`, `fin_receivables` and `fin_collections_summary`. 1,373 first-archive dates were filled. Then `20261205290000_collection_review_flags.sql`. The Cash section UI was redesigned.
11. `20261206100000_cash_ledger_cfo_agent.sql`: `cfo_conversations`, `cfo_messages`, `cfo_actions`, `cfo_knowledge` (10 business rules seeded), `cfo_tasks` and `fin_cash_ledger`. Then `20261206120000_non_kashier_is_cash.sql`.
12. `20261207100000_cfo_operations_complete.sql` and `20261208100000_order_operations.sql`, which is the SECURITY DEFINER order-operations layer described in AGENTS.md.
13. Bosta: `20261209100000_bosta_shipping.sql` (secret **`BOSTA_API_KEY`**, to be added by the owner in Project Settings → Secrets) and `20261209200000_bosta_cost_adjustments.sql`.
14. `20261210100000_supplier_invoice_intelligence.sql`: `fin_supplier_size_rules` with the owner-approved "Cloudy" rules (10 rows), and `fin_supplier_approved_prices` with Duvet-240 = 3097.
15. `20261210200000_kashier_order_shipping.sql` (shipping on Kashier orders is deducted from cash on delivery) and `20261210300000_kashier_transfer_fee_10.sql` (Kashier transfer fee of 10 EGP).
16. `20261210400000_bosta_collections.sql`, `…500000_bosta_collections_fixes.sql`, `…600000_bosta_reconciliation.sql`, `…700000_bosta_transfer_receipts.sql` (transfer THUCOD10DEC26 seeded at 6,243.72), `…800000_fin_alerts_materialize_cash_position.sql`, `…900000_bosta_pickup_fees.sql` and `…950000_bosta_opening_baseline.sql`. The baseline was taken at 2026-12-10 19:14 UTC: 27 shipments and 1 transfer were closed, and cash stayed at 214,195.85.
17. 12-13: `fin_cash_txn_kashier_day_key`, a partial unique index that prevents a double Kashier transfer ([338–339]).
18. `20261213100000_bosta_online_paid.sql` ([342–343]).

**Outage, 2026-12-10 [328–331]:** the database (Tiny instance) stopped accepting connections from about 14:30 UTC (HTTP 522s). The owner approved a restart, after which it was healthy. The cause could not be determined. Counts afterwards: orders 1,608; order_items 3,969; cash ledger total 208,865.41. The follow-up rules (MATERIALIZED CTEs, QueryClient retry policy, job leases) are in AGENTS.md.

**Bosta tab UI, 12-13 [340–341]:** Arabic only, with the order: status bar; three numbers ("بوسطة مديونة لك", "مع بوسطة في الطريق", "مصاريف شحن الفترة"); "محتاج منك"; shipment tabs (في الطريق / اتسلمت ومستنية فلوسها / فلوسها وصلت / اتدفعت مباشرة / مرتجع); transfers, with pre-baseline transfers behind a toggle; shipping costs; and "إزاي الصفحة دي بتحسب". The views `bosta_collections_summary`, `bosta_collection_lines` and `bosta_payout_summary` **timed out** (57014) on live data.

**Bosta paid online, 12-13 [342–343]:**
- #6324 and #6421 were paid to Bosta online but were classified as `zero_cod`.
- Payment facts now come from `paymentInfo` (method "flash", `capturedStatus` SUCCEEDED).
- Expected amount = Bosta COD, else the online amount, else `cod_amount` (flagged `needs_cod_review`). The owner can override with "اتدفعت لي مباشرة" (`bosta_mark_paid_direct`, audited).
- Unknown receipt categories block one-tap confirm.
- "Bosta owes" went from 2,550 to 16,550 gross. Commit `2b56c6c`, **not published**.

## 4. App sections (as described in chat)

| Section | What it does (chat references) |
|---|---|
| Dashboard | KPIs, revenue chart, status pie, recent orders, low stock ([7]) |
| Orders | Table/Kanban, search, filters (Date Scope including Collected Date, city, confirmation, status, carrier), bulk status (stamps `collected_at`), CSV export, New Order form, drawer with items and profit summary, inline shipping/packaging edits, "Orders Sync" card with **Sync Recent Orders**, Advanced Tools → Repair unknown customers |
| Customers | Customer list linked to orders; Shopify upsert keeps existing names |
| Inventory | Shopify-sourced rows (`inventory`); columns image, SKU, name, variant, On Hand/Available/Committed/Incoming, cost, sale price, totals, status; Active by default; stale/draft/archived/unlisted filters; CSV export; Sync Inventory from Shopify; auto-refresh note |
| Areas | Egyptian cities and areas with carrier and shipping cost |
| Finance | Month/Year (period) filter; tabs over time: Orders Profit (with Orders Paid and Collected Date), Expenses, Payroll, P&L, plus from Dec the Cash (Kashier tab, movements), Bosta, Suppliers and CFO pieces (see the repo) |
| Shopify Sync | Daily Use, Connection, Orders/Admin Sync, Setup & Maintenance, Dangerous Tools (see Phase 3) |
| Airtable Import | CSV import with migration log (never extended after the MVP) |
| Settings | Roles bootstrap, External Order Data Intake card |
| CFO agent | `/api/cfo/agent` via the Lovable AI Gateway; invoice extract and files; `cfo_*` tables. The chat has no feature-level spec beyond migrations; see AGENTS.md |

For reference, the repo currently has these routes under `src/routes/_authenticated/`: dashboard, orders, customers, inventory, areas, finance, shopify, import, settings, ai-cfo. It has these tabs under `src/components/finance/`: overview, orders-profit, orders-paid, cash, bosta, suppliers, expenses, payroll, profit-loss, insights, audit, ask-cfo.

## 5. Data sources and integrations
- **Shopify** (read-only): orders (incremental, date_range and the scheduled workflow), products, variants, inventory items and levels with unit cost, transactions (only for multi-method orders), and archive state. Customer PII is redacted by Shopify.
- **MESA**: a third-party Shopify automation that pushes contact data to the intake endpoint. The 12-05 workflow brief also says not to touch "Pabbly"; no other detail is in the chat.
- **Kashier**: the online card/wallet/installment gateway (`payment_gateway` contains "Kashier"). Settlements, holidays and business days, a 10 EGP transfer fee, prepaid shipping, and the "وصلت للكاش" confirmation.
- **Bosta**: courier. Shipments, deliveries, transfers/payouts, fees, pickup fees, baseline and online-paid handling. Needs `BOSTA_API_KEY`. On 12-13 the wallet part was returning 401/403 ("بوسطة رافضة المفتاح في جزء المحفظة").
- **Lovable AI Gateway**: the CFO agent.

## 6. Owner decisions and finance rules (dated)
- 06-21: Shipping 200 per order. Original packaging was 110 per item (0 for pillowcases).
- 06-22: P&L = Orders net profit − (Payroll + expense categories). Advertising is manual. Inactive employees are excluded. The Month/Year selector drives all of Finance.
- 06-22: Product cost comes from Shopify `InventoryItem.unitCost`. Shopify scopes are read-only.
- 06-25: Costs only fill null or 0 values. Remaps are exact matches only, never fuzzy. Nothing runs automatically.
- 07-01: **Shipping 200 / Packaging 140** for non-cancelled orders. Cancelled orders stay editable.
- 07-12: Local valid contact data beats Shopify. MESA fills blanks only.
- 07-12: Inventory valuation uses On Hand only. Inventory sync never recalculates order profits; "Recalculate Finance Costs" is a separate manual step.
- 09-01: `collected_at` is set only by in-app transitions to Delivered, never by Shopify, with no backfill. Collected Date is just a filter, with no summary card.
- 12-02: Orders Paid = archived in the period and not cancelled (Kashier included). Payment-gateway fix applies only to orders from 2026-12-01; older orders stay untouched.
- 12-05: Shopify archive = delivered and paid. Lovable's own recurring jobs must be App Workflows. Owner approved Lovable AI using existing credits.
- 12-08 to 12-10: the Bosta, shipping-loss, cost-adjustment, Kashier prepaid shipping, pickup-fee and opening-baseline rules. The full wording is in AGENTS.md; the chat only names the migrations.
- 12-13: Online-paid Bosta shipments are owed by Bosta and their amounts are never guessed. Kashier transfer double-taps are blocked in the UI and the database.

## 7. Open, unfinished or pending items
1. **Bosta online-paid fix (`2b56c6c`) is not published.** Not yet checked:
   - The on-screen check stopped at the Finance password screen.
   - `bosta_mark_paid_direct` has never been run.
   - The classification exists twice, in the view and in `bostaExpected()`.
   - `AGENTS.md` is over its size budget and needs condensing.
   - Until it is published, the live 30-minute sync runs the old code.
2. **Kashier duplicate-transfer fix (`493259a`) and the Bosta layout (`e2e5cae`)** were reported as not published.
3. **Bosta views time out** (`bosta_collections_summary`, `bosta_collection_lines`, `bosta_payout_summary`; 57014). The assistant offered a read-only diagnosis; it was never answered.
4. **Bosta wallet key returning 401/403**, according to the status-bar text in the 12-13 brief.
5. **Kashier split-payment fees** (6 orders, group C): should the fee apply only to the Kashier portion? Deferred. Historical gateway mismatches (groups A and B) are left on purpose.
6. **Refunded-order guard** (#5567, #5813): `currentOrderTotal()` uses `||`. Reported, not fixed.
7. **"Untitled Feb23_14:18"** (Shopify product 9154951315709) has no SKU or cost and remains a placeholder.
8. **No Shopify webhooks are registered.** The auto inventory refresh and the archive capture depend on syncs and the 30-minute workflow.
9. **November "Orders Paid" is incomplete.** Archive dates were backfilled only for orders changed since 2026-12-01.
10. **Collected Date uses fixed UTC+3**, while Orders Paid uses real Cairo days (UTC+2 in winter), so the two can disagree by an hour near midnight.
11. The one-time endpoints (backfill-archived-orders, reset-and-sync-2026, full_backfill mode, repair-missing-order-line-items) are still in the code but unreachable from the UI.
12. The cause of the 12-10 database outage is unknown. The instance is Tiny.
13. `fin_kashier_settlements` could not be counted by the read-only role (`permission denied for function fin_add_business_days`).

## 8. Recurring problems
- Production builds broke repeatedly in June: `as never` route casts, missing server exports, corrupted files, and a stale dev server.
- Several features had migrations that were written but never applied (`shopify_products` [102], `inventory_quantity_breakout` [196]), or that hit Lovable platform rules (grant/RLS order, private schema, Vault, storage buckets, pg_cron, `auth.users`, drizzle journal).
- Publishing often lagged or ran out of credits ([258–285], [311], [343]). The live site kept running old code; for example, archive capture was missed for #6377 ([215]).
- Shopify data quality:
  - Redacted customer PII.
  - SKU drift and renames: old SKU schemes, current and stale SKU pairs, shared live SKUs.
  - `payment_gateway_names` includes failed attempts.
  - Products dropped without `status=any`.
  - `on_hand` missing from inventory levels.
- Browser clicks in the preview sometimes did not register, so verification was done by calling the endpoints with an admin session.
- PostgREST's 1,000-row cap ([129]).
- Database load: the 12-10 outage and timeouts on the Bosta views.
