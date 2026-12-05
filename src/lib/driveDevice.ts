import crypto from "crypto";
import type { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";

// Device-registered access to Nexa Drive — no login. A device holds a secret
// token (placed on the device, never in the public APK). The server keeps the
// sha256 of each registered token as a marker object in the private Storage
// bucket `admin-config` under `nexadrive-devices/`. Revoke a device by deleting
// its marker. Validation uses list() (not CDN-cached), never a download.
const BUCKET = "admin-config";
const PREFIX = "nexadrive-devices";
const sb = () => createAdminClient().storage.from(BUCKET);
const sha = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

export async function registerDevice(label: string): Promise<string> {
  const token = crypto.randomBytes(24).toString("base64url");
  await createAdminClient().storage.createBucket(BUCKET, { public: false }).catch(() => {});
  const { error } = await sb().upload(
    `${PREFIX}/${sha(token)}`,
    Buffer.from(JSON.stringify({ label, createdAt: Date.now() })),
    { upsert: true, contentType: "application/json", cacheControl: "0" }
  );
  if (error) throw new Error(error.message);
  return token;
}

export async function revokeDevice(token: string): Promise<void> {
  await sb().remove([`${PREFIX}/${sha(token)}`]);
}

export async function isValidDeviceToken(token: string | null | undefined): Promise<boolean> {
  if (!token) return false;
  const h = sha(token);
  const { data } = await sb().list(PREFIX, { limit: 1000 });
  return !!(data || []).some((f) => f.name === h);
}

export function deviceTokenFromReq(req: NextRequest): string | null {
  const c = req.cookies.get("nexa_device")?.value;
  if (c) return c;
  const a = req.headers.get("authorization") || "";
  return a.startsWith("Bearer ") ? a.slice(7) : null;
}

export async function requireDevice(req: NextRequest): Promise<boolean> {
  return isValidDeviceToken(deviceTokenFromReq(req));
}
