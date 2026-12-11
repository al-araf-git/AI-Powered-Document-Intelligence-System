"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api, formatDate, formatDuration } from "@/lib/client";
import { Alert, Button, ButtonLink, Card, Empty, DuplicateBadge, KindIcon, PageHeader, Progress, Spinner, StatusBadge } from "@/components/ui";
import { usePolling } from "@/lib/usePolling";

type Stats = {
  documents: {
    total: number;
    in_progress: number;
    processed: number;
    needs_review: number;
    failed: number;
    avg_ms: number | null;
    pages: number;
  };
  invoices: { total: number; needs_review: number; reviewed: number; duplicates: number };
  issues: { code: string; n: number }[];
  recent: { id: string; original_name: string; file_kind: string; status: string; progress: number; created_at: string; invoice_count: number; duplicate_of: string | null; duplicate_count: number }[];
  kinds: { file_kind: string; n: number }[];
};

const ISSUE_LABELS: Record<string, string> = {
  missing_field: "Missing fields",
  total_mismatch: "Total doesn't add up",
  line_items_sum: "Line items ≠ subtotal",
  line_item_math: "Qty × price mismatch",
  duplicate: "Possible duplicates",
  low_confidence: "Low confidence",
  future_date: "Future dated",
  tax_rate: "Unusual tax rate",
  negative_amount: "Negative amounts",
};

export default function DashboardPage() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(() => api<Stats>("/api/stats").then(setStats).catch((e) => setError(e.message)), []);
  useEffect(() => {
    load();
  }, [load]);
  usePolling(load, 4000, Boolean(stats && stats.documents.in_progress > 0));

  async function retryFailed() {
    setRetrying(true);
    try {
      const r = await api<{ queued: number }>("/api/documents/reprocess-failed", { method: "POST" });
      setNotice(`${r.queued} failed document(s) sent back to the queue.`);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRetrying(false);
    }
  }

  if (error) return <Alert>{error}</Alert>;
  if (!stats)
    return (
      <div className="flex items-center gap-2 text-sm text-slate-500">
        <Spinner /> Loading…
      </div>
    );

  const d = stats.documents;
  const done = d.processed + d.needs_review;
  const successRate = done + d.failed ? Math.round((done / (done + d.failed)) * 1000) / 10 : null;

  const tiles = [
    { label: "Documents", value: d.total, hint: `${d.pages.toLocaleString()} pages read`, href: "/documents" },
    { label: "Invoices extracted", value: stats.invoices.total, hint: `${stats.invoices.reviewed} reviewed by staff`, href: "/review" },
    { label: "Waiting for review", value: stats.invoices.needs_review, hint: stats.invoices.duplicates ? `${stats.invoices.duplicates} possible duplicate${stats.invoices.duplicates === 1 ? "" : "s"}` : "flagged by validation", href: "/review", tone: "accent" },
    { label: "Failed", value: d.failed, hint: successRate !== null ? `${successRate}% success rate` : "nothing processed yet", href: "/documents?status=failed", tone: d.failed ? "red" : undefined },
  ];

  return (
    <>
      <PageHeader
        eyebrow="Overview"
        title="Processing dashboard"
        description="What came in, what was extracted and what still needs a person to look at it."
        actions={
          <>
            {d.failed > 0 && (
              <Button variant="secondary" onClick={retryFailed} disabled={retrying}>
                {retrying && <Spinner />} Retry failed
              </Button>
            )}
            <ButtonLink href="/upload">Upload documents</ButtonLink>
          </>
        }
      />
      {notice && (
        <div className="mb-4">
          <Alert tone="success">{notice}</Alert>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {tiles.map((t) => (
          <Link key={t.label} href={t.href} className="card group p-5 transition hover:border-navy-100 hover:shadow-md">
            <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{t.label}</p>
            <p
              className={
                "mt-2 text-3xl font-bold " +
                (t.tone === "accent" ? "text-accent" : t.tone === "red" ? "text-red-600" : "text-navy-900")
              }
            >
              {t.value.toLocaleString()}
            </p>
            <p className="mt-1 text-xs text-slate-500">{t.hint}</p>
          </Link>
        ))}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card
          className="lg:col-span-2"
          title="Recent uploads"
          actions={
            <Link href="/documents" className="text-xs font-semibold text-navy-700 hover:text-accent">
              View all →
            </Link>
          }
          bodyClass=""
        >
          {stats.recent.length === 0 ? (
            <Empty title="Nothing uploaded yet">
              <Link href="/upload" className="font-semibold text-accent">Upload your first documents</Link>
            </Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {stats.recent.map((r) => (
                <li key={r.id}>
                  <Link href={`/documents/${r.id}`} className="flex items-center gap-4 px-5 py-3 hover:bg-navy-50/50">
                    <KindIcon kind={r.file_kind} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-navy-900">{r.original_name}</p>
                      <p className="text-xs text-slate-500">
                        {formatDate(r.created_at, true)} · {r.invoice_count} invoice{r.invoice_count === 1 ? "" : "s"}
                      </p>
                      {(r.status === "processing" || r.status === "queued") && (
                        <div className="mt-1.5 max-w-xs">
                          <Progress value={r.progress} />
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <StatusBadge status={r.status} />
                      <DuplicateBadge exactCopy={Boolean(r.duplicate_of)} count={r.duplicate_count} />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="space-y-6">
          <Card title="Most common issues">
            {stats.issues.length === 0 ? (
              <p className="text-sm text-slate-500">No validation issues recorded.</p>
            ) : (
              <ul className="space-y-3">
                {stats.issues.map((i) => {
                  const max = stats.issues[0].n;
                  return (
                    <li key={i.code}>
                      <div className="mb-1 flex justify-between text-sm">
                        <span className="text-slate-700">{ISSUE_LABELS[i.code] ?? i.code}</span>
                        <span className="font-semibold text-navy-900">{i.n}</span>
                      </div>
                      <Progress value={(i.n / max) * 100} tone="accent" />
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card title="Pipeline">
            <dl className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <dt className="text-xs text-slate-500">In progress</dt>
                <dd className="text-lg font-bold text-navy-900">{d.in_progress}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Avg. processing</dt>
                <dd className="text-lg font-bold text-navy-900">{formatDuration(d.avg_ms)}</dd>
              </div>
              {stats.kinds.map((k) => (
                <div key={k.file_kind}>
                  <dt className="text-xs text-slate-500 uppercase">{k.file_kind}</dt>
                  <dd className="text-lg font-bold text-navy-900">{k.n}</dd>
                </div>
              ))}
            </dl>
          </Card>
        </div>
      </div>
    </>
  );
}
