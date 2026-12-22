import { createAdminClient } from "@/lib/supabase/server";
import { call, scrub, htmlToText, clamp, cut, ToolError } from "@/lib/mcp/call";
import { fileToContent, kb } from "@/lib/mcp/files";
import { ATTACHMENTS_BUCKET } from "@/lib/emailAttachments";
import type { Tool } from "@/lib/mcp/tools";
import * as notificationsApi from "@/app/api/admin/notifications/route";
import * as proposalsApi from "@/app/api/admin/proposals/route";
import * as proposalApi from "@/app/api/admin/proposals/[id]/route";
import * as proposalSendApi from "@/app/api/admin/proposals/[id]/send/route";
import * as proposalBillingApi from "@/app/api/admin/proposals/[id]/billing/route";
import * as invoicesApi from "@/app/api/admin/invoices/route";
import * as documentsApi from "@/app/api/admin/documents/route";
import * as documentApi from "@/app/api/admin/documents/[id]/route";
import * as documentPreviewApi from "@/app/api/admin/documents/[id]/preview/route";
import * as questionnairesApi from "@/app/api/admin/questionnaires/route";
import * as questionnaireApi from "@/app/api/admin/questionnaires/[id]/route";
import * as questionnaireStatsApi from "@/app/api/admin/questionnaires/[id]/stats/route";
import * as questionnaireRevealApi from "@/app/api/admin/questionnaires/[id]/reveal/route";
import * as verifyApi from "@/app/api/admin/verify/route";
import * as nexaphoneApi from "@/app/api/admin/nexaphone/route";
import * as nexavideoApi from "@/app/api/admin/nexavideo/route";
import * as vmApi from "@/app/api/admin/vm/route";
import * as nexadriveApi from "@/app/api/admin/nexadrive/route";
import * as nexadriveFileApi from "@/app/api/admin/nexadrive/file/route";
import * as devicesApi from "@/app/api/admin/devices/route";
import * as analyticsApi from "@/app/api/admin/analytics/route";
import * as booksApi from "@/app/api/admin/books/route";
import * as accountsApi from "@/app/api/admin/email-accounts/route";

// Every other part of the admin. Each area has a "view" tool (look only) and a "change" tool (does things), so the
// Claude app can be set to allow look-ups freely and ask before changes.

const R = { readOnlyHint: true, openWorldHint: false };
const W = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
type Act = { help: string; run: (a: any) => Promise<unknown> };
const H = (fn: unknown) => fn as any;
const need = (v: unknown, what: string) => { if (v === undefined || v === null || v === "") throw new ToolError(`Give ${what}.`); return v as any; };
const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, any>) : {});

function areaTool(name: string, title: string, intro: string, actions: Record<string, Act>, read: boolean, extra: Record<string, unknown> = {}): Tool {
  return {
    name, title,
    description: `${intro}\n\nActions:\n${Object.entries(actions).map(([k, v]) => `- ${k}: ${v.help}`).join("\n")}`,
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: Object.keys(actions) },
        id: { type: "string", description: "The record id the action is about, when it needs one" },
        ...(read ? {} : { data: { type: "object", description: "Fields for the action (see the action list)", additionalProperties: true } }),
        ...extra,
      },
    },
    annotations: read ? R : W,
    run: async (a) => {
      const act = actions[a.action];
      if (!act) throw new ToolError(`Unknown action. Use one of: ${Object.keys(actions).join(", ")}`);
      return scrub(await act.run(a));
    },
  };
}

const textMatch = (q: string, ...vals: unknown[]) => { const s = q.toLowerCase(); return vals.some((v) => String(v ?? "").toLowerCase().includes(s)); };

// ── Overview / alerts ───────────────────────────────────────────────────────────────────────────────────────────
const overview: Tool = {
  name: "admin_overview",
  title: "Admin overview",
  description: "What needs attention in the NexaVision admin right now: unread email count, red badges per section (inbox, questionnaires, Nexa Video, ID verification, phones, devices, customers) and the latest 40 admin alerts (new email, form submissions, store orders, sign-ups…). A good first call for 'what's new?'.",
  inputSchema: { type: "object", properties: {} },
  annotations: R,
  run: async () => {
    const d = await call(H(notificationsApi.GET), "GET", "/api/admin/notifications");
    return scrub({ unread_alerts: d.unread, badges: d.badges, alerts: d.items });
  },
};

const alerts = areaTool("admin_alerts_mark_read", "Mark admin alerts read", "Clears admin alerts (the bell).", {
  read: { help: "mark one alert read (id)", run: (a) => call(H(notificationsApi.POST), "POST", "/api/admin/notifications", { body: { action: "read", id: need(a.id, "the alert id") } }) },
  read_all: { help: "mark every alert read", run: () => call(H(notificationsApi.POST), "POST", "/api/admin/notifications", { body: { action: "read_all" } }) },
  read_section: { help: "mark a section's alerts read (data.path, e.g. /admin/inbox)", run: (a) => call(H(notificationsApi.POST), "POST", "/api/admin/notifications", { body: { action: "read_path", path: need(obj(a.data).path, "data.path") } }) },
}, false);

// ── Customers ───────────────────────────────────────────────────────────────────────────────────────────────────
const CUST_COLS = "id, first_name, last_name, company_name, email, phone, address, city, state, zip, customer_type, source, notes, created_at, updated_at";
const customersFind: Tool = {
  name: "customers_find",
  title: "Find customers",
  description: "Searches NexaVision customers (prospects, active, retainer, past) by name, company, email or phone. Empty search lists the newest. Use customer_profile for everything about one customer.",
  inputSchema: { type: "object", properties: { search: { type: "string" }, type: { type: "string", enum: ["prospect", "active", "retainer", "past"] }, limit: { type: "integer", description: "Default 30, max 200" } } },
  annotations: R,
  run: async (a) => {
    let q = createAdminClient().from("customers").select(CUST_COLS).order("created_at", { ascending: false }).limit(clamp(a.limit, 30, 200));
    const s = String(a.search || "").replace(/[,()%*]/g, " ").trim();
    if (s) q = q.or(["first_name", "last_name", "company_name", "email", "phone"].map((c) => `${c}.ilike.%${s}%`).join(","));
    if (a.type) q = q.eq("customer_type", a.type);
    const { data, error } = await q;
    if (error) throw new ToolError(error.message);
    return data?.length ? data : "No customers found.";
  },
};

