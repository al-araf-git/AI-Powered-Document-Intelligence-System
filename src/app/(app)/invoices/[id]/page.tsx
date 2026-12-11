"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, formatDate, formatMoney } from "@/lib/client";
import { Alert, DuplicateBadge, Button, Card, cx, PageHeader, Pill, Spinner, StatusBadge } from "@/components/ui";

type LineItem = { description: string | null; quantity: number | null; unit_price: number | null; amount: number | null };
type Invoice = {
  id: string;
  document_id: string;
  original_name: string;
  seq: number;
  page_from: number | null;
  page_to: number | null;
  invoice_number: string | null;
  invoice_date: string | null;
  supplier_name: string | null;
  customer_name: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  currency: string | null;
  line_items: LineItem[];
  confidence: Record<string, number>;
  extractor: string;
  status: string;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
};
type Issue = {
  id: number;
  code: string;
  field: string | null;
  severity: string;
  message: string;
  related_invoice_id?: string | null;
  related_document_name?: string | null;
};
type Correction = { id: number; field: string; old_value: unknown; new_value: unknown; corrected_by_name: string | null; created_at: string };
type Data = {
  invoice: Invoice;
  issues: Issue[];
  corrections: Correction[];
  pages: { page_no: number; method: string; ocr_confidence: number | null; content: string; sheet_name: string | null }[];
  extraction: { llmError: string | null; ungrounded: string[]; model: string | null };
};

type Form = {
  invoice_number: string;
  invoice_date: string;
  supplier_name: string;
  customer_name: string;
  subtotal: string;
  tax: string;
  total: string;
  currency: string;
  line_items: { description: string; quantity: string; unit_price: string; amount: string }[];
};

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const amt = (v: number | null) => (v === null || v === undefined ? "" : v.toFixed(2));
const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(/,/g, "")));

function toForm(i: Invoice): Form {
  return {
    invoice_number: str(i.invoice_number),
    invoice_date: str(i.invoice_date),
    supplier_name: str(i.supplier_name),
    customer_name: str(i.customer_name),
    subtotal: amt(i.subtotal),
    tax: amt(i.tax),
    total: amt(i.total),
    currency: str(i.currency),
    line_items: i.line_items.map((l) => ({
      description: str(l.description),
      quantity: str(l.quantity),
      unit_price: amt(l.unit_price),
      amount: amt(l.amount),
    })),
  };
}

function toPayload(f: Form) {
  return {
    invoice_number: f.invoice_number || null,
    invoice_date: f.invoice_date || null,
    supplier_name: f.supplier_name || null,
    customer_name: f.customer_name || null,
    subtotal: num(f.subtotal),
    tax: num(f.tax),
    total: num(f.total),
    currency: f.currency || null,
    line_items: f.line_items
      .filter((l) => l.description || l.amount)
      .map((l) => ({
        description: l.description || null,
        quantity: num(l.quantity),
        unit_price: num(l.unit_price),
        amount: num(l.amount),
      })),
  };
}

const FIELDS: { key: keyof Omit<Form, "line_items">; label: string; type?: string; wide?: boolean }[] = [
  { key: "invoice_number", label: "Invoice number" },
  { key: "invoice_date", label: "Invoice date", type: "date" },
  { key: "supplier_name", label: "Supplier", wide: true },
  { key: "customer_name", label: "Customer", wide: true },
  { key: "subtotal", label: "Subtotal", type: "number" },
  { key: "tax", label: "Tax", type: "number" },
  { key: "total", label: "Total", type: "number" },
  { key: "currency", label: "Currency" },
];

