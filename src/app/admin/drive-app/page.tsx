"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Folder, FileIcon, Download, Trash2, UploadCloud, Loader2, ChevronRight, RefreshCw, LogIn, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

type DriveFile = { id: string; folder: string; name: string; size_bytes: number; backup_id: string | null; part_no: number | null; created_at: string };
type Listing = { folder: string; folders: string[]; files: DriveFile[] };

const size = (b: number | null) => b == null ? "—" : b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} GB` : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b} B`;
const when = (s: string | null) => s ? new Date(s).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—";

// Minimal standalone drive. Reuses /api/admin/nexadrive (same API the admin page
// uses); the only extra UI is a sign-in prompt (if the session has lapsed) and a
// one-tap "Install app" button driven by Chrome's beforeinstallprompt event.
export default function DriveApp() {
  const [folder, setFolder] = useState("/");
  const [data, setData] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [msg, setMsg] = useState<{ text: string; good?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [installEvt, setInstallEvt] = useState<Event & { prompt?: () => void } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onPrompt = (e: Event) => { e.preventDefault(); setInstallEvt(e as Event & { prompt?: () => void }); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  const load = useCallback(async (f: string) => {
    setLoading(true); setNeedsLogin(false);
    try {
      const r = await fetch(`/api/admin/nexadrive?folder=${encodeURIComponent(f)}`, { cache: "no-store", redirect: "manual" });
      if (r.status === 401 || r.status === 0 || r.type === "opaqueredirect") { setNeedsLogin(true); return; }
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Could not load Nexa Drive");
      setData(j);
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : "Could not load Nexa Drive" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(folder); }, [folder, load]);

  const crumbs = folder === "/" ? [] : folder.slice(1).split("/");
  const go = (i: number) => setFolder(i < 0 ? "/" : "/" + crumbs.slice(0, i + 1).join("/"));
  const inBackups = /^\/Backups(\/|$)/.test(folder);

  const upload = async (file: File) => {
    if (file.size > 4 * 1024 * 1024) { setMsg({ text: `${file.name} is ${size(file.size)} — the limit is 4 MB for now.` }); return; }
    setBusy(true); setMsg(null);
    const fd = new FormData();
    fd.append("folder", folder);
    fd.append("file", file);
    try {
      const r = await fetch("/api/admin/nexadrive", { method: "POST", body: fd });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Upload failed");
      setMsg({ text: `Uploaded ${file.name}.`, good: true });
      await load(folder);
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : "Upload failed" });
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const remove = async (f: DriveFile) => {
    if (!window.confirm(`Delete ${f.name}?`)) return;
    const r = await fetch(`/api/admin/nexadrive?id=${f.id}`, { method: "DELETE" });
    const j = await r.json();
    if (!r.ok) { setMsg({ text: j.error || "Delete failed" }); return; }
    await load(folder);
  };

  const doInstall = async () => {
    if (!installEvt?.prompt) return;
    installEvt.prompt();
    setInstallEvt(null);
  };

  return (
    <div className="min-h-[100dvh] bg-nv-void text-nv-text-primary flex flex-col" style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
      <div className="fixed inset-0 -z-10 bg-nv-gradient-hero" />

      {/* Header */}
      <header className="sticky top-0 z-20 backdrop-blur-xl bg-nv-void/80 border-b border-white/10">
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/drive/icon-192.png" alt="" width={34} height={34} className="rounded-nv-md shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold leading-tight">Nexa Drive</p>
            <p className="text-[11px] text-nv-text-muted leading-tight">Your files, anywhere</p>
          </div>
          {installEvt ? (
            <button onClick={doInstall} className="nv-btn-primary py-1.5 px-3 text-xs flex items-center gap-1.5"><Plus size={14} /> Install</button>
          ) : null}
          <button onClick={() => load(folder)} className="text-nv-text-muted hover:text-nv-teal p-2" aria-label="Refresh"><RefreshCw size={16} className={loading ? "animate-spin" : ""} /></button>
        </div>
      </header>

      <main className="flex-1 w-full max-w-2xl mx-auto px-4 py-4 space-y-3">
        {needsLogin ? (
          <div className="nv-glass rounded-nv-lg p-6 text-center space-y-3 mt-10">
            <LogIn size={28} className="text-nv-teal mx-auto" />
            <p className="text-sm">Sign in to open your drive.</p>
            <a href="/admin/login" className="nv-btn-primary inline-flex py-2 px-4 text-sm">Sign in</a>
          </div>
        ) : (
          <>
            {msg ? <div className={cn("rounded-nv-md px-4 py-3 text-sm border", msg.good ? "text-nv-success border-nv-success/30 bg-nv-success/10" : "text-nv-error border-nv-error/30 bg-nv-error/10")}>{msg.text}</div> : null}

            {/* Breadcrumb + upload */}
            <div className="flex flex-wrap items-center gap-1 text-sm">
              <button onClick={() => go(-1)} className={cn("hover:text-nv-teal", crumbs.length ? "text-nv-text-muted" : "text-nv-text-primary")}>Drive</button>
              {crumbs.map((c, i) => (
                <span key={i} className="flex items-center gap-1">
                  <ChevronRight size={14} className="text-nv-text-muted" />
                  <button onClick={() => go(i)} className={cn("hover:text-nv-teal truncate max-w-[45vw]", i === crumbs.length - 1 ? "text-nv-text-primary" : "text-nv-text-muted")}>{c}</button>
                </span>
              ))}
            </div>

            {!inBackups ? (
              <label className={cn("nv-glass rounded-nv-lg p-4 w-full flex items-center justify-center gap-2 cursor-pointer border-dashed border-nv-teal/30 hover:border-nv-teal/60 text-sm", busy && "opacity-60 pointer-events-none")}>
                {busy ? <Loader2 size={18} className="animate-spin text-nv-teal" /> : <UploadCloud size={18} className="text-nv-teal" />}
                {busy ? "Uploading…" : "Upload a file here"}
                <input ref={fileRef} type="file" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
              </label>
            ) : null}
            {!inBackups ? <p className="text-[11px] text-nv-text-muted text-center">Up to 4 MB per file for now.</p> : null}

            {loading && !data ? (
              <div className="flex justify-center py-16"><Loader2 size={24} className="text-nv-teal animate-spin" /></div>
            ) : (
              <div className="space-y-2">
                {data?.folders.map((name) => (
                  <button key={name} onClick={() => setFolder((folder === "/" ? "" : folder) + "/" + name)} className="nv-glass rounded-nv-lg p-3.5 w-full flex items-center gap-3 text-left hover:border-nv-teal/20 active:scale-[0.99] transition">
                    <Folder size={18} className="text-nv-teal shrink-0" />
                    <span className="text-sm truncate">{name}</span>
                    <ChevronRight size={16} className="text-nv-text-muted ml-auto" />
                  </button>
                ))}
                {data?.files.map((f) => (
                  <div key={f.id} className="nv-glass rounded-nv-lg p-3.5 flex items-center gap-3">
                    <FileIcon size={18} className="text-nv-text-muted shrink-0" />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm truncate">{f.name}</p>
                      <p className="text-[11px] text-nv-text-muted">{size(f.size_bytes)} · {when(f.created_at)}{f.backup_id ? ` · piece ${f.part_no}` : ""}</p>
                    </div>
                    <a href={`/api/admin/nexadrive/file?id=${f.id}`} className="text-nv-text-muted hover:text-nv-teal p-2" aria-label={`Download ${f.name}`}><Download size={18} /></a>
                    {!f.backup_id ? <button onClick={() => remove(f)} className="text-nv-text-muted hover:text-nv-error p-2" aria-label={`Delete ${f.name}`}><Trash2 size={18} /></button> : null}
                  </div>
                ))}
                {data && data.folders.length === 0 && data.files.length === 0 ? <p className="text-sm text-nv-text-muted py-10 text-center">This folder is empty.</p> : null}
              </div>
            )}

            {!installEvt ? (
              <p className="text-[11px] text-nv-text-muted text-center pt-4">
                To install: open this page in Chrome, tap <span className="text-nv-text-primary">⋮</span> → <span className="text-nv-text-primary">Add to Home screen</span>.
              </p>
            ) : null}
          </>
        )}
      </main>
    </div>
  );
}
