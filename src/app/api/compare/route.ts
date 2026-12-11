import { z } from "zod";
import { query } from "@/lib/db";
import { HttpError, json, requireUser, route } from "@/lib/http";
import { compareInvoiceSets } from "@/lib/compare";

const Body = z.object({ a: z.uuid(), b: z.uuid() });

export const POST = route(async (req) => {
  await requireUser(req);
  const { a, b } = Body.parse(await req.json());
  if (a === b) throw new HttpError(400, "Pick two different documents");

  const load = (id: string) =>
    query(
      `SELECT id, invoice_number, invoice_date, supplier_name, customer_name, subtotal, tax, total, currency, line_items
         FROM invoices WHERE document_id = $1 ORDER BY seq`,
      [id],
    );
  const docs = await query("SELECT id, original_name, file_kind, status FROM documents WHERE id = ANY($1)", [[a, b]]);
  if (docs.length !== 2) throw new HttpError(404, "Document not found");

  const [ia, ib] = await Promise.all([load(a), load(b)]);
  const result = compareInvoiceSets(ia as never, ib as never);
  return json({
    a: docs.find((d) => d.id === a),
    b: docs.find((d) => d.id === b),
    ...result,
  });
});
