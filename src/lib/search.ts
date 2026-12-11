import { query } from "./db";
import { cosine, embed } from "./embed";

export type SearchHit = {
  document_id: string;
  original_name: string;
  status: string;
  invoice_id: string | null;
  invoice_number: string | null;
  supplier_name: string | null;
  total: number | null;
  currency: string | null;
  page_no: number | null;
  snippet: string;
  score: number;
};

const HIT_COLUMNS = `d.id AS document_id, d.original_name, d.status,
  i.id AS invoice_id, i.invoice_number, i.supplier_name, i.total, i.currency`;

export async function keywordSearch(q: string, limit = 20): Promise<SearchHit[]> {
  const invoiceHits = await query<SearchHit>(
    `SELECT ${HIT_COLUMNS}, i.page_from AS page_no,
            concat_ws(' · ', i.invoice_number, i.supplier_name, i.customer_name, i.invoice_date::text) AS snippet,
            (ts_rank(i.search, plainto_tsquery('simple', $1)) + CASE WHEN i.invoice_number ILIKE $2 THEN 1 ELSE 0 END)::float AS score
       FROM invoices i JOIN documents d ON d.id = i.document_id
      WHERE i.search @@ plainto_tsquery('simple', $1) OR i.invoice_number ILIKE $2 OR i.supplier_name ILIKE $2
      ORDER BY score DESC LIMIT $3`,
    [q, `%${q}%`, limit],
  );

  const pageHits = await query<SearchHit>(
    `SELECT ${HIT_COLUMNS}, p.page_no,
            ts_headline('english', p.content, websearch_to_tsquery('english', $1),
                        'MaxWords=30, MinWords=10, StartSel=[[, StopSel=]]') AS snippet,
            ts_rank(p.tsv, websearch_to_tsquery('english', $1))::float AS score
       FROM document_pages p
       JOIN documents d ON d.id = p.document_id
       LEFT JOIN LATERAL (
         SELECT * FROM invoices x WHERE x.document_id = p.document_id
            AND p.page_no BETWEEN coalesce(x.page_from, 0) AND coalesce(x.page_to, 1000000)
          ORDER BY x.seq LIMIT 1) i ON true
      WHERE p.tsv @@ websearch_to_tsquery('english', $1)
      ORDER BY score DESC LIMIT $2`,
    [q, limit],
  );

  return dedupe([...invoiceHits, ...pageHits]).slice(0, limit);
}

function dedupe(hits: SearchHit[]) {
  const seen = new Set<string>();
  return hits
    .sort((a, b) => b.score - a.score)
    .filter((h) => {
      const k = `${h.document_id}:${h.invoice_id ?? h.page_no}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

// candidates scanned per query. Brute force cosine is fine up to tens of thousands of
// chunks; past that the embedding column should move to pgvector with an HNSW index.
const MAX_CANDIDATES = 20_000;

export async function semanticSearch(q: string, limit = 20): Promise<{ mode: "semantic" | "trigram"; hits: SearchHit[] }> {
  const vec = (await embed([q]))?.[0];

  if (!vec) {
    const hits = await query<SearchHit>(
      `SELECT ${HIT_COLUMNS}, c.page_no, left(c.content, 300) AS snippet,
              word_similarity($1, c.content)::float AS score
         FROM chunks c
         JOIN documents d ON d.id = c.document_id
         LEFT JOIN invoices i ON i.id = c.invoice_id
        WHERE word_similarity($1, c.content) > 0.3
        ORDER BY score DESC LIMIT $2`,
      [q, limit],
    );
    return { mode: "trigram", hits: dedupe(hits) };
  }

  const rows = await query<{ id: number; embedding: number[] }>(
    "SELECT id, embedding FROM chunks WHERE embedding IS NOT NULL ORDER BY id DESC LIMIT $1",
    [MAX_CANDIDATES],
  );
  const top = rows
    .map((r) => ({ id: r.id, score: cosine(vec, r.embedding) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit * 3);
  if (!top.length) return { mode: "semantic", hits: [] };

  const details = await query<SearchHit & { chunk_id: number }>(
    `SELECT c.id AS chunk_id, ${HIT_COLUMNS}, c.page_no, left(c.content, 300) AS snippet, 0::float AS score
       FROM chunks c
       JOIN documents d ON d.id = c.document_id
       LEFT JOIN invoices i ON i.id = c.invoice_id
      WHERE c.id = ANY($1)`,
    [top.map((t) => t.id)],
  );
  const scoreOf = new Map(top.map((t) => [t.id, t.score]));
  const hits = details.map(({ chunk_id, ...h }) => ({ ...h, score: Math.round((scoreOf.get(chunk_id) ?? 0) * 1000) / 1000 }));
  return { mode: "semantic", hits: dedupe(hits).filter((h) => h.score > 0.2).slice(0, limit) };
}
