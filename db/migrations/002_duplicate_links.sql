-- link duplicates to what they duplicate, so the UI can point at the original
ALTER TABLE documents ADD COLUMN duplicate_of uuid REFERENCES documents(id) ON DELETE SET NULL;
ALTER TABLE validation_issues ADD COLUMN related_invoice_id uuid REFERENCES invoices(id) ON DELETE SET NULL;
CREATE INDEX validation_issues_code_idx ON validation_issues (code);

-- backfill exact-copy uploads
UPDATE documents d SET duplicate_of = (
  SELECT o.id FROM documents o WHERE o.sha256 = d.sha256 AND o.created_at < d.created_at ORDER BY o.created_at LIMIT 1);
