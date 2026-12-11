import { one } from "@/lib/db";
import { assertUuid, HttpError, json, requireUser, route } from "@/lib/http";

// cheap endpoint for polling while a document is processing
export const GET = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  await requireUser(req);
  const id = assertUuid((await params).id);
  const row = await one(
    `SELECT d.id, d.status, d.progress, d.error, d.page_count, d.processing_ms, d.updated_at, d.duplicate_of,
            (SELECT count(DISTINCT v.invoice_id)::int FROM validation_issues v JOIN invoices i ON i.id = v.invoice_id
              WHERE i.document_id = d.id AND v.code = 'duplicate') AS duplicate_count,
            (SELECT message FROM processing_events e WHERE e.document_id = d.id ORDER BY id DESC LIMIT 1) AS last_event
       FROM documents d WHERE d.id = $1`,
    [id],
  );
  if (!row) throw new HttpError(404, "Document not found");
  return json(row);
});
