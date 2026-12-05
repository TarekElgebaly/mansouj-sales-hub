// Phase 02B engine check: applies 02A + 02B migrations on a live-shaped schema,
// loads a small fixture with hand-computed answers, and compares.
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const [mig02a, mig02b] = process.argv.slice(2);
const db = new PGlite();
const results = [];
const check = async (name, fn) => { try { await fn(); results.push(["PASS", name]); } catch (e) { results.push(["FAIL", `${name} :: ${e.message}`]); } };

await db.exec(`
CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
CREATE FUNCTION public.can_ops(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.can_finance(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE TABLE public.orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_number text, shopify_order_id text UNIQUE, shopify_created_at timestamptz,
  order_date date, order_status text, payment_gateway text, total_selling_price numeric(12,2) DEFAULT 0, items_cost numeric(12,2) DEFAULT 0,
  shipping_cost numeric(12,2) DEFAULT 0, packaging_cost numeric(12,2) DEFAULT 0, collected_at timestamptz, delivered boolean DEFAULT false);
CREATE TABLE public.order_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid REFERENCES public.orders(id), sku text, product_name text, variant text,
  quantity int NOT NULL DEFAULT 1, unit_selling_price numeric(10,2) DEFAULT 0, unit_cost numeric(10,2) NOT NULL DEFAULT 0);
CREATE TABLE public.shopify_sync_settings (id int PRIMARY KEY);
CREATE TABLE public.shopify_sync_runs (sync_type text, status text, started_at timestamptz);
CREATE TABLE public.expenses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), category text, amount numeric, expense_date date, description text);
CREATE TABLE public.employees (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), monthly_salary numeric, active boolean);
CREATE TABLE public.inventory (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sku text, on_hand_quantity int, cost_price numeric, is_shopify_stale boolean DEFAULT false);
`);
await db.exec(readFileSync(mig02a, "utf8"));
await db.exec(readFileSync(mig02b, "utf8"));
await db.exec(readFileSync(mig02b, "utf8")); // idempotent

// Fixture (November 2026)
await db.exec(`
INSERT INTO orders (id, order_number, order_date, order_status, payment_gateway, total_selling_price, original_total_price, items_cost, shipping_cost, packaging_cost, collected_at, shopify_updated_at) VALUES
 ('00000000-0000-0000-0000-000000000001','#A','2026-11-02','Delivered','Cash on Delivery (COD)',3000,3000,1000,200,140,now(),now()),
 ('00000000-0000-0000-0000-000000000002','#B','2026-11-05','Delivered','Pay with Card, Wallet and Installment via Kashier',5000,5000,2000,85,280,NULL,now()),
 ('00000000-0000-0000-0000-000000000003','#C','2026-11-10','Delivered','Cash on Delivery (COD)',0,4000,0,200,140,NULL,now()),
 ('00000000-0000-0000-0000-000000000004','#D','2026-11-12','Cancelled','Cash on Delivery (COD)',0,2500,0,200,140,NULL,now()),
 ('00000000-0000-0000-0000-000000000005','#E','2026-11-20','Delivered','Cash on Delivery (COD)',6800,6800,2500,200,140,now(),now());
INSERT INTO order_items (order_id, sku, product_name, quantity, cogs_quantity, unit_selling_price, unit_cost, cost_source) VALUES
 ('00000000-0000-0000-0000-000000000001','S1','P1',1,1,3000,1000,'recorded_unverified'),
 ('00000000-0000-0000-0000-000000000002','S2','P2',2,2,2500,1000,'current_cost_estimate'),
 ('00000000-0000-0000-0000-000000000003','S3','P3',0,0,4000,1500,'recorded_unverified'),
 ('00000000-0000-0000-0000-000000000005','S5','P5',1,1,4300,2500,'recorded_unverified'),
 ('00000000-0000-0000-0000-000000000005','S6','P6',1,1,2500,0,'missing');
INSERT INTO order_refunds (order_id, shopify_refund_id, shopify_order_id, refund_processed_at, amount_refunded, gateways, refunded_quantity) VALUES
 ('00000000-0000-0000-0000-000000000003','r1','c','2026-11-15T10:00:00Z',4000,'{manual}',1),
 ('00000000-0000-0000-0000-000000000005','r2','e','2026-11-25T10:00:00Z',3300,'{cash}',0),
 ('00000000-0000-0000-0000-000000000003','r3','c','2026-12-01T10:00:00Z',0,'{}',0);
INSERT INTO expenses (category, amount, expense_date, description) VALUES ('Rent',10000,'2026-11-01','rent'),('Advertising',5000,'2026-11-10','ads'),('Advertising',5000,'2026-11-10','ads');
INSERT INTO employees (monthly_salary, active) VALUES (8000,true),(7000,true),(9000,false);
INSERT INTO inventory (sku, on_hand_quantity, cost_price, is_shopify_stale) VALUES ('S1',3,1000,false),('S2',2,2000,false),('S3',-1,1500,false),('S4',5,0,false),('OLD',9,999,true);
`);

const summary = (await db.query(`SELECT fin_period_summary('2026-11-01','2026-11-30') s`)).rows[0].s;