const customerProfile: Tool = {
  name: "customer_profile",
  title: "Customer profile",
  description: "Everything about one customer in one go: their record, proposals, invoices (from the pay system), questionnaires, ID verifications, shared documents, store orders and leads, and recent email conversations. Give the customer id, or an email address.",
  inputSchema: { type: "object", properties: { id: { type: "string" }, email: { type: "string" } } },
  annotations: R,
  run: async (a) => {
    const db = createAdminClient();
    let c: any = null;
    if (a.id) ({ data: c } = await db.from("customers").select(CUST_COLS).eq("id", a.id).maybeSingle());
    else if (a.email) ({ data: c } = await db.from("customers").select(CUST_COLS).ilike("email", String(a.email).trim()).limit(1).maybeSingle());
    else throw new ToolError("Give id or email.");
    const email = String(c?.email || a.email || "").toLowerCase();
    if (!c && !email) throw new ToolError("No customer found.");
    const byCust = (t: string, cols: string, emailCol?: string) => {
      let q = db.from(t).select(cols).order("created_at", { ascending: false }).limit(50);
      const ors = [c?.id ? `customer_id.eq.${c.id}` : "", emailCol && email ? `${emailCol}.ilike.${email}` : ""].filter(Boolean);
      return ors.length ? q.or(ors.join(",")) : Promise.resolve({ data: [] as any[] });
    };
    const [props, quest, verif, docs, orders, leads, mail, inv] = await Promise.all([
      byCust("proposals", "id, number, title, status, sent_at, view_count, signed_at, due_amount, invoice_number, paid_at, created_at", "client_email"),
      byCust("client_questionnaires", "id, title, status, submitted_at, created_at", "client_email"),
      c?.id ? db.from("verification_requests").select("id, status, created_at, submitted_at, reviewed_at, review_notes").eq("customer_id", c.id) : Promise.resolve({ data: [] }),
      c?.id ? db.from("shared_documents").select("id, slug, title, status, view_count, last_viewed_at, created_at").eq("customer_id", c.id) : Promise.resolve({ data: [] }),
      email ? db.from("nexaphone_orders").select("id, order_number, status, total_before_tax, created_at").ilike("customer_email", email) : Promise.resolve({ data: [] }),
      email ? db.from("nexaphone_leads").select("id, kind, status, message, created_at").ilike("email", email) : Promise.resolve({ data: [] }),
      email ? db.from("email_messages").select("thread_id, subject, direction, created_at, folder").eq("is_draft", false).or(`from_email.ilike.${email},to_email.ilike.${email}`).order("created_at", { ascending: false }).limit(60) : Promise.resolve({ data: [] }),
      email ? call(H(invoicesApi.GET), "GET", "/api/admin/invoices").then((d) => (d.invoices || []).filter((i: any) => String(i.customer?.email || "").toLowerCase() === email)).catch((e) => `couldn't load invoices: ${e.message}`) : Promise.resolve([]),
    ]);
    const threads = new Map<string, any>();
    for (const m of (mail as any).data || []) if (!threads.has(m.thread_id)) threads.set(m.thread_id, m);
    return scrub({
      customer: c || `No customer record; showing everything found for ${email}`,
      proposals: (props as any).data, invoices: inv, questionnaires: (quest as any).data, id_verifications: (verif as any).data,
      shared_documents: (docs as any).data, store_orders: (orders as any).data, store_leads: (leads as any).data,
      recent_email_threads: [...threads.values()].slice(0, 15),
    });
  },
};

const customerSave = areaTool("customer_save", "Add or update a customer", "Adds a new customer or changes one. Fields: first_name, last_name, company_name, email, phone, address, city, state, zip, customer_type (prospect|active|retainer|past), source, notes.", {
  add: { help: "new customer (data = fields)", run: async (a) => {
    const f = pickCust(a.data);
    if (!f.first_name && !f.company_name && !f.email) throw new ToolError("Give at least a name, company or email.");
    const { data, error } = await createAdminClient().from("customers").insert({ customer_type: "prospect", ...f }).select(CUST_COLS).single();
    if (error) throw new ToolError(error.message); return data;
  } },
  update: { help: "change fields of customer id (data = only the fields to change)", run: async (a) => {
    const { data, error } = await createAdminClient().from("customers").update({ ...pickCust(a.data), updated_at: new Date().toISOString() }).eq("id", need(a.id, "the customer id")).select(CUST_COLS).single();
    if (error) throw new ToolError(error.message); return data;
  } },
}, false);
function pickCust(d: unknown) {
  const o = obj(d), out: Record<string, unknown> = {};
  for (const k of ["first_name", "last_name", "company_name", "email", "phone", "address", "city", "state", "zip", "customer_type", "source", "notes"]) if (k in o) out[k] = o[k] === "" ? null : o[k];
  if (out.customer_type && !["prospect", "active", "retainer", "past"].includes(String(out.customer_type))) throw new ToolError("customer_type must be prospect, active, retainer or past.");
  return out;
}

// ── Proposals ───────────────────────────────────────────────────────────────────────────────────────────────────
const proposalsView = areaTool("proposals_view", "View proposals", "NexaVision proposals / contracts (the customer page at /project/<token>, with views, signature and payment).", {
  list: { help: "all proposals (optional search, status: draft|sent|viewed|signed|declined)", run: async (a) => {
    const d = await call(H(proposalsApi.GET), "GET", "/api/admin/proposals");
    let rows: any[] = d.proposals || [];
    if (a.status) rows = rows.filter((p) => p.status === a.status);
    if (a.search) rows = rows.filter((p) => textMatch(a.search, p.title, p.number, p.client_name, p.client_company, p.client_email));
    return rows;
  } },
  get: { help: "one proposal in full: content, packages, signature details, payment, and its activity (views, opens, signing)", run: async (a) => call(H(proposalApi.GET), "GET", `/api/admin/proposals/${a.id}`, { params: { id: need(a.id, "the proposal id") } }) },
  autopay_status: { help: "the monthly card billing status of a signed proposal with autopay", run: (a) => call(H(proposalBillingApi.GET), "GET", `/api/admin/proposals/${a.id}/billing`, { params: { id: need(a.id, "the proposal id") } }) },
}, true, { search: { type: "string" }, status: { type: "string" } });

