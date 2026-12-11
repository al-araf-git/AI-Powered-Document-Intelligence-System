import { one, query } from "@/lib/db";
import { json, requireUser, route } from "@/lib/http";
import { extractorMode } from "@/lib/pipeline/extract";

export const GET = route(async (req) => {
  await requireUser(req);
  const [docs, invoices, issues, recent, kinds] = await Promise.all([
    one(`SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status IN ('queued','processing'))::int AS in_progress,
                count(*) FILTER (WHERE status = 'processed')::int AS processed,
                count(*) FILTER (WHERE status = 'needs_review')::int AS needs_review,
                count(*) FILTER (WHERE status = 'failed')::int AS failed,
                round(avg(processing_ms) FILTER (WHERE processing_ms IS NOT NULL))::int AS avg_ms,
                coalesce(sum(page_count), 0)::int AS pages
           FROM documents`),
    one(`SELECT count(*)::int AS total,
                count(*) FILTER (WHERE status = 'needs_review')::int AS needs_review,
                count(*) FILTER (WHERE status = 'reviewed')::int AS reviewed,
                count(*) FILTER (WHERE status <> 'reviewed' AND EXISTS (
                  SELECT 1 FROM validation_issues v WHERE v.invoice_id = invoices.id AND v.code = 'duplicate'))::int AS duplicates
           FROM invoices`),
    query(`SELECT code, count(*)::int AS n FROM validation_issues GROUP BY code ORDER BY n DESC LIMIT 8`),
    query(`SELECT d.id, d.original_name, d.file_kind, d.status, d.progress, d.created_at, d.duplicate_of,
                  (SELECT count(DISTINCT v.invoice_id)::int FROM validation_issues v JOIN invoices i ON i.id = v.invoice_id
              WHERE i.document_id = d.id AND v.code = 'duplicate') AS duplicate_count,
                  (SELECT count(*)::int FROM invoices i WHERE i.document_id = d.id) AS invoice_count
             FROM documents d ORDER BY d.created_at DESC LIMIT 8`),
    query(`SELECT file_kind, count(*)::int AS n FROM documents GROUP BY file_kind`),
  ]);
  return json({ documents: docs, invoices, issues, recent, kinds, extractor: extractorMode() });
});
