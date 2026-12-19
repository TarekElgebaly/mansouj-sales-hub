# Mansouj AI CFO — digest of the claude.ai planning artifacts

Faithful English digest of four artifacts the owner (Tarek) produced in the claude.ai chats
"Mansouj CFO AI Agent" / "Mansouj operation System". Read-only; nothing in them was changed.
All figures and dates are as stated in the artifacts (written 5 Dec 2026 unless noted). Nothing
here is re-verified against today's code or database; see the last section for how the plan
lines up with what `AGENTS.md` says exists now.

| Artifact | Link | Date |
| --- | --- | --- |
| Mansouj AI CFO — Phase 01 Audit | https://claude.ai/artifact/7SSbe4q1WgZo3oNL2ScxHi | data as of 5 Dec 2026 (repo read at 2 Dec commit) |
| Mansouj AI CFO — Phase 02A Report | https://claude.ai/artifact/W321HsJ85QNXgeR5r2VWQh | 5 Dec 2026 |
| Mansouj AI CFO — Phase 02A Deployment Readiness | https://claude.ai/artifact/3KqB9VkLsNeQJvaK1ZzHWK | 5 Dec 2026 |
| Mansouj related products mapping (for approval) — Sheet | https://claude.ai/artifact/Uirmb61dD35WJntQ8Yr6RK (slug e07ee8d3-4560-4991-b246-66d53e99376e) | undated |

---

## 1. Phase 01 Audit

### Purpose
A read-only audit of Mansouj Sales Hub to decide whether its financial figures are reliable enough
to put an AI CFO on top. Method: full read of the GitHub repo (583 commits, latest 2 Dec 2026),
SELECT-only queries on the live Supabase DB via Lovable, comparison with Shopify. Nothing changed.

Verdict: solid operations base, but financial figures not yet reliable. Costs almost complete;
refunds, shipping cost, collections and expenses are where numbers go wrong. Security in good shape.

### Architecture found
- TanStack Start (React + TS) built in Lovable; server routes on Lovable hosting; Supabase Postgres.
  Lovable project "Mansouj Operation". An older project "Mansouj Ops Hub" (last edited June 2026) is unused.
- Pages: Dashboard, Orders, Inventory, Customers, Areas, Finance, Shopify, Import, Settings.
  Finance tabs: Orders profit, P&L, Expenses, Payroll.
- Order intake: Shopify webhooks (create/update/cancel/fulfillment), manual/incremental sync,
  MESA intake endpoint (971 events since July; MESA matches/repairs existing orders, never creates).
- Repair tools: cost backfill, force cost update, recalc costs, line-item repair, reset & re-sync 2026.
- Scheduled jobs: one pg_cron (inventory refresh queue flush, every minute). **No scheduled order sync.**
- Auth: Supabase Auth; roles admin / operations / finance / shipping / viewer; Finance page behind an
  extra password. 3 users (1 admin, 1 operations, 1 viewer).
- Tests: 3 files (orders-paid, payment-gateway, inventory plan); none for profit formulas.

### Financial formulas as found (all profit math ran in the browser, so not callable by an agent)
- Order revenue = Shopify `current_total_price` (after discounts/refunds, incl. shipping charged); 0 if cancelled.
- Discounts: not stored separately.
- Item cost = unit_cost × qty (0 if missing). Shipping = fixed 200 EGP default, editable.
- Packaging = 140 EGP × eligible units (pillows and duvets excluded), manual override kept.
- Kashier fee = 2.2% × 1.14 VAT = 2.508% of revenue when payment text looks like card/wallet — an estimate.
- DB `profit` = revenue − item cost; DB `net_profit` = revenue − item cost − shipping − packaging;
  per-order screen "net profit" = DB formula − Kashier fee; P&L "Net Profit" = Σ per-order − (active
  salaries + expenses). Salaries = today's active employees, counted once regardless of period.
- No refund records; "Delivered" = fulfilled + paid + archived or manual; "Orders Paid" = archived in
  period and not cancelled; `collected_at` only set manually; outstanding collections not computed.
