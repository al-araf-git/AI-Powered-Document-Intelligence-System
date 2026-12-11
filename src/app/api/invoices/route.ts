import { z } from "zod";
import { query } from "@/lib/db";
import { json, requireUser, route } from "@/lib/http";

const Filters = z.object({
  status: z.enum(["valid", "needs_review", "reviewed"]).optional(),
  document: z.uuid().optional(),
  code: z.string().regex(/^[a-z_]+$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  page: z.coerce.number().int().min(1).default(1),
});

export const GET = route(async (req) => {
  await requireUser(req);
  const f = Filters.parse(Object.fromEntries([...req.nextUrl.searchParams].filter(([, v]) => v !== "")));
  const rows = await query(
    `SELECT i.id, i.document_id, i.seq, i.invoice_number, i.invoice_date, i.supplier_name, i.customer_name,
            i.total, i.currency, i.status, i.extractor, i.updated_at, d.original_name,
            (SELECT count(*)::int FROM validation_issues v WHERE v.invoice_id = i.id AND v.severity = 'error') AS errors,
            (SELECT count(*)::int FROM validation_issues v WHERE v.invoice_id = i.id AND v.severity = 'warning') AS warnings,
            (SELECT string_agg(DISTINCT v.code, ',') FROM validation_issues v WHERE v.invoice_id = i.id) AS codes,
            count(*) OVER()::int AS total_count
       FROM invoices i JOIN documents d ON d.id = i.document_id
      WHERE ($1::text IS NULL OR i.status = $1) AND ($2::uuid IS NULL OR i.document_id = $2)
        AND ($5::text IS NULL OR EXISTS (SELECT 1 FROM validation_issues v WHERE v.invoice_id = i.id AND v.code = $5))
      ORDER BY i.updated_at DESC
      LIMIT $3 OFFSET $4`,
    [f.status ?? null, f.document ?? null, f.limit, (f.page - 1) * f.limit, f.code ?? null],
  );
  return json({ items: rows.map(({ total_count: _t, ...r }) => r), total: rows[0]?.total_count ?? 0 });
});
