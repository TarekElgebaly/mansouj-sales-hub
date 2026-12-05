/* eslint-disable @typescript-eslint/no-explicit-any */
// Minimal in-memory stand-in for the Supabase client, enough to run
// processShopifyOrder end to end in tests. It keeps rows per table, applies
// eq/in/is/lt filters, and supports insert, update, upsert(onConflict), delete.
// `missingColumns` simulates a live table that lacks columns (pre-migration),
// returning PostgREST's schema error like the real API does.

type Row = Record<string, any>;
type Filter = (row: Row) => boolean;

let idCounter = 0;
const newId = () => `id-${++idCounter}`;

export class FakeDb {
  tables = new Map<string, Row[]>();
  missingColumns = new Map<string, Set<string>>();
  missingTables = new Set<string>();
  writes: Array<{ table: string; op: string; count: number }> = [];
  /** Fail the next matching write once: simulates a database error mid-order. */
  failNext: { table: string; op: string; message?: string } | null = null;
  leases = new Map<string, { holder: string; expires: number }>();
  rpcAvailable = true;
  vaultSecret: string | null = null;

  async rpc(name: string, args: Record<string, any>) {
    if (!this.rpcAvailable) {
      return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name}` } };
    }
    const now = Date.now();
    if (name === "claim_sync_lease") {
      const cur = this.leases.get(args.p_key);
      if (cur && cur.expires > now && cur.holder !== args.p_holder) return { data: false, error: null };
      this.leases.set(args.p_key, { holder: args.p_holder, expires: now + args.p_seconds * 1000 });
      return { data: true, error: null };
    }
    if (name === "release_sync_lease") {
      const cur = this.leases.get(args.p_key);
      if (cur && cur.holder === args.p_holder) this.leases.delete(args.p_key);
      return { data: null, error: null };
    }
    if (name === "verify_order_sync_secret") {
      return { data: this.vaultSecret != null && args.p_secret === this.vaultSecret, error: null };
    }
    return { data: null, error: { message: `unknown rpc ${name}` } };
  }

  reset() {
    this.tables.clear();
    this.missingColumns.clear();
    this.missingTables.clear();
    this.writes = [];
    this.failNext = null;
    this.leases.clear();
    this.rpcAvailable = true;
    this.vaultSecret = null;
  }

  rows(table: string): Row[] {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table)!;
  }

  seed(table: string, rows: Row[]) {
    for (const r of rows) this.rows(table).push({ id: r.id ?? newId(), ...r });
  }

  from(table: string) {
    return new Query(this, table);
  }
}

function schemaError(column: string) {
  return { code: "PGRST204", message: `Could not find the '${column}' column in the schema cache` };
}

class Query implements PromiseLike<{ data: any; error: any }> {
  private filters: Filter[] = [];
  private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private payload: any = null;
  private onConflict: string | null = null;
  private selectCols: string | null = null;
  private returnSelect = false;
  private mode: "many" | "single" | "maybeSingle" = "many";
  private limitN: number | null = null;

  constructor(
    private db: FakeDb,
    private table: string,
  ) {}

  select(cols = "*") {
    if (this.op === "select") this.selectCols = cols;
    else this.returnSelect = true;
    return this;
  }
  insert(rows: any) {
    this.op = "insert";
    this.payload = rows;
    return this;
  }
  update(values: any) {
    this.op = "update";
    this.payload = values;
    return this;
  }
  private ignoreDuplicates = false;
  upsert(rows: any, opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
    this.op = "upsert";
    this.payload = rows;
    this.onConflict = opts?.onConflict ?? "id";
    this.ignoreDuplicates = Boolean(opts?.ignoreDuplicates);
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  eq(col: string, v: any) {
    this.filters.push((r) => r[col] === v);
    return this;
  }
  neq(col: string, v: any) {
    this.filters.push((r) => r[col] !== v);
    return this;
  }
  in(col: string, vs: any[]) {
    const set = new Set(vs);
    this.filters.push((r) => set.has(r[col]));
    return this;
  }
  is(col: string, v: any) {
    this.filters.push((r) => (r[col] ?? null) === v);
    return this;
  }
  lt(col: string, v: any) {
    this.filters.push((r) => r[col] < v);
    return this;
  }
  gte(col: string, v: any) {
    this.filters.push((r) => r[col] >= v);
    return this;
  }
  not() {
    return this;
  }
  order() {
    return this;
  }
  limit(n: number) {
    this.limitN = n;
    return this;
  }
  single() {
    this.mode = "single";
    return this;
  }
  maybeSingle() {
    this.mode = "maybeSingle";
    return this;
  }

  private checkColumns(keys: string[]) {
    const missing = this.db.missingColumns.get(this.table);
    if (!missing) return null;
    const bad = keys.find((k) => missing.has(k));
    return bad ? schemaError(bad) : null;
  }

  private shape(rows: Row[]) {
    if (this.mode === "many") return { data: rows.map((r) => ({ ...r })), error: null };
    if (rows.length === 0) {
      return this.mode === "single"
        ? { data: null, error: { code: "PGRST116", message: "no rows" } }
        : { data: null, error: null };
    }
    return { data: { ...rows[0] }, error: null };
  }

  private run(): { data: any; error: any } {
    if (this.db.missingTables.has(this.table)) {
      return {
        data: null,
        error: {
          code: "PGRST205",
          message: `Could not find the table 'public.${this.table}' in the schema cache`,
        },
      };
    }
    const table = this.db.rows(this.table);
    const match = (r: Row) => this.filters.every((f) => f(r));
    const fail = this.db.failNext;
    if (fail && fail.table === this.table && fail.op === this.op) {
      this.db.failNext = null;
      return { data: null, error: { code: "XX000", message: fail.message ?? "simulated database failure" } };
    }

    if (this.op === "select") {
      if (this.selectCols && this.selectCols !== "*") {
        const cols = this.selectCols
          .split(",")
          .map((c) => c.trim())
          .filter((c) => !c.includes("("));
        const err = this.checkColumns(cols);
        if (err) return { data: null, error: err };
      }
      let rows = table.filter(match);
      if (this.limitN != null) rows = rows.slice(0, this.limitN);
      return this.shape(rows);
    }

    if (this.op === "insert") {
      const list = Array.isArray(this.payload) ? this.payload : [this.payload];
      for (const r of list) {
        const err = this.checkColumns(Object.keys(r));
        if (err) return { data: null, error: err };
      }
      const created = list.map((r: Row) => ({ id: newId(), ...r }));
      table.push(...created);
      this.db.writes.push({ table: this.table, op: "insert", count: created.length });
      return this.returnSelect ? this.shape(created) : { data: null, error: null };
    }

    if (this.op === "update") {
      const err = this.checkColumns(Object.keys(this.payload));
      if (err) return { data: null, error: err };
      const hit = table.filter(match);
      for (const r of hit) Object.assign(r, this.payload);
      this.db.writes.push({ table: this.table, op: "update", count: hit.length });
      return this.returnSelect ? this.shape(hit) : { data: null, error: null };
    }

    if (this.op === "upsert") {
      const list = Array.isArray(this.payload) ? this.payload : [this.payload];
      const keys = (this.onConflict ?? "id").split(",").map((k) => k.trim());
      const out: Row[] = [];
      for (const r of list) {
        const err = this.checkColumns(Object.keys(r));
        if (err) return { data: null, error: err };
        // NULLs never conflict, as in Postgres unique indexes.
        const existing = table.find((t) => keys.every((k) => t[k] != null && t[k] === r[k]));
        if (existing) {
          if (!this.ignoreDuplicates) Object.assign(existing, r);
          out.push(existing);
        } else {
          const row = { id: newId(), ...r };
          table.push(row);
          out.push(row);
        }
      }
      this.db.writes.push({ table: this.table, op: "upsert", count: out.length });
      return this.returnSelect ? this.shape(out) : { data: null, error: null };
    }

    // delete
    const keep = table.filter((r) => !match(r));
    const removed = table.length - keep.length;
    this.db.tables.set(this.table, keep);
    this.db.writes.push({ table: this.table, op: "delete", count: removed });
    return { data: null, error: null };
  }

  then<T1 = any, T2 = never>(
    onFulfilled?: ((value: { data: any; error: any }) => T1 | PromiseLike<T1>) | null,
    onRejected?: ((reason: any) => T2 | PromiseLike<T2>) | null,
  ): PromiseLike<T1 | T2> {
    return Promise.resolve(this.run()).then(onFulfilled, onRejected);
  }
}
