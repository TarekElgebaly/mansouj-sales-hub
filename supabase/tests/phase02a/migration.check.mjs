import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const MIG = process.argv[2];
const db = new PGlite();
const results = [];
const check = async (name, fn) => { try { await fn(); results.push(["PASS", name]); } catch (e) { results.push(["FAIL", name + " :: " + e.message]); } };

// Stub of the live schema (columns as read from the live database on 2026-12-05).
await db.exec(`
CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
CREATE TYPE public.app_role AS ENUM ('admin','operations','finance','shipping','viewer');
CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
CREATE FUNCTION public.has_role(_u uuid, _r public.app_role) RETURNS boolean LANGUAGE sql AS $$ SELECT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=_u AND role=_r) $$;
CREATE FUNCTION public.can_ops(_u uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT public.has_role(_u,'admin') OR public.has_role(_u,'operations') $$;
CREATE FUNCTION public.can_finance(_u uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT public.has_role(_u,'admin') OR public.has_role(_u,'finance') $$;
CREATE TABLE public.orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_number text, shopify_order_id text UNIQUE, shopify_created_at timestamptz, order_status text, total_selling_price numeric(12,2) DEFAULT 0, items_cost numeric(12,2) DEFAULT 0, shipping_cost numeric(12,2) DEFAULT 0, packaging_cost numeric(12,2) DEFAULT 0,
  profit numeric(12,2) GENERATED ALWAYS AS (total_selling_price - items_cost) STORED,
  net_profit numeric(12,2) GENERATED ALWAYS AS (total_selling_price - items_cost - shipping_cost - packaging_cost) STORED, internal_notes text);
CREATE TABLE public.order_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid REFERENCES public.orders(id) ON DELETE CASCADE, sku text, product_name text, variant text, color text, size text, quantity int NOT NULL DEFAULT 1, unit_selling_price numeric(10,2) DEFAULT 0, unit_cost numeric(10,2) NOT NULL DEFAULT 0,
  total_selling_price numeric(12,2) GENERATED ALWAYS AS (quantity*unit_selling_price) STORED, total_cost numeric(12,2) GENERATED ALWAYS AS (quantity*unit_cost) STORED, created_at timestamptz DEFAULT now());
CREATE TABLE public.shopify_sync_settings (id int PRIMARY KEY, last_sync_at timestamptz, last_sync_status text);
CREATE TABLE public.shopify_sync_runs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sync_type text, status text, started_at timestamptz);
INSERT INTO public.shopify_sync_settings(id) VALUES (1);
INSERT INTO public.orders(id, order_number, shopify_order_id, order_status, total_selling_price, items_cost, internal_notes)
  VALUES ('00000000-0000-0000-0000-000000000001','#6038','18916178297085','Delivered',3100,1405,'keep me');
INSERT INTO public.order_items(order_id, sku, product_name, quantity, unit_selling_price, unit_cost)
  VALUES ('00000000-0000-0000-0000-000000000001','JER - OF180','Jersey',1,3100,1405);
`);
const before = (await db.query(`SELECT o.*, (SELECT json_agg(i) FROM order_items i WHERE i.order_id=o.id) items FROM orders o`)).rows[0];

const sql = readFileSync(MIG, "utf8");
await check("migration applies on the live-shaped schema", async () => { await db.exec(sql); });
await check("migration is idempotent (second run succeeds)", async () => { await db.exec(sql); });

await check("existing order and line values are unchanged; new columns get safe defaults", async () => {
  const after = (await db.query(`SELECT o.*, (SELECT json_agg(i) FROM order_items i WHERE i.order_id=o.id) items FROM orders o`)).rows[0];
  for (const k of ["order_number","order_status","total_selling_price","items_cost","net_profit","internal_notes"]) assert.equal(String(after[k]), String(before[k]), k);
  assert.equal(after.items[0].unit_cost, before.items[0].unit_cost);
  assert.equal(after.refund_status, "none"); assert.equal(Number(after.total_refunded), 0);
  assert.equal(after.items[0].refunded_quantity, 0); assert.equal(after.items[0].cost_source, null);
});

await check("sync checkpoint columns exist", async () => {
  const r = await db.query(`SELECT count(*)::int n FROM information_schema.columns WHERE table_name='shopify_sync_settings' AND column_name IN ('last_successful_orders_sync_at','last_orders_sync_cursor','last_sync_mode')`);
  assert.equal(r.rows[0].n, 3);
});

await check("the same Shopify line cannot be stored twice on one order", async () => {
  await db.exec(`UPDATE order_items SET shopify_line_item_id='777'`);
  await assert.rejects(db.exec(`INSERT INTO order_items(order_id, sku, product_name, shopify_line_item_id) VALUES ('00000000-0000-0000-0000-000000000001','X','X','777')`));
});

await check("refund upsert by Shopify refund id is idempotent (no duplicate refunds)", async () => {
  const up = `INSERT INTO order_refunds(order_id, shopify_refund_id, shopify_order_id, amount_refunded, refunded_quantity)
    VALUES ('00000000-0000-0000-0000-000000000001','501','18916178297085',3100,1)
    ON CONFLICT (shopify_refund_id) DO UPDATE SET amount_refunded=EXCLUDED.amount_refunded, synced_at=now()`;
  await db.exec(up); await db.exec(up); await db.exec(up);
  const r = await db.query(`SELECT count(*)::int n, sum(amount_refunded)::numeric s FROM order_refunds`);
  assert.equal(r.rows[0].n, 1); assert.equal(Number(r.rows[0].s), 3100);
});

