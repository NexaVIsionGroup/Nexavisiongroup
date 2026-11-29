import { NextRequest, NextResponse } from "next/server";
import { browserAdmin, readClient, redirectOk, sign, now, nonce, CODE_TTL } from "@/lib/mcp/oauth";

// "Allow" / "Cancel" from /admin/connect. Makes a one-time sign-in code and sends the browser back to Claude.
// The form posts from our own page; Supabase cookies are SameSite=Lax, so another site can't post here as the admin.
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const f = await req.formData();
  const g = (k: string) => String(f.get(k) || "");
  const clientId = g("client_id"), redirectUri = g("redirect_uri"), state = g("state"), challenge = g("code_challenge");
  const client = readClient(clientId);
  if (!client || !redirectOk(redirectUri) || !client.r.includes(redirectUri) || !challenge) {
    return new NextResponse("Bad connection request", { status: 400 });
  }
  const back = new URL(redirectUri);
  if (state) back.searchParams.set("state", state);

  if (g("decision") !== "allow") {
    back.searchParams.set("error", "access_denied");
    return NextResponse.redirect(back, 303);
  }
  const admin = await browserAdmin();
  if (!admin) return NextResponse.redirect(new URL("/admin/login", req.url), 303);

  const code = sign("code", { c: clientId, r: redirectUri, ch: challenge, u: admin.id, m: admin.email, e: now() + CODE_TTL, j: nonce() });
  back.searchParams.set("code", code);
  return NextResponse.redirect(back, 303);
}