function ConfidenceTag({ value }: { value: number | undefined }) {
  if (value === undefined) return <span className="text-[11px] font-medium text-slate-400">not found</span>;
  const pct = Math.round(value * 100);
  const cls = pct >= 85 ? "text-leaf" : pct >= 60 ? "text-amber-600" : "text-red-600";
  return <span className={cx("text-[11px] font-semibold", cls)}>{pct}%</span>;
}

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<Data | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");

  const load = useCallback(
    () =>
      api<Data>(`/api/invoices/${id}`)
        .then((d) => {
          setData(d);
          setForm(toForm(d.invoice));
        })
        .catch((e) => setError(e.message)),
    [id],
  );

  useEffect(() => {
    load();
  }, [load]);

  const dirty = useMemo(
    () => data && form && JSON.stringify(toPayload(form)) !== JSON.stringify(toPayload(toForm(data.invoice))),
    [data, form],
  );

  const liveCheck = useMemo(() => {
    if (!form) return null;
    const p = toPayload(form);
    const itemsSum = p.line_items.reduce((s, l) => s + (l.amount ?? 0), 0);
    return {
      itemsSum: Math.round(itemsSum * 100) / 100,
      calcTotal: p.subtotal !== null && p.tax !== null ? Math.round((p.subtotal + p.tax) * 100) / 100 : null,
      total: p.total,
      subtotal: p.subtotal,
    };
  }, [form]);

  async function save(markReviewed: boolean) {
    if (!form) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await api<{ status: string; issues: Issue[] }>(`/api/invoices/${id}`, {
        method: "PATCH",
        json: { changes: toPayload(form), markReviewed },
      });
      await load();
      setNotice(
        markReviewed
          ? "Saved and marked as reviewed."
          : res.issues.some((i) => i.severity === "error")
            ? "Saved. Some checks still fail - see the issues list."
            : "Saved. All checks pass.",
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (error && !data) return <Alert>{error}</Alert>;
  if (!data || !form)
    return (
      <div className="flex items-center gap-2 text-sm text-slate-500">
        <Spinner /> Loading…
      </div>
    );

  const inv = data.invoice;
  const issuesFor = (field: string) => data.issues.filter((i) => i.field === field);
  const set = (k: keyof Omit<Form, "line_items">, v: string) => setForm({ ...form, [k]: v });
  const setItem = (i: number, k: keyof Form["line_items"][number], v: string) =>
    setForm({ ...form, line_items: form.line_items.map((l, j) => (j === i ? { ...l, [k]: v } : l)) });

  return (
    <>
      <Link href={`/documents/${inv.document_id}`} className="mb-4 inline-block text-sm font-medium text-slate-500 hover:text-navy-900">
        ← {inv.original_name}
      </Link>
      <PageHeader
        eyebrow={`Invoice ${inv.seq}${inv.page_from ? ` · page ${inv.page_from}${inv.page_to !== inv.page_from ? `–${inv.page_to}` : ""}` : ""}`}
        title={inv.invoice_number ?? "Invoice without number"}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={inv.status} />
            <DuplicateBadge count={data.issues.some((i) => i.code === "duplicate") ? 1 : 0} />
            <Pill>{inv.extractor === "llm" ? `AI extracted${data.extraction.model ? ` (${data.extraction.model})` : ""}` : inv.extractor === "sheet" ? "Spreadsheet columns" : "Rule based extractor"}</Pill>
            {inv.reviewed_by_name && (
              <span>
                Reviewed by {inv.reviewed_by_name} on {formatDate(inv.reviewed_at, true)}
              </span>
            )}
          </span>
        }
        actions={
          <>
            <Button variant="secondary" onClick={() => save(false)} disabled={saving || !dirty}>
              Save changes
            </Button>
            <Button onClick={() => save(true)} disabled={saving}>
              {saving && <Spinner />}
              {dirty ? "Save & approve" : "Approve"}
            </Button>
          </>
        }
      />

      <div className="mb-4 space-y-2">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        {data.issues
          .filter((i) => i.code === "duplicate")
          .map((i) => (
            <Alert key={i.id}>
              <span className="font-semibold">Possible duplicate.</span> {i.message}.{" "}
              {i.related_invoice_id && (
                <Link href={`/invoices/${i.related_invoice_id}`} className="font-semibold underline">
                  Open the earlier invoice
                </Link>
              )}
            </Alert>
          ))}
        {data.extraction.llmError && (
          <Alert tone="info">The AI model was unavailable for this document ({data.extraction.llmError}); values come from the rule based fallback.</Alert>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.6fr_1fr]">
        <div className="space-y-6">
          <Card title="Extracted fields" actions={<span className="text-xs text-slate-500">Edit anything that is wrong, then save</span>}>
            <div className="grid gap-4 sm:grid-cols-2">
              {FIELDS.map((f) => {
                const fieldIssues = issuesFor(f.key);
                const hasError = fieldIssues.some((i) => i.severity === "error");
                return (
                  <div key={f.key} className={f.wide ? "sm:col-span-1" : ""}>
                    <div className="mb-1 flex items-center justify-between">
                      <label className="label mb-0" htmlFor={f.key}>
                        {f.label}
                      </label>
                      <ConfidenceTag value={inv.confidence[f.key]} />
                    </div>
                    <input
                      id={f.key}
                      type={f.type ?? "text"}
                      step={f.type === "number" ? "0.01" : undefined}
                      value={form[f.key]}
                      onChange={(e) => set(f.key, e.target.value)}
                      className={cx("input", hasError && "border-red-300 bg-red-50/40", !hasError && fieldIssues.length > 0 && "border-amber-300")}
                    />
                    {fieldIssues.map((i) => (
                      <p key={i.id} className={cx("mt-1 text-xs", i.severity === "error" ? "text-red-600" : "text-amber-700")}>
                        {i.message}
                      </p>
                    ))}
                  </div>
                );
              })}
            </div>
          </Card>

          <Card
            title={`Line items (${form.line_items.length})`}
            actions={
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setForm({ ...form, line_items: [...form.line_items, { description: "", quantity: "", unit_price: "", amount: "" }] })}
              >
                + Add line
              </Button>
            }
            bodyClass="overflow-x-auto"
          >
            {form.line_items.length === 0 ? (
              <p className="px-5 py-6 text-sm text-slate-500">No line items were found on this invoice.</p>
            ) : (
              <table className="table-base min-w-[640px]">
                <thead>
                  <tr>
                    <th>Description</th>
                    <th className="w-24">Qty</th>
                    <th className="w-32">Unit price</th>
                    <th className="w-32">Amount</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody>
                  {form.line_items.map((l, i) => {
                    const q = num(l.quantity);
                    const u = num(l.unit_price);
                    const a = num(l.amount);
                    const off = q !== null && u !== null && a !== null && Math.abs(q * u - a) > 0.02;
                    return (
                      <tr key={i}>
                        <td>
                          <input value={l.description} onChange={(e) => setItem(i, "description", e.target.value)} className="input" />
                        </td>
                        <td>
                          <input value={l.quantity} onChange={(e) => setItem(i, "quantity", e.target.value)} className="input" inputMode="decimal" />
                        </td>
                        <td>
                          <input value={l.unit_price} onChange={(e) => setItem(i, "unit_price", e.target.value)} className="input" inputMode="decimal" />
                        </td>
                        <td>
                          <input
                            value={l.amount}
                            onChange={(e) => setItem(i, "amount", e.target.value)}
                            className={cx("input", off && "border-red-300 bg-red-50/40")}
                            inputMode="decimal"
                            title={off ? `Qty × unit price = ${(q! * u!).toFixed(2)}` : undefined}
                          />
                        </td>
                        <td>
                          <button
                            onClick={() => setForm({ ...form, line_items: form.line_items.filter((_, j) => j !== i) })}
                            className="text-slate-400 hover:text-red-600"
                            aria-label="Remove line"
                          >
                            ✕
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {liveCheck && (
              <div className="flex flex-wrap justify-end gap-x-8 gap-y-1 border-t border-slate-100 px-5 py-3 text-sm">
                <span className="text-slate-500">
                  Lines total: <b className="text-navy-900">{formatMoney(liveCheck.itemsSum)}</b>
                  {liveCheck.subtotal !== null && Math.abs(liveCheck.itemsSum - liveCheck.subtotal) > 0.02 && form.line_items.length > 0 && (
                    <span className="ml-1 text-red-600">≠ subtotal</span>
                  )}
                </span>
                {liveCheck.calcTotal !== null && (
                  <span className="text-slate-500">
                    Subtotal + tax: <b className="text-navy-900">{formatMoney(liveCheck.calcTotal)}</b>
                    {liveCheck.total !== null && Math.abs(liveCheck.calcTotal - liveCheck.total) > 0.02 && <span className="ml-1 text-red-600">≠ total</span>}
                  </span>
                )}
              </div>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          <Card title={`Validation (${data.issues.length})`}>
            {data.issues.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-leaf">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-leaf text-xs text-white">✓</span>
                All checks passed
              </p>
            ) : (
              <ul className="space-y-2.5">
                {data.issues.map((i) => (
                  <li key={i.id} className="flex gap-2.5 text-sm">
                    <span className={cx("mt-1.5 h-2 w-2 shrink-0 rounded-full", i.severity === "error" ? "bg-red-500" : "bg-amber-400")} />
                    <span className="text-slate-700">{i.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Source text" bodyClass="p-0">
            {data.pages.length === 0 ? (
              <p className="p-5 text-sm text-slate-500">No text stored for this page range.</p>
            ) : (
              <div className="max-h-[32rem] overflow-auto">
                {data.pages.map((p) => (
                  <div key={p.page_no} className="border-b border-slate-100 p-4 last:border-0">
                    <p className="mb-2 flex items-center gap-2 text-xs font-semibold text-slate-500">
                      {p.sheet_name ? `Sheet ${p.sheet_name}` : `Page ${p.page_no}`}
                      <Pill>{p.method === "ocr" ? `OCR ${p.ocr_confidence ?? ""}%` : p.method}</Pill>
                    </p>
                    <pre className="font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-slate-700">{p.content}</pre>
                  </div>
                ))}
              </div>
            )}
            <div className="border-t border-slate-100 px-4 py-3">
              <a href={`/api/documents/${inv.document_id}/file`} target="_blank" rel="noreferrer" className="text-xs font-semibold text-navy-700 hover:text-accent">
                Open original file ↗
              </a>
            </div>
          </Card>

          {data.corrections.length > 0 && (
            <Card title="Correction history" bodyClass="p-0">
              <ul className="divide-y divide-slate-100">
                {data.corrections.map((c) => (
                  <li key={c.id} className="px-5 py-3 text-sm">
                    <p className="font-medium text-navy-900">{c.field.replace(/_/g, " ")}</p>
                    {c.field !== "line_items" && (
                      <p className="text-slate-600">
                        <span className="line-through decoration-red-400">{str(c.old_value) || "empty"}</span> → {str(c.new_value) || "empty"}
                      </p>
                    )}
                    <p className="text-xs text-slate-500">
                      {c.corrected_by_name ?? "someone"} · {formatDate(c.created_at, true)}
                    </p>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
