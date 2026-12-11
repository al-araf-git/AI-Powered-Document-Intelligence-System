"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api, formatBytes, formatDate, formatDuration, formatMoney } from "@/lib/client";
import { usePolling } from "@/lib/usePolling";
import { Alert, Button, Card, cx, DuplicateBadge, Empty, PageHeader, Pill, Progress, Spinner, StatusBadge } from "@/components/ui";

type Issue = {
  id: number;
  invoice_id: string;
  code: string;
  field: string | null;
  severity: string;
  message: string;
  related_invoice_id: string | null;
  related_document_id: string | null;
  related_document_name: string | null;
};
type Invoice = {
  id: string;
  seq: number;
  page_from: number | null;
  page_to: number | null;
  invoice_number: string | null;
  invoice_date: string | null;
  supplier_name: string | null;
  customer_name: string | null;
  total: number | null;
  currency: string | null;
  status: string;
  extractor: string;
  issues: Issue[];
};
type Detail = {
  document: {
    id: string;
    original_name: string;
    file_kind: string;
    mime_type: string;
    size_bytes: number;
    sha256: string;
    status: string;
    progress: number;
    page_count: number | null;
    error: string | null;
    processing_ms: number | null;
    created_at: string;
    processed_at: string | null;
    uploaded_by_name: string | null;
    duplicate_of: string | null;
    duplicate_of_name: string | null;
    duplicate_of_created_at: string | null;
  };
  invoices: Invoice[];
  events: { id: number; stage: string; level: string; message: string; duration_ms: number | null; created_at: string }[];
  jobs: { id: number; status: string; attempts: number; max_attempts: number; last_error: string | null }[];
  pageStats: { pages: number; ocr_pages: number; avg_ocr_confidence: number | null };
};
type Page = { page_no: number; sheet_name: string | null; method: string; ocr_confidence: number | null; content: string };

const TABS = ["Invoices", "Extracted text", "History"] as const;

export default function DocumentPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<(typeof TABS)[number]>("Invoices");
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      api<Detail>(`/api/documents/${id}`)
        .then(setData)
        .catch((e) => setError(e.message)),
    [id],
  );
  useEffect(() => {
    load();
  }, [load]);
  const running = data?.document.status === "queued" || data?.document.status === "processing";
  usePolling(load, 2000, running);

  async function reprocess() {
    setBusy(true);
    try {
      await api(`/api/documents/${id}/reprocess`, { method: "POST" });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!confirm("Delete this document and everything extracted from it? This cannot be undone.")) return;
    setBusy(true);
    try {
      await api(`/api/documents/${id}`, { method: "DELETE" });
      router.replace("/documents");
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  if (error && !data) return <Alert>{error}</Alert>;
  if (!data)
    return (
      <div className="flex items-center gap-2 text-sm text-slate-500">
        <Spinner /> Loading…
      </div>
    );

  const d = data.document;
  const dupInvoices = data.invoices.filter((inv) => inv.issues.some((i) => i.code === "duplicate"));
  return (
    <>
      <Link href="/documents" className="mb-4 inline-block text-sm font-medium text-slate-500 hover:text-navy-900">
        ← All documents
      </Link>
      <PageHeader
        title={d.original_name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={d.status} />
            <DuplicateBadge exactCopy={Boolean(d.duplicate_of)} count={dupInvoices.length} />
            <span>{formatBytes(d.size_bytes)}</span>·<span>{d.page_count ?? "?"} page(s)</span>·
            <span>uploaded {formatDate(d.created_at, true)}</span>
            {d.uploaded_by_name && <span>by {d.uploaded_by_name}</span>}
          </span>
        }
        actions={
          <>
            <a href={`/api/documents/${id}/file`} target="_blank" rel="noreferrer">
              <Button variant="secondary">Open original</Button>
            </a>
            <Button variant="secondary" onClick={reprocess} disabled={busy || running}>
              Reprocess
            </Button>
            <Button variant="danger" onClick={remove} disabled={busy || running}>
              Delete
            </Button>
          </>
        }
      />

      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}

      {(d.duplicate_of || dupInvoices.length > 0) && !running && <DuplicateNotice doc={d} invoices={dupInvoices} />}

      {running && (
        <div className="card mb-6 p-5">
          <div className="mb-2 flex justify-between text-sm">
            <span className="font-semibold text-navy-900">{d.status === "queued" ? "Waiting in queue" : "Processing"}</span>
            <span className="text-slate-500">{d.progress}%</span>
          </div>
          <Progress value={d.progress} tone="accent" />
          {data.events[0] && <p className="mt-2 text-xs text-slate-500">{data.events[0].message}</p>}
        </div>
      )}

      {d.status === "failed" && (
        <div className="mb-6">
          <Alert>
            <p className="font-semibold">Processing failed</p>
            <p className="mt-0.5">{d.error}</p>
            <p className="mt-2 text-xs">
              Attempts: {data.jobs[0]?.attempts ?? 0} of {data.jobs[0]?.max_attempts ?? 3}. Fix the file and upload it again, or use
              Reprocess if the problem was temporary.
            </p>
          </Alert>
        </div>
      )}

      <div className="mb-6 grid gap-4 sm:grid-cols-4">
        {[
          ["Invoices found", data.invoices.length],
          ["Pages read with OCR", `${data.pageStats.ocr_pages} / ${data.pageStats.pages}`],
          ["Avg. OCR confidence", data.pageStats.avg_ocr_confidence !== null ? `${data.pageStats.avg_ocr_confidence}%` : "n/a"],
          ["Processing time", formatDuration(d.processing_ms)],
        ].map(([label, value]) => (
          <div key={label as string} className="card px-5 py-4">
            <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{label}</p>
            <p className="mt-1 text-xl font-bold text-navy-900">{value}</p>
          </div>
        ))}
      </div>

      <div className="mb-4 flex gap-1 border-b border-slate-200">
        {TABS.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cx(
              "-mb-px border-b-2 px-4 py-2.5 text-sm font-semibold transition",
              tab === t ? "border-accent text-navy-900" : "border-transparent text-slate-500 hover:text-navy-900",
            )}
          >
            {t}
            {t === "Invoices" && <span className="ml-1.5 text-xs text-slate-400">{data.invoices.length}</span>}
          </button>
        ))}
      </div>

      {tab === "Invoices" && <InvoiceList invoices={data.invoices} />}
      {tab === "Extracted text" && <PagesView id={id} total={data.pageStats.pages} kind={d.file_kind} />}
      {tab === "History" && <History events={data.events} />}
    </>
  );
}

