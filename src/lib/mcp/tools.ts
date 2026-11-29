import { EMAIL_TOOLS } from "@/lib/mcp/tools-email";
import { ADMIN_TOOLS } from "@/lib/mcp/tools-admin";

export type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run: (args: any, ctx: { admin: string }) => Promise<unknown>;
};

export const INSTRUCTIONS = [
  "Tools for the NexaVision Group admin app (nexavisiongroup.com/admin), the owner's own business back office.",
  "Email: every NexaVision mailbox; list, search, read, send, reply, draft, file and clean up.",
  "Business: customers, proposals/contracts, invoices (paid through the JHPS pay system), shared client documents, client questionnaires, ID verification, the Nexa Pro phone store, Nexa Video and cloud-phone users, NexaDrive files, the shop's synced rack folder C:\\NexaDrive (Autel scan reports, Downloads, Reports), the rack phones, NexaBooks bookkeeping customers, alerts, website analytics, and a read-only look-up of any admin table.",
  "'_view' tools only look; '_change' tools and email_send/reply do real things (send email, move money, wipe phones). Before anything that sends, charges, wipes or deletes, say exactly what will happen and get the user's yes.",
  "Answer in short, plain sentences. Times are US Eastern.",
].join(" ");

export const TOOLS: Tool[] = [...EMAIL_TOOLS, ...ADMIN_TOOLS];
