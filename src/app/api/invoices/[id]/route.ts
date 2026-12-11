import { z } from "zod";
import { one, query } from "@/lib/db";
import { assertUuid, HttpError, json, requireUser, route } from "@/lib/http";
import { applyCorrections } from "@/lib/invoices";
import { normalizeCurrency, parseDate, round2 } from "@/lib/normalize";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route<Ctx>(async (req, { params }) => {
  await requireUser(req);
  const id = assertUuid((await params).id);
  const invoice = await one(
    `SELECT i.*, d.original_name, d.file_kind, d.status AS document_status, u.name AS reviewed_by_name
       FROM invoices i JOIN documents d ON d.id = i.document_id
       LEFT JOIN users u ON u.id = i.reviewed_by
      WHERE i.id = $1`,
    [id],
  );
  if (!invoice) throw new HttpError(404, "Invoice not found");

  const [issues, corrections, pages] = await Promise.all([
    query(
      `SELECT v.*, r.document_id AS related_document_id, rd.original_name AS related_document_name
         FROM validation_issues v
         LEFT JOIN invoices r ON r.id = v.related_invoice_id
         LEFT JOIN documents rd ON rd.id = r.document_id
        WHERE v.invoice_id = $1 ORDER BY v.severity, (v.code = 'duplicate') DESC, v.id`,
      [id],
    ),
    query(
      `SELECT c.*, u.name AS corrected_by_name FROM corrections c LEFT JOIN users u ON u.id = c.corrected_by
        WHERE c.invoice_id = $1 ORDER BY c.id DESC`,
      [id],
    ),
    query(
      `SELECT page_no, sheet_name, method, ocr_confidence, content FROM document_pages
        WHERE document_id = $1 AND page_no BETWEEN $2 AND $3 ORDER BY page_no LIMIT 10`,
      [invoice.document_id, invoice.page_from ?? 1, invoice.page_to ?? invoice.page_from ?? 1],
    ),
  ]);

  const { raw, ...rest } = invoice;
  return json({
    invoice: rest,
    issues,
    corrections,
    pages,
    extraction: { llmError: raw?.llmError ?? null, ungrounded: raw?.ungrounded ?? [], model: raw?.model ?? null },
  });
});

const money = z
  .union([z.number(), z.string(), z.null()])
  .transform((v, ctx) => {
    if (v === null || v === "") return null;
    const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, ""));
    if (!Number.isFinite(n)) {
      ctx.addIssue({ code: "custom", message: "Not a number" });
      return z.NEVER;
    }
    return round2(n);
  });
const text = z
  .string()
  .trim()
  .max(300)
  .nullable()
  .transform((v) => (v ? v : null));

const Changes = z
  .object({
    invoice_number: text,
    invoice_date: z
      .string()
      .nullable()
      .transform((v, ctx) => {
        if (!v) return null;
        const d = parseDate(v);
        if (!d) {
          ctx.addIssue({ code: "custom", message: "Invalid date" });
          return z.NEVER;
        }
        return d;
      }),
    supplier_name: text,
    customer_name: text,
    subtotal: money,
    tax: money,
    total: money,
    currency: z
      .string()
      .nullable()
      .transform((v) => (v ? normalizeCurrency(v) : null)),
    line_items: z
      .array(
        z.object({
          description: text,
          quantity: money,
          unit_price: money,
          amount: money,
        }),
      )
      .max(1000),
  })
  .partial();

const Body = z.object({ changes: Changes.default({}), markReviewed: z.boolean().default(false) });

export const PATCH = route<Ctx>(async (req, { params }) => {
  const user = await requireUser(req);
  const id = assertUuid((await params).id);
  const body = Body.parse(await req.json());
  const res = await applyCorrections(id, body.changes, user.id, body.markReviewed);
  if (!res) throw new HttpError(404, "Invoice not found");
  return json(res);
});