function DuplicateNotice({ doc, invoices }: { doc: Detail["document"]; invoices: Invoice[] }) {
  return (
    <div className="mb-6 rounded-xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-900">
      <p className="font-bold">
        {doc.duplicate_of ? "This exact file was uploaded before" : "This document contains invoices that are already in the system"}
      </p>
      {doc.duplicate_of && (
        <p className="mt-1">
          Same file contents as{" "}
          <Link href={`/documents/${doc.duplicate_of}`} className="font-semibold underline hover:text-accent">
            {doc.duplicate_of_name}
          </Link>
          {doc.duplicate_of_created_at && <>, uploaded {formatDate(doc.duplicate_of_created_at, true)}</>}.
        </p>
      )}
      {invoices.length > 0 && (
        <ul className="mt-2 space-y-1">
          {invoices.map((inv) =>
            inv.issues
              .filter((i) => i.code === "duplicate")
              .map((i) => (
                <li key={i.id}>
                  • Invoice #{inv.seq} {inv.invoice_number && <span className="font-semibold">({inv.invoice_number})</span>} matches{" "}
                  {i.related_invoice_id ? (
                    <Link href={`/invoices/${i.related_invoice_id}`} className="font-semibold underline hover:text-accent">
                      an invoice in {i.related_document_name ?? "another document"}
                    </Link>
                  ) : (
                    "an existing invoice"
                  )}
                  {" "}- {i.message.includes("invoice number") ? "same supplier and invoice number" : "same supplier, date and total"}
                </li>
              )),
          )}
        </ul>
      )}
      <p className="mt-2 text-xs text-red-700">
        Duplicates are held in the review queue so they are not paid twice. Open the invoice to approve it if it really is a separate bill,
        or delete this document.
      </p>
    </div>
  );
}

