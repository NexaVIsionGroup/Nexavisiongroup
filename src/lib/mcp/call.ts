import { NextRequest } from "next/server";
import { SITE } from "@/lib/mcp/oauth";

/** A message shown to Claude as the tool's answer (no stack traces). */
export class ToolError extends Error {}

type Handler = (req: NextRequest, ctx: { params: Record<string, string> }) => Promise<Response> | Response;

/**
 * Runs one of the admin app's own route handlers in-process, exactly as the admin app would call it over HTTP.
 * Those handlers trust the middleware for the admin check; the connector did that check already (checkBearer).
 */
export async function call(
  fn: Handler,
  method: string,
  path: string,
  opts: { query?: Record<string, unknown>; body?: unknown; form?: FormData; params?: Record<string, string>; raw?: boolean } = {},
): Promise<any> {
  const u = new URL(path, SITE);
  for (const [k, v] of Object.entries(opts.query || {})) if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
  const init: { method: string; headers: Record<string, string>; body?: string | FormData } = { method, headers: { "x-nexa-connector": "claude", "user-agent": "Claude connector" } };
  if (opts.form) init.body = opts.form;
  else if (opts.body !== undefined && method !== "GET") { init.body = JSON.stringify(opts.body); init.headers["content-type"] = "application/json"; }
  const res = await fn(new NextRequest(u, init), { params: opts.params || {} });
  const ct = res.headers.get("content-type") || "";
  if (opts.raw) return res;
  const data = ct.includes("json") ? await res.json().catch(() => ({})) : ct.startsWith("text/") ? await res.text() : { binary: ct, bytes: Number(res.headers.get("content-length") || 0) };
  if (!res.ok) {
    const msg = typeof data === "string" ? data : (data?.error_description || data?.error || data?.message || JSON.stringify(data));
    throw new ToolError(`The admin said no (${res.status}): ${typeof msg === "string" ? msg : JSON.stringify(msg)}${data?.detail ? ` — ${JSON.stringify(data.detail)}` : ""}`);
  }
  return data;
}

/** Plain text of an email/HTML body. */
export function htmlToText(html: string): string {
  return String(html || "")
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, txt) => `${txt.replace(/<[^>]+>/g, "").trim()} (${href})`)
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
}

export const clamp = (n: unknown, def: number, max: number) => Math.max(1, Math.min(max, Number(n) || def));
export const cut = (s: unknown, n: number) => { const t = String(s ?? ""); return t.length > n ? t.slice(0, n) + "…" : t; };

/** Drops columns that hold secrets before anything goes to Claude. */
const SECRET = /(^|_)(password|passwd|hash|secret|token|pin|pin_code|api_?key|private_?key|otp|session_?id|cookie|pw|pass|pass_enc|telegram_file_id|p256dh)($|_)/i;
export function scrub<T>(v: T): T {
  if (Array.isArray(v)) return v.map(scrub) as unknown as T;
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (SECRET.test(k) && !/^(has_|is_)/.test(k)) { o[k] = x == null ? x : "[hidden]"; continue; }
      if (k === "signature_data") { o[k] = x ? "[signature image]" : x; continue; }
      o[k] = scrub(x);
    }
    return o as T;
  }
  return v;
}
