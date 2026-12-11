"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, formatMoney } from "@/lib/client";
import { Alert, Button, Card, cx, Empty, PageHeader, Pill, Spinner } from "@/components/ui";

type DocOption = { id: string; original_name: string; file_kind: string; invoice_count: number };
type Inv = { id: string; invoice_number: string | null; supplier_name: string | null; total: number | null; currency: string | null };
type Result = {
  a: { original_name: string; file_kind: string };
  b: { original_name: string; file_kind: string };
  pairs: {
    a: Inv;
    b: Inv;
    matchedBy: string;
    ok: boolean;
    fields: { field: string; a: unknown; b: unknown; match: boolean }[];
    lineItems: { a: { description: string | null; amount: number | null } | null; b: { description: string | null; amount: number | null } | null; match: boolean }[];
  }[];
  onlyA: Inv[];
  onlyB: Inv[];
  summary: { matched: number; consistent: number; mismatched: number; onlyA: number; onlyB: number };
};

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : typeof v === "number" ? formatMoney(v) : String(v));

export default function ComparePage() {
  const [docs, setDocs] = useState<DocOption[]>([]);
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ items: DocOption[] }>("/api/documents?limit=100")
      .then((r) => setDocs(r.items.filter((d) => d.invoice_count > 0)))
      .catch((e) => setError(e.message));
  }, []);

  async function run() {
    setLoading(true);
    setError("");
    try {
      setResult(await api<Result>("/api/compare", { method: "POST", json: { a, b } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  const select = (value: string, onChange: (v: string) => void, label: string) => (
    <div className="flex-1">
      <label className="label">{label}</label>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="input">
        <option value="">Choose a document…</option>
        {docs.map((d) => (
          <option key={d.id} value={d.id}>
            {d.original_name} ({d.file_kind}, {d.invoice_count} invoice{d.invoice_count === 1 ? "" : "s"})
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <>
      <PageHeader
        eyebrow="Cross verification"
        title="Compare two documents"
        description="Check a supplier PDF against your Excel ledger, or two PDFs against each other. Invoices are paired by invoice number, then by date and total."
      />

      <div className="card mb-6 flex flex-col gap-4 p-5 md:flex-row md:items-end">
        {select(a, setA, "Document A (e.g. supplier PDF)")}
        {select(b, setB, "Document B (e.g. Excel ledger)")}
        <Button onClick={run} disabled={!a || !b || a === b || loading}>
          {loading && <Spinner />} Compare
        </Button>
      </div>

      {error && <Alert>{error}</Alert>}

      {result && (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-5">
            {[
              ["Paired", result.summary.matched, "text-navy-900"],
              ["Consistent", result.summary.consistent, "text-leaf"],
              ["With differences", result.summary.mismatched, result.summary.mismatched ? "text-red-600" : "text-navy-900"],
              ["Only in A", result.summary.onlyA, result.summary.onlyA ? "text-accent" : "text-navy-900"],
              ["Only in B", result.summary.onlyB, result.summary.onlyB ? "text-accent" : "text-navy-900"],
            ].map(([label, n, cls]) => (
              <div key={label as string} className="card px-5 py-4">
                <p className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{label}</p>
                <p className={cx("mt-1 text-2xl font-bold", cls as string)}>{n}</p>
              </div>
            ))}
          </div>

          <div className="space-y-4">
            {result.pairs.length === 0 && (
              <Card>
                <Empty title="No invoices could be paired">The two documents don&apos;t seem to contain the same invoices.</Empty>
              </Card>
            )}
            {result.pairs.map((p) => (
              <Card
                key={p.a.id + p.b.id}
                title={
                  <span className="flex items-center gap-2">
                    <span className={cx("h-2.5 w-2.5 rounded-full", p.ok ? "bg-leaf" : "bg-red-500")} />
                    {p.a.invoice_number ?? p.b.invoice_number ?? "Invoice"}
                    <Pill>matched by {p.matchedBy === "invoice_number" ? "number" : "date + total"}</Pill>
                  </span>
                }
                actions={
                  <span className="flex gap-3 text-xs font-semibold">
                    <Link href={`/invoices/${p.a.id}`} className="text-navy-700 hover:text-accent">Open A</Link>
                    <Link href={`/invoices/${p.b.id}`} className="text-navy-700 hover:text-accent">Open B</Link>
                  </span>
                }
                bodyClass="overflow-x-auto"
              >
                <table className="table-base min-w-[560px]">
                  <thead>
                    <tr>
                      <th>Field</th>
                      <th>{result.a.original_name}</th>
                      <th>{result.b.original_name}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.fields.map((f) => (
                      <tr key={f.field} className={f.match ? "" : "bg-red-50/60"}>
                        <td className="font-medium text-slate-600 capitalize">{f.field.replace(/_/g, " ")}</td>
                        <td className={f.match ? "text-slate-700" : "font-semibold text-red-700"}>{show(f.a)}</td>
                        <td className={f.match ? "text-slate-700" : "font-semibold text-red-700"}>{show(f.b)}</td>
                      </tr>
                    ))}
                    {p.lineItems
                      .filter((l) => !l.match)
                      .map((l, i) => (
                        <tr key={`li-${i}`} className="bg-red-50/60">
                          <td className="font-medium text-slate-600">Line item</td>
                          <td className="text-red-700">{l.a ? `${l.a.description ?? ""} · ${show(l.a.amount)}` : "missing"}</td>
                          <td className="text-red-700">{l.b ? `${l.b.description ?? ""} · ${show(l.b.amount)}` : "missing"}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </Card>
            ))}

            {(result.onlyA.length > 0 || result.onlyB.length > 0) && (
              <div className="grid gap-4 md:grid-cols-2">
                {(
                  [
                    ["Only in A", result.onlyA],
                    ["Only in B", result.onlyB],
                  ] as const
                ).map(([title, list]) => (
                  <Card key={title} title={`${title} (${list.length})`} bodyClass="">
                    {list.length === 0 ? (
                      <p className="px-5 py-4 text-sm text-slate-500">None</p>
                    ) : (
                      <ul className="divide-y divide-slate-100">
                        {list.map((inv) => (
                          <li key={inv.id} className="flex justify-between px-5 py-2.5 text-sm">
                            <Link href={`/invoices/${inv.id}`} className="font-medium text-navy-900 hover:text-accent">
                              {inv.invoice_number ?? "no number"}
                            </Link>
                            <span className="text-slate-600">{formatMoney(inv.total, inv.currency)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </Card>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
