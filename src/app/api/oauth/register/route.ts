import { NextRequest, NextResponse } from "next/server";
import { sign, now, redirectOk } from "@/lib/mcp/oauth";

// Client registration for the Claude connector (RFC 7591). Nothing is stored: the client id is a signed note of
// the allowed redirect addresses. Registering grants nothing by itself; an admin still has to approve at /admin/connect.
export const dynamic = "force-dynamic";
const cors = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };

export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => null);
  const uris: string[] = Array.isArray(b?.redirect_uris) ? b.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 10 || !uris.every(redirectOk)) {
    return NextResponse.json({ error: "invalid_redirect_uri", error_description: "redirect_uris must be https (or http on localhost)" }, { status: 400, headers: cors });
  }
  const name = String(b?.client_name || "Claude").slice(0, 80);
  const issued = now();
  const client_id = sign("client", { r: uris, n: name, t: issued });
  return NextResponse.json({
    client_id, client_id_issued_at: issued, client_name: name, redirect_uris: uris,
    token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
  }, { status: 201, headers: cors });
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type" } });
}
