import type { InvoiceDraft, InvoiceFields, Confidence, ScalarField } from "../../types";
import { SCALAR_FIELDS } from "../../types";
import { extractWithRules } from "./rules";
import { extractWithLlm, llmAvailable } from "./llm";

export type ExtractInput = {
  text: string;
  pageFrom: number | null;
  pageTo: number | null;
  ocrConfidence?: number | null;
  sourceHint: string;
};

export function extractorMode(): "llm" | "rules" {
  const mode = process.env.EXTRACTOR ?? "auto";
  if (mode === "rules") return "rules";
  if (mode === "llm") return "llm";
  return llmAvailable() ? "llm" : "rules";
}

const digits = (s: string) => s.replace(/[^0-9a-z]/gi, "").toLowerCase();

/**
 * The model is told not to invent values, but we check anyway: every scalar
 * value must be traceable to the source text. Anything that is not gets
 * its confidence cut so validation sends it to manual review.
 */
export function groundCheck(fields: InvoiceFields, confidence: Confidence, text: string) {
  const haystack = digits(text);
  const notes: string[] = [];

  const check = (field: ScalarField, needle: string | null) => {
    if (!needle) return;
    if (!haystack.includes(digits(needle))) {
      confidence[field] = Math.min(confidence[field] ?? 0.5, 0.3);
      notes.push(field);
    }
  };

  check("invoice_number", fields.invoice_number);
  for (const f of ["subtotal", "tax", "total"] as const) {
    const v = fields[f];
    if (v === null) continue;
    // 1234.5 may be printed as 1,234.50
    const fixed = v.toFixed(2);
    if (!haystack.includes(digits(fixed)) && !haystack.includes(digits(String(v)))) check(f, fixed);
  }
  return notes;
}

export async function extractInvoice(input: ExtractInput): Promise<InvoiceDraft> {
  const rules = extractWithRules(input.text, { ocrConfidence: input.ocrConfidence });
  const base = { page_from: input.pageFrom, page_to: input.pageTo };

  if (extractorMode() === "rules") {
    return { ...rules.fields, ...base, confidence: rules.confidence, extractor: "rules" };
  }

  try {
    const llm = await extractWithLlm(input.text, input.sourceHint);
    const ungrounded = groundCheck(llm.fields, llm.confidence, input.text);

    // where the model and the rules agree we can be a bit more confident
    for (const f of SCALAR_FIELDS) {
      const a = llm.fields[f];
      const b = rules.fields[f];
      if (a !== null && b !== null && String(a).toLowerCase() === String(b).toLowerCase()) {
        llm.confidence[f] = Math.min(1, Math.max(llm.confidence[f] ?? 0, 0.95));
      }
    }

    return {
      ...llm.fields,
      ...base,
      confidence: llm.confidence,
      extractor: "llm",
      raw: { ...llm.raw, ungrounded, rules: rules.fields },
    };
  } catch (err) {
    // LLM outage should not stop the pipeline. Fall back and lower confidence a bit.
    const confidence: Confidence = {};
    for (const [k, v] of Object.entries(rules.confidence)) confidence[k as keyof Confidence] = (v ?? 0) * 0.9;
    return {
      ...rules.fields,
      ...base,
      confidence,
      extractor: "rules",
      raw: { llmError: (err as Error).message },
    };
  }
}

export { SCALAR_FIELDS };
