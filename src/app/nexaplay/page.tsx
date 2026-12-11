import type { Metadata } from "next";
import { cookies } from "next/headers";
import { NV_COOKIE, userFrom, latestRelease, trialState, TRIAL_ENDED, downloadsState, canDownload, PAUSED } from "@/lib/nexaplay";
import NexaPlayClient from "./NexaPlayClient";

// Private download page for the Nexa Play Android app (invited friends). Not linked anywhere on the site and
// kept out of search engines; the APK only downloads for a signed-in account.
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Nexa Play",
  description: "Private game streaming for Android — invite only.",
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};

export default async function NexaPlayPage() {
  const jar = await cookies();
  const found = await userFrom(jar.get(NV_COOKIE)?.value);
  const expired = !!found && trialState(found).expired;
  const u = expired ? null : found;
  const ds = await downloadsState();
  const paused = !!u && !canDownload(ds, u.username);
  const r = u && !paused ? await latestRelease() : null;
  return (
    <NexaPlayClient
      user={u ? { username: u.username! } : null}
      release={r ? { name: r.version_name, size: r.size_bytes, notes: r.notes, date: r.created_at } : null}
      notice={expired ? TRIAL_ENDED : null}
      pausedNote={paused ? PAUSED : null}
    />
  );
}