await check("sales by order date: 4 orders, 1 cancelled; gross 18,800; Shopify current total 14,800", async () => {
  assert.equal(summary.sales_by_order_date.orders, 4);
  assert.equal(summary.sales_by_order_date.cancelled_orders, 1);
  assert.equal(Number(summary.sales_by_order_date.gross_sales), 18800);
  assert.equal(Number(summary.sales_by_order_date.shopify_current_total), 14800);
});
await check("refunds by refund date (Nov only): 7,300 money, 3,300 of it without items; 0 store credit", async () => {
  assert.equal(Number(summary.refunds_by_refund_date.money_refunded), 7300);
  assert.equal(Number(summary.refunds_by_refund_date.refunds_without_items), 3300);
  assert.equal(Number(summary.refunds_by_refund_date.store_credit_issued), 0);
});
await check("costs: COGS 5,500; shipping 685; packaging 700; Kashier estimate 125.40 (2.508% of 5,000)", async () => {
  assert.equal(Number(summary.costs_by_order_date.cogs), 5500);
  assert.equal(Number(summary.costs_by_order_date.shipping), 685);
  assert.equal(Number(summary.costs_by_order_date.packaging), 700);
  assert.equal(Number(summary.costs_by_order_date.gateway_fees_estimate), 125.4);
});
await check("profits: gross 9,300; contribution 7,789.60; net 7,789.60 - 20,000 expenses - 15,000 payroll = -27,210.40", async () => {
  assert.equal(Number(summary.gross_profit_shopify_basis), 9300);
  assert.equal(Number(summary.contribution_profit_shopify_basis), 7789.6);
  assert.equal(Number(summary.operating_expenses.recorded_expenses), 20000);
  assert.equal(Number(summary.operating_expenses.payroll_estimate), 15000);
  assert.equal(Number(summary.net_business_profit_shopify_basis), -27210.4);
});
await check("data quality: 1 order missing cost, 1 estimated, 1 unverified; 3 at default shipping", async () => {
  assert.equal(summary.data_quality.orders_cost_missing, 1);
  assert.equal(summary.data_quality.orders_cost_estimated, 1);
  assert.equal(summary.data_quality.orders_cost_unverified, 2); // #A and #C (refunded line still unverified)
  assert.equal(summary.data_quality.orders_shipping_default_200, 3);
});
await check("inventory: replacement value 7,000 (3x1,000 + 2x2,000); acquisition cost not invented", async () => {
  const v = (await db.query(`SELECT fin_inventory_valuation() v`)).rows[0].v;
  assert.equal(Number(v.replacement_value), 7000);
  assert.equal(v.acquisition_cost, null);
  assert.equal(v.variants_without_cost, 1);
  assert.equal(Number(v.negative_stock_units), 1);
  assert.equal(v.variants, 4); // stale row excluded
});
const findings = (await db.query(`SELECT check_code, entity_ref, amount FROM fin_audit_findings() ORDER BY 1,2`)).rows;
const codes = (c) => findings.filter((f) => f.check_code === c);
await check("auditor: missing cost on #E line S6", async () => assert.deepEqual(codes("missing_product_cost").map((f) => f.entity_ref), ["#E"]));
await check("auditor: #E refunded 3,300 without its total dropping", async () => assert.deepEqual(codes("refund_not_in_order_total").map((f) => f.entity_ref), ["#E"]));
await check("auditor: #C (fully refunded, shipping and packaging spent) has negative contribution -340", async () => {
  const neg = codes("negative_contribution"); assert.deepEqual(neg.map((f) => f.entity_ref), ["#C"]); assert.equal(Number(neg[0].amount), -340);
});
await check("auditor: duplicate expense found (two identical ads rows)", async () => assert.equal(codes("duplicate_expense").length, 1));
await check("auditor: delivered without collection = 2 orders (#B, #C)", async () => assert.equal(codes("delivered_not_collected")[0].entity_ref, "2"));
await check("auditor: no false duplicates of orders", async () => assert.equal(codes("duplicate_order_number").length, 0));
await check("auditor: sync never ran -> sync_stale reported", async () => assert.equal(codes("sync_stale").length, 1));
await check("functions only read (no write inside a read-only transaction)", async () => {
  await db.exec(`BEGIN READ ONLY; SELECT fin_period_summary('2026-01-01','2026-12-31'); SELECT fin_inventory_valuation(); SELECT count(*) FROM fin_audit_findings(); SELECT fin_data_quality(); COMMIT;`);
});
await check("anon cannot call the engine; signed-in users can", async () => {
  const r = (await db.query(`SELECT has_function_privilege('anon','public.fin_audit_findings()','EXECUTE') a, has_function_privilege('authenticated','public.fin_audit_findings()','EXECUTE') b`)).rows[0];
  assert.deepEqual([r.a, r.b], [false, true]);
});
for (const [s, n] of results) console.log(s, "-", n);
console.log(`${results.filter((r) => r[0] === "PASS").length}/${results.length} passed`);
process.exit(results.every((r) => r[0] === "PASS") ? 0 : 1);
