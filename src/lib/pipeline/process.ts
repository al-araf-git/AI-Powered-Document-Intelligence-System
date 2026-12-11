import fs from "node:fs/promises";
import { one, pool, query, tx } from "../db";
import { resolveStored } from "../storage";
import { extractPdf, type ExtractedPage } from "./pdf";
import { imagePageCount, ocrImage } from "./ocr";
import { parseSpreadsheet } from "./spreadsheet";
import { segmentPages } from "./segment";
import { extractInvoice, extractorMode } from "./extract";
import { mapLimit } from "./exec";
import { insertInvoice } from "../invoices";
import { chunkText, embed } from "../embed";
import type { InvoiceDraft } from "../types";

export class PipelineError extends Error {
  constructor(message: string, public retryable = false) {
    super(message);
  }
}

type Doc = { id: string; original_name: string; stored_path: string; file_kind: string; mime_type: string };

async function event(documentId: string, stage: string, message: string, durationMs?: number, level = "info") {
  await query(
    "INSERT INTO processing_events (document_id, stage, level, message, duration_ms) VALUES ($1,$2,$3,$4,$5)",
    [documentId, stage, level, message, durationMs ?? null],
  );
}

async function progress(documentId: string, pct: number) {
  await query("UPDATE documents SET progress = $2, updated_at = now() WHERE id = $1", [documentId, Math.round(pct)]);
}

async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const t = Date.now();
  const r = await fn();
  return [r, Date.now() - t];
}

async function readPages(doc: Doc, data: Buffer): Promise<{ pages: ExtractedPage[]; structured: InvoiceDraft[] }> {
  const file = resolveStored(doc.stored_path);

  if (doc.file_kind === "pdf") {
    try {
      const pages = await extractPdf(file, (done, total) => progress(doc.id, 5 + (done / total) * 55));
      return { pages, structured: [] };
    } catch (err) {
      const msg = (err as Error).message;
      if (/ENOENT|spawn/.test(msg)) throw new PipelineError(`PDF tools not available: ${msg}`, true);
      const detail = msg.trim().split("\n").filter(Boolean).pop() ?? "";
      throw new PipelineError(`Could not read PDF - the file is damaged, encrypted or not a real PDF (${detail.slice(0, 120)})`);
    }
  }

  if (doc.file_kind === "image") {
    let count: number;
    try {
      count = await imagePageCount(data);
    } catch (err) {
      throw new PipelineError(`Image could not be decoded - file may be corrupted: ${(err as Error).message}`);
    }
    const pages: ExtractedPage[] = [];
    for (let i = 0; i < count; i++) {
      const ocr = await ocrImage(data, i);
      pages.push({ pageNo: i + 1, content: ocr.text, method: "ocr", ocrConfidence: ocr.confidence });
      await progress(doc.id, 5 + ((i + 1) / count) * 55);
    }
    return { pages, structured: [] };
  }

  try {
    const { pages, invoices } = parseSpreadsheet(data, doc.file_kind === "csv");
    return { pages, structured: invoices };
  } catch (err) {
    throw new PipelineError((err as Error).message);
  }
}

