import { NextResponse } from "next/server";
import { SITE } from "@/lib/mcp/oauth";

// OAuth server details for the Claude connector (RFC 8414). See src/lib/mcp/oauth.ts.
export const dynamic = "force-static";

export function GET() {
  return NextResponse.json({
    issuer: SITE,
    authorization_endpoint: `${SITE}/admin/connect`,
    token_endpoint: `${SITE}/api/oauth/token`,
    registration_endpoint: `${SITE}/api/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["admin"],
  }, { headers: { "Access-Control-Allow-Origin": "*" } });
}
