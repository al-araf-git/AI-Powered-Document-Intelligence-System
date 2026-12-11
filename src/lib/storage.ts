import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

export function uploadDir() {
  return path.resolve(process.env.UPLOAD_DIR ?? "./storage/uploads");
}

/** files are stored under a random name; the original name only lives in the database */
export async function saveUpload(data: Buffer, ext: string) {
  const dir = uploadDir();
  const sub = new Date().toISOString().slice(0, 7); // YYYY-MM, keeps directories small
  await fs.mkdir(path.join(dir, sub), { recursive: true });
  const name = `${crypto.randomUUID()}.${ext}`;
  const rel = path.join(sub, name);
  await fs.writeFile(path.join(dir, rel), data, { mode: 0o640 });
  return rel;
}

export function resolveStored(rel: string) {
  const dir = uploadDir();
  const full = path.resolve(dir, rel);
  if (!full.startsWith(dir + path.sep)) throw new Error("Invalid storage path");
  return full;
}

export async function removeStored(rel: string) {
  await fs.rm(resolveStored(rel), { force: true });
}

export function sha256(data: Buffer) {
  return crypto.createHash("sha256").update(data).digest("hex");
}
