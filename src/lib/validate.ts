import type { Confidence, InvoiceFields, Issue } from "./types";
import { round2 } from "./normalize";

export const LOW_CONFIDENCE = 0.6;

const m = (n: number) => n.toFixed(2);

// absolute tolerance plus a small relative one for rounding on big invoices
function close(a: number, b: number) {
  return Math.abs(a - b) <= Math.max(0.02, Math.abs(b) * 0.001);
}

export type DuplicateHit = { invoiceId: string; documentId: string; documentName: string; reason: "number" | "content" };

export function validateInvoice(
  f: InvoiceFields,
  confidence: Confidence = {},
  ctx: { duplicates?: DuplicateHit[]; today?: Date } = {},
): Issue[] {
  const issues: Issue[] = [];
  const add = (severity: Issue["severity"], code: string, field: string | null, message: string) =>
    issues.push({ severity, code, field, message });

  if (!f.invoice_number) add("error", "missing_field", "invoice_number", "Invoice number was not found");
  if (!f.invoice_date) add("error", "missing_field", "invoice_date", "Invoice date was not found or could not be read");
  if (!f.supplier_name) add("error", "missing_field", "supplier_name", "Supplier name was not found");
  if (f.total === null) add("error", "missing_field", "total", "Total amount was not found");
  if (!f.customer_name) add("warning", "missing_field", "customer_name", "Customer name was not found");
  if (f.subtotal === null) add("warning", "missing_field", "subtotal", "Subtotal was not found");
  if (f.tax === null) add("warning", "missing_field", "tax", "Tax amount was not found");
  if (!f.currency) add("warning", "missing_field", "currency", "Currency could not be determined");

  for (const key of ["subtotal", "tax", "total"] as const) {
    const v = f[key];
    if (v === null) continue;
    if (!Number.isFinite(v)) add("error", "invalid_number", key, `${key} is not a valid number`);
    else if (v < 0) add("warning", "negative_amount", key, `${key} is negative (${v}) - credit note?`);
  }
  if (f.total !== null && f.total === 0) add("warning", "zero_total", "total", "Total is zero");

  if (f.subtotal !== null && f.tax !== null && f.total !== null) {
    const expected = round2(f.subtotal + f.tax);
    if (!close(expected, f.total)) {
      add(
        "error",
        "total_mismatch",
        "total",
        `Subtotal ${m(f.subtotal)} + tax ${m(f.tax)} = ${m(expected)}, but total is ${m(f.total)}`,
      );
    }
  } else if (f.subtotal !== null && f.total !== null && f.tax === null && f.subtotal > f.total + 0.01) {
    add("error", "total_mismatch", "total", `Subtotal ${m(f.subtotal)} is greater than total ${m(f.total)}`);
  }

  if (f.subtotal !== null && f.tax !== null && f.subtotal > 0) {
    const rate = f.tax / f.subtotal;
    if (rate > 0.5) add("warning", "tax_rate", "tax", `Tax is ${(rate * 100).toFixed(1)}% of subtotal, which is unusually high`);
  }

  if (f.line_items.length) {
    f.line_items.forEach((item, i) => {
      const n = i + 1;
      if (item.amount === null) {
        add("warning", "line_item_amount", "line_items", `Line ${n} has no amount`);
        return;
      }
      if (item.quantity !== null && item.quantity < 0) {
        add("warning", "line_item_quantity", "line_items", `Line ${n} has a negative quantity`);
      }
      if (item.quantity !== null && item.unit_price !== null) {
        const expected = round2(item.quantity * item.unit_price);
        if (!close(expected, item.amount)) {
          add(
            "error",
            "line_item_math",
            "line_items",
            `Line ${n}: ${item.quantity} x ${m(item.unit_price)} = ${m(expected)}, but amount is ${m(item.amount)}`,
          );
        }
      }
    });

    const amounts = f.line_items.map((i) => i.amount).filter((a): a is number => a !== null);
    if (amounts.length === f.line_items.length) {
      const sum = round2(amounts.reduce((a, b) => a + b, 0));
      const target = f.subtotal ?? (f.tax === null || f.tax === 0 ? f.total : null);
      const label = f.subtotal !== null ? "subtotal" : "total";
      if (target !== null && !close(sum, target)) {
        add("error", "line_items_sum", label, `Line items add up to ${m(sum)}, but ${label} is ${m(target)}`);
      }
    }
  }

  if (f.invoice_date) {
    const d = new Date(`${f.invoice_date}T00:00:00Z`);
    const today = ctx.today ?? new Date();
    if (isNaN(d.getTime())) add("error", "invalid_date", "invoice_date", "Invoice date is not a valid date");
    else if (d.getTime() > today.getTime() + 2 * 86400000) {
      add("warning", "future_date", "invoice_date", `Invoice date ${f.invoice_date} is in the future`);
    } else if (d.getUTCFullYear() < today.getUTCFullYear() - 10) {
      add("warning", "old_date", "invoice_date", `Invoice date ${f.invoice_date} is more than 10 years old`);
    }
  }

  if (f.currency && !/^[A-Z]{3}$/.test(f.currency)) {
    add("warning", "invalid_currency", "currency", `"${f.currency}" is not an ISO currency code`);
  }

  // one issue per kind of match, pointing at the oldest copy (hits come back oldest first)
  for (const reason of ["number", "content"] as const) {
    const hits = (ctx.duplicates ?? []).filter((d) => d.reason === reason);
    if (!hits.length) continue;
    const first = hits[0];
    const more = hits.length > 1 ? ` (and ${hits.length - 1} more cop${hits.length > 2 ? "ies" : "y"})` : "";
    issues.push({
      severity: "error",
      code: "duplicate",
      field: reason === "number" ? "invoice_number" : null,
      relatedInvoiceId: first.invoiceId,
      message:
        reason === "number"
          ? `Duplicate: same supplier and invoice number already exists in "${first.documentName}"${more}`
          : `Possible duplicate of an invoice in "${first.documentName}" - same supplier, date and total${more}`,
    });
  }

  const missing = new Set(issues.filter((i) => i.code === "missing_field").map((i) => i.field));
  for (const [field, conf] of Object.entries(confidence)) {
    if (conf !== undefined && conf < LOW_CONFIDENCE && !missing.has(field)) {
      add("warning", "low_confidence", field, `Low extraction confidence for ${field.replace(/_/g, " ")} (${Math.round(conf * 100)}%)`);
    }
  }

  return issues;
}

export function needsReview(issues: Issue[]) {
  return issues.some((i) => i.severity === "error" || i.code === "low_confidence");
}
