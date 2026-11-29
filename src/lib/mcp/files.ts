import { htmlToText, cut } from "@/lib/mcp/call";

/**
 * Turns a file into what Claude can use: pictures as image blocks, PDFs as their text plus the PDF itself,
 * text/CSV/HTML as text, anything else as the file. Shared by email attachments and rack folders.
 * Files over ~3 MB are not attached as data (the answer must stay under Vercel's response limit).
 */
const MAX_BLOB = 3_000_000;

export async function fileToContent(buf: Buffer, name: string, contentType: string, head: string, maxChars = 60000) {
  const isPdf = /pdf/i.test(contentType) || /\.pdf$/i.test(name);
  const type = isPdf ? "application/pdf" : (contentType.split(";")[0].toLowerCase() || "application/octet-stream");
  const blob = (uri: string) => ({ type: "resource", resource: { uri, mimeType: type, blob: buf.toString("base64") } });
  const uri = `nexavision://file/${encodeURIComponent(name)}`;
  const tooBig = buf.length > MAX_BLOB ? `\n(The file is ${Math.round(buf.length / 1048576)} MB, too big to attach here; use the link or open it on the rack.)` : "";

  if (type.startsWith("image/")) {
    if (tooBig) return `${head}${tooBig}`;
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
    const body = text ? `Text of the PDF:\n${cut(text, maxChars)}` : "This PDF has no text layer (probably a scan).";
    return { content: [{ type: "text", text: `${head}\n\n${body}${tooBig}` }, ...(tooBig ? [] : [blob(uri)])] };
  }
  if (/^text\/|json|xml|csv|javascript/.test(type) || /\.(txt|csv|json|xml|html?|md|log|ini|cfg)$/i.test(name)) {
    const t = buf.toString("utf8");
    return `${head}\n\n${cut(/html/.test(type) || /\.html?$/i.test(name) ? htmlToText(t) : t, maxChars)}`;
  }
  return { content: [{ type: "text", text: `${head}\n\nThis file type can't be shown as text${tooBig ? "." : "; it is attached below."}${tooBig}` }, ...(tooBig ? [] : [blob(uri)])] };
}

export const kb = (n: number) => `${Math.max(1, Math.round(n / 1024))} KB`;
