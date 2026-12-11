"use client";

import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import { api, formatBytes } from "@/lib/client";
import { usePolling } from "@/lib/usePolling";
import { Alert, Button, Card, cx, PageHeader, Progress, Spinner, StatusBadge } from "@/components/ui";

const ACCEPT = ".pdf,.jpg,.jpeg,.png,.tif,.tiff,.xlsx,.xls,.csv";
const ALLOWED = /\.(pdf|jpe?g|png|tiff?|xlsx|xls|csv)$/i;
const MAX_MB = 50;

type UploadResult =
  | { ok: true; id: string; name: string; kind: string; duplicateOf: string | null }
  | { ok: false; name: string; error: string };

type Tracked = { id: string; name: string; status: string; progress: number; error: string | null; lastEvent?: string };

export default function UploadPage() {
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [rejected, setRejected] = useState<{ name: string; error: string }[]>([]);
  const [tracked, setTracked] = useState<Tracked[]>([]);
  const [dupes, setDupes] = useState<string[]>([]);

  function addFiles(list: FileList | null) {
    if (!list) return;
    const next: File[] = [];
    const bad: { name: string; error: string }[] = [];
    for (const f of Array.from(list)) {
      if (!ALLOWED.test(f.name)) bad.push({ name: f.name, error: "File type not supported" });
      else if (f.size > MAX_MB * 1024 * 1024) bad.push({ name: f.name, error: `Larger than ${MAX_MB} MB` });
      else if (!files.some((x) => x.name === f.name && x.size === f.size)) next.push(f);
    }
    setRejected(bad);
    setFiles((cur) => [...cur, ...next].slice(0, 20));
  }

  function upload() {
    if (!files.length) return;
    setError("");
    setUploadPct(0);
    const body = new FormData();
    files.forEach((f) => body.append("files", f));

    // XHR instead of fetch so we can show upload progress for big PDFs
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/documents");
    xhr.upload.onprogress = (e) => e.lengthComputable && setUploadPct(Math.round((e.loaded / e.total) * 100));
    xhr.onerror = () => {
      setUploadPct(null);
      setError("Upload failed - check your connection and try again.");
    };
    xhr.onload = () => {
      setUploadPct(null);
      let data: { results?: UploadResult[]; error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status === 401) {
        window.location.replace("/login?next=/upload");
        return;
      }
      if (!data.results) {
        setError(data.error ?? `Upload failed (${xhr.status})`);
        return;
      }
      const ok = data.results.filter((r): r is Extract<UploadResult, { ok: true }> => r.ok);
      setRejected(data.results.filter((r): r is Extract<UploadResult, { ok: false }> => !r.ok));
      setDupes(ok.filter((r) => r.duplicateOf).map((r) => r.name));
      setTracked((cur) => [
        ...ok.map((r) => ({ id: r.id, name: r.name, status: "queued", progress: 0, error: null })),
        ...cur,
      ]);
      setFiles([]);
    };
    xhr.send(body);
  }

  const active = tracked.some((t) => t.status === "queued" || t.status === "processing");
  const refresh = useCallback(async () => {
    const pending = tracked.filter((t) => t.status === "queued" || t.status === "processing");
    const updates = await Promise.all(
      pending.map((t) =>
        api<{ id: string; status: string; progress: number; error: string | null; last_event: string }>(
          `/api/documents/${t.id}/status`,
        ).catch(() => null),
      ),
    );
    setTracked((cur) =>
      cur.map((t) => {
        const u = updates.find((x) => x?.id === t.id);
        return u ? { ...t, status: u.status, progress: u.progress, error: u.error, lastEvent: u.last_event } : t;
      }),
    );
  }, [tracked]);
  usePolling(refresh, 1500, active);

  const totalSize = files.reduce((s, f) => s + f.size, 0);

  return (
    <>
      <PageHeader
        eyebrow="Intake"
        title="Upload documents"
        description="Invoices, receipts and statements. PDFs can be digital or scanned; large files are split into individual invoices automatically."
      />

      <div className="grid gap-6 lg:grid-cols-[1.3fr_1fr]">
        <div className="space-y-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              addFiles(e.dataTransfer.files);
            }}
            onClick={() => input.current?.click()}
            className={cx(
              "flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-14 text-center transition",
              dragging ? "border-accent bg-accent-50" : "border-slate-300 bg-white hover:border-navy-700 hover:bg-navy-50/40",
            )}
          >
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-navy-800 text-white">
              <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M12 16V4m0 0-4 4m4-4 4 4M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <p className="mt-4 font-semibold text-navy-900">Drop files here or click to browse</p>
            <p className="mt-1 text-sm text-slate-500">PDF, JPG, PNG, TIFF, XLSX, XLS, CSV · up to {MAX_MB} MB each · 20 files at a time</p>
            <input
              ref={input}
              type="file"
              multiple
              accept={ACCEPT}
              className="hidden"
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </div>

          {rejected.length > 0 && (
            <Alert>
              <p className="font-semibold">Some files were not accepted</p>
              <ul className="mt-1 list-disc pl-5">
                {rejected.map((r) => (
                  <li key={r.name}>
                    {r.name} — {r.error}
                  </li>
                ))}
              </ul>
            </Alert>
          )}
          {error && <Alert>{error}</Alert>}
          {dupes.length > 0 && (
            <Alert tone="info">
              Already uploaded before: {dupes.join(", ")}. They were accepted again and will be checked for duplicate invoices.
            </Alert>
          )}

          {files.length > 0 && (
            <Card
              title={`${files.length} file${files.length > 1 ? "s" : ""} selected · ${formatBytes(totalSize)}`}
              actions={
                <button onClick={() => setFiles([])} className="text-xs font-semibold text-slate-500 hover:text-red-600">
                  Clear
                </button>
              }
              bodyClass=""
            >
              <ul className="max-h-72 divide-y divide-slate-100 overflow-auto">
                {files.map((f, i) => (
                  <li key={f.name + i} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                    <span className="truncate text-slate-700">{f.name}</span>
                    <span className="flex shrink-0 items-center gap-3 text-xs text-slate-500">
                      {formatBytes(f.size)}
                      <button
                        onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))}
                        className="text-slate-400 hover:text-red-600"
                        aria-label={`Remove ${f.name}`}
                      >
                        ✕
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
              <div className="border-t border-slate-100 px-5 py-4">
                {uploadPct !== null ? (
                  <div>
                    <div className="mb-1.5 flex justify-between text-xs text-slate-500">
                      <span>Uploading…</span>
                      <span>{uploadPct}%</span>
                    </div>
                    <Progress value={uploadPct} tone="accent" />
                  </div>
                ) : (
                  <Button onClick={upload} className="w-full">
                    Upload and process
                  </Button>
                )}
              </div>
            </Card>
          )}
        </div>

        <Card title="Processing status" bodyClass="">
          {tracked.length === 0 ? (
            <div className="px-5 py-10 text-center text-sm text-slate-500">
              Files you upload here will show their progress live.
              <br />
              Older uploads are on the{" "}
              <Link href="/documents" className="font-semibold text-navy-700 hover:text-accent">
                documents page
              </Link>
              .
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {tracked.map((t) => (
                <li key={t.id} className="px-5 py-3.5">
                  <div className="flex items-center justify-between gap-3">
                    <Link href={`/documents/${t.id}`} className="truncate text-sm font-semibold text-navy-900 hover:text-accent">
                      {t.name}
                    </Link>
                    <StatusBadge status={t.status} />
                  </div>
                  {(t.status === "queued" || t.status === "processing") && (
                    <div className="mt-2 flex items-center gap-3">
                      <Progress value={t.progress} />
                      <span className="w-9 text-right text-xs text-slate-500">{t.progress}%</span>
                    </div>
                  )}
                  {t.status === "processing" && t.lastEvent && <p className="mt-1 text-xs text-slate-500">{t.lastEvent}</p>}
                  {t.error && <p className="mt-1 text-xs text-red-600">{t.error}</p>}
                  {t.status === "queued" && t.progress === 0 && (
                    <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500">
                      <Spinner className="h-3 w-3" /> Waiting for a worker
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
