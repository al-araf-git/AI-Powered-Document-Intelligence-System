import * as XLSX from "xlsx";
import type { ExtractedPage } from "./pdf";
import type { InvoiceDraft, LineItem } from "../types";
import { cleanText, normalizeCurrency, parseAmount, parseDate, round2 } from "../normalize";

type Column =
  | "invoice_number"
  | "invoice_date"
  | "supplier_name"
  | "customer_name"
  | "subtotal"
  | "tax"
  | "total"
  | "currency"
  | "description"
  | "quantity"
  | "unit_price"
  | "amount";

const HEADER_ALIASES: Record<Column, string[]> = {
  invoice_number: ["invoice no", "invoice number", "invoice #", "inv no", "invoice id", "bill no", "invoice"],
  invoice_date: ["invoice date", "inv date", "bill date", "date"],
  supplier_name: ["supplier", "supplier name", "vendor", "vendor name", "seller", "from"],
  customer_name: ["customer", "customer name", "client", "client name", "bill to", "buyer"],
  subtotal: ["subtotal", "sub total", "net amount", "net total"],
  tax: ["tax", "vat", "gst", "tax amount", "vat amount"],
  total: ["total", "grand total", "total amount", "invoice total", "amount due", "gross amount"],
  currency: ["currency", "ccy", "cur"],
  description: ["description", "item", "item description", "product", "details", "particulars", "service"],
  quantity: ["qty", "quantity", "units"],
  unit_price: ["unit price", "price", "rate", "unit cost", "unit rate"],
  amount: ["amount", "line total", "line amount", "ext price", "extended price"],
};

const norm = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[_.:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export type SheetResult = { pages: ExtractedPage[]; invoices: InvoiceDraft[] };

export function readWorkbook(buf: Buffer, isCsv = false) {
  try {
    return XLSX.read(buf, { type: "buffer", cellDates: true, dense: true, raw: isCsv ? false : undefined });
  } catch (err) {
    throw new Error(`Could not read spreadsheet: ${(err as Error).message}`);
  }
}

export function parseSpreadsheet(buf: Buffer, isCsv = false): SheetResult {
  const wb = readWorkbook(buf, isCsv);
  if (!wb.SheetNames.length) throw new Error("Spreadsheet has no sheets");

  const pages: ExtractedPage[] = [];
  const invoices: InvoiceDraft[] = [];

  wb.SheetNames.forEach((name, idx) => {
    const ws = wb.Sheets[name];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: false });
    const pageNo = idx + 1;

    const text = rows
      .map((r) => r.map((c) => (c instanceof Date ? parseDate(c) : (c ?? ""))).join("\t").trimEnd())
      .filter(Boolean)
      .join("\n");
    pages.push({ pageNo, content: text, method: "sheet", sheetName: name });

    for (const inv of tableToInvoices(rows)) {
      invoices.push({ ...inv, page_from: pageNo, page_to: pageNo });
    }
  });

  // a damaged .xls makes SheetJS fall back to reading the bytes as text
  const all = pages.map((p) => p.content).join("");
  const junk = (all.match(/[\u0000-\u0008\u000e-\u001f\ufffd]/g) ?? []).length;
  if (!isCsv && all.length && junk / all.length > 0.05) {
    throw new Error("Spreadsheet appears to be corrupted");
  }

  return { pages, invoices };
}

function mapHeader(row: unknown[]): Map<Column, number> | null {
  const found = new Map<Column, number>();
  row.forEach((cell, i) => {
    const h = norm(cell);
    if (!h || h.length > 40) return;
    for (const [col, aliases] of Object.entries(HEADER_ALIASES) as [Column, string[]][]) {
      if (!found.has(col) && aliases.includes(h)) {
        found.set(col, i);
        return;
      }
    }
  });

  // "amount" alone with no line item columns is most likely the invoice total
  if (found.has("amount") && !found.has("total") && !found.has("description")) {
    found.set("total", found.get("amount")!);
    found.delete("amount");
  }

  return found.has("invoice_number") && found.size >= 3 ? found : null;
}

/**
 * Handles the common "export" layout: one row per line item (or per invoice)
 * with the invoice number repeated. Rows are grouped by invoice number.
 * Free form sheets that look like a printed invoice return nothing here and
 * go through text extraction instead.
 */
export function tableToInvoices(rows: unknown[][]): Omit<InvoiceDraft, "page_from" | "page_to">[] {
  let headerIdx = -1;
  let cols: Map<Column, number> | null = null;
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    cols = mapHeader(rows[i] ?? []);
    if (cols) {
      headerIdx = i;
      break;
    }
  }
  if (!cols) return [];

  const get = (row: unknown[], c: Column) => (cols!.has(c) ? row[cols!.get(c)!] : null);
  const groups = new Map<string, unknown[][]>();

  for (const row of rows.slice(headerIdx + 1)) {
    const num = cleanText(get(row, "invoice_number"));
    if (!num) continue;
    if (/^(total|grand total|sum)$/i.test(num)) continue;
    const list = groups.get(num) ?? [];
    list.push(row);
    groups.set(num, list);
  }

  const out: Omit<InvoiceDraft, "page_from" | "page_to">[] = [];
  for (const [number, group] of groups) {
    const first = group[0];
    const pick = <T>(c: Column, parse: (v: unknown) => T | null): T | null => {
      for (const r of group) {
        const v = parse(get(r, c));
        if (v !== null && v !== undefined) return v;
      }
      return null;
    };

    const items: LineItem[] = [];
    if (cols.has("description") || cols.has("amount")) {
      for (const r of group) {
        const item: LineItem = {
          description: cleanText(get(r, "description")),
          quantity: parseAmount(get(r, "quantity")),
          unit_price: parseAmount(get(r, "unit_price")),
          amount: parseAmount(get(r, "amount")),
        };
        if (item.amount === null && item.quantity !== null && item.unit_price !== null) {
          item.amount = round2(item.quantity * item.unit_price);
        }
        if (item.description || item.amount !== null) items.push(item);
      }
    }

    // subtotal is deliberately not derived from line items - validation compares the two
    const subtotal = pick("subtotal", parseAmount);

    const fields = {
      invoice_number: number,
      invoice_date: pick("invoice_date", parseDate),
      supplier_name: pick("supplier_name", cleanText),
      customer_name: pick("customer_name", cleanText),
      subtotal,
      tax: pick("tax", parseAmount),
      total: pick("total", parseAmount),
      currency: pick("currency", normalizeCurrency),
      line_items: items,
    };

    const confidence: InvoiceDraft["confidence"] = {};
    for (const [k, v] of Object.entries(fields)) {
      if (k === "line_items") {
        if (items.length) confidence.line_items = 0.95;
      } else if (v !== null) {
        confidence[k as keyof typeof fields] = 0.97;
      }
    }

    out.push({ ...fields, confidence, extractor: "sheet", raw: { rows: group.length, firstRow: first } });
  }
  return out;
}