- Mislabelling: DB `net_profit` and the per-order figure are really **contribution profit**.
- Historical cost stored per line but **not protected**: every Shopify update deleted and re-inserted
  lines at today's cost.

### Findings (most serious first)
1. New orders stopped reaching the app — none saved since 4 Dec 12:32 UTC; Shopify had 4 newer.
   Sync failed every run on order #6038; no scheduled order sync.
2. Fully refunded orders stayed as delivered sales: 7 of 23 refunded 2026 orders = 77,458 EGP
   (#5008, #5039 partial, #5567, #6009, #6023, #6038, #6071). Code refused to save an order once all items refunded.
3. Shipping cost is a placeholder: 1,130 of 1,366 active orders (83%) carry the 200 EGP default.
4. Collections not tracked: all 1,328 delivered orders had empty collection date.
5. Expenses only May–Aug 2026 (15 records, 629,478 EGP).
6. Historical cost not protected (re-pricing on update).
7. "Net profit" meant three different things (DB column, order screen, P&L).
- Other data checks: 1,149 delivered but not archived in Shopify (conflicts with the app's own Delivered
  rule); 4 zero-cost line items on #5039, #5340, #6085 (68,867 EGP revenue affected); 25 orders with
  negative contribution profit (worst #5071), suspected partial returns; 3 orders without payment method
  (#6305, #6395, #6396); 13 open orders older than 21 days; 0 duplicate orders/expenses; inventory at cost
  2,235,627 EGP across 759 variants, 1 without cost, 15 negative-stock rows.
- Revenue vs Shopify reports: Nov 1,569,039 vs 1,574,279 EGP (close); Feb 986,403 vs 818,425 (up to 20% off)
  because Shopify books returns in the return month and the app on the order month — needs a rule, not a guess.
- Gross margin swings (item cost 64% of revenue in Nov vs 47% in Oct) — Auditor should flag monthly.
- Shopify sync health: 611 incremental runs "partial", 1,552 failed items; last fully clean run 1 Oct.
  Inventory queue: 3,963 failed jobs, 289 stuck "processing". Cost sync healthy (118 runs, latest 2 Dec).
- Good news: product costs 99.9% complete, no duplicates, RLS on all 26 tables.

### Database gaps
No money ledger. Missing: financial accounts and opening balances, transactions/cash ledger/transfers,
settlements (courier, Kashier), receivables, payables, suppliers, cheques, salary per month, cost history.
Financial audit log only partial (`order_activity`).

### Security
Low risk: committed `.env` has only Supabase URL + anon key (whole history checked); server secrets in Lovable
Secrets; RLS on all tables, new users = viewer; all 5 webhook routes verify HMAC timing-safe.
Medium: shipping role could read cost/profit and (per repo migrations) edit order items incl. unit_cost;
destructive endpoints (reset-all, reset-and-sync-2026-orders) admin-only; public repo exposes schema.
Finance password "unlocked" state is browser-only (cosmetic). Recommendation: make repo private; remove
shipping role's write access to order items. (Phase 02A later corrected the shipping-items point — see §2.)

### Missing financial functionality (list from the doc)
Refund/return records with own date/amount; real shipping cost per order from courier statement; collection
tracking (courier/Kashier paid when); actual Kashier fees from settlements; money ledger (cash, bank, Kashier,
courier accounts, opening balances, transactions, transfers); suppliers, purchases, payables, cheques
(Badrawy, Cloudy, Hegazy and others); salary per month; cost history and locked cost per line; profit
formulas as tested DB functions.

### Recommended AI CFO architecture
Stay inside Shopify → Supabase → Lovable app. Three layers, in order:
1. **Finance engine (DB)** — Postgres views/functions computing each figure once (revenue, refunds,
   contribution profit, net profit, outstanding collections), each with known-answer tests; all screens and
   the agent read from them.
2. **Auditor checks (DB)** — one SQL view per check returning affected orders with evidence; a daily job writes
   to a `finance_findings` table.
3. **AI layer** — an "Ask CFO" server route giving the model a fixed list of **read-only tools**, each mapped to
   one finance function/check. **The model never writes SQL and never calculates the authoritative number**;
   it picks a tool, reads the result, explains in Arabic or English.
Rationale: the AI can only be as right as the numbers; three screens disagreed on net profit.

### Financial Auditor Agent v1 (11 checks)
Refund mismatch (app revenue ≠ Shopify current total; needs Shopify read) · Missing orders (in Shopify, not in
app after 1 h) · Zero/suspicious cost (unit_cost = 0 or cost > price) · Negative contribution profit ·
Placeholder shipping (= 200) · Delivered not collected after 14 days · Missing payment method · Stale open
orders (New/Shipped > 21 days) · Sync failures / stuck queue jobs in 24 h · Expense gaps (month with orders but
no expenses) · Duplicate expenses (same date/amount/category).
Each finding stores check name, order/SKU, amounts, dates, source record, status (open/reviewed).
**The agent reports; it never edits records.**

### Roadmap (Phase 01 numbering)
| Step | Work | Complexity |
| --- | --- | --- |
| 0 | Fix refund sync bug and #6038 loop; add scheduled order sync as safety net | Low |
| 1 | Lock line-item cost on first save; stop re-pricing | Low |
| 2 | Move profit formulas into tested DB functions; rename net_profit → contribution profit | Medium |
| 3 | Financial Auditor: 11 checks + daily findings table + Findings page | Medium |
| 4 | Real shipping cost and collections from courier statements (CSV upload) | Medium |
| 5 | Ask CFO with read-only tools over steps 2–3 | Medium |
| 6 | Ledger: accounts, transactions, Kashier settlements, suppliers, cheques | High |
Costs: steps 0–4 need nothing new; step 5 adds AI usage (a few USD/month). No other subscriptions.

### Decisions asked of Tarek
Approve step 0; make repo private?; remove shipping role's item edit + profit visibility?; refund month rule
(order month vs refund month)?; which courier(s) and can statements be exported?; who records expenses since
September and where?; is "Delivered" = cash collected for COD, or does the courier pay later?

### Unverified / access limits
Registered webhooks (owned by the app's Shopify credentials) could not be listed; Lovable Secrets values not
seen; live DB policies read from migrations not live; Kashier/courier/bank not connected; historical cost drift
not measured; Lovable's agent not used for the audit.

### Learning roadmap for Tarek
Per step: webhooks & sync (0), data history / frozen cost (1), SQL views & functions with tests (2), agent
checks with evidence (3), tool calling and evaluation with a 20-question known-answer set (5), security
throughout ("why the AI stays read-only").

---

## 2. Phase 02A Report (data integrity)

### Purpose
Implement and test Phase 01 steps 0–1 (+ scheduled reconciliation): historical cost protection, refunds,
#6038 fix, failed-order isolation, scheduled sync. **Written and tested, not deployed**; live system unchanged.

### Root causes (verified)
- 15 of 39 repo migrations were never applied live (only the 24 created inside Lovable were). Hand-pushed
  migration files are not run by Lovable. The missing checkpoint columns (migration 20260623013000) made every
  sync fall back to "last 30 days".
- #6038 fully refunded → all lines current qty 0 → code dropped lines, then refused an order "without products".
- Refunds never arrived: same cause plus a bug where a current total of 0 was read as missing and replaced by
  the original total.
- **Webhooks not creating orders**: since 3 Aug, 672 of 679 new orders were created by a manual Sync run
  (1 user, up to 11×/day), 1–5 h delay on average. Cause unconfirmed in this report.
- Historical costs drifted: delete + re-insert at today's cost on each sync; Nov lines equal today's cost in
  513 of 527 cases.
- Line identity lost: Shopify line-id columns were in another unapplied migration (8 columns missing live).
- Correction to Phase 01: live policy does **not** let shipping edit order items (only admin/operations).

### What was built (branch `phase-02a-data-integrity`, not merged)
- New `src/lib/order-line-plan.ts` (per-line match/cost/quantity planner), `src/lib/shopify-refunds.ts`
  (one record per Shopify refund; only successful refund transactions count as money),
  `src/lib/order-sync-checkpoint.ts` (checkpoint + retry rules); changes to `shopify-webhook.server.ts`
  (planner, keep refunded lines, honour total 0, update in place, save refunds) and
  `src/routes/api/shopify/sync-orders.ts` (cron secret, failure recording/retry, checkpoint advances after
  partial run); migration `20261205090000_phase02a_data_integrity.sql` (additive, idempotent); tests.
- DB: 3 checkpoint columns on `shopify_sync_settings`; `order_items` line id/snapshot, original_quantity,
  refunded_quantity, cost_source, cost_set_at, unique Shopify line index; `orders` original_total_price,
  total_refunded, refund_status (none/partial/full); new `order_refunds` (unique Shopify refund id; read
  finance/admin/operations; server-only write; order with refunds cannot be deleted);
  `shopify_order_sync_failures`; view `order_sync_health`; 15-minute pg_cron job only if Vault secret
  `order_sync_cron_secret` exists.
- Historical cost rule: a line with a cost keeps it; today's cost only for a first-seen line
  (labelled order-time if order < 7 days, else backfill estimate); missing stays 0 labelled missing — today's
  cost never slipped in. Match by Shopify line id, falling back to SKU/variant/title for legacy rows.
  (Labels were later finalised in the Deployment Readiness doc — see §3.)
- Sync: failures retried at 5/10/20/40 min … up to 12 h, parked after 8 attempts; manual fields
  (shipping cost, packaging override, confirmation, notes, MESA-repaired contacts) keep "local value wins".
- Refunds: revenue stays Shopify current total; each refund stored with date, money, pending/failed money,
  gateways, transaction ids, refunded quantities, restock type; zero-money order-edit "refunds" stored but move
  no money; cancelled orders keep line costs but count 0.
- Refund accounting assumption (needs approval): returned units leave COGS — correct for return/cancel
  restock, wrong for "no restock" units (#5149, #6133); data now stored, rule change deferred to 02B.

### Missing orders
5 orders (#6401–#6405, 18,187.50 EGP) after last manual sync (4 Dec 12:31 UTC); recovered by first sync after
deploy, MESA then matches its 4 pending events.

### Refund reconciliation
23 refunded/partly refunded 2026 orders: 16 match, 7 don't. 77,458 EGP = 61,958 (6 full refunds) + 15,500
(#5039). Projected after fix: revenue on the 23 orders 123,438 → 45,980 EGP; contribution profit of the 7
changed orders 39,483 → ~6,940 EGP (full refunds end at minus shipping + packaging).
Not captured by current total (needs 02B rule): #6199 (3,300 cash back, no item, total stayed 6,800); #5985,
#6133 small item-less refunds (700, 370); exchanges #5808/#5839 (refund can exceed original, e.g. 9,300 on
6,200); store credit #5008/#5149 (not cash out); 10 of 23 orders have zero-money edit refunds.
Conclusion: **Shopify's current total is not always money kept**; Phase 02B needs one net-sales rule from refund
transactions with store credit separate.

### Tests
41/41 code tests (14 existing + 27 new), 13/13 migration checks on Postgres 17 with live table shapes. Against
old code, 16 of 19 new order/sync tests failed (reproducing #6038). 21 scenarios listed (new order, update in
place, duplicate webhook ×3, full/partial/multiple refunds, cancelled, historical cost 1,000→1,500 kept, legacy
line, missing cost, quantity change, retry/back-off, failure isolation, interrupted sync, repeated backfill ×5,
manual data kept, pre-migration compatibility, wrong cron secret 401). Not tested: full build, real hosting.

### Scheduled reconciliation / monitoring
Every 15 min Supabase calls the sync route with a shared secret; fetches since checkpoint − 5 min overlap, then
retries due failures; runs logged `trigger: scheduled_reconciliation` so broken webhooks stay visible — the
Auditor (Phase 03) should flag orders arriving only via scheduled runs. Secret stored twice:
Lovable `ORDER_SYNC_CRON_SECRET` and Vault `order_sync_cron_secret`, never in repo.

### Inventory investigation (read-only)
3,963 failed jobs all hit old unique key `inventory_sku_key` (SKU shared with an older replaced variant) —
historical; replaced 2 Dec evening by partial index `inventory_sku_active_key`, 310 succeeded / 0 failed since.
289 stuck jobs (13 Jul–5 Nov) obsolete after the 2 Dec full refresh. 86/100 sampled variants match Shopify;
14 are 1–2 units higher (unsynced orders). 15 negatives are real overselling (13 variants "continue selling").
Valuation 2,235,627 EGP (negatives as 0) / 2,189,516 netted / 2,161,108 available; uses today's cost —
fine for capital view, not for accounts. Proposal: mark stale jobs "obsolete" (not delete); decide on the
13 oversell variants.

### Security (live)
Shipping role can read all revenue/cost/profit and update any `orders` column (not lines/expenses/payroll) →
proposal: money-free read view + DB rule blocking financial columns (02B, needs screen changes).
`shopify_sync_settings.access_token` holds a token readable by admins → confirm unused, clear.
Inventory flush endpoint accepts the anon key → switch to private secret. Destructive endpoints: keep admin-only,
remove after 02A live. Repo public → make private with approval (Lovable repos private by default; GitHub App
works with private).

### Remaining limitations
Past costs cannot be restored (no cost history; force cost update ran 7× up to 14 Aug); 02A only stops drift.
Webhooks still don't create orders. Net-sales rule open. No-restock returns still reduce COGS. 12 other
unapplied June/July migrations need review (not re-applied). Not tested on real hosting. 3 zero-cost lines
(#5039, #5340 SKU Sateen400wh; #6085 no SKU) stay "missing" — only a supplier invoice is reliable.

### Backup / rollback / deployment plan
Backups: JSON exports of orders (1,585) and order_items (3,687) + snapshot of 26 affected orders, with checksums.
Proposed deploy: Supabase backup → apply migration via Lovable agent → merge → create secret in Lovable + Vault,
re-run job step → one sync → re-process 23 refunded orders → compare with Shopify. Rollback: revert merge, unschedule
`shopify-order-reconciliation`, migration can stay (additive), restore specific rows by id.

### Decisions asked
Approve deployment; link GitHub or upload patch; check webhooks in Shopify admin; confirm no-restock returns stay in
COGS; net-sales rule (store credit as refund? item-less refund reduces sales?); mark stale inventory jobs obsolete;
make repo private; restrict shipping role (02B); clear stored Shopify token.

### Recommended scope for Phase 02B
1. One written definition per figure: gross sales, net sales, COGS, gross profit, contribution profit, operating
   expenses, net profit, cash flow.
2. Those as tested DB functions used by screens and the future agent.
3. Net sales from refund transactions, with store credit and edits handled.
4. Shipping cost estimated vs actual, courier statement upload.
5. Salary per month; expense completeness by month.
6. Shipping-role restrictions.
7. Review of the 12 other unapplied migrations.

### Egyptian-Arabic teaching section ("what we learned")
Explains to Tarek in plain Egyptian Arabic: why the sync broke (checkpoint column never applied → 30-day re-read,
~270 orders, stuck on #6038); webhooks as a "doorbell" that wasn't ringing (672/679 via manual Sync); why a
15-minute sync is still needed even with webhooks, while still monitoring webhooks; idempotency (Shopify ids for
order/line/refund; 5 runs → one of each); why old cost must be frozen like a printed invoice price; how a return
affects sales (down), profit (restocked cost returns, shipping/packaging don't), and cash (on the refund date; store
credit = no cash out), hence both order date and refund date stored; **why the AI must not compute numbers itself**
(it explains; fixed tested tools compute; same question → same number); and how 02A prepared the Financial Auditor
(every problem found becomes a daily check) with the working order: read → backup → failing test → fix → deploy
only with owner approval.

---

## 3. Phase 02A Deployment Readiness

### Verdict
Code ready for review — 55/55 code tests (14 existing + 41 new) and 17/17 DB checks pass; `vite build` succeeds
(Cloudflare Worker output), type check 0 errors (earlier 91 were missing packages); smoke test OK (200 pages, 401
bad webhook signature, 401 wrong sync secret). **Not ready to deploy** until GitHub linked, branch pushed, Lovable
builds it. Caveat: packages installed with npm, Lovable's `bun.lock` build is the one to trust.

New finding: **the store has no webhook pointing to the app at all** — its only webhook ("Order creation") goes to
**Pabbly Connect**; the app's webhook code has never received an order (deliveries table empty). Read scopes are
sufficient; MESA's "order created" workflow posts to app intake (only matches/repairs; 4 waiting).

### Blockers
1. GitHub not linked to Claude (Tarek). 2. Lovable build (after 1). 3. Order webhooks to the app don't exist —
fixing changes Shopify settings (Tarek's decision). 4. Final deployment approval (Tarek).

### Actions required from Tarek
Link GitHub (or upload `Phase-02A-final.patch`); webhooks: (a) add 4 webhooks (order created, updated,
cancelled, fulfillment) to the app, or (b) rely on the 15-minute sync for now — recommended (a) after deploy;
**don't press "Create new secret"** on Shopify's webhook page (Pabbly uses the same signing secret); create sync
secret when approving (never paste in chat); approve deployment when PR + Lovable build are green.

### Checks completed / changes
- Cost labels (DB rejects others): `verified_historical` (only via manual approved check),
  `recorded_unverified` (any cost saved before 02A), `current_cost_estimate` (today's cost for a new line at any
  order age; stays an estimate on later syncs), `missing`.
- Legacy lines: sync never deletes a line; unmatched stored lines flagged `unmatched`, kept, excluded from cost;
  a Shopify payload with no lines never overwrites saved lines; old SKU matching lines with different costs counted
  for review.
- Concurrency: one sync run at a time (409 "already running"); one writer per order (webhook vs sync) with a
  2-minute self-expiring lock; older Shopify updates ignored.
- Write failures: any failed write fails the whole order, recorded and retried idempotently; checkpoint moves only
  after failures safely recorded.
- Webhook retries (new bug): delivery was marked "seen" before processing so Shopify retries were skipped; now marked
  only after success.
- Refunds: DB notes say `total_selling_price` is not authoritative net revenue; all refund details stored (#6199,
  #5985, #6133, exchanges, store credit); "no restock" units now **stay** in COGS.
- Inventory: no change (out of scope by request).
- Scheduled job every 15 min, non-overlapping via run lock; failures parked after 8 tries, counted in health view.
- Backup: full orders + lines, 26 affected orders, live schema (incl. 49 policies, functions, triggers, views,
  grants, cron jobs) and sync settings without the Shopify token.
- Finance tab needed 3 small changes: skip flagged lines, skip qty-0 lines, use cost quantity.

### Branch
`phase-02a-data-integrity`, 2 commits on main `122cc3e`: `f7ef58dc…` (Phase 02A) and `97b70020…` (final checks);
22 files, +2,664 / −91; trial merge no conflicts. Not pushed; preserved as git bundle and `Phase-02A-final.patch`.

### Migrations
Only `20261205090000_phase02a_data_integrity.sql` needed (additive, re-runnable; adds `sync_leases` + 2
server-only lock functions in addition to the 02A objects). The 15 unapplied repo migrations reviewed one by one:
include 0623 sync checkpoint columns and 0706/0707 order-item snapshot columns in 02A; **do not apply** 0629 revert
role permissions (would let shipping/finance edit order lines), 0701 backfill shipping/packaging (rewrites order
costs), 0701 fixed cost defaults (live packaging is per unit 140/280/420); skip the rest; "review in 02B" for 0624 RLS
hardening and 0702 fulfilled status mapping (would turn 565 Delivered orders back to Shipped).

### Secrets
`ORDER_SYNC_CRON_SECRET` (Lovable Secrets, new, ≥32 random chars) and Vault `order_sync_cron_secret` (same value,
created by Tarek in Lovable Cloud SQL editor so it never passes through Claude). `SHOPIFY_WEBHOOK_SECRET` exists; must
equal Shopify's signing secret if option (a).

### Deployment sequence (after approval)
Fresh backup with counts → merge PR (new code works pre-migration) → apply migration via Lovable → confirm objects and
manual sync → add secrets, re-run job step, confirm exactly 1 job → 1 incremental sync (#6401–#6405+, #6038 saves) →
re-process the 23 refunded orders one by one vs Shopify and backup → watch `order_sync_health` 24 h → if (a), add 4
webhooks and check deliveries.

### Rollback
Never restore whole tables. Unschedule `shopify-order-reconciliation`; revert the 2 commits (revert commit, no
force-push); leave the migration (old code can keep writing; admin "reset all orders" can't delete orders with
refunds); restore specific rows by id. Old behaviour (manual sync, 30-day window, re-pricing, #6038) returns — roll back
only for a real regression.

---

## 4. Sheet: "Mansouj related products mapping (for approval)"

Readable via the Claude Docs connector (workbook revision 2). Not a CFO/finance document — it is a merchandising
proposal for product recommendations on the Shopify storefront.

### Structure
- Sheet **Mapping** (A1:O98, 97 products): columns Category, Product, No. of recs, Rec 1–4, Why (in order),
  Fabric/collection match, Size compatibility, Season, Missing/excluded, Technical limitation, TODAY automatic
  "People Also Bought", Problem with today. Categories: Fitted sheets 6, Duvet covers 5, Duvets 2, Pillowcases 5,
  Pillows 4, Mattress protector 1, Pillow protector 1, Mattress topper 1, Handmade coverlets 64, Throws 8.
  Example: Percale 600TC fitted sheet → Percale 600TC pillowcases, Percale 600TC duvet cover set, Microfiber duvet
  (winter slot 3), Mattress protector.
- Sheet **Findings & decisions** (A1:B35).

### Audit (today)
162 products (100 active, 97 published on Online Store, 29 archived, 27 draft, 6 unlisted). No product has
Search & Discovery related/complementary products set (namespace `shopify--discovery--product_recommendation`,
writable). "People Also Bought" uses Shopify automatic "related" recommendations (limit 4) → shows competing products
of the same type. "Complete the set" checkbox block is custom theme code (`mj-redesign.js`), variant-aware, with its own
rules that contradict the proposal (e.g. offers pillowcases on duvet covers). A complementary block exists in the theme
but is not on the template.

### Proposed architecture (no apps, no new dependencies)
1. Curated ordered lists in native Search & Discovery "Complementary products" field (max 4).
2. Switch "People Also Bought" to complementary intent — curated only, no auto-fill; no list → section hidden;
   title "Complete Your Bed / كمّل سريرك" on bedding pages.
3. Align "Complete the set" rules with the mapping (only place that reacts to selected colour/size).
4. Seasonal switch: winter = Microfiber Duvet in slot 3 of every fitted sheet; summer = swap for a lightweight
   coverlet chosen by owner (6 field edits); nothing switches automatically.
Live impact: step 1 metafields affect live store data immediately but show nothing until step 2; steps 2–3 are live
theme edits needing publishing.

### Decisions needed
D1 approve mapping; D2 approve curated-only bottom section on live + DEV theme; D3 titles (Complete Your Bed vs
"You may also like / قد يعجبك أيضًا" for pillows, pillowcases, pillow protector, throws?); D4 align or remove the
"Complete the set" block; D5 confirm assumed 50×70 sizes for Duck Feather Pillow and Pillow Protector.

### Catalog gaps / limitations (stated as not invented)
Jacquard 1000TC fitted sheet and duvet cover are drafts (no Jacquard 800TC); Sateen Stripe 600TC only an unlisted duvet
cover; no 1000TC pillowcases (those sheets get 3 recs); Sateen Stripe 400TC pillowcases intentionally hidden; mattress
topper out of stock everywhere; unavailable throws/coverlets excluded as targets (TH3, TH12, TH14; TA15, TA25, TA26,
TA34, KN11, KN12, SN11, SN29); memory-foam wave pillow gets no section. Native recs are product-level only; long
pillowcase size can't swap the pillow card natively; coverlet colours not stored in Shopify (assigned from images —
a colour tag is suggested); duvet↔cover sizes verified (180×240, 220×240, 240×260), 1000TC covers are 240×260 only,
Stripe 400TC 200×220 cover has no matching duvet.

Status: all items are proposals awaiting approval; the sheet does not say any were applied.

---

## 5. CFO scope — what the agent should and must not do (as stated across the docs)

Should:
- Read only from tested, single-definition finance functions and auditor checks; pick a tool, read the result,
  explain in Arabic or English, cite evidence (order numbers, amounts, dates, source record).
- Run the Financial Auditor checks daily and report findings with status open/reviewed.
- Flag gross-margin swings, orders arriving only via scheduled sync (broken webhooks), expense gaps, etc.

Must not:
- Write SQL, compute the authoritative number itself, or invent figures ("same question → same number").
- Edit records (the Auditor "reports; it never edits records"); any production change only with owner approval,
  after backup and a failing-then-passing test.
- Rewrite history (past costs are not restored; rollback never restores whole tables).

## 6. Open items in the artifacts and how they relate to today's repo

The artifacts stop at "Phase 02A ready, not deployed" (5 Dec) and a Phase 02B scope; "Phase 03" is named only as the
Auditor. Items explicitly open/not built in the artifacts:
- Phase 02B: single written definitions + tested DB functions for all figures; net sales from refund transactions
  (store credit, item-less refunds, exchanges, edits); no-restock COGS rule; shipping estimated vs actual + courier
  statement upload; salary per month and expense completeness; shipping-role restrictions; review of the 12
  unapplied migrations (0624 RLS hardening, 0702 status mapping).
- Phase 03 Financial Auditor (11 checks, `finance_findings` table, Findings page).
- Ledger (accounts, opening balances, transactions, transfers, Kashier settlements and actual fees, suppliers,
  payables, cheques), receivables / outstanding collections, cost history.
- Ops/security: webhooks to the app (option a vs b), clearing stored Shopify token, private inventory-flush secret,
  removing reset endpoints, repo visibility, stale inventory jobs, 13 oversell variants, 3 zero-cost lines.
- Owner rule questions: refund month, store credit, Delivered vs collected for COD, who records expenses.
- Product recommendations sheet: D1–D5 pending.

For orientation only (from `AGENTS.md`, not re-verified here): the repo has since gained much of this — a CFO agent on
the Lovable AI Gateway with read-only tools and `propose_*` writes approved in chat (`cfo_actions`,
`/api/cfo/actions`), a cash ledger `fin_cash_ledger`, supplier payments/invoices, Bosta shipping costs, collections
and reconciliation, shipping-loss and prepaid-shipping entries, order operations, `runOrderSync` as an App Workflow
(`shopify-order-sync`, not a pg_cron job), and `sync_leases` job leases. Note the AGENTS.md rule "Recurring work here
is an App Workflow, never a new cron job" supersedes the 02A pg_cron 15-minute job design. Whether a
`finance_findings`/daily Auditor, the 02B single-definition finance functions and their tests, net-sales-from-refunds,
salary-per-month, and the shipping-role restriction exist should be checked in the code.
