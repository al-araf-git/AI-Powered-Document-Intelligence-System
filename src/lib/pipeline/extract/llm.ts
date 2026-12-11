import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { Confidence, InvoiceFields } from "../../types";
import { cleanText, normalizeCurrency, parseAmount, parseDate } from "../../normalize";

// kept in docs/ai-prompts.md as well
export const SYSTEM_PROMPT = `You extract data from business invoices and receipts for an accounts payable team.

Rules:
- Only report values that are printed in the document text. Never guess, calculate or fill in a value that is not there.
- If a field is missing, unreadable or you are not sure, return null for it and a low confidence.
- Do not compute subtotal, tax or total yourself. If the document does not print them, return null.
- invoice_date must be YYYY-MM-DD. If the day/month order is ambiguous, prefer day-month-year unless the document is clearly US formatted.
- Amounts are plain numbers without currency symbols or thousands separators.
- currency is an ISO 4217 code (USD, EUR, GBP, BDT, ...) only if a symbol or code appears in the document.
- supplier_name is the party issuing the invoice, customer_name is the party being billed.
- confidence is a number from 0 to 1 for each field describing how sure you are the value is correct.
- The text may come from OCR and contain recognition errors. Do not "fix" numbers you cannot read clearly; lower the confidence instead.`;

const schema = {
  type: "object",
  additionalProperties: false,
  required: [
    "invoice_number",
    "invoice_date",
    "supplier_name",
    "customer_name",
    "subtotal",
    "tax",
    "total",
    "currency",
    "line_items",
    "confidence",
  ],
  properties: {
    invoice_number: { type: ["string", "null"] },
    invoice_date: { type: ["string", "null"] },
    supplier_name: { type: ["string", "null"] },
    customer_name: { type: ["string", "null"] },
    subtotal: { type: ["number", "null"] },
    tax: { type: ["number", "null"] },
    total: { type: ["number", "null"] },
    currency: { type: ["string", "null"] },
    line_items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["description", "quantity", "unit_price", "amount"],
        properties: {
          description: { type: ["string", "null"] },
          quantity: { type: ["number", "null"] },
          unit_price: { type: ["number", "null"] },
          amount: { type: ["number", "null"] },
        },
      },
    },
    confidence: {
      type: "object",
      additionalProperties: false,
      required: [
        "invoice_number",
        "invoice_date",
        "supplier_name",
        "customer_name",
        "subtotal",
        "tax",
        "total",
        "currency",
        "line_items",
      ],
      properties: Object.fromEntries(
        [
          "invoice_number",
          "invoice_date",
          "supplier_name",
          "customer_name",
          "subtotal",
          "tax",
          "total",
          "currency",
          "line_items",
        ].map((k) => [k, { type: "number" }]),
      ),
    },
  },
} as const;

const num = z.number().nullable().catch(null);
const str = z.string().nullable().catch(null);
const Output = z.object({
  invoice_number: str,
  invoice_date: str,
  supplier_name: str,
  customer_name: str,
  subtotal: num,
  tax: num,
  total: num,
  currency: str,
  line_items: z
    .array(z.object({ description: str, quantity: num, unit_price: num, amount: num }))
    .catch([]),
  confidence: z.record(z.string(), z.number()).catch({}),
});

// long documents are trimmed: start and end of an invoice hold nearly all header/total info
const MAX_CHARS = 40_000;

function trimForModel(text: string) {
  if (text.length <= MAX_CHARS) return text;
  const head = text.slice(0, MAX_CHARS * 0.7);
  const tail = text.slice(-MAX_CHARS * 0.3);
  return `${head}\n\n[... ${text.length - MAX_CHARS} characters omitted ...]\n\n${tail}`;
}

let client: Anthropic | null = null;
export function llmAvailable() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

export async function extractWithLlm(text: string, sourceHint: string) {
  client ??= new Anthropic({ maxRetries: 3, timeout: 120_000 });
  const model = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";

  const res = await client.messages.create({
    model,
    max_tokens: 8000,
    system: SYSTEM_PROMPT,
    output_config: { format: { type: "json_schema", schema } },
    messages: [
      {
        role: "user",
        content: `Source: ${sourceHint}\n\n<document>\n${trimForModel(text)}\n</document>\n\nExtract the invoice fields.`,
      },
    ],
  });

  if (res.stop_reason === "refusal") throw new Error("Model declined to process this document");
  const block = res.content.find((b) => b.type === "text");
  if (!block || block.type !== "text") throw new Error("Model returned no text output");

  let parsed: z.infer<typeof Output>;
  try {
    parsed = Output.parse(JSON.parse(block.text));
  } catch {
    throw new Error("Model output was not valid JSON");
  }

  // run everything through the same normalisers as the rule extractor
  const fields: InvoiceFields = {
    invoice_number: cleanText(parsed.invoice_number),
    invoice_date: parseDate(parsed.invoice_date),
    supplier_name: cleanText(parsed.supplier_name),
    customer_name: cleanText(parsed.customer_name),
    subtotal: parseAmount(parsed.subtotal),
    tax: parseAmount(parsed.tax),
    total: parseAmount(parsed.total),
    currency: normalizeCurrency(parsed.currency),
    line_items: parsed.line_items.map((i) => ({
      description: cleanText(i.description),
      quantity: i.quantity,
      unit_price: parseAmount(i.unit_price),
      amount: parseAmount(i.amount),
    })),
  };

  const confidence: Confidence = {};
  for (const [k, v] of Object.entries(parsed.confidence)) {
    const value = k === "line_items" ? fields.line_items.length : fields[k as keyof InvoiceFields];
    if (value !== null && value !== 0) confidence[k as keyof Confidence] = Math.max(0, Math.min(1, v));
  }

  return {
    fields,
    confidence,
    raw: { model, usage: res.usage, output: parsed },
  };
}
