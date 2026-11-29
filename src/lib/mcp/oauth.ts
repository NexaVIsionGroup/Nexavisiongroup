import { createHmac, createHash, randomBytes, timingSafeEqual } from "crypto";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { createAdminClient } from "@/lib/supabase/server";

/**
 * Sign-in for the NexaVision connector in the Claude app (OAuth 2.1 + PKCE, the way Claude adds custom connectors).
 *
 * Nothing is stored per client or per token: client ids, codes and tokens are HMAC-signed with MCP_OAUTH_SECRET.
 * The only stored state is a few marker files in the private Storage bucket `admin-config` (see "stored state"):
 * the gen ("Disconnect Claude" bumps it; every token carries the gen it was made under, so one bump signs Claude out
 * everywhere), the sign-in codes already used (a code works once), and when Claude connected / last used it.
 * Only an admin_users row with role "admin" can approve the connection, and every call re-checks that role.
 */

export const SITE = "https://nexavisiongroup.com";
export const MCP_URL = `${SITE}/api/mcp`;
export const ACCESS_TTL = 60 * 60;              // 1 hour
export const REFRESH_TTL = 60 * 60 * 24 * 60;   // 60 days
export const CODE_TTL = 120;                    // 2 minutes

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const secret = () => {
  const s = process.env.MCP_OAUTH_SECRET;
  if (!s || s.length < 32) throw new Error("MCP_OAUTH_SECRET is not set");
  return s;
};

export function sign(kind: string, payload: Record<string, unknown>): string {
  const body = b64u(JSON.stringify(payload));
  const mac = createHmac("sha256", secret()).update(`${kind}.${body}`).digest("base64url");
  return `${body}.${mac}`;
}

export function verify<T = Record<string, any>>(kind: string, token: string | null | undefined): T | null {
  if (!token || typeof token !== "string") return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const want = createHmac("sha256", secret()).update(`${kind}.${body}`).digest();
  const got = Buffer.from(mac, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (typeof p.e === "number" && p.e < Math.floor(Date.now() / 1000)) return null;
    return p as T;
  } catch { return null; }
}

export const now = () => Math.floor(Date.now() / 1000);
export const nonce = () => randomBytes(12).toString("base64url");
export const pkceOk = (verifier: string, challenge: string) =>
  !!verifier && !!challenge && b64u(createHash("sha256").update(verifier).digest()) === challenge;

/** A redirect address Claude may use: https anywhere, or http on this computer (Claude Code / desktop). */
export function redirectOk(u: string): boolean {
  try {
    const x = new URL(u);
    if (x.protocol === "https:") return true;
    return x.protocol === "http:" && (x.hostname === "localhost" || x.hostname === "127.0.0.1");
  } catch { return false; }
}

export type Client = { r: string[]; n: string; t: number };
export const readClient = (clientId: string) => verify<Client>("client", clientId);

// ---- stored state -------------------------------------------------------------------------------------------
// Storage downloads go through a CDN cache, so nothing here is read by downloading: state lives in object NAMES
// and timestamps, read with list() (never cached), and "used once" relies on upload refusing an existing name.
//   claude-connector/gen/<n>          — highest n = current gen ("Disconnect Claude" adds n+1)
//   claude-connector/used/<code id>   — a sign-in code that was exchanged (upload with upsert:false = atomic)
//   claude-connector/state/connected  — touched when Claude connects; state/last when it is used
const BUCKET = "admin-config";
const ROOT = "claude-connector";
const sb = () => createAdminClient().storage.from(BUCKET);
const mark = (path: string, upsert = true) => sb().upload(`${ROOT}/${path}`, Buffer.from(String(Date.now())), { upsert, contentType: "text/plain", cacheControl: "0" });
let genCache: { gen: number; t: number } | null = null;

async function ensureBucket() { await createAdminClient().storage.createBucket(BUCKET, { public: false }).catch(() => {}); }

