import { z } from "zod";
import { HttpError, json, requireUser, route } from "@/lib/http";
import { listDocuments, MAX_FILES, MAX_UPLOAD_MB, storeUpload, type UploadResult } from "@/lib/documents";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  const user = await requireUser(req);

  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_FILES * MAX_UPLOAD_MB * 1024 * 1024) throw new HttpError(413, "Upload is too large");

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new HttpError(400, "Expected a multipart/form-data body with one or more `files`");
  }
  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  if (!files.length) throw new HttpError(400, "No files were attached");
  if (files.length > MAX_FILES) throw new HttpError(400, `You can upload at most ${MAX_FILES} files at a time`);

  const results: UploadResult[] = [];
  for (const file of files) {
    results.push(await storeUpload(file.name, Buffer.from(await file.arrayBuffer()), user.id));
  }

  const accepted = results.filter((r) => r.ok).length;
  return json({ accepted, rejected: results.length - accepted, results }, accepted ? 202 : 400);
});

const Filters = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(["queued", "processing", "processed", "needs_review", "failed"]).optional(),
  kind: z.enum(["pdf", "image", "spreadsheet", "csv"]).optional(),
  duplicates: z
    .enum(["1", "true"])
    .transform(() => true)
    .optional(),
  supplier: z.string().trim().max(200).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  minTotal: z.coerce.number().optional(),
  maxTotal: z.coerce.number().optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const GET = route(async (req) => {
  await requireUser(req);
  const raw = Object.fromEntries([...req.nextUrl.searchParams].filter(([, v]) => v !== ""));
  return json(await listDocuments(Filters.parse(raw)));
});
