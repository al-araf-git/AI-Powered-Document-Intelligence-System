import { query, tx } from "./db";
import { detectFile } from "./pipeline/detect";
import { saveUpload, sha256 } from "./storage";
import { enqueue } from "./queue";

export const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB ?? 50);
export const MAX_FILES = Number(process.env.MAX_FILES_PER_UPLOAD ?? 20);

export type UploadResult =
  | { ok: true; id: string; name: string; kind: string; duplicateOf: string | null }
  | { ok: false; name: string; error: string };

export async function storeUpload(name: string, data: Buffer, userId: string): Promise<UploadResult> {
  const safeName = name.replace(/[\u0000-\u001f/\\]/g, "_").slice(0, 200) || "upload";

  if (data.length === 0) return { ok: false, name: safeName, error: "File is empty" };
  if (data.length > MAX_UPLOAD_MB * 1024 * 1024) {
    return { ok: false, name: safeName, error: `File is larger than ${MAX_UPLOAD_MB} MB` };
  }

  const detected = detectFile(safeName, data.subarray(0, 4096));
  if (!detected) {
    return {
      ok: false,
      name: safeName,
      error: "Unsupported or unrecognised file. Allowed: PDF, JPG, PNG, TIFF, XLSX, XLS, CSV",
    };
  }

  const hash = sha256(data);
  const [existing] = await query<{ id: string; original_name: string }>(
    "SELECT id, original_name FROM documents WHERE sha256 = $1 ORDER BY created_at LIMIT 1",
    [hash],
  );

  const storedPath = await saveUpload(data, detected.ext);
  const id = await tx(async (db) => {
    const { rows } = await db.query(
      `INSERT INTO documents (original_name, stored_path, mime_type, file_kind, size_bytes, sha256, uploaded_by, duplicate_of)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [safeName, storedPath, detected.mime, detected.kind, data.length, hash, userId, existing?.id ?? null],
    );
    const docId = rows[0].id as string;
    await db.query(
      "INSERT INTO processing_events (document_id, stage, level, message) VALUES ($1, 'upload', $2, $3)",
      [
        docId,
        existing ? "warn" : "info",
        existing
          ? `Uploaded. Identical file was already uploaded as "${existing.original_name}"`
          : `Uploaded ${(data.length / 1024).toFixed(0)} KB, queued for processing`,
      ],
    );
    await enqueue(docId, db);
    return docId;
  });

  return { ok: true, id, name: safeName, kind: detected.kind, duplicateOf: existing?.id ?? null };
}

export async function requeue(documentId: string) {
  return tx(async (db) => {
    const { rowCount } = await db.query(
      `UPDATE documents SET status = 'queued', progress = 0, error = NULL, updated_at = now()
        WHERE id = $1 AND status <> 'processing'`,
      [documentId],
    );
    if (!rowCount) return false;
    await db.query("UPDATE jobs SET status = 'failed', finished_at = now() WHERE document_id = $1 AND status = 'queued'", [
      documentId,
    ]);
    await enqueue(documentId, db);
    await db.query(
      "INSERT INTO processing_events (document_id, stage, message) VALUES ($1, 'reprocess', 'Queued for reprocessing')",
      [documentId],
    );
    return true;
  });
}

export type ListFilters = {
  q?: string;
  status?: string;
  kind?: string;
  duplicates?: boolean;
  supplier?: string;
  from?: string;
  to?: string;
  minTotal?: number;
  maxTotal?: number;
  page?: number;
  limit?: number;
};

export async function listDocuments(f: ListFilters) {
  const where: string[] = [];
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (f.status) where.push(`d.status = ${p(f.status)}`);
  if (f.kind) where.push(`d.file_kind = ${p(f.kind)}`);
  if (f.duplicates) {
    where.push(`(d.duplicate_of IS NOT NULL OR EXISTS (SELECT 1 FROM validation_issues v JOIN invoices i ON i.id = v.invoice_id
                  WHERE i.document_id = d.id AND v.code = 'duplicate'))`);
  }

  const inv: string[] = [];
  if (f.supplier) inv.push(`i.supplier_name ILIKE ${p(`%${f.supplier}%`)}`);
  if (f.from) inv.push(`i.invoice_date >= ${p(f.from)}`);
  if (f.to) inv.push(`i.invoice_date <= ${p(f.to)}`);
  if (f.minTotal !== undefined) inv.push(`i.total >= ${p(f.minTotal)}`);
  if (f.maxTotal !== undefined) inv.push(`i.total <= ${p(f.maxTotal)}`);
  if (inv.length) where.push(`EXISTS (SELECT 1 FROM invoices i WHERE i.document_id = d.id AND ${inv.join(" AND ")})`);

  if (f.q) {
    const like = p(`%${f.q}%`);
    const tsq = p(f.q);
    where.push(`(
      d.original_name ILIKE ${like}
      OR EXISTS (SELECT 1 FROM invoices i WHERE i.document_id = d.id
                 AND (i.search @@ plainto_tsquery('simple', ${tsq}) OR i.invoice_number ILIKE ${like} OR i.supplier_name ILIKE ${like}))
      OR EXISTS (SELECT 1 FROM document_pages pg WHERE pg.document_id = d.id AND pg.tsv @@ websearch_to_tsquery('english', ${tsq}))
    )`);
  }

  const limit = Math.min(Math.max(f.limit ?? 25, 1), 100);
  const offset = (Math.max(f.page ?? 1, 1) - 1) * limit;

  const rows = await query(
    `SELECT d.id, d.original_name, d.file_kind, d.size_bytes, d.status, d.progress, d.page_count, d.error,
            d.created_at, d.processed_at, d.processing_ms, u.name AS uploaded_by_name,
            (SELECT count(*)::int FROM invoices i WHERE i.document_id = d.id) AS invoice_count,
            (SELECT count(*)::int FROM invoices i WHERE i.document_id = d.id AND i.status = 'needs_review') AS review_count,
            (SELECT count(*)::int FROM validation_issues v JOIN invoices i ON i.id = v.invoice_id
              WHERE i.document_id = d.id AND v.severity = 'error') AS error_count,
            d.duplicate_of, (SELECT count(DISTINCT v.invoice_id)::int FROM validation_issues v JOIN invoices i ON i.id = v.invoice_id
              WHERE i.document_id = d.id AND v.code = 'duplicate') AS duplicate_count,
            count(*) OVER()::int AS total_count
       FROM documents d
       LEFT JOIN users u ON u.id = d.uploaded_by
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY d.created_at DESC
      LIMIT ${limit} OFFSET ${offset}`,
    params,
  );

  const total = (rows[0]?.total_count as number | undefined) ?? 0;
  return { items: rows.map(({ total_count: _t, ...r }) => r), total, page: f.page ?? 1, limit };
}
