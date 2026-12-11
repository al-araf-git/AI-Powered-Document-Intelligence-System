import fs from "node:fs/promises";
import { one } from "@/lib/db";
import { assertUuid, HttpError, requireUser, route } from "@/lib/http";
import { resolveStored } from "@/lib/storage";

export const runtime = "nodejs";

export const GET = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  await requireUser(req);
  const id = assertUuid((await params).id);
  const doc = await one<{ stored_path: string; mime_type: string; original_name: string; file_kind: string }>(
    "SELECT stored_path, mime_type, original_name, file_kind FROM documents WHERE id = $1",
    [id],
  );
  if (!doc) throw new HttpError(404, "Document not found");

  const data = await fs.readFile(resolveStored(doc.stored_path)).catch(() => null);
  if (!data) throw new HttpError(410, "Stored file is missing");

  const inline = doc.file_kind === "pdf" || (doc.file_kind === "image" && doc.mime_type !== "image/tiff");
  const asciiName = doc.original_name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": doc.mime_type,
      "Content-Length": String(data.length),
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(doc.original_name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=300",
    },
  });
});