const proposalsChange = areaTool("proposals_change", "Change proposals", "Creates, edits, sends and deletes proposals, and manages autopay billing on signed ones. Signed proposals can't be edited or deleted (only the link switch and billing).", {
  create: { help: "new draft. data: title (required), client_name, client_company, client_email, client_phone, division, content. A new email also creates a prospect customer", run: (a) => call(H(proposalsApi.POST), "POST", "/api/admin/proposals", { body: obj(a.data) }) },
  update: { help: "data: any of title, division, client_name, client_company, client_email, client_phone, content, expires_at, status (sent|declined), link_enabled (true/false)", run: (a) => call(H(proposalApi.PATCH), "PATCH", `/api/admin/proposals/${a.id}`, { params: { id: need(a.id, "the proposal id") }, body: obj(a.data) }) },
  publish_link: { help: "turn the customer link on and mark sent, WITHOUT emailing; returns the short link to share", run: (a) => call(H(proposalSendApi.POST), "POST", `/api/admin/proposals/${a.id}/send`, { params: { id: need(a.id, "the proposal id") }, body: { email: false } }) },
  send_email: { help: "email the proposal link to the client_email (Resend)", run: (a) => call(H(proposalSendApi.POST), "POST", `/api/admin/proposals/${a.id}/send`, { params: { id: need(a.id, "the proposal id") }, body: { email: true } }) },
  delete: { help: "delete an unsigned proposal for good", run: (a) => call(H(proposalApi.DELETE), "DELETE", `/api/admin/proposals/${a.id}`, { params: { id: need(a.id, "the proposal id") } }) },
  autopay: { help: "monthly card billing on a signed autopay proposal. data: { action: update|approve|pause|resume|cancel|resolve, amount?, next_billing_date? (YYYY-MM-DD) }. Moves real money", run: (a) => call(H(proposalBillingApi.POST), "POST", `/api/admin/proposals/${a.id}/billing`, { params: { id: need(a.id, "the proposal id") }, body: obj(a.data) }) },
}, false);

// ── Invoices (kept on the JHPS pay system) ───────────────────────────────────────────────────────────────────────
const invoicesView = areaTool("invoices_view", "View invoices", "NexaVision invoices and their payments (they live on the shared JHPS pay system, brand nexa).", {
  list: { help: "invoices newest first (optional search by customer/number, status)", run: async (a) => {
    const d = await call(H(invoicesApi.GET), "GET", "/api/admin/invoices");
    let rows: any[] = d.invoices || [];
    if (a.status) rows = rows.filter((i) => i.status === a.status);
    if (a.search) rows = rows.filter((i) => textMatch(a.search, i.invoice_number, i.customer?.name, i.customer?.email, i.customer?.company, i.notes));
    return rows.slice(0, clamp(a.limit, 50, 500));
  } },
  get: { help: "one invoice by invoice number (id = invoice number)", run: async (a) => {
    const d = await call(H(invoicesApi.GET), "GET", "/api/admin/invoices");
    return (d.invoices || []).find((i: any) => i.invoice_number === a.id || i.id === a.id) || "No invoice with that number.";
  } },
  customers: { help: "the customer list the invoice form picks from", run: async () => (await call(H(invoicesApi.GET), "GET", "/api/admin/invoices")).customers },
}, true, { search: { type: "string" }, status: { type: "string" }, limit: { type: "integer" } });

const invoicesChange = areaTool("invoices_change", "Create and send invoices", "Creates, emails and deletes NexaVision invoices (charged by card through the JHPS pay system).", {
  create: { help: "data: { customer: {id? | name, email, phone, company}, items: [{description, quantity, unit_price (dollars)}], tax_rate? (percent), surcharge? (card fee), surcharge_rate? (4 default, or 5.95), surcharge_net? (true = cover Square + instant transfer fees so we keep the subtotal), due_date? YYYY-MM-DD, notes?, send? (email it now), no_email?, link_only? (no customer; they fill it in on the pay page) }", run: (a) => call(H(invoicesApi.POST), "POST", "/api/admin/invoices", { body: { ...obj(a.data), action: "create" } }) },
  send: { help: "email the invoice to the customer (id = invoice number)", run: (a) => call(H(invoicesApi.POST), "POST", "/api/admin/invoices", { body: { action: "send", invoice_number: need(a.id, "the invoice number") } }) },
  link: { help: "get the pay link without emailing (id = invoice number)", run: (a) => call(H(invoicesApi.POST), "POST", "/api/admin/invoices", { body: { action: "link", invoice_number: need(a.id, "the invoice number") } }) },
  delete: { help: "delete an invoice with no payments (id = invoice number)", run: (a) => call(H(invoicesApi.POST), "POST", "/api/admin/invoices", { body: { action: "delete", invoice_number: need(a.id, "the invoice number") } }) },
}, false);

// ── Shared documents ────────────────────────────────────────────────────────────────────────────────────────────
const htmlForm = (html: string, name: string, fields: Record<string, unknown>) => {
  const fd = new FormData();
  fd.append("file", new Blob([html], { type: "text/html" }), name.endsWith(".html") ? name : `${name}.html`);
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) fd.append(k, String(v));
  return fd;
};
const documentsView = areaTool("documents_view", "View shared documents", "HTML documents shared with clients at nexavisiongroup.com/d/<slug> (with views, optional password and expiry).", {
  list: { help: "all documents (optional search)", run: async (a) => {
    const d = await call(H(documentsApi.GET), "GET", "/api/admin/documents");
    return (d.documents || []).filter((x: any) => !a.search || textMatch(a.search, x.title, x.slug, x.client_name, x.description));
  } },
  read: { help: "the text of one document (id)", run: async (a) => {
    const html = await call(H(documentPreviewApi.GET), "GET", `/api/admin/documents/${a.id}/preview`, { params: { id: need(a.id, "the document id") } });
    return cut(htmlToText(String(html)), 60000);
  } },
  read_html: { help: "the raw HTML of one document (id), e.g. to edit and replace it", run: async (a) => cut(String(await call(H(documentPreviewApi.GET), "GET", `/api/admin/documents/${a.id}/preview`, { params: { id: need(a.id, "the document id") } })), 150000) },
}, true, { search: { type: "string" } });