await check("refunds cannot be negative; refund_status only none/partial/full", async () => {
  await assert.rejects(db.exec(`INSERT INTO order_refunds(order_id, shopify_refund_id, shopify_order_id, amount_refunded) VALUES ('00000000-0000-0000-0000-000000000001','x','y',-1)`));
  await assert.rejects(db.exec(`UPDATE orders SET refund_status='weird'`));
});

await check("an order with refunds cannot be deleted (history protected)", async () => {
  await assert.rejects(db.exec(`DELETE FROM orders WHERE id='00000000-0000-0000-0000-000000000001'`));
});

await check("row-level security on both new tables, read-only policies only", async () => {
  const r = await db.query(`SELECT c.relname, c.relrowsecurity FROM pg_class c WHERE relname IN ('order_refunds','shopify_order_sync_failures') ORDER BY 1`);
  assert.deepEqual(r.rows.map((x) => x.relrowsecurity), [true, true]);
  const p = await db.query(`SELECT tablename, cmd FROM pg_policies WHERE tablename IN ('order_refunds','shopify_order_sync_failures') ORDER BY 1`);
  assert.deepEqual(p.rows.map((x) => x.cmd), ["SELECT", "SELECT"]);
});

await check("health view returns one row", async () => {
  const r = await db.query(`SELECT * FROM order_sync_health`);
  assert.equal(r.rows.length, 1);
});

await check("no cron job is created when the Vault secret is absent", async () => {
  // vault/cron schemas do not exist here: the guarded block must have skipped quietly (already proven by apply success).
  const r = await db.query(`SELECT count(*)::int n FROM pg_namespace WHERE nspname='cron'`);
  assert.equal(r.rows[0].n, 0);
});

await check("leases: a second holder is refused until the first releases or expires", async () => {
  const q = (sql) => db.query(sql).then((r) => Object.values(r.rows[0])[0]);
  assert.equal(await q(`SELECT claim_sync_lease('run:orders_sync','a',60)`), true);
  assert.equal(await q(`SELECT claim_sync_lease('run:orders_sync','b',60)`), false);
  assert.equal(await q(`SELECT claim_sync_lease('run:orders_sync','a',60)`), true); // same holder renews
  await db.exec(`SELECT release_sync_lease('run:orders_sync','b')`); // wrong holder: no effect
  assert.equal(await q(`SELECT claim_sync_lease('run:orders_sync','b',60)`), false);
  await db.exec(`SELECT release_sync_lease('run:orders_sync','a')`);
  assert.equal(await q(`SELECT claim_sync_lease('run:orders_sync','b',60)`), true);
  await db.exec(`UPDATE sync_leases SET expires_at = now() - interval '1 second'`);
  assert.equal(await q(`SELECT claim_sync_lease('run:orders_sync','c',60)`), true); // expired lease can be taken
});

await check("lease functions are not executable by app users (anon/authenticated)", async () => {
  const r = await db.query(`SELECT has_function_privilege('authenticated','public.claim_sync_lease(text,text,integer)','EXECUTE') a, has_function_privilege('anon','public.claim_sync_lease(text,text,integer)','EXECUTE') b, has_function_privilege('service_role','public.claim_sync_lease(text,text,integer)','EXECUTE') c`);
  assert.deepEqual([r.rows[0].a, r.rows[0].b, r.rows[0].c], [false, false, true]);
});

await check("line upsert on (order_id, shopify_line_item_id) works and keeps the first row's cost", async () => {
  const ins = `INSERT INTO order_items(order_id, sku, product_name, shopify_line_item_id, unit_cost) VALUES ('00000000-0000-0000-0000-000000000001','Y','Y','888', %s) ON CONFLICT (order_id, shopify_line_item_id) DO NOTHING`;
  await db.exec(ins.replace('%s','500')); await db.exec(ins.replace('%s','900'));
  const r = await db.query(`SELECT count(*)::int n, max(unit_cost)::numeric c FROM order_items WHERE shopify_line_item_id='888'`);
  assert.equal(r.rows[0].n, 1); assert.equal(Number(r.rows[0].c), 500);
});

await check("legacy rows without a line id are unaffected by the unique key", async () => {
  await db.exec(`INSERT INTO order_items(order_id, sku, product_name) VALUES ('00000000-0000-0000-0000-000000000001','L','L'),('00000000-0000-0000-0000-000000000001','L','L')`);
});

await check("cost_source and line_status accept only the documented values", async () => {
  await assert.rejects(db.exec(`UPDATE order_items SET cost_source='shopify_cost_at_order_time'`));
  await assert.rejects(db.exec(`UPDATE order_items SET line_status='deleted'`));
  await db.exec(`UPDATE order_items SET cost_source='recorded_unverified' WHERE shopify_line_item_id='888'`);
});

await check("no triggers added and no existing policy changed", async () => {
  const t = await db.query(`SELECT count(*)::int n FROM pg_trigger WHERE NOT tgisinternal`);
  assert.equal(t.rows[0].n, 0);
  const p = await db.query(`SELECT count(*)::int n FROM pg_policies WHERE tablename IN ('orders','order_items','shopify_sync_settings')`);
  assert.equal(p.rows[0].n, 0); // stub tables had none; the migration added none to existing tables
});

for (const [s, n] of results) console.log(s, "-", n);
console.log(`${results.filter((r) => r[0] === "PASS").length}/${results.length} passed`);
process.exit(results.every((r) => r[0] === "PASS") ? 0 : 1);
