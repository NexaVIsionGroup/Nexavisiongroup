import { NextRequest, NextResponse } from "next/server";
import { deleteFile, listBackups, listFolder, uploadFile } from "@/lib/nexadrive";
import { requireDevice } from "@/lib/driveDevice";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Device-token gated twin of /api/admin/nexadrive (no login; see @/lib/driveDevice).
// GET    ?folder=/x     folder contents + recent backups
// POST   multipart: folder, file (<= 4 MB)
// DELETE ?id=<uuid>     hide a file (backup pieces protected)
const deny = () => NextResponse.json({ error: "This device isn't registered." }, { status: 401 });

export async function GET(req: NextRequest) {
  if (!(await requireDevice(req))) return deny();
  try {
    const folder = req.nextUrl.searchParams.get("folder") || "/";
    const [contents, backups] = await Promise.all([listFolder(folder), listBackups(30)]);
    return NextResponse.json({ ...contents, backups }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await requireDevice(req))) return deny();
  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return NextResponse.json({ error: "Choose a file first." }, { status: 400 });
    const folder = String(form.get("folder") || "/");
    if (/^\/Backups(\/|$)/i.test(folder)) return NextResponse.json({ error: "The Backups folder is filled automatically." }, { status: 400 });
    const id = await uploadFile(folder, file, "device");
    return NextResponse.json({ ok: true, id });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Upload failed" }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!(await requireDevice(req))) return deny();
  try {
    const id = req.nextUrl.searchParams.get("id") || "";
    if (!/^[0-9a-f-]{36}$/.test(id)) return NextResponse.json({ error: "bad id" }, { status: 400 });
    await deleteFile(id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 400 });
  }
}