const documentsChange = areaTool("documents_change", "Change shared documents", "Publishes, edits, replaces and deletes client documents.", {
  create: { help: "data: { html (full HTML page, required), name?, title?, slug?, password?, expires_at?, customer_id?, client_name?, description?, show_toolbar? }. Returns the share link", run: (a) => {
    const d = obj(a.data);
    return call(H(documentsApi.POST), "POST", "/api/admin/documents", { form: htmlForm(need(d.html, "data.html"), d.name || d.slug || "document", { title: d.title, slug: d.slug, password: d.password, expires_at: d.expires_at, customer_id: d.customer_id, description: d.description, client_name: d.client_name, show_toolbar: d.show_toolbar === false ? "false" : undefined, created_by: "Claude" }) });
  } },
  update: { help: "data: any of title, description, client_name, customer_id, expires_at, show_toolbar, status (active|disabled), slug, password (\"\" removes it)", run: (a) => call(H(documentApi.PATCH), "PATCH", `/api/admin/documents/${a.id}`, { params: { id: need(a.id, "the document id") }, body: obj(a.data) }) },
  replace: { help: "new version of the page. data: { html (required), retitle? }", run: (a) => {
    const d = obj(a.data);
    return call(H(documentApi.PUT), "PUT", `/api/admin/documents/${a.id}`, { params: { id: need(a.id, "the document id") }, form: htmlForm(need(d.html, "data.html"), "document", { retitle: d.retitle ? "true" : undefined }) });
  } },
  delete: { help: "delete the document and its files for good", run: (a) => call(H(documentApi.DELETE), "DELETE", `/api/admin/documents/${a.id}`, { params: { id: need(a.id, "the document id") } }) },
}, false);

// ── Questionnaires ──────────────────────────────────────────────────────────────────────────────────────────────
const questionnairesView = areaTool("questionnaires_view", "View questionnaires", "Client questionnaires (the intake form at /q/<token>): answers, progress and visit tracking.", {
  list: { help: "all open questionnaires (archived left out; optional search, status)", run: async (a) => {
    const d = await call(H(questionnairesApi.GET), "GET", "/api/admin/questionnaires");
    let rows: any[] = d.questionnaires || [];
    if (a.status) rows = rows.filter((q) => q.status === a.status);
    if (a.search) rows = rows.filter((q) => textMatch(a.search, q.title, q.client_name));
    return rows;
  } },
  get: { help: "one questionnaire with every answer, totals and flags", run: (a) => call(H(questionnaireApi.GET), "GET", `/api/admin/questionnaires/${a.id}`, { params: { id: need(a.id, "the questionnaire id") } }) },
  stats: { help: "how the client used it: visits, time spent, how far they got, devices", run: (a) => call(H(questionnaireStatsApi.GET), "GET", `/api/admin/questionnaires/${a.id}/stats`, { params: { id: need(a.id, "the questionnaire id") } }) },
}, true, { search: { type: "string" }, status: { type: "string" } });

const questionnairesChange = areaTool("questionnaires_change", "Change questionnaires", "Creates and edits client questionnaires.", {
  create: { help: "data: title (required), template?, address?, client_name?, client_email?, client_phone?. Returns the client link", run: (a) => call(H(questionnairesApi.POST), "POST", "/api/admin/questionnaires", { body: { created_by: "Claude", ...obj(a.data) } }) },
  update: { help: "data: any of admin_notes, title, client_name, client_email, client_phone, status (pending|in_progress|submitted|reviewed|archived), extra_questions (full list [{id,label,help?,type:text|textarea|money|yesno}]), answers_patch (object merged into the answers)", run: (a) => call(H(questionnaireApi.PATCH), "PATCH", `/api/admin/questionnaires/${a.id}`, { params: { id: need(a.id, "the questionnaire id") }, body: obj(a.data) }) },
  reveal_password: { help: "decrypt a login password the client saved in an answer. data: { field } (the answer key). Logged in the activity log", run: (a) => call(H(questionnaireRevealApi.POST), "POST", `/api/admin/questionnaires/${a.id}/reveal`, { params: { id: need(a.id, "the questionnaire id") }, body: { field: need(obj(a.data).field, "data.field") } }) },
}, false);

// ── ID verification ─────────────────────────────────────────────────────────────────────────────────────────────
const verifyView = areaTool("id_verification_view", "View ID verifications", "Customer identity checks (photo ID + selfie uploads).", {
  list: { help: "all requests with status and customer", run: async () => (await call(H(verifyApi.GET), "GET", "/api/admin/verify")).requests },
  documents: { help: "the uploaded ID images of one request (id): 5-minute view links. Logged as viewed", run: async (a) => (await call(H(verifyApi.PATCH), "PATCH", "/api/admin/verify", { body: { id: need(a.id, "the request id"), want_urls: true, reviewed_by: "Claude" } })).documents },
}, true);
const verifyChange = areaTool("id_verification_change", "Request or decide ID verifications", "Starts identity checks and records decisions.", {
  request: { help: "data: { customer_id (required), email?, send_email? (email the link) }. Returns the verification link", run: (a) => call(H(verifyApi.POST), "POST", "/api/admin/verify", { body: { created_by: "Claude", ...obj(a.data) } }) },
  decide: { help: "data: { decision: approved|rejected, review_notes? } for request id", run: (a) => call(H(verifyApi.PATCH), "PATCH", "/api/admin/verify", { body: { id: need(a.id, "the request id"), decision: need(obj(a.data).decision, "data.decision"), review_notes: obj(a.data).review_notes, reviewed_by: "Claude" } }) },
}, false);