export async function currentGen(fresh = false): Promise<number> {
  if (!fresh && genCache && Date.now() - genCache.t < 30_000) return genCache.gen;
  const { data } = await sb().list(`${ROOT}/gen`, { limit: 1000 });
  const gen = Math.max(1, ...(data || []).map((f) => Number(f.name)).filter((n) => Number.isFinite(n)));
  genCache = { gen, t: Date.now() };
  return gen;
}

export async function getState(): Promise<{ gen: number; connected?: string; last?: string }> {
  const [gen, { data }] = await Promise.all([currentGen(true), sb().list(`${ROOT}/state`)]);
  const at = (n: string) => { const f = (data || []).find((x) => x.name === n); return f ? (f.updated_at || f.created_at || undefined) : undefined; };
  const connected = at("connected"), last = at("last");
  // a connection made before the latest Disconnect doesn't count
  const disc = await sb().list(`${ROOT}/gen`, { limit: 1000 }).then(({ data: g }) => (g || []).find((f) => Number(f.name) === gen)?.created_at);
  const live = connected && (!disc || connected > disc) ? connected : undefined;
  return { gen, connected: live, last: live ? last : undefined };
}

/** Marks a sign-in code as used. False if it was already used. */
export async function useCode(j: string, _e: number): Promise<boolean> {
  await ensureBucket();
  const { error } = await mark(`used/${j.replace(/[^A-Za-z0-9_-]/g, "")}`, false);
  if (error) return false;              // already exists → this code was used before
  await mark("state/connected").catch(() => {});
  return true;
}

export async function disconnectAll(): Promise<void> {
  await ensureBucket();
  const next = (await currentGen(true)) + 1;
  await mark(`gen/${next}`);
  genCache = { gen: next, t: Date.now() };
}

let lastSeenWrite = 0;
export async function touch(): Promise<void> {
  if (Date.now() - lastSeenWrite < 10 * 60_000) return;   // at most every 10 minutes per server instance
  lastSeenWrite = Date.now();
  await mark("state/last").catch(() => {});
}

// ---- who is signed in -----------------------------------------------------------------------------------------
const roleCache = new Map<string, { ok: boolean; t: number }>();

/** True if this email belongs to a full admin (admin_users.role = "admin"). Cached for a minute. */
export async function isFullAdmin(email: string): Promise<boolean> {
  const key = email.toLowerCase();
  const c = roleCache.get(key);
  if (c && Date.now() - c.t < 60_000) return c.ok;
  const { data } = await createAdminClient().from("admin_users").select("role").eq("email", key).maybeSingle();
  const ok = data?.role === "admin";
  roleCache.set(key, { ok, t: Date.now() });
  return ok;
}

/** The admin signed in to this browser (Supabase cookie), or null. */
export async function browserAdmin(): Promise<{ id: string; email: string } | null> {
  const jar = cookies();
  const supabase = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: { getAll: () => jar.getAll(), setAll: () => {} },
  });
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email) return null;
  if (!(await isFullAdmin(user.email))) return null;
  return { id: user.id, email: user.email.toLowerCase() };
}

export type Access = { t: "a"; u: string; m: string; c: string; g: number; e: number };
export type Refresh = { t: "r"; u: string; m: string; c: string; g: number; e: number; j: string };

export async function issueTokens(u: string, m: string, c: string) {
  const gen = await currentGen(true);
  const access = sign("access", { t: "a", u, m, c, g: gen, e: now() + ACCESS_TTL } satisfies Access);
  const refresh = sign("refresh", { t: "r", u, m, c, g: gen, e: now() + REFRESH_TTL, j: nonce() } satisfies Refresh);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL, refresh_token: refresh, scope: "admin" };
}

/** Checks a Bearer token from Claude. Returns who it is, or null. */
export async function checkBearer(header: string | null): Promise<Access | null> {
  const tok = header?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  const a = verify<Access>("access", tok);
  if (!a || a.t !== "a") return null;
  if (a.g !== (await currentGen())) return null;
  if (!(await isFullAdmin(a.m))) return null;
  return a;
}
