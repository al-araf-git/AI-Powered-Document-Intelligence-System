export type LineItem = {
  description: string | null;
  quantity: number | null;
  unit_price: number | null;
  amount: number | null;
};

export type InvoiceFields = {
  invoice_number: string | null;
  invoice_date: string | null; // YYYY-MM-DD
  supplier_name: string | null;
  customer_name: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  currency: string | null;
  line_items: LineItem[];
};

export type FieldName = Exclude<keyof InvoiceFields, "line_items"> | "line_items";

export const SCALAR_FIELDS = [
  "invoice_number",
  "invoice_date",
  "supplier_name",
  "customer_name",
  "subtotal",
  "tax",
  "total",
  "currency",
] as const;

export type ScalarField = (typeof SCALAR_FIELDS)[number];

/** 0..1 per field; missing key means the field was not found */
export type Confidence = Partial<Record<FieldName, number>>;

export type Extractor = "llm" | "rules" | "sheet";

export type InvoiceDraft = InvoiceFields & {
  confidence: Confidence;
  extractor: Extractor;
  page_from: number | null;
  page_to: number | null;
  raw?: unknown;
};

export type Severity = "error" | "warning";

export type Issue = {
  code: string;
  field: string | null;
  severity: Severity;
  message: string;
  relatedInvoiceId?: string | null;
};

export function emptyFields(): InvoiceFields {
  return {
    invoice_number: null,
    invoice_date: null,
    supplier_name: null,
    customer_name: null,
    subtotal: null,
    tax: null,
    total: null,
    currency: null,
    line_items: [],
  };
}
