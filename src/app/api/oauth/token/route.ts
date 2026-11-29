import { NextRequest, NextResponse } from "next/server";
import { verify, pkceOk, useCode, issueTokens, getState, isFullAdmin, readClient } from "@/lib/mcp/oauth";

// Token endpoint for the Claude connector: sign-in code → tokens (with PKCE), and refresh. See src/lib/mcp/oauth.ts.
export const dynamic = "force-dynamic";
const cors = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", Pragma: "no-cache" };
const fail = (error: string, error_description: string, status = 400) =>
  NextResponse.json({ error, error_description }, { status, headers: cors });

type Code = { c: string; r: string; ch: string; u: string; m: string; e: number; j: string };

export async function POST(req: NextRequest) {
  const ct = req.headers.get("content-type") || "";
  const f: Record<string, string> = {};
  if (ct.includes("application/json")) Object.assign(f, await req.json().catch(() => ({})));
  else new URLSearchParams(await req.text()).forEach((v, k) => { f[k] = v; });

  if (f.grant_type === "authorization_code") {
    const code = verify<Code>("code", f.code);
    if (!code) return fail("invalid_grant", "The sign-in code is wrong or expired. Connect again.");
    if (f.client_id && f.client_id !== code.c) return fail("invalid_grant", "Code was made for another client.");
    if (f.redirect_uri && f.redirect_uri !== code.r) return fail("invalid_grant", "redirect_uri does not match.");
    if (!pkceOk(f.code_verifier, code.ch)) return fail("invalid_grant", "PKCE check failed.");
    if (!readClient(code.c)) return fail("invalid_client", "Unknown client.");
    if (!(await useCode(code.j, code.e))) return fail("invalid_grant", "This sign-in code was already used.");
    return NextResponse.json(await issueTokens(code.u, code.m, code.c), { headers: cors });
  }

  if (f.grant_type === "refresh_token") {
    const r = verify<{ t: string; u: string; m: string; c: string; g: number }>("refresh", f.refresh_token);
    if (!r || r.t !== "r") return fail("invalid_grant", "Sign-in expired. Connect again.");
    if (f.client_id && f.client_id !== r.c) return fail("invalid_grant", "Token was made for another client.");
    const { gen } = await getState(true);
    if (r.g !== gen) return fail("invalid_grant", "Claude was disconnected in NexaVision Settings. Connect again.");
    if (!(await isFullAdmin(r.m))) return fail("invalid_grant", "This account is no longer a NexaVision admin.");
    return NextResponse.json(await issueTokens(r.u, r.m, r.c), { headers: cors });
  }

  return fail("unsupported_grant_type", "Use authorization_code or refresh_token.");
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type, authorization" } });
}
