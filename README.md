# DocIntel – invoice document processing

DocIntel takes in invoices and other financial documents: digital PDFs, scanned PDFs, phone photos, TIFF faxes, Excel and CSV exports. It reads them, extracts the invoice data, checks that the numbers add up, and sends anything doubtful to a person for review. Everything is searchable afterwards, and two documents can be cross-checked against each other (supplier PDF vs. ledger export, PDF vs. PDF).

Built with Next.js 16 (App Router), Tailwind CSS 4 and PostgreSQL. Auth uses JWTs.

Architecture diagram and database schema: [docs/architecture.md](docs/architecture.md)

## Default login

After `npm run db:seed`, sign in at http://localhost:3000 with:

| Email | Password |
| --- | --- |
| `admin@docintel.local` | `admin12345` |

These come from `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in `.env`. Change them before deploying anywhere other than your own machine, then run `npm run db:seed` again to update the account.

## What it does

| Area | How |
| --- | --- |
| Upload | Multiple files per request (PDF, JPG, PNG, TIFF, XLSX, XLS, CSV). File type is checked by magic bytes, not by extension. |
| Text extraction | `pdftotext` for PDFs with a text layer. Pages with almost no text are rendered with `pdftoppm` and OCR'd with Tesseract. Images are cleaned up first (upscale, grayscale, normalise, sharpen). If confidence is low, a second pass with thresholding runs. |
| Big PDFs | Processed page by page with limited OCR concurrency. A 1000-page batch is split into separate invoices wherever the invoice number changes. |
| Spreadsheets | Every sheet is read. Export-style tables (one row per line item) are grouped into invoices by invoice number. Free-form sheets go through text extraction. |
| AI extraction | Claude (Anthropic API) with a strict JSON schema. The prompt forbids guessing. Every value the model returns is then checked against the source text, and anything not found there gets low confidence. Without an API key, or when the API fails, a rule-based extractor is used. |
| Validation | Missing fields, invalid numbers, subtotal + tax ≠ total, line items ≠ subtotal, qty × price ≠ amount, odd tax rates, future dates, low confidence, duplicates (same supplier + number, or same supplier + date + total). |
| Review | Queue of flagged invoices. The editor shows the source text next to the fields; corrections are logged and re-validated. |
| Search (API) | Keyword (Postgres full text + trigram) and semantic (local MiniLM embeddings, cosine similarity). |
| Background jobs | Postgres-backed queue (`FOR UPDATE SKIP LOCKED`) with retries, backoff and stale-job recovery, run by a separate worker process. |

## Requirements

- Node.js 20+ (tested on 26)
- PostgreSQL 14+ with the `pg_trgm` extension (ships with Postgres contrib)
- Tesseract 5 with English data
- Poppler utils (`pdftotext`, `pdfinfo`, `pdftoppm`)

Debian/Ubuntu:

```bash
sudo apt install postgresql postgresql-contrib tesseract-ocr tesseract-ocr-eng poppler-utils
```

Arch: `sudo pacman -S postgresql tesseract tesseract-data-eng poppler`
macOS: `brew install postgresql tesseract poppler`

## Setup

```bash
npm install
cp .env.example .env          # then edit JWT_SECRET, and ANTHROPIC_API_KEY if you have one
```

Create the databases (the second one is used by the tests and the evaluation, which wipe it):

```sql
CREATE ROLE docintel LOGIN PASSWORD 'docintel_dev';
CREATE DATABASE docintel OWNER docintel;
CREATE DATABASE docintel_test OWNER docintel;
\c docintel
CREATE EXTENSION pg_trgm;
\c docintel_test
CREATE EXTENSION pg_trgm;
```

`pg_trgm` is created by the migration too, but on some installs only a superuser can do that, so it's easiest to create it once by hand.

```bash
npm run db:migrate
npm run db:seed               # creates the admin from SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD
```

## Running

Two processes: the web app and the worker.

```bash
npm run dev        # http://localhost:3000
npm run worker     # in a second terminal
```

Production: `npm run build && npm start`, plus `npm run worker` under systemd/pm2/docker. You can run more than one worker; jobs are claimed with row locks, so two workers never take the same job.

The first account registered through `/register` becomes admin. Set `ALLOW_REGISTRATION=false` once your team is set up.

### Without an Anthropic key

Leave `ANTHROPIC_API_KEY` empty and the rule-based extractor is used. It does well on normal printed invoices, but not on unusual layouts. The top bar shows which extractor is active.

### Semantic search model

On first use the worker downloads `Xenova/all-MiniLM-L6-v2` (~23 MB) from Hugging Face into `.cache/models`. If the server has no internet access, download the model files somewhere else and point `EMBEDDING_MODEL_DIR` at them. If the model can't be loaded, semantic search falls back to trigram matching and the `/api/search` response reports `"mode": "trigram"`.

## API

All endpoints take either the `docintel_token` cookie (set at login) or an `Authorization: Bearer <jwt>` header.

| Method | Path | |
| --- | --- | --- |
| POST | `/api/auth/register` | `{name, email, password}` |
| POST | `/api/auth/login` | `{email, password}` → `{user, token}` |
| POST | `/api/auth/logout` | |
| GET | `/api/auth/me` | |
| POST | `/api/documents` | multipart, field `files` (repeat for each file). Returns 202 with per-file results |
| GET | `/api/documents` | list + filters: `q, status, kind, supplier, from, to, minTotal, maxTotal, page, limit` |
| GET | `/api/documents/:id` | document, invoices with issues, processing history, jobs |
| GET | `/api/documents/:id/status` | cheap polling endpoint: status, progress, last event |
| GET | `/api/documents/:id/pages?from=1&count=10` | extracted text per page |
| GET | `/api/documents/:id/file` | original file |
| POST | `/api/documents/:id/reprocess` | re-queue one document |
| POST | `/api/documents/reprocess-failed` | re-queue every failed document |
| DELETE | `/api/documents/:id` | uploader or admin |
| GET | `/api/invoices?status=needs_review` | review queue |
| GET | `/api/invoices/:id` | invoice, issues, corrections, source text |
| PATCH | `/api/invoices/:id` | `{changes: {...fields}, markReviewed?: boolean}` |
| GET | `/api/search?q=...&mode=keyword\|semantic` | |
| POST | `/api/compare` | `{a: documentId, b: documentId}` cross verification |
| GET | `/api/stats` | dashboard numbers |

Example:

```bash
TOKEN=$(curl -s localhost:3000/api/auth/login -H 'content-type: application/json' \
  -d '{"email":"admin@docintel.local","password":"admin12345"}' | jq -r .token)

