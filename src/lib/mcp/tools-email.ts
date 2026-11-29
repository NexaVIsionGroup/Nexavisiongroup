import { createAdminClient } from "@/lib/supabase/server";
import { call, htmlToText, clamp, cut, ToolError } from "@/lib/mcp/call";
import { ATTACHMENTS_BUCKET } from "@/lib/emailAttachments";
import type { Tool } from "@/lib/mcp/tools";
import * as threadsApi from "@/app/api/email/threads/route";
import * as composeApi from "@/app/api/email/compose/route";
import * as replyApi from "@/app/api/email/reply/route";
import * as draftsApi from "@/app/api/email/drafts/route";
import * as rulesApi from "@/app/api/email/rules/route";
import * as contactsApi from "@/app/api/email/contacts/route";
import * as accountsApi from "@/app/api/admin/email-accounts/route";

// Email tools: the admin mailbox (every NexaVision address). Same handlers the admin Inbox uses.

const FOLDERS = ["inbox", "sent", "starred", "drafts", "trash", "spam"];
const when = (iso: string) => (iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" }) : "");
const asList = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === "string" && v ? v.split(/[,;]\s*/) : []).map((x) => String(x).trim()).filter((x) => x.includes("@"));
const textToHtml = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");

async function ourAddresses(): Promise<string[]> {
  const d = await call(accountsApi.GET as any, "GET", "/api/admin/email-accounts");
  return (d.accounts || []).map((a: any) => String(a.email).toLowerCase());
}

