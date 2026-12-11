import type { PoolClient } from "pg";
import { one, query, tx } from "./db";
import type { Confidence, InvoiceDraft, InvoiceFields, Issue } from "./types";
import { validateInvoice, needsReview, type DuplicateHit } from "./validate";

type Queryable = Pick<PoolClient, "query">;

/**
 * Looks for the same invoice stored earlier: in an older document, or earlier
 * in the same document (a batch PDF that contains an invoice twice). Only
 * earlier copies count, so the original never gets flagged because of a
 * later re-upload. Oldest match first.
 */
export async function findDuplicates(
  db: Queryable,
  f: InvoiceFields,
  self: { documentId: string; seq: number; excludeId?: string | null },
): Promise<DuplicateHit[]> {
  const hits: DuplicateHit[] = [];
  const seen = new Set<string>();
  const earlier = `(
      (i.document_id = $1 AND i.seq < $2)
      OR (i.document_id <> $1 AND d.created_at < (SELECT created_at FROM documents WHERE id = $1)))
    AND ($3::uuid IS NULL OR i.id <> $3)`;
  const base = [self.documentId, self.seq, self.excludeId ?? null];

  if (f.invoice_number) {
    const { rows } = await db.query(
      `SELECT i.id, d.id AS document_id, d.original_name
         FROM invoices i JOIN documents d ON d.id = i.document_id
        WHERE ${earlier}
          AND lower(i.invoice_number) = lower($4)
          AND (i.supplier_name IS NULL OR $5::text IS NULL OR similarity(lower(i.supplier_name), lower($5)) > 0.5)
        ORDER BY d.created_at, i.seq
        LIMIT 10`,
      [...base, f.invoice_number, f.supplier_name],
    );
    for (const r of rows) {
      seen.add(r.id);
      hits.push({ invoiceId: r.id, documentId: r.document_id, documentName: r.original_name, reason: "number" });
    }
  }

  if (f.supplier_name && f.invoice_date && f.total !== null) {
    const { rows } = await db.query(
      `SELECT i.id, d.id AS document_id, d.original_name
         FROM invoices i JOIN documents d ON d.id = i.document_id
        WHERE ${earlier}
          AND i.invoice_date = $4 AND i.total = $5
          AND similarity(lower(i.supplier_name), lower($6)) > 0.5
        ORDER BY d.created_at, i.seq
        LIMIT 10`,
      [...base, f.invoice_date, f.total, f.supplier_name],
    );
    for (const r of rows) {
      if (!seen.has(r.id)) {
        hits.push({ invoiceId: r.id, documentId: r.document_id, documentName: r.original_name, reason: "content" });
      }
    }
  }
  return hits;
}

async function writeIssues(db: Queryable, invoiceId: string, issues: Issue[]) {
  await db.query("DELETE FROM validation_issues WHERE invoice_id = $1", [invoiceId]);
  if (!issues.length) return;
  await db.query(
    `INSERT INTO validation_issues (invoice_id, code, field, severity, message, related_invoice_id)
     SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::uuid[])`,
    [
      invoiceId,
      issues.map((i) => i.code),
      issues.map((i) => i.field),
      issues.map((i) => i.severity),
      issues.map((i) => i.message),
      issues.map((i) => i.relatedInvoiceId ?? null),
    ],
  );
}

export async function insertInvoice(db: Queryable, documentId: string, seq: number, draft: InvoiceDraft) {
  const duplicates = await findDuplicates(db, draft, { documentId, seq });
  const issues = validateInvoice(draft, draft.confidence, { duplicates });
  const status = needsReview(issues) ? "needs_review" : "valid";

  const { rows } = await db.query(
    `INSERT INTO invoices (document_id, seq, page_from, page_to, invoice_number, invoice_date, supplier_name,
                           customer_name, subtotal, tax, total, currency, line_items, confidence, extractor, status, raw)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING id`,
    [
      documentId,
      seq,
      draft.page_from,
      draft.page_to,
      draft.invoice_number,
      draft.invoice_date,
      draft.supplier_name,
      draft.customer_name,
      draft.subtotal,
      draft.tax,
      draft.total,
      draft.currency,
      JSON.stringify(draft.line_items),
      JSON.stringify(draft.confidence),
      draft.extractor,
      status,
      draft.raw === undefined ? null : JSON.stringify(draft.raw),
    ],
  );
  const id = rows[0].id as string;
  await writeIssues(db, id, issues);
  return { id, issues, status };
}