// ── Nexa Pro store ──────────────────────────────────────────────────────────────────────────────────────────────
const storeView = areaTool("store_view", "View Nexa Pro store", "Nexa Pro phone store (nexaphone.com): orders and leads, plus site analytics.", {
  orders: { help: "latest 200 orders (items, shipping, status, invoice number)", run: async () => (await call(H(nexaphoneApi.GET), "GET", "/api/admin/nexaphone")).orders },
  leads: { help: "latest 200 leads (quotes, guides, questions)", run: async () => (await call(H(nexaphoneApi.GET), "GET", "/api/admin/nexaphone")).leads },
}, true);
const storeChange = areaTool("store_change", "Update store orders and leads", "Updates the status of store orders and leads (no email is sent).", {
  order_status: { help: "data: { status: requested|invoiced|paid|building|shipped|delivered|cancelled, jhps_invoice_number? } for order id", run: (a) => call(H(nexaphoneApi.PATCH), "PATCH", "/api/admin/nexaphone", { body: { table: "orders", id: need(a.id, "the order id"), ...obj(a.data) } }) },
  lead_status: { help: "data: { status: new|contacted|won|lost } for lead id", run: (a) => call(H(nexaphoneApi.PATCH), "PATCH", "/api/admin/nexaphone", { body: { table: "leads", id: need(a.id, "the lead id"), status: need(obj(a.data).status, "data.status") } }) },
}, false);

// ── Analytics ───────────────────────────────────────────────────────────────────────────────────────────────────
const analytics: Tool = {
  name: "site_analytics",
  title: "Website analytics",
  description: "Visitors for nexavisiongroup.com or the Nexa Pro store (nexaphone): totals, daily visits, top pages, referrers, devices, and for the store the visit → lead → order funnel.",
  inputSchema: { type: "object", properties: { site: { type: "string", enum: ["nexavisiongroup", "nexaphone"] }, days: { type: "integer", description: "1–90, default 30" } } },
  annotations: R,
  run: async (a) => call(H(analyticsApi.GET), "GET", "/api/admin/analytics", { query: { site: a.site || "nexavisiongroup", days: a.days || 30 } }),
};

// ── Nexa Video ──────────────────────────────────────────────────────────────────────────────────────────────────
const NV = (action: string, extra: (a: any) => Record<string, unknown> = () => ({})) => (a: any) => call(H(nexavideoApi.POST), "POST", "/api/admin/nexavideo", { body: { action, id: a.id, ...obj(a.data), ...extra(a) } });
const videoView = areaTool("nexa_video_view", "View Nexa Video", "Nexa Video (the private movie app): users, trials, pending sign-up requests, app releases and download settings.", {
  all: { help: "users, pending requests, releases and download settings", run: () => call(H(nexavideoApi.GET), "GET", "/api/admin/nexavideo") },
}, true);
const videoChange = areaTool("nexa_video_change", "Manage Nexa Video", "Manages Nexa Video users and requests.", {
  invite: { help: "new invite link. data: { label?, trial_days? }", run: NV("invite") },
  new_link: { help: "fresh invite or password-reset link for user id", run: NV("new_link") },
  toggle: { help: "data: { enabled: true|false } for user id", run: NV("toggle") },
  label: { help: "data: { label } for user id", run: NV("label") },
  add_days: { help: "extend the trial. data: { days }", run: NV("add_days") },
  set_plan: { help: "data: { plan: full|trial, days? }", run: NV("set_plan") },
  approve_request: { help: "approve sign-up request id (emails them if they gave an email). data: { plan: full|trial, days? }", run: NV("approve_request") },
  dismiss_request: { help: "dismiss sign-up request id", run: NV("dismiss_request") },
  set_downloads: { help: "pause or allow app downloads. data: { paused: true|false }", run: NV("set_downloads") },
  unlock: { help: "clear a login lock on user id", run: NV("unlock") },
  delete: { help: "delete user id for good", run: NV("delete") },
}, false);

// ── Cloud phones (VM) ───────────────────────────────────────────────────────────────────────────────────────────
const VM = (action: string) => (a: any) => call(H(vmApi.POST), "POST", "/api/admin/vm", { body: { action, id: a.id, ...obj(a.data) } });
const vmView = areaTool("cloud_phones_view", "View cloud phones", "Nexa Cloud phones (vm.nexavisiongroup.com): users, their phones, trials and usage, phone pool state and rack disk space.", {
  all: { help: "users, phones, appliances and rack status", run: () => call(H(vmApi.GET), "GET", "/api/admin/vm") },
}, true);
const vmChange = areaTool("cloud_phones_change", "Manage cloud phones", "Manages Nexa Cloud phone users and the phones themselves on the rack. Several actions power, wipe or reset real phones.", {
  invite: { help: "new user on a free pool phone (WIPES and boots that phone). data: { label?, trial_days? }", run: VM("invite") },
  invite_device: { help: "account for a physical appliance (no wipe). data: { phone_id, label? }", run: VM("invite_device") },
  new_link: { help: "fresh invite/reset link for user id", run: VM("new_link") },
  toggle: { help: "enable/disable user id (turns their phone on/off). data: { enabled }", run: VM("toggle") },
  add_days: { help: "extend trial. data: { days }", run: VM("add_days") },
  set_plan: { help: "data: { plan: full|trial, days? }", run: VM("set_plan") },
  label: { help: "data: { label }", run: VM("label") },
  unlock: { help: "clear a login lock", run: VM("unlock") },
  reassign: { help: "move user id to another phone. data: { phone_id (\"\" = none) }", run: VM("reassign") },
  delete: { help: "delete user id and WIPE their phone unless data.keep_phone is true", run: VM("delete") },
  power: { help: "data: { phone, on: true|false }", run: VM("power") },
  config: { help: "data: { phone, ram_mb?, cores?, data_gb?, sleep_min?, restart? }", run: VM("config") },
  wipe: { help: "FACTORY RESET a phone. data: { phone }", run: VM("wipe") },
}, false);