curl -H "Authorization: Bearer $TOKEN" -F files=@invoice.pdf -F files=@ledger.xlsx localhost:3000/api/documents
```

## Tests and evaluation

```bash
npm test           # parsing, OCR, spreadsheets, extraction, validation, API and failure cases
npm run eval       # builds a labeled dataset and measures the real pipeline against it
```

Both use `TEST_DATABASE_URL` and **wipe that database**.

The last test run is in [docs/test-results.txt](docs/test-results.txt), and the measured numbers are in [docs/evaluation-results.md](docs/evaluation-results.md). See [docs/evaluation.md](docs/evaluation.md) for how they were produced and what they don't tell you.

## Project layout

```
src/app/(app)/        pages: dashboard, upload, documents, invoices, review, compare
src/app/api/          REST endpoints
src/lib/pipeline/     detect → pdf/ocr/spreadsheet → segment → extract → (validate, index)
src/lib/validate.ts   validation rules
src/lib/queue.ts      job queue
worker/               background worker
db/migrations/        SQL schema
scripts/              migrate, seed, dataset generator, evaluation
tests/                vitest
docs/                 architecture, schema, prompts, evaluation
```

## Security notes

- Passwords are hashed with bcrypt (cost 12). The login endpoint is rate-limited and takes the same time whether or not the email exists.
- JWTs are HS256 and expire after 8h. The cookie is `HttpOnly` and `SameSite=Lax`. State-changing requests made with the cookie must come from the same origin.
- Uploads are checked by content, size-limited, and stored under random names outside `public/`. Original filenames live only in the database.
- External tools are called with `spawn` and an argument array (no shell), with timeouts and output caps.
- All SQL is parameterised. The one dynamic column name in corrections comes from a fixed whitelist.
- Invoice text is embedded locally. It is only sent outside when the Anthropic extractor is turned on.

## Known limitations

- The evaluation set is synthetic (generated layouts, three template styles). Real supplier invoices will score lower, especially in rule-based mode. Measure on your own documents before trusting the numbers.
- Semantic search does brute-force cosine similarity in Node. That's fine for tens of thousands of chunks; beyond that, move `chunks.embedding` to pgvector with an HNSW index.
- The login rate limiter is in memory, so it's per instance.
- OCR is English only (`-l eng`). Adding `ben` etc. is a one-line change if the traineddata is installed.