export async function processDocument(documentId: string) {
  const doc = await one<Doc>("SELECT * FROM documents WHERE id = $1", [documentId]);
  if (!doc) throw new PipelineError("Document no longer exists");

  const started = Date.now();
  await query(
    "UPDATE documents SET status = 'processing', progress = 2, error = NULL, updated_at = now() WHERE id = $1",
    [documentId],
  );
  // reprocessing starts from a clean slate; history (processing_events, corrections) is kept
  await tx(async (db) => {
    await db.query("DELETE FROM chunks WHERE document_id = $1", [documentId]);
    await db.query("DELETE FROM invoices WHERE document_id = $1", [documentId]);
    await db.query("DELETE FROM document_pages WHERE document_id = $1", [documentId]);
  });
  await event(documentId, "start", `Processing ${doc.file_kind} file`);

  let data: Buffer;
  try {
    data = await fs.readFile(resolveStored(doc.stored_path));
  } catch {
    throw new PipelineError("Stored file is missing");
  }

  // 1. text
  const [{ pages, structured }, readMs] = await timed(() => readPages(doc, data));
  const ocrPages = pages.filter((p) => p.method === "ocr");
  const avgConf = ocrPages.length
    ? ocrPages.reduce((s, p) => s + (p.ocrConfidence ?? 0), 0) / ocrPages.length
    : null;
  await event(
    documentId,
    "read",
    `${pages.length} page(s) read, ${ocrPages.length} via OCR` + (avgConf !== null ? ` (avg confidence ${avgConf.toFixed(0)}%)` : ""),
    readMs,
    avgConf !== null && avgConf < 60 ? "warn" : "info",
  );

  await query(
    `INSERT INTO document_pages (document_id, page_no, sheet_name, content, method, ocr_confidence)
     SELECT $1, * FROM unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::real[])`,
    [
      documentId,
      pages.map((p) => p.pageNo),
      pages.map((p) => p.sheetName ?? null),
      pages.map((p) => p.content.replace(/\u0000/g, "")),
      pages.map((p) => p.method),
      pages.map((p) => p.ocrConfidence ?? null),
    ],
  );
  await query("UPDATE documents SET page_count = $2 WHERE id = $1", [documentId, pages.length]);

  const totalChars = pages.reduce((s, p) => s + p.content.trim().length, 0);
  if (!structured.length && totalChars < 20) {
    throw new PipelineError("No readable text found in the document");
  }

  // 2. invoice extraction
  let drafts: InvoiceDraft[];
  if (structured.length) {
    drafts = structured;
    await event(documentId, "extract", `${drafts.length} invoice(s) read from spreadsheet columns`);
  } else {
    const segments = segmentPages(pages);
    let done = 0;
    const [res, ms] = await timed(() =>
      mapLimit(segments, extractorMode() === "llm" ? 3 : 8, async (seg) => {
        const draft = await extractInvoice({
          text: seg.text,
          pageFrom: seg.pageFrom,
          pageTo: seg.pageTo,
          ocrConfidence: seg.ocrConfidence,
          sourceHint: `${doc.original_name}, pages ${seg.pageFrom}-${seg.pageTo}${seg.ocrConfidence !== null ? " (OCR)" : ""}`,
        });
        done++;
        await progress(documentId, 60 + (done / segments.length) * 25);
        return draft;
      }),
    );
    drafts = res;
    const llmErrors = drafts.filter((d) => (d.raw as { llmError?: string } | undefined)?.llmError);
    await event(
      documentId,
      "extract",
      `${drafts.length} invoice segment(s) extracted with ${extractorMode()} extractor`,
      ms,
    );
    if (llmErrors.length) {
      await event(
        documentId,
        "extract",
        `LLM failed on ${llmErrors.length} segment(s), used rule based fallback: ${(llmErrors[0].raw as { llmError: string }).llmError}`,
        undefined,
        "warn",
      );
    }
  }

  // 3. validation + save. Sequential so duplicates inside one file are caught too.
  const [saved, saveMs] = await timed(async () => {
    const out = [];
    for (const [i, d] of drafts.entries()) out.push(await insertInvoice(pool(), documentId, i + 1, d));
    return out;
  });
  const flagged = saved.filter((s) => s.status === "needs_review").length;
  await event(documentId, "validate", `${saved.length} invoice(s) validated, ${flagged} need review`, saveMs, flagged ? "warn" : "info");

  // 4. search index - failure here should not fail the document
  await progress(documentId, 88);
  try {
    const [count, ms] = await timed(() => indexDocument(documentId, pages, saved.map((s) => s.id), drafts));
    await event(documentId, "index", `${count} search chunk(s) indexed`, ms);
  } catch (err) {
    await event(documentId, "index", `Search indexing failed: ${(err as Error).message}`, undefined, "warn");
  }

  const elapsed = Date.now() - started;
  await query(
    `UPDATE documents SET status = $2, progress = 100, processing_ms = $3, processed_at = now(), updated_at = now()
      WHERE id = $1`,
    [documentId, flagged || !saved.length ? "needs_review" : "processed", elapsed],
  );
  await event(documentId, "done", `Finished in ${(elapsed / 1000).toFixed(1)}s`, elapsed);
  return { invoices: saved.length, flagged, ms: elapsed };
}

async function indexDocument(documentId: string, pages: ExtractedPage[], invoiceIds: string[], drafts: InvoiceDraft[]) {
  const rows: { invoiceId: string | null; pageNo: number | null; content: string }[] = [];

  drafts.forEach((d, i) => {
    const summary = [
      d.invoice_number && `Invoice ${d.invoice_number}`,
      d.supplier_name && `from ${d.supplier_name}`,
      d.customer_name && `to ${d.customer_name}`,
      d.invoice_date && `dated ${d.invoice_date}`,
      d.total !== null && `total ${d.total} ${d.currency ?? ""}`,
      d.line_items.length && `items: ${d.line_items.map((l) => l.description).filter(Boolean).join(", ")}`,
    ]
      .filter(Boolean)
      .join(" ");
    if (summary) rows.push({ invoiceId: invoiceIds[i], pageNo: d.page_from, content: summary.slice(0, 2000) });
  });

  for (const p of pages) {
    for (const c of chunkText(p.content)) rows.push({ invoiceId: null, pageNo: p.pageNo, content: c });
  }
  if (!rows.length) return 0;

  const vectors = await embed(rows.map((r) => r.content));
  // insert in batches, 1000 page PDFs produce a few thousand chunks
  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500);
    await query(
      `INSERT INTO chunks (document_id, invoice_id, page_no, content, embedding)
       SELECT $1, x.invoice_id, x.page_no, x.content,
              CASE WHEN x.embedding IS NULL THEN NULL ELSE ARRAY(SELECT json_array_elements_text(x.embedding::json)::real) END
         FROM unnest($2::uuid[], $3::int[], $4::text[], $5::text[]) AS x(invoice_id, page_no, content, embedding)`,
      [
        documentId,
        batch.map((r) => r.invoiceId),
        batch.map((r) => r.pageNo),
        batch.map((r) => r.content),
        batch.map((_, j) => (vectors ? JSON.stringify(vectors[i + j]) : null)),
      ],
    );
  }
  return rows.length;
}