export const EMAIL_TOOLS: Tool[] = [
  {
    name: "email_mailboxes",
    title: "List mailboxes",
    description: "Lists NexaVision's own email addresses (mailboxes) in the admin inbox, with display names and which one is the default sender. Use an address from here as `mailbox` or `from` in the other email tools.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async () => {
      const d = await call(accountsApi.GET as any, "GET", "/api/admin/email-accounts");
      return (d.accounts || []).map((a: any) => `${a.email} — ${a.display_name}${a.is_default ? " (default sender)" : ""}`).join("\n") || "No mailboxes set up.";
    },
  },
  {
    name: "email_list",
    title: "List email",
    description: "Lists email conversations (threads) in a folder, newest first, with unread counts and a short preview. Folders: inbox (default), sent, starred, drafts, trash, spam. Optionally only one mailbox, or only unread. Then use email_read with a thread_id to open one.",
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string", enum: FOLDERS, description: "Default inbox" },
        mailbox: { type: "string", description: "Only this NexaVision address (see email_mailboxes). Leave out for all mailboxes." },
        unread_only: { type: "boolean" },
        limit: { type: "integer", description: "Default 25, max 100" },
        offset: { type: "integer", description: "Skip this many threads (for paging)" },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (a) => {
      const folder = FOLDERS.includes(a.folder) ? a.folder : "inbox";
      const d = await call(threadsApi.GET as any, "GET", "/api/email/threads", { query: { folder, account: a.mailbox } });
      let threads: any[] = d.threads || [];
      if (a.unread_only) threads = threads.filter((t) => t.unread_count > 0);
      const total = threads.length;
      const off = Math.max(0, Number(a.offset) || 0);
      threads = threads.slice(off, off + clamp(a.limit, 25, 100));
      const counts = d.folderCounts ? `Unread in inbox: ${d.folderCounts.inbox} · drafts ${d.folderCounts.drafts} · spam ${d.folderCounts.spam}` : "";
      const lines = threads.map((t) =>
        `• thread_id ${t.thread_id}\n  ${when(t.latest_message)} · ${t.latest_direction === "outbound" ? "to" : "from"} ${t.counterpart} · mailbox ${t.account}${t.unread_count ? ` · ${t.unread_count} UNREAD` : ""}${t.starred ? " · starred" : ""}${t.has_attachments ? " · attachments" : ""} · ${t.message_count} msg\n  Subject: ${t.subject || "(no subject)"}\n  ${t.latest_body_preview || ""}`);
      return `${folder}: showing ${threads.length} of ${total} threads${off ? ` (from ${off})` : ""}. ${counts}\n\n${lines.join("\n") || "Nothing here."}`;
    },
  },
  {
    name: "email_search",
    title: "Search email",
    description: "Searches every email (subject, sender, recipient and body text) for words, a name, an address or a domain. Returns matching conversations newest first. Trash and spam are left out unless include_trash_spam is true.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "Words, name, email address or @domain" },
        mailbox: { type: "string", description: "Only this NexaVision address" },
        include_trash_spam: { type: "boolean" },
        limit: { type: "integer", description: "Default 20, max 60" },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (a) => {
      const q = String(a.query || "").trim().replace(/[,()%*]/g, " ").trim();
      if (q.length < 2) throw new ToolError("Give at least 2 characters to search for.");
      const like = `%${q}%`;
      let query = createAdminClient().from("email_messages")
        .select("id, thread_id, subject, from_email, to_email, direction, folder, read, created_at, body_text")
        .eq("is_draft", false)
        .or(`subject.ilike.${like},from_email.ilike.${like},to_email.ilike.${like},body_text.ilike.${like},body_html.ilike.${like}`)
        .order("created_at", { ascending: false }).limit(400);
      if (!a.include_trash_spam) query = query.not("folder", "in", "(trash,spam)");
      if (a.mailbox) query = query.or(`from_email.eq.${a.mailbox},to_email.eq.${a.mailbox}`);
      const { data, error } = await query;
      if (error) throw new ToolError(`Search failed: ${error.message}`);
      const seen = new Map<string, any>();
      for (const m of data || []) if (!seen.has(m.thread_id)) seen.set(m.thread_id, m);
      const hits = [...seen.values()].slice(0, clamp(a.limit, 20, 60));
      if (!hits.length) return `No email matches "${q}".`;
      const words = q.toLowerCase();
      return `${seen.size} conversation(s) match "${q}"${seen.size > hits.length ? `, showing ${hits.length}` : ""}:\n\n` + hits.map((m) => {
        const body = String(m.body_text || "");
        const i = body.toLowerCase().indexOf(words);
        const snip = i >= 0 ? body.slice(Math.max(0, i - 80), i + 120).replace(/\s+/g, " ") : body.slice(0, 160).replace(/\s+/g, " ");
        return `• thread_id ${m.thread_id}\n  ${when(m.created_at)} · ${m.direction === "outbound" ? `${m.from_email} → ${m.to_email}` : `from ${m.from_email} → ${m.to_email}`} · ${m.folder}${m.read ? "" : " · UNREAD"}\n  Subject: ${m.subject || "(no subject)"}\n  …${snip}…`;
      }).join("\n");
    },
  },
  {
    name: "email_read",
    title: "Read an email conversation",
    description: "Opens one conversation (thread) and returns every message in order: from, to, cc, date, folder, the full text, and its attachments (name, size, attachment_id; open one with email_attachment). Opening marks the conversation read, the same as opening it in the admin Inbox.",
    inputSchema: {
      type: "object",
      required: ["thread_id"],
      properties: {
        thread_id: { type: "string" },
        mailbox: { type: "string", description: "Only the messages to/from this NexaVision address" },
        max_chars_per_message: { type: "integer", description: "Default 8000" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (a) => {
      const d = await call(threadsApi.POST as any, "POST", "/api/email/threads", { body: { thread_id: a.thread_id, account: a.mailbox || null } });
      const msgs: any[] = d.messages || [];
      if (!msgs.length) throw new ToolError("No conversation with that thread_id.");
      const max = clamp(a.max_chars_per_message, 8000, 40000);
      return `Subject: ${msgs[0].subject || "(no subject)"} · ${msgs.length} message(s)\n\n` + msgs.map((m, i) => {
        const text = m.body_text && m.body_text.trim().length > 20 ? m.body_text : htmlToText(m.body_html || "");
        const att = (m.attachments || []).map((x: any) => `    - ${x.filename} (${Math.max(1, Math.round((x.size_bytes || 0) / 1024))} KB, ${x.content_type || "file"}) · attachment_id ${x.id} (open it with email_attachment)${/^https?:/.test(x.s3_url || "") ? ` · 7-day link: ${x.s3_url}` : ""}`).join("\n");
        return `── ${i + 1}. ${m.is_draft ? "DRAFT " : ""}${m.direction === "outbound" ? "SENT" : "RECEIVED"} ${when(m.created_at)} · message id ${m.id}\nFrom: ${m.from_email}\nTo: ${m.to_email}${m.cc_emails?.length ? `\nCc: ${m.cc_emails.join(", ")}` : ""}\nFolder: ${m.folder}\n\n${cut(text, max)}${att ? `\n  Attachments:\n${att}` : ""}`;
      }).join("\n\n");
    },
  },
  {
    name: "email_attachment",
    title: "Open an email attachment",
    description: "Opens one email attachment and gives you its contents: pictures come back as images, PDFs as their text plus the PDF file itself, text/CSV/HTML files as text, anything else as the file. Get the attachment_id from email_read. Also returns a 7-day download link to give the user.",
    inputSchema: { type: "object", required: ["attachment_id"], properties: { attachment_id: { type: "string" }, max_chars: { type: "integer", description: "Text limit, default 60000" } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (a) => {
      const db = createAdminClient();
      const { data: att } = await db.from("email_attachments").select("id, message_id, filename, content_type, size_bytes, s3_key, s3_url").eq("id", a.attachment_id).maybeSingle();
      if (!att) throw new ToolError("No attachment with that id. Use email_read to list them.");
      let buf: Buffer;
      let link = "";
      if (att.s3_key && !/^https?:/.test(att.s3_key)) {
        const { data, error } = await db.storage.from(ATTACHMENTS_BUCKET).download(att.s3_key);
        if (error || !data) throw new ToolError(`Couldn't read the stored file: ${error?.message || "missing"}`);
        buf = Buffer.from(await data.arrayBuffer());
        const { data: signed } = await db.storage.from(ATTACHMENTS_BUCKET).createSignedUrl(att.s3_key, 7 * 24 * 3600);
        link = signed?.signedUrl || "";
      } else if (/^https?:/.test(att.s3_url || "")) {
        const r = await fetch(att.s3_url as string);
        if (!r.ok) throw new ToolError(`Couldn't download the file (${r.status}).`);
        buf = Buffer.from(await r.arrayBuffer());
        link = att.s3_url as string;
      } else throw new ToolError("This attachment was never stored (older email).");
      const name = att.filename || "attachment";
      const isPdf = /pdf/i.test(att.content_type || "") || /\.pdf$/i.test(name);
      const type = isPdf ? "application/pdf" : ((att.content_type || "").split(";")[0].toLowerCase() || "application/octet-stream");
      const head = `${name} · ${type} · ${Math.max(1, Math.round(buf.length / 1024))} KB${link ? `\nDownload link (7 days): ${link}` : ""}`;
      const max = clamp(a.max_chars, 60000, 200000);
      const fileBlock = { type: "resource", resource: { uri: `nexavision://email-attachment/${att.id}/${encodeURIComponent(name)}`, mimeType: type, blob: buf.toString("base64") } };
      if (type.startsWith("image/") && buf.length < 5_000_000) {
        return { content: [{ type: "text", text: head }, { type: "image", data: buf.toString("base64"), mimeType: type }] };
      }
      if (isPdf) {
        let text = "";
        try {
          const { extractText, getDocumentProxy } = await import("unpdf");
          const pdf = await getDocumentProxy(new Uint8Array(buf));
          const out = await extractText(pdf, { mergePages: true });
          text = String(Array.isArray(out.text) ? out.text.join("\n") : out.text).trim();
        } catch { text = ""; }
        const content: unknown[] = [{ type: "text", text: `${head}\n\n${text ? `Text of the PDF:\n${cut(text, max)}` : "This PDF has no text layer (probably a scan). The file is attached below and the link above opens it."}` }];
        if (buf.length < 8_000_000) content.push(fileBlock);
        return { content };
      }
      if (/^text\/|json|xml|csv|javascript/.test(type) || /\.(txt|csv|json|xml|html?|md|log)$/i.test(name)) {
        const t = buf.toString("utf8");
        return `${head}\n\n${cut(/html/.test(type) || /\.html?$/i.test(name) ? htmlToText(t) : t, max)}`;
      }
      return { content: [{ type: "text", text: `${head}\n\nThis file type can't be shown as text; it is attached below.` }, ...(buf.length < 8_000_000 ? [fileBlock] : [])] };
    },
  },
  {
    name: "email_send",
    title: "Send a new email",
    description: "Sends a NEW email from a NexaVision address (default: the default sender) through the admin mail system. It is saved in Sent like any email sent from the admin. The body is plain text (new lines are kept) unless body_html is given. It is wrapped in the standard NexaVision email layout. Confirm the recipient and wording with the user before sending.",
    inputSchema: {
      type: "object",
      required: ["to", "subject", "body"],
      properties: {
        to: { type: "string", description: "Recipient email address" },
        to_name: { type: "string", description: "Recipient's name for the greeting" },
        subject: { type: "string" },
        body: { type: "string", description: "Message text" },
        body_html: { type: "string", description: "Optional HTML body instead of plain text" },
        cc: { type: "array", items: { type: "string" } },
        bcc: { type: "array", items: { type: "string" } },
        from: { type: "string", description: "Which NexaVision address sends it (see email_mailboxes)" },
        draft_id: { type: "string", description: "If sending a saved draft, its message id (the draft is removed after sending)" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    run: async (a) => {
      if (!String(a.to || "").includes("@")) throw new ToolError("`to` must be an email address.");
      if (a.from && !(await ourAddresses()).includes(String(a.from).toLowerCase())) throw new ToolError(`${a.from} is not a NexaVision mailbox. Use email_mailboxes.`);
      const d = await call(composeApi.POST as any, "POST", "/api/email/compose", {
        body: { to_email: a.to, to_name: a.to_name, subject: a.subject, body: a.body, body_html: a.body_html, cc_emails: asList(a.cc), bcc_emails: asList(a.bcc), from_email: a.from, draft_id: a.draft_id },
      });
      return `Sent to ${a.to}. thread_id ${d.thread_id}`;
    },
  },
  {
    name: "email_reply",
    title: "Reply to an email",
    description: "Replies in an existing conversation. Works out the recipient (the other party), the subject (Re: …), the sending mailbox (the NexaVision address that received it) and threading headers from the conversation. reply_all also copies everyone else who was on the last received message. Confirm the wording with the user before sending.",
    inputSchema: {
      type: "object",
      required: ["thread_id", "body"],
      properties: {
        thread_id: { type: "string" },
        body: { type: "string", description: "Reply text (plain text, new lines kept)" },
        body_html: { type: "string", description: "Optional HTML instead of plain text" },
        reply_all: { type: "boolean" },
        cc: { type: "array", items: { type: "string" }, description: "Extra people to copy" },
        to: { type: "string", description: "Override the recipient" },
        from: { type: "string", description: "Override the sending NexaVision address" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    run: async (a) => {
      const { data: msgs } = await createAdminClient().from("email_messages")
        .select("id, subject, from_email, to_email, direction, cc_emails, is_draft").eq("thread_id", a.thread_id).eq("is_draft", false)
        .order("created_at", { ascending: false }).limit(50);
      if (!msgs?.length) throw new ToolError("No conversation with that thread_id.");
      const mine = await ourAddresses();
      const lastIn = msgs.find((m) => m.direction === "inbound");
      const last = msgs[0];
      const to = a.to || (lastIn ? lastIn.from_email : last.to_email);
      const from = a.from || (lastIn ? lastIn.to_email : last.from_email);
      if (!mine.includes(String(from).toLowerCase())) throw new ToolError(`Can't send from ${from}: not a NexaVision mailbox. Pass \`from\` (see email_mailboxes).`);
      let cc = asList(a.cc);
      if (a.reply_all && lastIn) {
        const others = [...asList(lastIn.cc_emails)].filter((x) => !mine.includes(x.toLowerCase()) && x.toLowerCase() !== String(to).toLowerCase());
        cc = [...new Set([...cc, ...others])];
      }
      await call(replyApi.POST as any, "POST", "/api/email/reply", {
        body: { thread_id: a.thread_id, to_email: to, subject: (lastIn || last).subject, reply_body: a.body, reply_html: a.body_html, from_email: from, cc_emails: cc },
      });
      return `Reply sent to ${to}${cc.length ? ` (cc ${cc.join(", ")})` : ""} from ${from}.`;
    },
  },
  {
    name: "email_draft",
    title: "Save an email draft",
    description: "Saves (or updates) a draft in the admin Drafts folder without sending it, so the user can review it in the admin Inbox. Send it later with email_send and its draft_id.",
    inputSchema: {
      type: "object",
      properties: {
        draft_id: { type: "string", description: "Update this existing draft (message id)" },
        to: { type: "string" }, subject: { type: "string" }, body: { type: "string" },
        cc: { type: "array", items: { type: "string" } }, bcc: { type: "array", items: { type: "string" } },
        from: { type: "string" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    run: async (a) => {
      const body = String(a.body || "");
      const d = await call(draftsApi.POST as any, "POST", "/api/email/drafts", {
        body: { draft_id: a.draft_id, to_email: a.to, subject: a.subject, body_text: body, body_html: textToHtml(body), cc_emails: asList(a.cc), bcc_emails: asList(a.bcc), from_email: a.from },
      });
      return `Draft saved. draft_id ${d.draft?.id} (thread_id ${d.draft?.thread_id})`;
    },
  },
  {
    name: "email_organize",
    title: "File email (read, star, trash, spam, move)",
    description: "Changes conversations: mark_read, mark_unread, star, unstar, trash, restore (out of trash/spam), spam, or move to a folder. Or clean up by sender: trash_all_from / spam_all_from move every received email from an address or @domain. Trash can be restored; use email_delete_forever to delete for good.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["mark_read", "mark_unread", "star", "unstar", "trash", "restore", "spam", "move", "trash_all_from", "spam_all_from"] },
        thread_ids: { type: "array", items: { type: "string" } },
        folder: { type: "string", description: "For move: target folder (inbox, sent, trash, spam…)" },
        sender: { type: "string", description: "For trash_all_from / spam_all_from: user@domain or @domain" },
        mailbox: { type: "string", description: "Only touch messages in this NexaVision mailbox" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (a) => {
      if (a.action === "trash_all_from" || a.action === "spam_all_from") {
        const d = await call(threadsApi.PATCH as any, "PATCH", "/api/email/threads", { body: { action: a.action === "trash_all_from" ? "trash_from" : "spam_from", value: a.sender, account: a.mailbox } });
        return `Moved ${d.updated} message(s) from ${a.sender} to ${a.action === "trash_all_from" ? "Trash" : "Spam"}.`;
      }
      if (!Array.isArray(a.thread_ids) || !a.thread_ids.length) throw new ToolError("Give thread_ids.");
      if (a.action === "move" && !a.folder) throw new ToolError("Give a folder to move to.");
      const d = await call(threadsApi.PATCH as any, "PATCH", "/api/email/threads", { body: { thread_ids: a.thread_ids, action: a.action, value: a.folder, account: a.mailbox } });
      return `Done: ${a.action} on ${d.updated} conversation(s).`;
    },
  },
  {
    name: "email_delete_forever",
    title: "Delete email permanently",
    description: "Permanently deletes whole conversations. This cannot be undone (use email_organize trash for a recoverable delete). Confirm with the user first.",
    inputSchema: { type: "object", required: ["thread_ids"], properties: { thread_ids: { type: "array", items: { type: "string" } }, mailbox: { type: "string" } } },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    run: async (a) => {
      const d = await call(threadsApi.DELETE as any, "DELETE", "/api/email/threads", { body: { thread_ids: a.thread_ids, account: a.mailbox } });
      return `Deleted ${d.deleted} conversation(s) permanently.`;
    },
  },
  {
    name: "email_blocked_senders",
    title: "Blocked senders",
    description: "Lists, adds or removes blocked senders. Blocking an address or @domain moves their existing mail to Spam and files future mail there automatically.",
    inputSchema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["list", "block", "unblock"] }, sender: { type: "string", description: "user@domain or @domain" } } },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (a) => {
      if (a.action === "list") { const d = await call(rulesApi.GET as any, "GET", "/api/email/rules"); return d.blocked?.length ? `Blocked: ${d.blocked.join(", ")}` : "No blocked senders."; }
      const d = await call(rulesApi.POST as any, "POST", "/api/email/rules", { body: { action: a.action, pattern: a.sender } });
      return a.action === "block" ? `Blocked ${a.sender}; moved ${d.moved} existing message(s) to Spam.` : `Unblocked ${a.sender}.`;
    },
  },
  {
    name: "email_contacts",
    title: "Email contacts",
    description: "The admin address book. search (by name or email; empty query lists all), add, update or delete a contact. Categories are free text (e.g. client, vendor, lead, other).",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["search", "add", "update", "delete"] },
        query: { type: "string" },
        contact: {
          type: "object",
          description: "For add/update/delete. update needs id and the full contact (fields left out are cleared).",
          properties: { id: { type: "string" }, name: { type: "string" }, email: { type: "string" }, phone: { type: "string" }, company: { type: "string" }, category: { type: "string" }, notes: { type: "string" } },
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    run: async (a) => {
      if (a.action === "search") {
        const d = await call(contactsApi.GET as any, "GET", "/api/email/contacts", { query: { q: String(a.query || "").replace(/[,()]/g, " ") } });
        return (d.contacts || []).map((c: any) => `${c.name} <${c.email}>${c.company ? ` · ${c.company}` : ""}${c.phone ? ` · ${c.phone}` : ""} · ${c.category || ""} · id ${c.id}${c.notes ? `\n  ${cut(c.notes, 200)}` : ""}`).join("\n") || "No contacts found.";
      }
      if (!a.contact) throw new ToolError("Give the contact.");
      if (a.action === "update") {
        // keep fields the caller left out
        const { data: cur } = await createAdminClient().from("email_contacts").select("*").eq("id", a.contact.id).maybeSingle();
        if (!cur) throw new ToolError("No contact with that id.");
        a.contact = { ...cur, ...a.contact };
      }
      const d = await call(contactsApi.POST as any, "POST", "/api/email/contacts", { body: { action: a.action === "add" ? "create" : a.action, contact: a.contact } });
      return a.action === "delete" ? "Contact deleted." : `Saved: ${d.contact?.name} <${d.contact?.email}> (id ${d.contact?.id})`;
    },
  },
];
