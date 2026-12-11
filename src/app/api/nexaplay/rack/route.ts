import { NextRequest, NextResponse } from "next/server";
import { db, userFrom, trialState, rackAuthorized, profileOf } from "@/lib/nexaplay";

// Called only by the rack's pairing helper (header x-rack-key).
//   {action:"verify", token, uniqueid, name}  -> is this app account allowed to pair? returns its save profile
//   {action:"paired", token, uniqueid, name, sunshine_uuid} -> record the paired device
//   {action:"revoked"} -> devices whose accounts are off/deleted (the helper unpairs them on the host)
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!(await rackAuthorized(req.headers))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const action = String(b.action ?? "");
  if (action === "revoked") {
    const { data } = await db().from("nexaplay_devices").select("uniqueid,sunshine_uuid,user_id,nexaplay_users(enabled,plan,trial_ends_at,username)");
    const out = (data || []).filter((d: any) => { const u = d.nexaplay_users; return !u || !u.enabled || (u.username && trialState(u).expired); })
      .map((d: any) => ({ uniqueid: d.uniqueid, sunshine_uuid: d.sunshine_uuid }));
    return NextResponse.json({ ok: true, devices: out });
  }
  const u = await userFrom(String(b.token ?? ""));
  if (!u || trialState(u).expired) return NextResponse.json({ ok: false, error: "account not allowed" }, { status: 403 });
  const uniqueid = String(b.uniqueid ?? "").slice(0, 64);
  if (action === "verify") return NextResponse.json({ ok: true, username: u.username, profile: profileOf(u) });
  if (action === "paired" && uniqueid) {
    await db().from("nexaplay_devices").upsert({
      uniqueid, user_id: u.id, name: String(b.name ?? "").slice(0, 60),
      sunshine_uuid: b.sunshine_uuid ? String(b.sunshine_uuid).slice(0, 64) : null,
      paired_at: new Date().toISOString(), last_seen_at: new Date().toISOString(),
    }, { onConflict: "uniqueid" });
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "unknown action" }, { status: 400 });
}