// ── NexaDrive ───────────────────────────────────────────────────────────────────────────────────────────────────
const driveView = areaTool("nexadrive_view", "View NexaDrive", "NexaDrive, the admin's file drive (files stored on Telegram) and the rack backup runs.", {
  list: { help: "files and subfolders in a folder (folder, default /), plus recent backups", run: async (a) => {
    const d = await call(H(nexadriveApi.GET), "GET", "/api/admin/nexadrive", { query: { folder: a.folder || "/" } });
    return { folder: d.folder, folders: d.folders, files: d.files, recent_backups: (d.backups || []).slice(0, 5) };
  } },
  read: { help: "open file id: text files come back as text, images as a picture, other files as size/type only", run: async (a) => {
    const res: Response = await call(H(nexadriveFileApi.GET), "GET", "/api/admin/nexadrive/file", { query: { id: need(a.id, "the file id") }, raw: true });
    if (!res.ok) throw new ToolError(`Couldn't open the file (${res.status}).`);
    const ct = res.headers.get("content-type") || "";
    const buf = Buffer.from(await res.arrayBuffer());
    if (ct.startsWith("image/") && buf.length < 4_000_000) return { content: [{ type: "image", data: buf.toString("base64"), mimeType: ct.split(";")[0] }] };
    if (/^text\/|json|xml|csv|javascript/.test(ct) || buf.subarray(0, 2000).every((b) => b === 9 || b === 10 || b === 13 || (b >= 32 && b < 127) || b >= 128)) return cut(buf.toString("utf8"), 150000);
    return `Binary file, ${ct || "unknown type"}, ${buf.length} bytes. Download it from the admin NexaDrive page.`;
  } },
}, true, { folder: { type: "string" } });
const driveChange = areaTool("nexadrive_change", "Change NexaDrive", "Saves or deletes files in NexaDrive (4 MB per file; /Backups is protected).", {
  save_text: { help: "save a text file. data: { name, text, folder? }", run: (a) => {
    const d = obj(a.data); const fd = new FormData();
    fd.append("file", new Blob([String(need(d.text, "data.text"))], { type: "text/plain" }), String(need(d.name, "data.name"))); fd.append("folder", d.folder || "/");
    return call(H(nexadriveApi.POST), "POST", "/api/admin/nexadrive", { form: fd });
  } },
  save_base64: { help: "save any file from base64. data: { name, base64, mime_type?, folder? }", run: (a) => {
    const d = obj(a.data); const fd = new FormData();
    fd.append("file", new Blob([Buffer.from(String(need(d.base64, "data.base64")), "base64")], { type: d.mime_type || "application/octet-stream" }), String(need(d.name, "data.name"))); fd.append("folder", d.folder || "/");
    return call(H(nexadriveApi.POST), "POST", "/api/admin/nexadrive", { form: fd });
  } },
  delete: { help: "delete file id (backup pieces are protected)", run: (a) => call(H(nexadriveApi.DELETE), "DELETE", "/api/admin/nexadrive", { query: { id: need(a.id, "the file id") } }) },
}, false);

// ── Devices (Phone Command Center on the rack) ──────────────────────────────────────────────────────────────────
const devicePath = (p: unknown) => { const s = String(p || "/devices"); if (!/^\/[A-Za-z0-9/_-]*$/.test(s)) throw new ToolError("path looks like /devices or /op3/stats"); return s; };
const devicesView = areaTool("devices_view", "View phones and devices", "The Phone Command Center: the shop's phones on the rack (status, battery, stats) and live screenshots.", {
  get: { help: "read a path: /devices (all phones and their ids), /<id>/stats, /<id>/screenshot (returns a picture of the screen), /<id>/hotspot, /<id>/beacon", run: async (a) => {
    const res: Response = await call(H(devicesApi.GET), "GET", "/api/admin/devices", { query: { path: devicePath(a.path) }, raw: true });
    const ct = res.headers.get("content-type") || "";
    if (ct.startsWith("image/")) return { content: [{ type: "image", data: Buffer.from(await res.arrayBuffer()).toString("base64"), mimeType: ct.split(";")[0] }] };
    const t = await res.text(); try { return JSON.parse(t); } catch { return t; }
  } },
}, true, { path: { type: "string" } });
const devicesChange = areaTool("devices_change", "Control phones and devices", "Sends a command to a phone on the rack through the Phone Command Center (the same buttons as the admin Devices page).", {
  command: { help: "POST to a path, the same as the Devices page buttons: /<id>/tap data {x,y}; /<id>/key data {code} (Android keycode); /<id>/shell data {cmd, confirm?}; /<id>/cmd data {cmd, arg?} (cmd ids come from /devices, e.g. unlock); /<id>/hotspot and /<id>/beacon data {action, …}. Take a screenshot after to see the result", run: (a) => call(H(devicesApi.POST), "POST", "/api/admin/devices", { query: { path: devicePath(a.path) }, body: obj(a.data) }) },
}, false, { path: { type: "string" } });

