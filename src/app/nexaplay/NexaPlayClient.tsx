"use client";

import { useState } from "react";

// Nexa Play landing — invite-only game streaming. Signed out: sign-in card (accounts come from invite links).
// Signed in: the download button for the newest build + how to install it.

type Props = {
  user: { username: string } | null;
  release: { name: string; size: number | null; notes: string; date: string } | null;
  notice?: string | null;
  pausedNote?: string | null;
};

const STEPS = [
  "Tap Download for Android and open the file when it finishes.",
  "If Android asks, allow your browser to install apps, then tap Install.",
  "Open Nexa, sign in with the same username and password, and allow the connection request.",
  "Tap the rack — your game starts, with the on-screen controller ready.",
];

function mb(n: number | null) { return n ? `${(n / 1048576).toFixed(0)} MB` : ""; }

export default function NexaPlayClient({ user, release, notice, pausedNote }: Props) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    const r = await fetch("/api/nexaplay/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok) { window.location.reload(); return; }
    setError(j.error || "Could not sign in."); setBusy(false);
  }
  async function signOut() { await fetch("/api/nexaplay/logout", { method: "POST" }); window.location.reload(); }

  const input = "w-full rounded-xl border border-white/10 bg-black/40 px-4 py-3 text-white placeholder:text-white/35 focus:border-[#00E5CC]/60 focus:outline-none";
  return (
    <div className="fixed inset-0 overflow-y-auto bg-[#0A1628] text-white" style={{ fontFamily: "var(--font-body), system-ui, sans-serif" }}>
      <div className="pointer-events-none fixed inset-0">
        <div className="absolute -top-40 left-1/2 h-[640px] w-[1100px] -translate-x-1/2 rounded-full opacity-30 blur-[120px]"
          style={{ background: "radial-gradient(closest-side, #00E5CC 0%, #7B5EA7 50%, transparent 75%)" }} />
      </div>
      <div className="relative mx-auto max-w-3xl px-5 pb-20">
        <header className="flex items-center justify-between py-6">
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-black tracking-[0.2em] text-[#00E5CC]">NEXA</span>
            <span className="text-xs font-semibold tracking-[0.4em] text-white/50">PLAY</span>
          </div>
          <span className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs tracking-widest text-white/60">PRIVATE · INVITE ONLY</span>
        </header>

        <h1 className="mt-6 text-[40px] font-black leading-[1.05] tracking-tight md:text-[56px]">
          Play on the rack,<br /><span className="bg-gradient-to-r from-[#00E5CC] to-[#7B5EA7] bg-clip-text text-transparent">from your phone.</span>
        </h1>
        <p className="mt-4 max-w-xl text-lg text-white/70">
          Nexa streams games from our machine to your Android phone over a private connection, with a built-in touch controller and your own save.
        </p>

        <div className="mt-8 max-w-md rounded-3xl border border-white/10 bg-white/[0.04] p-6 shadow-2xl backdrop-blur-xl">
          {notice && <div className="mb-4 rounded-xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-amber-100">{notice}</div>}
          {user ? (
            <>
              <div className="text-sm text-white/60">Signed in as <span className="font-semibold text-white">{user.username}</span></div>
              {release ? (
                <a href="/api/nexaplay/download"
                  className="mt-4 flex items-center justify-center gap-3 rounded-2xl bg-[#00E5CC] px-6 py-4 text-lg font-bold text-[#0A1628] transition hover:scale-[1.02]">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"><path d="M12 3v12m0 0l-5-5m5 5l5-5M4 21h16" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  Download for Android
                </a>
              ) : (
                <div className="mt-4 rounded-2xl border border-amber-400/30 bg-amber-400/10 px-5 py-4 text-amber-100">{pausedNote || "The first build is on its way — check back soon."}</div>
              )}
              {release && <div className="mt-3 text-center text-sm text-white/50">Version {release.name}{release.size ? ` · ${mb(release.size)}` : ""} · Android 8+</div>}
              <button onClick={signOut} className="mt-4 w-full text-center text-sm text-white/40 hover:text-white/70">Sign out</button>
            </>
          ) : (
            <form onSubmit={signIn} className="space-y-3">
              <div className="text-lg font-bold">Sign in</div>
              <div className="text-sm text-white/55">Use the username and password you picked from your invite link.</div>
              <input className={input} placeholder="Username" autoCapitalize="none" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} />
              <input className={input} placeholder="Password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              {error && <div className="text-sm text-rose-300">{error}</div>}
              <button disabled={busy} className="w-full rounded-2xl bg-[#00E5CC] px-6 py-3 font-bold text-[#0A1628] disabled:opacity-50">{busy ? "Signing in…" : "Sign in"}</button>
            </form>
          )}
        </div>

        <section className="mt-12">
          <h2 className="text-xl font-bold">Install in a minute</h2>
          <ol className="mt-4 space-y-3">
            {STEPS.map((s, i) => (
              <li key={i} className="flex gap-3 text-white/75">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#00E5CC]/15 text-sm font-bold text-[#00E5CC]">{i + 1}</span>{s}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}