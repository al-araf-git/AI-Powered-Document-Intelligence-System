import type { InvoiceFields, LineItem } from "./types";
import { normalizeName } from "./normalize";

/*
 * Cross verification between two documents, e.g. a supplier's PDF invoice
 * against the line in our Excel ledger, or two PDF copies of the same batch.
 * Invoices are paired by invoice number first, then by (date, total).
 */

type Inv = InvoiceFields & { id: string };

export type FieldDiff = { field: string; a: unknown; b: unknown; match: boolean };
export type Pair = {
  a: Inv;
  b: Inv;
  matchedBy: "invoice_number" | "date_total";
  fields: FieldDiff[];
  lineItems: { a: LineItem | null; b: LineItem | null; match: boolean }[];
  ok: boolean;
};

const FIELDS = ["invoice_number", "invoice_date", "supplier_name", "customer_name", "subtotal", "tax", "total", "currency"] as const;

const key = (s: string | null) => (s ?? "").replace(/[^a-z0-9]/gi, "").toLowerCase();

function same(field: string, a: unknown, b: unknown) {
  if (a === null || a === undefined || b === null || b === undefined) return a == b;
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 0.011;
  if (field === "supplier_name" || field === "customer_name") return normalizeName(String(a)) === normalizeName(String(b));
  return key(String(a)) === key(String(b));
}

function pairItems(a: LineItem[], b: LineItem[]) {
  const used = new Set<number>();
  const out: Pair["lineItems"] = [];
  for (const item of a) {
    let idx = b.findIndex((x, i) => !used.has(i) && normalizeName(x.description) === normalizeName(item.description));
    if (idx === -1) idx = b.findIndex((x, i) => !used.has(i) && x.amount !== null && x.amount === item.amount);
    if (idx === -1) {
      out.push({ a: item, b: null, match: false });
      continue;
    }
    used.add(idx);
    const other = b[idx];
    const match =
      same("amount", item.amount, other.amount) &&
      same("quantity", item.quantity, other.quantity) &&
      same("unit_price", item.unit_price, other.unit_price);
    out.push({ a: item, b: other, match });
  }
  b.forEach((item, i) => {
    if (!used.has(i)) out.push({ a: null, b: item, match: false });
  });
  return out;
}

export function compareInvoiceSets(aList: Inv[], bList: Inv[]) {
  const pairs: Pair[] = [];
  const usedB = new Set<string>();

  const makePair = (a: Inv, b: Inv, matchedBy: Pair["matchedBy"]): Pair => {
    const fields = FIELDS.map((f) => ({ field: f, a: a[f], b: b[f], match: same(f, a[f], b[f]) }));
    const lineItems = a.line_items.length || b.line_items.length ? pairItems(a.line_items, b.line_items) : [];
    return { a, b, matchedBy, fields, lineItems, ok: fields.every((f) => f.match) && lineItems.every((l) => l.match) };
  };

  const unmatchedA: Inv[] = [];
  for (const a of aList) {
    const b = bList.find((x) => !usedB.has(x.id) && a.invoice_number && key(x.invoice_number) === key(a.invoice_number));
    if (b) {
      usedB.add(b.id);
      pairs.push(makePair(a, b, "invoice_number"));
    } else unmatchedA.push(a);
  }

  const onlyA: Inv[] = [];
  for (const a of unmatchedA) {
    const b = bList.find(
      (x) => !usedB.has(x.id) && a.invoice_date && x.invoice_date === a.invoice_date && a.total !== null && same("total", x.total, a.total),
    );
    if (b) {
      usedB.add(b.id);
      pairs.push(makePair(a, b, "date_total"));
    } else onlyA.push(a);
  }

  const onlyB = bList.filter((b) => !usedB.has(b.id));
  return {
    pairs,
    onlyA,
    onlyB,
    summary: {
      matched: pairs.length,
      consistent: pairs.filter((p) => p.ok).length,
      mismatched: pairs.filter((p) => !p.ok).length,
      onlyA: onlyA.length,
      onlyB: onlyB.length,
    },
  };
}
