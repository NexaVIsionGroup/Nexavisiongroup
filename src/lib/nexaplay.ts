// Nexa Play — private game-streaming app for the owner + friends. Server-only helpers.
// Invite-only accounts (same pattern as the /vm cloud-phone users): the admin makes a link, the person
// picks a username + password at /nexaplay/i/<code>, then downloads the APK and signs in inside the app.
// Web session = cookie; the app gets a bearer token. Both are HMAC-signed blobs carrying only the user id,
// and every request re-reads the row, so turning an account off cuts both the website and the app.
import crypto from "crypto";
import { storeClient } from "@/lib/nexaplay-store";
import { hashPassword, verifyPassword, sha256, newToken, cleanUsername, USERNAME_RE, trialState, TRIAL_CHOICES } from "@/lib/vm";

export { hashPassword, verifyPassword, sha256, newToken, cleanUsername, USERNAME_RE, trialState, TRIAL_CHOICES };
// plan='trial': the clock starts when the invite is redeemed; when it runs out the app is signed out (data kept)
// until the admin adds days or makes the account permanent.
export const TRIAL_ENDED = "Your free trial has ended. Ask for more time to keep playing.";
export const NV_COOKIE = "nexaplay_session";
export const BUCKET = "nexaplay";
const WEB_DAYS = 30, APP_DAYS = 365;

export type NvUser = {
  id: string; label: string; username: string | null; password_hash: string | null; enabled: boolean;
  token_hash: string | null; token_kind: "invite" | "reset" | null; token_expires: string | null;
  failed_logins: number; locked_until: string | null; created_at: string; signed_up_at: string | null;
  last_login_at: string | null; last_seen_at: string | null; app_version: string | null; device: string | null;
  downloads: number;
  plan: "full" | "trial"; trial_days: number | null; trial_ends_at: string | null;
};
export type NvRelease = {
  id: string; version_code: number; version_name: string; notes: string; storage_path: string;
  size_bytes: number | null; created_at: string;
};

// Data lives in the JSON store (see nexaplay-store.ts); Storage reads there are uncached.
export const db = () => storeClient();

// Separate key from the /vm sessions (domain-separated from the same server secret) so a cloud-phone cookie
// can never be replayed here and vice versa.
const secret = () => `${process.env.VM_SESSION_SECRET || ""}:nexaplay`;

function sign(obj: object): string {
  const payload = Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${payload}.${crypto.createHmac("sha256", secret()).update(payload).digest("base64url")}`;
}
function read(blob: string | undefined | null): { uid: string; k: string; exp: number } | null {
  if (!blob || !blob.includes(".") || !process.env.VM_SESSION_SECRET) return null;
  const [payload, sig] = blob.split(".");
  const want = crypto.createHmac("sha256", secret()).update(payload).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const o = JSON.parse(Buffer.from(payload, "base64url").toString());
    return typeof o.exp === "number" && o.exp > Date.now() / 1000 && typeof o.uid === "string" ? o : null;
  } catch { return null; }
}

/** kind "web" = download-page cookie (30 days), "app" = the app's bearer token (1 year, re-checked on every launch) */
export function mint(uid: string, kind: "web" | "app") {
  const maxAge = (kind === "app" ? APP_DAYS : WEB_DAYS) * 86400;
  return { value: sign({ uid, k: kind, exp: Math.floor(Date.now() / 1000) + maxAge }), maxAge };
}

export async function userFrom(token: string | undefined | null): Promise<NvUser | null> {
  const s = read(token);
  if (!s) return null;
  const { data } = await db().from("nexaplay_users").select("*").eq("id", s.uid).maybeSingle();
  const u = data as NvUser | null;
  return u && u.enabled && u.username ? u : null;
}

/** app requests carry "Authorization: Bearer <token>"; the download link may carry ?t=<token> instead */
export function bearer(h: Headers, q?: string | null) {
  const a = h.get("authorization") || "";
  return a.toLowerCase().startsWith("bearer ") ? a.slice(7).trim() : q || null;
}

export async function latestRelease(): Promise<NvRelease | null> {
  const { data } = await db().from("nexaplay_releases").select("*").order("version_code", { ascending: false }).limit(1).maybeSingle();
  return (data as NvRelease | null) || null;
}

/** downloads switch (admin "Pause downloads"): while paused only the allow-listed usernames can download/update */
export type DownloadsState = { paused: boolean; allow: string[] };
export async function downloadsState(): Promise<DownloadsState> {
  const { data } = await db().from("nexaplay_settings").select("value").eq("key", "downloads").maybeSingle();
  const v = (data?.value || {}) as Partial<DownloadsState>;
  return { paused: !!v.paused, allow: Array.isArray(v.allow) ? v.allow : [] };
}
export const canDownload = (s: DownloadsState, username: string | null) => !s.paused || (!!username && s.allow.includes(username));
export const PAUSED = "Downloads are paused for a few minutes while we finish an update — check back soon.";

/** short-lived signed URL for the newest APK (the bucket is private) */
export async function downloadUrl(r: NvRelease): Promise<string | null> {
  const name = `NexaPlay-${r.version_name}.apk`;
  const { data } = await db().storage.from(BUCKET).createSignedUrl(r.storage_path, 300, { download: name });
  return data?.signedUrl || null;
}

// ── Nexa Play extras ────────────────────────────────────────────────────────────────────────────────────────
// Private network the app joins to reach the rack (EasyTier). Handed to signed-in apps only, never baked into the APK.
export type NpNetwork = { network_name: string; network_secret: string; peers: string[] };
// Remote config the app applies on every launch, so behaviour can change without a new build.
export type NpConfig = {
  rack_host: string; rack_port: number; helper_port: number;
  min_version_code: number;          // apps below this must update before they can play
  message: string;                   // optional banner shown in the app ("" = none)
  [k: string]: unknown;
};
export const DEFAULT_CONFIG: NpConfig = { rack_host: "10.144.144.1", rack_port: 48423, helper_port: 48500, min_version_code: 0, message: "" };

export async function setting<T>(key: string, fallback: T): Promise<T> {
  const { data } = await db().from("nexaplay_settings").select("value").eq("key", key).maybeSingle();
  return (data?.value as T) ?? fallback;
}
export async function putSetting(key: string, value: unknown) {
  return db().from("nexaplay_settings").upsert({ key, value, updated_at: new Date().toISOString() });
}
export async function networkState(): Promise<NpNetwork | null> {
  const n = await setting<Partial<NpNetwork> | null>("network", null);
  return n && n.network_name && n.network_secret ? { network_name: n.network_name, network_secret: n.network_secret, peers: n.peers || [] } : null;
}
export async function configState(): Promise<NpConfig> {
  return { ...DEFAULT_CONFIG, ...(await setting<Partial<NpConfig>>("config", {})) };
}
/** each account's own game save on the rack; defaults to the username */
export const profileOf = (u: NvUser & { profile?: string | null }) => (u.profile || u.username || "Player").slice(0, 30);

/** the rack helper authenticates with "x-rack-key"; only its sha256 is stored */
export async function rackAuthorized(h: Headers): Promise<boolean> {
  const key = h.get("x-rack-key") || "";
  if (key.length < 20) return false;
  const r = await setting<{ key_hash?: string }>("rack", {});
  return !!r.key_hash && r.key_hash === sha256(key);
}
