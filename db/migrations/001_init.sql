CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  name          text NOT NULL,
  password_hash text NOT NULL,
  role          text NOT NULL DEFAULT 'reviewer' CHECK (role IN ('admin', 'reviewer')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE documents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  original_name  text NOT NULL,
  stored_path    text NOT NULL,
  mime_type      text NOT NULL,
  file_kind      text NOT NULL CHECK (file_kind IN ('pdf', 'image', 'spreadsheet', 'csv')),
  size_bytes     bigint NOT NULL,
  sha256         char(64) NOT NULL,
  page_count     int,
  status         text NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued', 'processing', 'processed', 'needs_review', 'failed')),
  progress       int NOT NULL DEFAULT 0,
  error          text,
  processing_ms  int,
  uploaded_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  processed_at   timestamptz
);
CREATE INDEX documents_status_idx ON documents (status);
CREATE INDEX documents_created_idx ON documents (created_at DESC);
CREATE INDEX documents_sha_idx ON documents (sha256);
CREATE INDEX documents_name_trgm ON documents USING gin (original_name gin_trgm_ops);

-- one row per pdf page / image frame / spreadsheet sheet
CREATE TABLE document_pages (
  id              bigserial PRIMARY KEY,
  document_id     uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_no         int NOT NULL,
  sheet_name      text,
  content         text NOT NULL DEFAULT '',
  method          text NOT NULL CHECK (method IN ('text', 'ocr', 'sheet')),
  ocr_confidence  real,
  tsv             tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
  UNIQUE (document_id, page_no)
);
CREATE INDEX document_pages_tsv_idx ON document_pages USING gin (tsv);

CREATE TABLE invoices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id     uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  seq             int NOT NULL DEFAULT 1,
  page_from       int,
  page_to         int,
  invoice_number  text,
  invoice_date    date,
  supplier_name   text,
  customer_name   text,
  subtotal        numeric(14, 2),
  tax             numeric(14, 2),
  total           numeric(14, 2),
  currency        char(3),
  line_items      jsonb NOT NULL DEFAULT '[]',
  confidence      jsonb NOT NULL DEFAULT '{}',
  extractor       text NOT NULL,
  status          text NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'needs_review', 'reviewed')),
  raw             jsonb,
  reviewed_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  search          tsvector GENERATED ALWAYS AS (
    to_tsvector('simple',
      coalesce(invoice_number, '') || ' ' || coalesce(supplier_name, '') || ' ' || coalesce(customer_name, ''))
  ) STORED
);
CREATE INDEX invoices_document_idx ON invoices (document_id);
CREATE INDEX invoices_dupe_idx ON invoices (lower(supplier_name), lower(invoice_number));
CREATE INDEX invoices_supplier_trgm ON invoices USING gin (supplier_name gin_trgm_ops);
CREATE INDEX invoices_date_idx ON invoices (invoice_date);
CREATE INDEX invoices_status_idx ON invoices (status);
CREATE INDEX invoices_search_idx ON invoices USING gin (search);

CREATE TABLE validation_issues (
  id           bigserial PRIMARY KEY,
  invoice_id   uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  code         text NOT NULL,
  field        text,
  severity     text NOT NULL CHECK (severity IN ('error', 'warning')),
  message      text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX validation_issues_invoice_idx ON validation_issues (invoice_id);

CREATE TABLE corrections (
  id           bigserial PRIMARY KEY,
  invoice_id   uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  field        text NOT NULL,
  old_value    jsonb,
  new_value    jsonb,
  corrected_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX corrections_invoice_idx ON corrections (invoice_id);

CREATE TABLE processing_events (
  id           bigserial PRIMARY KEY,
  document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  stage        text NOT NULL,
  level        text NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warn', 'error')),
  message      text NOT NULL,
  duration_ms  int,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX processing_events_doc_idx ON processing_events (document_id, id);

-- postgres backed job queue, claimed with FOR UPDATE SKIP LOCKED
CREATE TABLE jobs (
  id            bigserial PRIMARY KEY,
  document_id   uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  kind          text NOT NULL DEFAULT 'process',
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts      int NOT NULL DEFAULT 0,
  max_attempts  int NOT NULL DEFAULT 3,
  run_after     timestamptz NOT NULL DEFAULT now(),
  locked_at     timestamptz,
  locked_by     text,
  last_error    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);
CREATE INDEX jobs_pending_idx ON jobs (run_after, id) WHERE status = 'queued';
CREATE INDEX jobs_document_idx ON jobs (document_id);

CREATE TABLE chunks (
  id           bigserial PRIMARY KEY,
  document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  invoice_id   uuid REFERENCES invoices(id) ON DELETE CASCADE,
  page_no      int,
  content      text NOT NULL,
  embedding    real[],
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chunks_document_idx ON chunks (document_id);
CREATE INDEX chunks_content_trgm ON chunks USING gin (content gin_trgm_ops);
