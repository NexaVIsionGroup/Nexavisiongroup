import { NextRequest, NextResponse } from "next/server";
import { checkBearer, touch, SITE } from "@/lib/mcp/oauth";
import { TOOLS, INSTRUCTIONS } from "@/lib/mcp/tools";
import { ToolError } from "@/lib/mcp/call";
import { connectorActor } from "@/lib/mcp/actor";

/**
 * NexaVision admin connector for the Claude app: a remote MCP server (Streamable HTTP, plain JSON answers).
 * Add it in Claude → Settings → Connectors → Add custom connector → https://nexavisiongroup.com/api/mcp
 * Sign-in is the admin login (OAuth, src/lib/mcp/oauth.ts); the tools (src/lib/mcp/tools.ts) call the same route
 * handlers the admin app uses, in-process, so the connector can never do anything the admin app can't.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };
const ok = (id: Rpc["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
const bad = (id: Rpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
  "Cache-Control": "no-store",
};

function unauthorized() {
  return NextResponse.json({ error: "unauthorized", error_description: "Sign in to the NexaVision admin to use this connector." }, {
    status: 401,
    headers: { ...CORS, "WWW-Authenticate": `Bearer realm="nexavision", resource_metadata="${SITE}/.well-known/oauth-protected-resource/api/mcp"` },
  });
}

async function handle(m: Rpc, who: { m: string }) {
  const id = m.id ?? null;
  switch (m.method) {
    case "initialize":
      return ok(id, {
        protocolVersion: m.params?.protocolVersion || "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "nexavision-admin", title: "NexaVision admin", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, {
        tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { title: t.title, ...t.annotations } })),
      });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === m.params?.name);
      if (!tool) return bad(id, -32602, `Unknown tool: ${m.params?.name}`);
      try {
        const out = await connectorActor.run({ email: who.m, name: `Claude (for ${who.m})` }, () => tool.run(m.params?.arguments || {}, { admin: who.m }));
        if (out && typeof out === "object" && Array.isArray((out as any).content)) return ok(id, out);   // e.g. a screenshot
        const text = typeof out === "string" ? out : JSON.stringify(out, null, 1);
        return ok(id, { content: [{ type: "text", text: text.length > 200_000 ? text.slice(0, 200_000) + "\n…(cut: answer too long, ask for less)" : text }] });
      } catch (e) {
        const msg = e instanceof ToolError ? e.message : `Failed: ${e instanceof Error ? e.message : String(e)}`;
        return ok(id, { content: [{ type: "text", text: msg }], isError: true });
      }
    }
    case "resources/list": return ok(id, { resources: [] });
    case "resources/templates/list": return ok(id, { resourceTemplates: [] });
    case "prompts/list": return ok(id, { prompts: [] });
    default:
      return bad(id, -32601, `Method not found: ${m.method}`);
  }
}

export async function POST(req: NextRequest) {
  const who = await checkBearer(req.headers.get("authorization"));
  if (!who) return unauthorized();
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json(bad(null, -32700, "Parse error"), { status: 400, headers: CORS });
  touch().catch(() => {});
  const list: Rpc[] = Array.isArray(body) ? body : [body];
  const out = [];
  for (const m of list) { if (m && m.id !== undefined && m.id !== null) out.push(await handle(m, who)); }
  if (!out.length) return new NextResponse(null, { status: 202, headers: CORS });   // notifications only
  return NextResponse.json(Array.isArray(body) ? out : out[0], { headers: CORS });
}

export async function GET(req: NextRequest) {
  const who = await checkBearer(req.headers.get("authorization"));
  if (!who) return unauthorized();
  return new NextResponse("This connector answers over POST only.", { status: 405, headers: { ...CORS, Allow: "POST" } });
}

export function DELETE() { return new NextResponse(null, { status: 204, headers: CORS }); }

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: { ...CORS, "Access-Control-Allow-Methods": "GET, POST, DELETE", "Access-Control-Allow-Headers": "authorization, content-type, mcp-protocol-version, mcp-session-id" },
  });
}