function InvoiceList({ invoices }: { invoices: Invoice[] }) {
  if (!invoices.length) return <Card><Empty title="No invoices extracted">The document may still be processing, or nothing that looks like an invoice was found.</Empty></Card>;
  return (
    <div className="space-y-3">
      {invoices.map((inv) => {
        const errors = inv.issues.filter((i) => i.severity === "error");
        const warnings = inv.issues.filter((i) => i.severity === "warning");
        return (
          <Link key={inv.id} href={`/invoices/${inv.id}`} className="card block p-5 transition hover:border-navy-100 hover:shadow-md">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-navy-50 text-xs font-bold text-navy-700">
                    #{inv.seq}
                  </span>
                  <div>
                    <p className="font-bold text-navy-900">{inv.invoice_number ?? <span className="text-slate-400 italic">No invoice number</span>}</p>
                    <p className="text-xs text-slate-500">
                      {inv.supplier_name ?? "Unknown supplier"} → {inv.customer_name ?? "unknown customer"}
                    </p>
                  </div>
                </div>
              </div>
              <div className="text-right">
                <p className="text-lg font-bold text-navy-900">{formatMoney(inv.total, inv.currency)}</p>
                <p className="text-xs text-slate-500">{formatDate(inv.invoice_date)}</p>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <StatusBadge status={inv.status} />
              <DuplicateBadge count={inv.issues.some((i) => i.code === "duplicate") ? 1 : 0} />
              <Pill>{inv.extractor === "llm" ? "AI extracted" : inv.extractor === "sheet" ? "Spreadsheet columns" : "Rule based"}</Pill>
              {inv.page_from && (
                <Pill>
                  {inv.page_from === inv.page_to ? `Page ${inv.page_from}` : `Pages ${inv.page_from}–${inv.page_to}`}
                </Pill>
              )}
              {errors.length > 0 && <Pill className="bg-red-50 text-red-700">{errors.length} error(s)</Pill>}
              {warnings.length > 0 && <Pill className="bg-amber-50 text-amber-700">{warnings.length} warning(s)</Pill>}
            </div>
            {errors.length > 0 && (
              <ul className="mt-3 space-y-1 text-sm text-red-700">
                {errors.slice(0, 3).map((i) => (
                  <li key={i.id}>• {i.message}</li>
                ))}
              </ul>
            )}
          </Link>
        );
      })}
    </div>
  );
}

function PagesView({ id, total, kind }: { id: string; total: number; kind: string }) {
  const [from, setFrom] = useState(1);
  const [pages, setPages] = useState<Page[] | null>(null);
  const COUNT = 5;

  useEffect(() => {
    api<{ pages: Page[] }>(`/api/documents/${id}/pages?from=${from}&count=${COUNT}`).then((r) => setPages(r.pages));
  }, [id, from]);

  if (!pages) return <Spinner />;
  if (!pages.length) return <Card><Empty title="No text extracted yet" /></Card>;

  return (
    <div className="space-y-4">
      {pages.map((p) => (
        <Card
          key={p.page_no}
          title={kind === "spreadsheet" || kind === "csv" ? `Sheet: ${p.sheet_name ?? p.page_no}` : `Page ${p.page_no}`}
          actions={
            <span className="flex items-center gap-2">
              <Pill>{p.method === "ocr" ? "OCR" : p.method === "sheet" ? "Spreadsheet" : "Text layer"}</Pill>
              {p.ocr_confidence !== null && (
                <Pill className={p.ocr_confidence < 60 ? "bg-red-50 text-red-700" : p.ocr_confidence < 80 ? "bg-amber-50 text-amber-700" : "bg-leaf-50 text-leaf"}>
                  {p.ocr_confidence}% confidence
                </Pill>
              )}
            </span>
          }
        >
          <pre className="max-h-96 overflow-auto font-mono text-xs leading-relaxed whitespace-pre-wrap text-slate-700">
            {p.content || <span className="text-slate-400 italic">(no text on this page)</span>}
          </pre>
        </Card>
      ))}
      {total > COUNT && (
        <div className="flex items-center justify-between text-sm text-slate-600">
          <span>
            Pages {from}–{Math.min(from + COUNT - 1, total)} of {total}
          </span>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" disabled={from <= 1} onClick={() => setFrom(Math.max(1, from - COUNT))}>
              Previous
            </Button>
            <Button size="sm" variant="secondary" disabled={from + COUNT > total} onClick={() => setFrom(from + COUNT)}>
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function History({ events }: { events: Detail["events"] }) {
  return (
    <Card bodyClass="p-0">
      <ol className="relative">
        {events.map((e) => (
          <li key={e.id} className="flex gap-4 border-b border-slate-100 px-5 py-3 last:border-0">
            <span
              className={cx(
                "mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full",
                e.level === "error" ? "bg-red-500" : e.level === "warn" ? "bg-amber-500" : "bg-leaf",
              )}
            />
            <div className="flex-1">
              <p className="text-sm text-slate-800">
                <span className="mr-2 font-semibold text-navy-900 capitalize">{e.stage}</span>
                {e.message}
              </p>
              <p className="text-xs text-slate-500">
                {formatDate(e.created_at, true)}
                {e.duration_ms !== null && ` · ${formatDuration(e.duration_ms)}`}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}
