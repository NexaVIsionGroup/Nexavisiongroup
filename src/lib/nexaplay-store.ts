// Nexa Play data store. The site's database role can't create tables, so Nexa Play keeps its few small tables as
// JSON documents in the private 'nexaplay' Storage bucket (db/<table>.json). This file gives them the same
// query-builder shape the rest of the code uses (from().select().eq().maybeSingle(), insert, update, upsert, delete,
// order, limit). Traffic is tiny (a handful of friends), so read-modify-write per call is fine.
import crypto from "crypto";
import { createClient } from "@supabase/supabase-js";

const noStore: typeof fetch = (input, init) => fetch(input, { ...init, cache: "no-store" });
export const supa = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { global: { fetch: noStore } });
const BUCKET = "nexaplay";
type Row = Record<string, any>;

const DEFAULTS: Record<string, () => Row> = {
  nexaplay_users: () => ({ label: "", enabled: true, failed_logins: 0, downloads: 0, plan: "full", username: null, password_hash: null,
    token_hash: null, token_kind: null, token_expires: null, locked_until: null, signed_up_at: null, last_login_at: null,
    last_seen_at: null, app_version: null, device: null, trial_days: null, trial_ends_at: null, profile: null }),
  nexaplay_requests: () => ({ note: "", status: "pending", email: null, ip_hash: null, user_id: null, decided_at: null }),
  nexaplay_releases: () => ({ notes: "", size_bytes: null }),
  nexaplay_devices: () => ({ name: "", sunshine_uuid: null, last_seen_at: null }),
  nexaplay_settings: () => ({}),
};
const KEYS: Record<string, string> = { nexaplay_settings: "key", nexaplay_releases: "version_code", nexaplay_devices: "uniqueid" };

async function readTable(t: string): Promise<Row[]> {
  const { data, error } = await supa().storage.from(BUCKET).download(`db/${t}.json?ts=${Date.now()}`.split("?")[0]);
  if (error || !data) return [];
  try { return JSON.parse(await data.text()); } catch { return []; }
}
async function writeTable(t: string, rows: Row[]) {
  const { error } = await supa().storage.from(BUCKET).upload(`db/${t}.json`, new Blob([JSON.stringify(rows)], { type: "application/json" }),
    { upsert: true, contentType: "application/json", cacheControl: "0" });
  return error ? { message: error.message } : null;
}

type Res = { data: any; error: { message: string } | null; count?: number };

class Q implements PromiseLike<Res> {
  private op: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  private filters: ((r: Row) => boolean)[] = [];
  private payload: Row | Row[] | null = null;
  private orderBy: { col: string; asc: boolean } | null = null;
  private lim: number | null = null;
  private one: "single" | "maybe" | null = null;
  private returning = false;
  private conflict: string | null = null;
  private joinUsers = false;
  constructor(private t: string) {}
  select(cols?: string, _o?: unknown) { if (this.op !== "select") this.returning = true; if (cols && cols.includes("nexaplay_users(")) this.joinUsers = true; return this; }
  insert(p: Row | Row[]) { this.op = "insert"; this.payload = p; return this; }
  update(p: Row) { this.op = "update"; this.payload = p; return this; }
  upsert(p: Row | Row[], o?: { onConflict?: string }) { this.op = "upsert"; this.payload = p; this.conflict = o?.onConflict || null; return this; }
  delete() { this.op = "delete"; return this; }
  eq(c: string, v: unknown) { this.filters.push((r) => r[c] === v); return this; }
  neq(c: string, v: unknown) { this.filters.push((r) => r[c] !== v); return this; }
  gte(c: string, v: any) { this.filters.push((r) => r[c] >= v); return this; }
  order(c: string, o?: { ascending?: boolean }) { this.orderBy = { col: c, asc: o?.ascending !== false }; return this; }
  limit(n: number) { this.lim = n; return this; }
  single() { this.one = "single"; return this; }
  maybeSingle() { this.one = "maybe"; return this; }
  then<A = Res, B = never>(ok?: ((v: Res) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return this.run().then(ok, bad);
  }
  private match = (r: Row) => this.filters.every((f) => f(r));
  private shape(rows: Row[]): Res {
    if (this.orderBy) { const { col, asc } = this.orderBy; rows = [...rows].sort((a, b) => (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0) * (asc ? 1 : -1)); }
    if (this.lim != null) rows = rows.slice(0, this.lim);
    if (this.one) {
      if (rows.length === 0) return { data: null, error: this.one === "single" ? { message: "not found" } : null };
      return { data: rows[0], error: null };
    }
    return { data: rows, error: null, count: rows.length };
  }
  private async run(): Promise<Res> {
    const rows = await readTable(this.t);
    const now = new Date().toISOString();
    if (this.op === "select") {
      let out = rows.filter(this.match);
      if (this.joinUsers) { const users = await readTable("nexaplay_users"); out = out.map((r) => ({ ...r, nexaplay_users: users.find((u) => u.id === r.user_id) || null })); }
      return this.shape(out);
    }
    if (this.op === "delete") { const keep = rows.filter((r) => !this.match(r)); const e = await writeTable(this.t, keep); return { data: null, error: e }; }
    if (this.op === "update") {
      const changed: Row[] = [];
      for (const r of rows) if (this.match(r)) { Object.assign(r, this.payload); changed.push(r); }
      const e = await writeTable(this.t, rows);
      return this.returning ? this.shape(changed) : { data: null, error: e };
    }
    const items = (Array.isArray(this.payload) ? this.payload : [this.payload!]).map((p) => ({ ...p }));
    const key = this.conflict || KEYS[this.t] || "id";
    const touched: Row[] = [];
    for (const p of items) {
      const existing = this.op === "upsert" ? rows.find((r) => p[key] !== undefined && r[key] === p[key]) : undefined;
      if (existing) { Object.assign(existing, p); touched.push(existing); continue; }
      if (this.t === "nexaplay_users" && p.username && rows.some((r) => r.username === p.username)) return { data: null, error: { message: "username taken" } };
      const row = { id: crypto.randomUUID(), created_at: now, ...(DEFAULTS[this.t]?.() || {}), ...p };
      rows.push(row); touched.push(row);
    }
    const e = await writeTable(this.t, rows);
    if (e) return { data: null, error: e };
    return this.returning ? this.shape(touched) : { data: null, error: null };
  }
}

/** drop-in for the supabase client: .from(table) on the JSON store, .storage = real Storage */
export function storeClient() {
  const s = supa();
  return { from: (t: string) => new Q(t), storage: s.storage };
}