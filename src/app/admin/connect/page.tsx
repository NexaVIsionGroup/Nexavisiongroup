import { redirect } from "next/navigation";
import { browserAdmin, readClient, redirectOk } from "@/lib/mcp/oauth";

// The "Allow Claude?" screen of the Claude connector sign-in (OAuth authorize step). Logged-out visitors are sent to
// /admin/login by the middleware and come back here after signing in. See src/lib/mcp/oauth.ts.
export const dynamic = "force-dynamic";
export const metadata = { title: "Connect Claude" };

type SP = Record<string, string | undefined>;

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-nv-void flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-6">
          <h1 className="font-display font-bold text-display-sm nv-gradient-text-teal">NexaVision</h1>
        </div>
        <div className="nv-glass rounded-nv-xl p-6 text-nv-text-primary">{children}</div>
      </div>
    </div>
  );
}

export default async function ConnectPage({ searchParams }: { searchParams: SP }) {
  const sp = searchParams;
  const client = sp.client_id ? readClient(sp.client_id) : null;
  const redirectUri = sp.redirect_uri || "";
  const problem =
    !client ? "This connection link is not valid. Remove the connector in Claude and add it again."
    : sp.response_type !== "code" ? "Unsupported sign-in type."
    : !redirectOk(redirectUri) || !client.r.includes(redirectUri) ? "The return address does not match this connector."
    : !sp.code_challenge || (sp.code_challenge_method || "S256") !== "S256" ? "The connection request is missing its security check (PKCE)."
    : null;
  if (problem) return <Shell><h2 className="text-lg font-semibold mb-2">Can&apos;t connect</h2><p className="text-nv-text-secondary text-sm">{problem}</p></Shell>;

  const admin = await browserAdmin();
  if (!admin) {
    // Signed in, but not a full admin (signed-out visitors never get here: the middleware sends them to login).
    return <Shell><h2 className="text-lg font-semibold mb-2">Admins only</h2><p className="text-nv-text-secondary text-sm">Only a full NexaVision admin can connect Claude. Sign in with the admin account and open the link again.</p></Shell>;
  }

  if (sp.error === "denied") redirect("/admin");
  const host = (() => { try { return new URL(redirectUri).host; } catch { return redirectUri; } })();
  const hidden = { client_id: sp.client_id!, redirect_uri: redirectUri, state: sp.state || "", code_challenge: sp.code_challenge! };

  return (
    <Shell>
      <h2 className="text-xl font-semibold mb-1">Connect {client!.n} to your admin?</h2>
      <p className="text-nv-text-secondary text-sm mb-4">Signed in as {admin.email}. Claude will return to {host}.</p>
      <p className="text-sm mb-2">Claude will be able to:</p>
      <ul className="text-sm text-nv-text-secondary list-disc pl-5 space-y-1 mb-4">
        <li>Read every mailbox, and send, reply to, file and delete email</li>
        <li>See and change customers, proposals, invoices, documents and questionnaires</li>
        <li>See ID verifications, store orders, Nexa Video, VM users, NexaDrive and alerts</li>
      </ul>
      <p className="text-xs text-nv-text-muted mb-5">You can cut Claude off any time in Settings → Claude connector.</p>
      <form method="post" action="/admin/connect/approve" className="flex gap-3">
        {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <button name="decision" value="deny" className="flex-1 py-3 rounded-nv-md border border-white/15 text-nv-text-secondary hover:border-white/30">Cancel</button>
        <button name="decision" value="allow" className="flex-1 nv-btn-primary py-3">Allow</button>
      </form>
    </Shell>
  );
}
