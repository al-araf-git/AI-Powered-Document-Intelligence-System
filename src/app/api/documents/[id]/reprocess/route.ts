import { one } from "@/lib/db";
import { requeue } from "@/lib/documents";
import { assertUuid, HttpError, json, requireUser, route } from "@/lib/http";

export const POST = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  await requireUser(req);
  const id = assertUuid((await params).id);
  const doc = await one("SELECT status FROM documents WHERE id = $1", [id]);
  if (!doc) throw new HttpError(404, "Document not found");
  if (!(await requeue(id))) throw new HttpError(409, "Document is currently being processed");
  return json({ ok: true, status: "queued" }, 202);
});
