// Register a Nexa Drive device: mints a secret token, stores sha256 marker in the
// private admin-config bucket under nexadrive-devices/, prints the raw token once.
// Usage: node scripts/register-drive-device.mjs "<label>"
import { createClient } from "@supabase/supabase-js";
import crypto from "crypto";
import fs from "fs";

const env = Object.fromEntries(
  fs.readFileSync(new URL("../.env.local", import.meta.url), "utf8")
    .split(/\r?\n/).filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1)]; })
);

const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error("missing supabase env"); process.exit(1); }

const label = process.argv[2] || "device";
const token = crypto.randomBytes(24).toString("base64url");
const sha = crypto.createHash("sha256").update(token).digest("hex");

const sb = createClient(url, key);
await sb.storage.createBucket("admin-config", { public: false }).catch(() => {});
const { error } = await sb.storage.from("admin-config").upload(
  `nexadrive-devices/${sha}`,
  Buffer.from(JSON.stringify({ label, createdAt: Date.now() })),
  { upsert: true, contentType: "application/json", cacheControl: "0" }
);
if (error) { console.error("upload failed:", error.message); process.exit(1); }
console.log("DEVICE_LABEL=" + label);
console.log("DEVICE_TOKEN=" + token);
