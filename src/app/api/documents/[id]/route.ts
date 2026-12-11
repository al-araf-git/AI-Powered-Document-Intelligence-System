import { one, query } from "@/lib/db";
import { assertUuid, HttpError, json, requireUser, route } from "@/lib/http";
import { removeStored } from "@/lib/storage";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route<Ctx>(async (req, { params }) => {
  await requireUser(req);
  const id = assertUuid((await params).id);

  const doc = await one(
    `SELECT d.*, u.name AS uploaded_by_name, o.original_name AS duplicate_of_name, o.created_at AS duplicate_of_created_at
       FROM documents d
       LEFT JOIN users u ON u.id = d.uploaded_by
       LEFT JOIN documents o ON o.id = d.duplicate_of
      WHERE d.id = $1`,
    [id],
  );
  if (!doc) throw new HttpError(404, "Document not found");
  delete doc.stored_path;

  const [invoices, issues, events, jobs, pageStats] = await Promise.all([
    query("SELECT * FROM invoices WHERE document_id = $1 ORDER BY seq", [id]),
    query(
      `SELECT v.*, r.document_id AS related_document_id, rd.original_name AS related_document_name
         FROM validation_issues v
         JOIN invoices i ON i.id = v.invoice_id
         LEFT JOIN invoices r ON r.id = v.related_invoice_id
         LEFT JOIN documents rd ON rd.id = r.document_id
        WHERE i.document_id = $1 ORDER BY v.severity, (v.code = 'duplicate') DESC, v.id`,
      [id],
    ),
    query("SELECT * FROM processing_events WHERE document_id = $1 ORDER BY id DESC LIMIT 200", [id]),
    query(
      "SELECT id, status, attempts, max_attempts, last_error, created_at, finished_at FROM jobs WHERE document_id = $1 ORDER BY id DESC",
      [id],
    ),
    one(
      `SELECT count(*)::int AS pages,
              count(*) FILTER (WHERE method = 'ocr')::int AS ocr_pages,
              round(avg(ocr_confidence)::numeric, 1)::float AS avg_ocr_confidence
         FROM document_pages WHERE document_id = $1`,
      [id],
    ),
  ]);

  return json({
    document: doc,
    invoices: invoices.map((inv) => ({ ...inv, raw: undefined, issues: issues.filter((i) => i.invoice_id === inv.id) })),
    events,
    jobs,
    pageStats,
  });
});

export const DELETE = route<Ctx>(async (req, { params }) => {
  const user = await requireUser(req);
  const id = assertUuid((await params).id);
  const doc = await one<{ stored_path: string; uploaded_by: string | null; status: string }>(
    "SELECT stored_path, uploaded_by, status FROM documents WHERE id = $1",
    [id],
  );
  if (!doc) throw new HttpError(404, "Document not found");
  if (user.role !== "admin" && doc.uploaded_by !== user.id) {
    throw new HttpError(403, "Only the uploader or an admin can delete this document");
  }
  if (doc.status === "processing") throw new HttpError(409, "Document is being processed, try again when it finishes");

  await query("DELETE FROM documents WHERE id = $1", [id]);
  await removeStored(doc.stored_path).catch(() => {});
  return json({ ok: true });
});
