"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, formatDate, formatMoney } from "@/lib/client";
import { Alert, Card, cx, DuplicateBadge, Empty, PageHeader, Pill, Spinner, StatusBadge } from "@/components/ui";

type Row = {
  id: string;
  document_id: string;
  invoice_number: string | null;
  invoice_date: string | null;
  supplier_name: string | null;
  total: number | null;
  currency: string | null;
  status: string;
  original_name: string;
  errors: number;
  warnings: number;
  codes: string | null;
  updated_at: string;
};

const CODE_LABEL: Record<string, string> = {
  missing_field: "missing field",
  total_mismatch: "total mismatch",
  line_items_sum: "line sum",
  line_item_math: "qty × price",
  duplicate: "duplicate",
  low_confidence: "low confidence",
  future_date: "future date",
  tax_rate: "tax rate",
  negative_amount: "negative",
  zero_total: "zero total",
};

const TABS = [
  { value: "needs_review", label: "Needs review" },
  { value: "reviewed", label: "Reviewed" },
  { value: "valid", label: "Passed checks" },
  { value: "duplicate", label: "Duplicates" },
];

export default function ReviewPage() {
  const [status, setStatus] = useState("needs_review");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ items: Row[]; total: number }>(
      status === "duplicate" ? "/api/invoices?code=duplicate&limit=100" : `/api/invoices?status=${status}&limit=100`,
    )
      .then((r) => {
        setRows(r.items);
        setTotal(r.total);
      })
      .catch((e) => setError(e.message));
  }, [status]);

  return (
    <>
      <PageHeader
        eyebrow="Quality control"
        title="Review queue"
        description="Invoices that failed a validation rule or were extracted with low confidence. Open one to compare it with the source text and correct it."
      />

      <div className="mb-4 inline-flex rounded-full border border-slate-200 bg-white p-1">
        {TABS.map((t) => (
          <button
            key={t.value}
            onClick={() => {
              if (t.value === status) return;
              setRows(null);
              setStatus(t.value);
            }}
            className={cx(
              "rounded-full px-4 py-1.5 text-sm font-medium transition",
              status === t.value ? "bg-navy-800 text-white" : "text-slate-600 hover:text-navy-900",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && <Alert>{error}</Alert>}

      <Card bodyClass="overflow-x-auto">
        {!rows ? (
          <div className="flex items-center gap-2 p-6 text-sm text-slate-500">
            <Spinner /> Loading…
          </div>
        ) : rows.length === 0 ? (
          <Empty title={status === "needs_review" ? "Nothing waiting for review" : "No invoices here yet"}>
            {status === "needs_review" && "Every extracted invoice has passed validation or been reviewed."}
          </Empty>
        ) : (
          <table className="table-base min-w-[860px]">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Supplier</th>
                <th>Date</th>
                <th className="text-right">Total</th>
                <th>Problems</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/invoices/${r.id}`} className="font-semibold text-navy-900 hover:text-accent">
                      {r.invoice_number ?? <span className="text-slate-400 italic">no number</span>}
                    </Link>
                    <p className="max-w-[14rem] truncate text-xs text-slate-500">{r.original_name}</p>
                  </td>
                  <td className="text-slate-700">{r.supplier_name ?? "—"}</td>
                  <td className="text-slate-600">{formatDate(r.invoice_date)}</td>
                  <td className="text-right font-semibold text-navy-900">{formatMoney(r.total, r.currency)}</td>
                  <td>
                    <div className="flex flex-wrap gap-1">
                      <DuplicateBadge count={(r.codes ?? "").split(",").includes("duplicate") ? 1 : 0} />
                      {r.errors > 0 && <Pill className="bg-red-50 text-red-700">{r.errors} error</Pill>}
                      {(r.codes ?? "")
                        .split(",")
                        .filter((c) => c && c !== "duplicate")
                        .slice(0, 3)
                        .map((c) => (
                          <Pill key={c}>{CODE_LABEL[c] ?? c}</Pill>
                        ))}
                    </div>
                  </td>
                  <td>
                    <StatusBadge status={r.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {rows && total > rows.length && <p className="mt-3 text-sm text-slate-500">Showing the {rows.length} most recent of {total}.</p>}
    </>
  );
}
