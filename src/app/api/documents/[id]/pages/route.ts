import { query } from "@/lib/db";
import { assertUuid, json, requireUser, route } from "@/lib/http";

// paged, a 1000 page pdf is too much text to send in one go
export const GET = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  await requireUser(req);
  const id = assertUuid((await params).id);
  const sp = req.nextUrl.searchParams;
  const from = Math.max(1, Number(sp.get("from") ?? 1) || 1);
  const count = Math.min(50, Math.max(1, Number(sp.get("count") ?? 10) || 10));

  const pages = await query(
    `SELECT page_no, sheet_name, method, ocr_confidence, content
       FROM document_pages WHERE document_id = $1 AND page_no >= $2 ORDER BY page_no LIMIT $3`,
    [id, from, count],
  );
  return json({ pages });
});