export type InvoiceRow = InvoiceFields & {
  id: string;
  seq: number;
  document_id: string;
  status: string;
  confidence: Confidence;
  extractor: string;
};

export async function getInvoice(id: string) {
  return one<InvoiceRow>("SELECT * FROM invoices WHERE id = $1", [id]);
}

/** re-runs validation after a correction; a reviewed invoice stays reviewed unless new errors show up */
export async function revalidate(db: Queryable, id: string, opts: { markReviewed?: boolean; userId?: string } = {}) {
  const { rows } = await db.query("SELECT * FROM invoices WHERE id = $1", [id]);
  const inv = rows[0] as InvoiceRow | undefined;
  if (!inv) return null;

  const duplicates = await findDuplicates(db, inv, { documentId: inv.document_id, seq: inv.seq, excludeId: id });
  const issues = validateInvoice(inv, inv.confidence, { duplicates });
  await writeIssues(db, id, issues);

  let status = needsReview(issues) ? "needs_review" : "valid";
  if (opts.markReviewed) status = "reviewed";

  await db.query(
    `UPDATE invoices SET status = $2, updated_at = now(),
            reviewed_by = CASE WHEN $2 = 'reviewed' THEN $3::uuid ELSE reviewed_by END,
            reviewed_at = CASE WHEN $2 = 'reviewed' THEN now() ELSE reviewed_at END
      WHERE id = $1`,
    [id, status, opts.userId ?? null],
  );
  await refreshDocumentStatus(db, inv.document_id);
  return { status, issues };
}

export async function refreshDocumentStatus(db: Queryable, documentId: string) {
  await db.query(
    `UPDATE documents d SET status = CASE
        WHEN EXISTS (SELECT 1 FROM invoices i WHERE i.document_id = d.id AND i.status = 'needs_review') THEN 'needs_review'
        WHEN NOT EXISTS (SELECT 1 FROM invoices i WHERE i.document_id = d.id) THEN 'needs_review'
        ELSE 'processed' END,
        updated_at = now()
      WHERE d.id = $1 AND d.status IN ('processed', 'needs_review')`,
    [documentId],
  );
}

export const EDITABLE_FIELDS = [
  "invoice_number",
  "invoice_date",
  "supplier_name",
  "customer_name",
  "subtotal",
  "tax",
  "total",
  "currency",
  "line_items",
] as const;

export async function applyCorrections(
  id: string,
  changes: Partial<InvoiceFields>,
  userId: string,
  markReviewed: boolean,
) {
  return tx(async (db) => {
    const { rows } = await db.query("SELECT * FROM invoices WHERE id = $1 FOR UPDATE", [id]);
    const inv = rows[0] as InvoiceRow | undefined;
    if (!inv) return null;

    const confidence = { ...inv.confidence };
    for (const field of EDITABLE_FIELDS) {
      if (!(field in changes)) continue;
      const next = changes[field] ?? null;
      const prev = inv[field] ?? null;
      if (JSON.stringify(prev) === JSON.stringify(next)) continue;

      const value = field === "line_items" ? JSON.stringify(next ?? []) : next;
      await db.query(`UPDATE invoices SET ${field} = $2 WHERE id = $1`, [id, value]);
      await db.query(
        "INSERT INTO corrections (invoice_id, field, old_value, new_value, corrected_by) VALUES ($1,$2,$3,$4,$5)",
        [id, field, JSON.stringify(prev), JSON.stringify(next), userId],
      );
      // a value typed by a person is treated as certain
      confidence[field] = 1;
    }
    await db.query("UPDATE invoices SET confidence = $2 WHERE id = $1", [id, JSON.stringify(confidence)]);
    return revalidate(db, id, { markReviewed, userId });
  });
}

export async function listIssues(invoiceIds: string[]) {
  if (!invoiceIds.length) return [];
  return query("SELECT * FROM validation_issues WHERE invoice_id = ANY($1) ORDER BY severity, id", [invoiceIds]);
}
