import { NextResponse } from "next/server";
import { getState, disconnectAll, browserAdmin } from "@/lib/mcp/oauth";

// Settings → Claude connector: status, and "Disconnect Claude" (signs Claude out everywhere). Full admins only.
export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await browserAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  const s = await getState(true);
  return NextResponse.json({ connected: s.connected || null, last_used: s.last || null, address: "https://nexavisiongroup.com/api/mcp" }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST() {
  if (!(await browserAdmin())) return NextResponse.json({ error: "Admins only" }, { status: 403 });
  await disconnectAll();
  return NextResponse.json({ ok: true });
}
