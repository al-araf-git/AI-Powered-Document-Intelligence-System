"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState, type FormEvent } from "react";
import { api, formatBytes, formatDate, formatDuration } from "@/lib/client";
import { usePolling } from "@/lib/usePolling";
import { Alert, Button, ButtonLink, Card, Empty, DuplicateBadge, KindIcon, PageHeader, Progress, Spinner, StatusBadge } from "@/components/ui";

type Doc = {
  id: string;
  original_name: string;
  file_kind: string;
  size_bytes: number;
  status: string;
  progress: number;
  page_count: number | null;
  error: string | null;
  created_at: string;
  processing_ms: number | null;
  uploaded_by_name: string | null;
  invoice_count: number;
  review_count: number;
  error_count: number;
  duplicate_of: string | null;
  duplicate_count: number;
};

const FIELDS = ["q", "status", "kind", "duplicates", "supplier", "from", "to", "minTotal", "maxTotal"] as const;

function DocumentsInner() {
  const router = useRouter();
  const params = useSearchParams();
  const [data, setData] = useState<{ items: Doc[]; total: number; limit: number } | null>(null);
  const [error, setError] = useState("");
  const [showMore, setShowMore] = useState(() => ["supplier", "from", "to", "minTotal", "maxTotal"].some((k) => params.get(k)));
  const page = Number(params.get("page") ?? 1);

  const load = useCallback(() => {
    api<{ items: Doc[]; total: number; limit: number }>(`/api/documents?${params.toString()}`)
      .then((d) => {
        setData(d);
        setError("");
      })
      .catch((e) => setError(e.message));
  }, [params]);

  useEffect(() => {
    load();
  }, [load]);
  usePolling(load, 3000, Boolean(data?.items.some((d) => d.status === "queued" || d.status === "processing")));

  function applyFilters(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const sp = new URLSearchParams();
    for (const k of FIELDS) {
      const v = String(form.get(k) ?? "").trim();
      if (v) sp.set(k, v);
    }
    router.push(`/documents?${sp.toString()}`);
  }

  const setPage = (p: number) => {
    const sp = new URLSearchParams(params.toString());
    sp.set("page", String(p));
    router.push(`/documents?${sp.toString()}`);
  };

  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const filtered = FIELDS.some((k) => params.get(k));

  return (
    <>
      <PageHeader
        eyebrow="Library"
        title="Documents"
        description="Everything that has been uploaded, with filters on the extracted invoice data."
        actions={<ButtonLink href="/upload">Upload</ButtonLink>}
      />

      <form onSubmit={applyFilters} className="card mb-6 p-4" key={params.toString()}>
        <div className="grid gap-3 md:grid-cols-[2fr_1fr_1fr_1fr_auto]">
          <input name="q" defaultValue={params.get("q") ?? ""} placeholder="Search file name, invoice no., supplier or text…" className="input" />
          <select name="status" defaultValue={params.get("status") ?? ""} className="input">
            <option value="">Any status</option>
            <option value="queued">Queued</option>
            <option value="processing">Processing</option>
            <option value="processed">Processed</option>
            <option value="needs_review">Needs review</option>
            <option value="failed">Failed</option>
          </select>
          <select name="kind" defaultValue={params.get("kind") ?? ""} className="input">
            <option value="">Any file type</option>
            <option value="pdf">PDF</option>
            <option value="image">Image</option>
            <option value="spreadsheet">Excel</option>
            <option value="csv">CSV</option>
          </select>
          <select name="duplicates" defaultValue={params.get("duplicates") ?? ""} className="input">
            <option value="">All documents</option>
            <option value="1">Duplicates only</option>
          </select>
          <div className="flex gap-2">
            <Button type="submit">Filter</Button>
            {filtered && (
              <Button type="button" variant="ghost" onClick={() => router.push("/documents")}>
                Reset
              </Button>
            )}
          </div>
        </div>
        <button type="button" onClick={() => setShowMore((s) => !s)} className="mt-3 text-xs font-semibold text-navy-700 hover:text-accent">
          {showMore ? "Fewer filters" : "More filters (supplier, date, amount)"}
        </button>
        {showMore && (
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label className="label">Supplier</label>
              <input name="supplier" defaultValue={params.get("supplier") ?? ""} className="input" />
            </div>
            <div>
              <label className="label">Invoice date from</label>
              <input type="date" name="from" defaultValue={params.get("from") ?? ""} className="input" />
            </div>
            <div>
              <label className="label">Invoice date to</label>
              <input type="date" name="to" defaultValue={params.get("to") ?? ""} className="input" />
            </div>
            <div>
              <label className="label">Min total</label>
              <input type="number" step="0.01" name="minTotal" defaultValue={params.get("minTotal") ?? ""} className="input" />
            </div>
            <div>
              <label className="label">Max total</label>
              <input type="number" step="0.01" name="maxTotal" defaultValue={params.get("maxTotal") ?? ""} className="input" />
            </div>
          </div>
        )}
      </form>

      {error && <Alert>{error}</Alert>}

      <Card bodyClass="overflow-x-auto">
        {!data ? (
          <div className="flex items-center gap-2 p-6 text-sm text-slate-500">
            <Spinner /> Loading…
          </div>
        ) : data.items.length === 0 ? (
          <Empty title={filtered ? "No documents match these filters" : "No documents yet"}>
            {!filtered && (
              <Link href="/upload" className="font-semibold text-accent">
                Upload some files
              </Link>
            )}
          </Empty>
        ) : (
          <table className="table-base min-w-[860px]">
            <thead>
              <tr>
                <th>Document</th>
                <th>Status</th>
                <th className="text-right">Invoices</th>
                <th className="text-right">Pages</th>
                <th>Uploaded</th>
                <th className="text-right">Time</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((d) => (
                <tr key={d.id} className="cursor-pointer" onClick={() => router.push(`/documents/${d.id}`)}>
                  <td>
                    <div className="flex items-center gap-3">
                      <KindIcon kind={d.file_kind} />
                      <div className="min-w-0">
                        <Link
                          href={`/documents/${d.id}`}
                          className="block max-w-xs truncate font-semibold text-navy-900 hover:text-accent"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {d.original_name}
                        </Link>
                        <p className="text-xs text-slate-500">
                          {formatBytes(d.size_bytes)}
                          {d.uploaded_by_name && ` · ${d.uploaded_by_name}`}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="w-44">
                    <div className="flex flex-wrap gap-1.5">
                      <StatusBadge status={d.status} />
                      <DuplicateBadge exactCopy={Boolean(d.duplicate_of)} count={d.duplicate_count} />
                    </div>
                    {(d.status === "processing" || d.status === "queued") && (
                      <div className="mt-1.5">
                        <Progress value={d.progress} />
                      </div>
                    )}
                    {d.status === "failed" && d.error && (
                      <p className="mt-1 max-w-[16rem] truncate text-xs text-red-600" title={d.error}>
                        {d.error}
                      </p>
                    )}
                  </td>
                  <td className="text-right">
                    <span className="font-semibold text-navy-900">{d.invoice_count}</span>
                    {d.review_count > 0 && <span className="ml-1.5 text-xs text-amber-700">({d.review_count} to review)</span>}
                  </td>
                  <td className="text-right text-slate-600">{d.page_count ?? "—"}</td>
                  <td className="text-slate-600">{formatDate(d.created_at, true)}</td>
                  <td className="text-right text-slate-600">{formatDuration(d.processing_ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      {data && pages > 1 && (
        <div className="mt-4 flex items-center justify-between text-sm text-slate-600">
          <span>
            {data.total} documents · page {page} of {pages}
          </span>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <Button variant="secondary" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

export default function DocumentsPage() {
  return (
    <Suspense>
      <DocumentsInner />
    </Suspense>
  );
}