// ── Rack folders (C:\NexaDrive-Autel, C:\NexaDrive) through the rack backend (phonectl rackfiles.py) ───────
const PCC = (process.env.PHONE_API_URL || "https://ai.nexavisiongroup.com/pcc").replace(/\/$/, "");
async function rack(method: "GET" | "POST", path: string, opts: { query?: Record<string, unknown>; body?: unknown } = {}) {
  const u = new URL(`${PCC}/files/${path}`);
  for (const [k, v] of Object.entries(opts.query || {})) if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
  let r: Response;
  try {
    r = await fetch(u, {
      method, cache: "no-store", signal: AbortSignal.timeout(50_000),
      headers: { Authorization: `Bearer ${process.env.PHONE_API_TOKEN || ""}`, ...(opts.body ? { "Content-Type": "application/json" } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e) { throw new ToolError(`The rack didn't answer (${e instanceof Error ? e.message : e}). It may be off or offline.`); }
  return r;
}
async function rackJson(method: "GET" | "POST", path: string, opts: { query?: Record<string, unknown>; body?: unknown } = {}) {
  const r = await rack(method, path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ToolError(`Rack: ${j.error || r.status}`);
  return j;
}
const ROOT_HELP = "root: nexadrive (default) = C:\\NexaDrive on the rack, with Autel (the Autel tablet's scans and reports), Downloads and Reports inside; autel = the old C:\\NexaDrive-Autel if it comes back. path is relative inside the root, e.g. Autel/2026-11-29_12-16-13.pdf";
const rackView = areaTool("rack_files_view", "View rack folders", `Files in the shop's synced folders on the rack computer. ${ROOT_HELP}.`, {
  roots: { help: "which folders exist", run: () => rackJson("GET", "roots") },
  list: { help: "files and subfolders in root/path (newest info, sizes)", run: (a) => rackJson("GET", "list", { query: { root: a.root || "nexadrive", path: a.path } }) },
  search: { help: "find files or folders whose name contains `query`", run: (a) => rackJson("GET", "search", { query: { root: a.root || "nexadrive", q: need(a.query, "query") } }) },
  read: { help: "open the file at root/path: pictures as images, PDFs as text + file, text as text", run: async (a) => {
    const r = await rack("GET", "get", { query: { root: a.root || "nexadrive", path: need(a.path, "path") } });
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new ToolError(`Rack: ${j.error || r.status}`); }
    const buf = Buffer.from(await r.arrayBuffer());
    const name = String(a.path).split(/[\\/]/).pop() || "file";
    const ct = r.headers.get("content-type") || "";
    return fileToContent(buf, name, ct, `${a.path} · ${ct || "file"} · ${kb(buf.length)} (on the rack)`);
  } },
}, true, { root: { type: "string", enum: ["nexadrive", "autel"] }, path: { type: "string" }, query: { type: "string" } });
const rackChange = areaTool("rack_files_change", "Change rack folders", `Saves, moves, makes folders in and deletes files from the shop's synced rack folders. Deleted items go to C:\\NexaDrive-Trash on the rack, never deleted for good. Changes sync to the other devices on these folders. ${ROOT_HELP}.`, {
  save_text: { help: "data: { path, text, overwrite? }", run: (a) => { const d = obj(a.data); return rackJson("POST", "put", { body: { root: a.root || "nexadrive", path: need(d.path, "data.path"), text: String(d.text ?? ""), overwrite: !!d.overwrite } }); } },
  save_base64: { help: "data: { path, base64, overwrite? } — any file up to ~3 MB", run: (a) => { const d = obj(a.data); return rackJson("POST", "put", { body: { root: a.root || "nexadrive", path: need(d.path, "data.path"), base64: need(d.base64, "data.base64"), overwrite: !!d.overwrite } }); } },
  copy_email_attachment: { help: "save an email attachment into the folder. data: { attachment_id, path? (default: its file name), overwrite? }", run: async (a) => {
    const d = obj(a.data);
    const db = createAdminClient();
    const { data: att } = await db.from("email_attachments").select("filename, s3_key").eq("id", need(d.attachment_id, "data.attachment_id")).maybeSingle();
    if (!att?.s3_key) throw new ToolError("No stored attachment with that id.");
    const { data: file, error } = await db.storage.from(ATTACHMENTS_BUCKET).download(att.s3_key);
    if (error || !file) throw new ToolError(`Couldn't read the attachment: ${error?.message || "missing"}`);
    const b64 = Buffer.from(await file.arrayBuffer()).toString("base64");
    return rackJson("POST", "put", { body: { root: a.root || "nexadrive", path: d.path || att.filename, base64: b64, overwrite: !!d.overwrite } });
  } },
  mkdir: { help: "data: { path }", run: (a) => rackJson("POST", "mkdir", { body: { root: a.root || "nexadrive", path: need(obj(a.data).path, "data.path") } }) },
  move: { help: "move or rename. data: { from, to }", run: (a) => rackJson("POST", "move", { body: { root: a.root || "nexadrive", from: need(obj(a.data).from, "data.from"), to: need(obj(a.data).to, "data.to") } }) },
  delete: { help: "move data.path to the rack trash (C:\\NexaDrive-Trash)", run: (a) => rackJson("POST", "delete", { body: { root: a.root || "nexadrive", path: need(obj(a.data).path, "data.path") } }) },
}, false, { root: { type: "string", enum: ["nexadrive", "autel"] } });

// ── Bookkeeping customers (NexaBooks) ───────────────────────────────────────────────────────────────────────────
const booksView = areaTool("bookkeeping_view", "View bookkeeping customers", "NexaBooks customers (the bookkeeping service NexaVision sells): plans, people, banks, activity, support visits and monthly card billing.", {
  list: { help: "every bookkeeping customer with billing, and the plans", run: () => call(H(booksApi.GET), "GET", "/api/admin/books") },
  get: { help: "one customer in full (id)", run: (a) => call(H(booksApi.GET), "GET", "/api/admin/books", { query: { id: need(a.id, "the customer id") } }) },
  plan: { help: "one action plan (id = plan id)", run: (a) => call(H(booksApi.GET), "GET", "/api/admin/books", { query: { plan: need(a.id, "the plan id") } }) },
}, true);
const booksChange = areaTool("bookkeeping_change", "Manage bookkeeping customers", "Manages NexaBooks customers and their monthly billing. Billing actions move real money.", {
  create_personal: { help: "new personal customer. data = the new-customer form fields", run: (a) => call(H(booksApi.POST), "POST", "/api/admin/books", { body: { ...obj(a.data), action: "create-personal" } }) },
  update: { help: "data: { fields: {…} } for customer id", run: (a) => call(H(booksApi.POST), "POST", "/api/admin/books", { body: { action: "update", id: need(a.id, "the customer id"), fields: obj(a.data).fields || obj(a.data) } }) },
  add_member: { help: "add a person. data: { name, email, send? (email the invite, default true) }", run: (a) => call(H(booksApi.POST), "POST", "/api/admin/books", { body: { action: "add-member", id: a.id, ...obj(a.data) } }) },
  invite: { help: "(re)send the owner invite. data: { send? }", run: (a) => call(H(booksApi.POST), "POST", "/api/admin/books", { body: { action: "invite", id: a.id, ...obj(a.data) } }) },
  support_link: { help: "make a support-visit link. data: { reason }", run: (a) => call(H(booksApi.POST), "POST", "/api/admin/books", { body: { action: "support-link", id: a.id, ...obj(a.data) } }) },
  action_plan_save: { help: "data: { plan } for customer id", run: (a) => call(H(booksApi.POST), "POST", "/api/admin/books", { body: { action: "action-plan-save", id: a.id, plan: obj(a.data).plan } }) },
  plan_save: { help: "save a pricing plan. data: { plan }", run: (a) => call(H(booksApi.POST), "POST", "/api/admin/books", { body: { action: "plan-save", plan: obj(a.data).plan } }) },
  sync: { help: "sync customer id", run: (a) => call(H(booksApi.POST), "POST", "/api/admin/books", { body: { action: "sync", id: a.id } }) },
  billing_start: { help: "start monthly card billing. data: { first_charge? YYYY-MM-DD }", run: (a) => call(H(booksApi.POST), "POST", "/api/admin/books", { body: { action: "billing-start", id: a.id, ...obj(a.data) } }) },
  billing: { help: "data: { op: pause|resume|cancel|update, amount?, next_billing_date? }", run: (a) => call(H(booksApi.POST), "POST", "/api/admin/books", { body: { action: "billing", id: a.id, ...obj(a.data) } }) },
  close: { help: "CANCEL billing and close the customer. data: { confirm: true }", run: (a) => call(H(booksApi.POST), "POST", "/api/admin/books", { body: { action: "close", id: a.id, ...obj(a.data) } }) },
}, false);

// ── Mailbox settings ────────────────────────────────────────────────────────────────────────────────────────────
const mailboxSettings = areaTool("email_mailbox_settings", "Mailbox settings", "Adds, edits or removes NexaVision sending addresses in the admin inbox (Settings → Email Accounts). The address must also be set up for receiving on the mail provider to get mail.", {
  add: { help: "data: { email, display_name, color?, initials?, is_default? }", run: (a) => call(H(accountsApi.POST), "POST", "/api/admin/email-accounts", { body: { action: "create", account: obj(a.data) } }) },
  update: { help: "data: { email, display_name, color, initials, is_default } (send them all) for account id", run: (a) => call(H(accountsApi.POST), "POST", "/api/admin/email-accounts", { body: { action: "update", account: { ...obj(a.data), id: need(a.id, "the account id") } } }) },
  set_default: { help: "make account id the default sender", run: (a) => call(H(accountsApi.POST), "POST", "/api/admin/email-accounts", { body: { action: "set_default", account: { id: need(a.id, "the account id") } } }) },
  remove: { help: "remove account id from the inbox", run: (a) => call(H(accountsApi.POST), "POST", "/api/admin/email-accounts", { body: { action: "delete", account: { id: need(a.id, "the account id") } } }) },
}, false);

// ── Any table (look-ups the tools above don't cover) ────────────────────────────────────────────────────────────
const TABLES: Record<string, string> = {
  customers: "customers", proposals: "proposals", proposal_events: "proposal views/signing/payment events",
  shared_documents: "client documents", shared_document_views: "document views", client_questionnaires: "questionnaires",
  questionnaire_events: "questionnaire visit tracking", verification_requests: "ID checks", verification_documents: "ID upload metadata (no images)",
  nexaphone_orders: "store orders", nexaphone_leads: "store leads", nexavideo_users: "Nexa Video users", nexavideo_requests: "Nexa Video sign-up requests",
  nexavideo_releases: "Nexa Video app versions", vm_users: "cloud phone users", nexadrive_files: "NexaDrive files", nexadrive_backups: "rack backup runs",
  activity_log: "audit trail of admin actions", admin_notifications: "admin alerts", email_contacts: "address book", email_accounts: "mailboxes",
  email_messages: "every email (pick columns: bodies are large)", email_attachments: "email attachments", site_visits: "website visits", admin_users: "admin team and roles",
};
const records: Tool = {
  name: "records_query",
  title: "Look up any admin records",
  description: `Reads rows from any admin table, for questions the other tools don't cover (e.g. the activity log, website visits, proposal events). Secrets (password hashes, tokens) are hidden. Tables: ${Object.entries(TABLES).map(([k, v]) => `${k} (${v})`).join("; ")}.`,
  inputSchema: {
    type: "object",
    required: ["table"],
    properties: {
      table: { type: "string", enum: Object.keys(TABLES) },
      columns: { type: "string", description: "Comma list, default all (for email_messages leave out body_html)" },
      equals: { type: "object", description: "Exact matches, e.g. { \"status\": \"submitted\" }", additionalProperties: true },
      contains: { type: "object", description: "Text contains (case-insensitive), e.g. { \"title\": \"roof\" }", additionalProperties: true },
      since: { type: "string", description: "created_at on/after this date (YYYY-MM-DD or ISO)" },
      until: { type: "string", description: "created_at before this date" },
      order_by: { type: "string", description: "Column, default created_at" },
      ascending: { type: "boolean" },
      limit: { type: "integer", description: "Default 50, max 500" },
      count_only: { type: "boolean", description: "Just count the matching rows" },
    },
  },
  annotations: R,
  run: async (a) => {
    if (!TABLES[a.table]) throw new ToolError("Unknown table.");
    const cols = String(a.columns || "*").replace(/[^a-z0-9_,* ]/gi, "") || "*";
    let q: any = createAdminClient().from(a.table).select(a.count_only ? "id" : cols, a.count_only ? { count: "exact", head: true } : undefined);
    for (const [k, v] of Object.entries(obj(a.equals))) q = v === null ? q.is(k, null) : q.eq(k, v);
    for (const [k, v] of Object.entries(obj(a.contains))) q = q.ilike(k, `%${String(v).replace(/[%*]/g, "")}%`);
    const tcol = a.table === "admin_users" || a.table === "nexavideo_releases" ? null : "created_at";
    if (a.since && tcol) q = q.gte(tcol, a.since);
    if (a.until && tcol) q = q.lt(tcol, a.until);
    if (a.count_only) { const { count, error } = await q; if (error) throw new ToolError(error.message); return `${count} row(s).`; }
    const order = a.order_by || tcol;
    if (order) q = q.order(order, { ascending: !!a.ascending });
    const { data, error } = await q.limit(clamp(a.limit, 50, 500));
    if (error) throw new ToolError(error.message);
    return scrub(data || []);
  },
};

export const ADMIN_TOOLS: Tool[] = [
  overview, alerts, customersFind, customerProfile, customerSave,
  proposalsView, proposalsChange, invoicesView, invoicesChange,
  documentsView, documentsChange, questionnairesView, questionnairesChange,
  verifyView, verifyChange, storeView, storeChange, analytics,
  videoView, videoChange, vmView, vmChange, driveView, driveChange,
  devicesView, devicesChange, rackView, rackChange, booksView, booksChange, mailboxSettings, records,
];
