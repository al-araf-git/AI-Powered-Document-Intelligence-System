// Re-runs validation (including the duplicate check) on every invoice that a
// person hasn't signed off yet. Useful after changing the validation rules.
import "dotenv/config";
import { query, tx, closePool } from "../src/lib/db";
import { revalidate } from "../src/lib/invoices";

const rows = await query<{ id: string }>(
  `SELECT i.id FROM invoices i JOIN documents d ON d.id = i.document_id
    WHERE i.status <> 'reviewed' ORDER BY d.created_at, i.seq`,
);
for (const r of rows) await tx((db) => revalidate(db, r.id));
console.log(`re-checked ${rows.length} invoice(s)`);
await closePool();
