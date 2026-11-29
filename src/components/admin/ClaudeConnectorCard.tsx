"use client";

import { useEffect, useState } from "react";
import { Bot, Copy, Check, Loader2 } from "lucide-react";

// Settings card for the Claude connector (src/app/api/mcp). Shows the address to add in Claude and lets an admin
// sign Claude out everywhere.
type Status = { connected: string | null; last_used: string | null; address: string };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : null);

export default function ClaudeConnectorCard() {
  const [s, setS] = useState<Status | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const load = () => fetch("/api/admin/connector", { cache: "no-store" })
    .then((r) => (r.status === 403 ? (setHidden(true), null) : r.json()))
    .then((d) => d && setS(d)).catch(() => {});
  useEffect(() => { load(); }, []);
  if (hidden) return null;

  const address = s?.address || "https://nexavisiongroup.com/api/mcp";
  const disconnect = async () => {
    setBusy(true);
    await fetch("/api/admin/connector", { method: "POST" }).catch(() => {});
    setBusy(false); setConfirm(false); load();
  };

  return (
    <div className="nv-glass rounded-nv-lg p-5">
      <div className="flex items-center gap-3 mb-3">
        <Bot size={20} className="text-nv-teal" />
        <h3 className="font-display font-semibold text-nv-text-primary flex-1">Claude connector</h3>
        {s && <span className={s.connected ? "text-xs text-nv-teal" : "text-xs text-nv-text-muted"}>{s.connected ? "Connected" : "Not connected"}</span>}
      </div>
      <p className="text-sm text-nv-text-secondary mb-3">
        Lets the Claude app read and work in this admin: email, customers, proposals, invoices and the rest. In Claude, open
        Settings → Connectors → Add custom connector, paste this address, then sign in here and tap Allow.
      </p>
      <div className="flex items-center gap-2 mb-3">
        <code className="flex-1 min-w-0 truncate text-xs px-3 py-2 rounded-nv-md bg-white/[0.03] border border-white/10 text-nv-text-primary">{address}</code>
        <button
          onClick={() => { navigator.clipboard.writeText(address).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}
          className="p-2 rounded-lg text-nv-text-muted hover:text-nv-teal hover:bg-white/5"
          aria-label="Copy address"
        >
          {copied ? <Check size={16} /> : <Copy size={16} />}
        </button>
      </div>
      {s?.connected && (
        <p className="text-xs text-nv-text-muted mb-3">
          Connected {when(s.connected)}{s.last_used ? ` · last used ${when(s.last_used)}` : ""}
        </p>
      )}
      {confirm ? (
        <div className="flex items-center gap-2">
          <span className="text-sm text-nv-text-secondary flex-1">Sign Claude out everywhere?</span>
          <button onClick={() => setConfirm(false)} className="py-1.5 px-3 text-xs rounded-nv-md border border-white/15 text-nv-text-secondary">Keep</button>
          <button onClick={disconnect} disabled={busy} className="py-1.5 px-3 text-xs rounded-nv-md bg-nv-error/15 text-nv-error border border-nv-error/30">
            {busy ? <Loader2 size={14} className="animate-spin" /> : "Disconnect"}
          </button>
        </div>
      ) : (
        <button onClick={() => setConfirm(true)} className="py-1.5 px-3 text-xs rounded-nv-md border border-white/15 text-nv-text-secondary hover:border-nv-error/40 hover:text-nv-error">
          Disconnect Claude
        </button>
      )}
    </div>
  );
}
