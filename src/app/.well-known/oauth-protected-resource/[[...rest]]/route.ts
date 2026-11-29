import { NextResponse } from "next/server";
import { SITE, MCP_URL } from "@/lib/mcp/oauth";

// Tells Claude where to sign in for the connector at /api/mcp (RFC 9728). Answers at the bare path and at
// /.well-known/oauth-protected-resource/api/mcp.
export const dynamic = "force-static";
export function generateStaticParams() { return [{ rest: [] }, { rest: ["api", "mcp"] }]; }

export function GET() {
  return NextResponse.json({
    resource: MCP_URL,
    authorization_servers: [SITE],
    scopes_supported: ["admin"],
    bearer_methods_supported: ["header"],
    resource_name: "NexaVision admin",
  }, { headers: { "Access-Control-Allow-Origin": "*" } });
}
