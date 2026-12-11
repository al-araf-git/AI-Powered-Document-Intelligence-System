import { cleanText, detectCurrency, parseAmount, parseDate, round2 } from "../../normalize";
import type { Confidence, InvoiceFields, LineItem } from "../../types";
import { emptyFields } from "../../types";

/*
 * Regex/heuristic extractor. Used when no LLM key is configured, as a
 * fallback when the LLM call fails, and as a cross-check for LLM output.
 * It is tuned for typical printed invoices: label/value pairs and a line
 * item table between the header row and the subtotal.
 */

export const INVOICE_NO_RE =
  /\b(?:invoice|inv|bill)\s*(?:no\.?|number|num|#|id)\s*[:#.\-]?\s*#?\s*([A-Z0-9][A-Z0-9\-\/_.]{1,30})/i;
const INVOICE_NO_LOOSE_RE = /\binvoice\s*[:#]\s*([A-Z0-9][A-Z0-9\-\/_.]{2,30})/i;

const AMOUNT_TOKEN = /\(?-?(?:[A-Z]{3}\s?|[$€£৳₹]\s?)?\d[\d,]*(?:\.\d{1,2})?\)?(?:\/-)?/g;

type Cell = { text: string; start: number };

function cells(line: string): Cell[] {
  const out: Cell[] = [];
  const re = /\S+(?: \S+)*/g; // runs separated by 2+ spaces
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) out.push({ text: m[0], start: m.index });
  return out;
}

function lastAmount(s: string): number | null {
  const tokens = s.match(AMOUNT_TOKEN);
  if (!tokens) return null;
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (/%$/.test(t)) continue;
    const v = parseAmount(t);
    if (v !== null) return v;
  }
  return null;
}

/** finds "Label: value" on the same line, or the value under the label on the next line */
function valueForLabel(lines: string[], label: RegExp): { value: string; sameLine: boolean } | null {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const c of cells(line)) {
      const m = c.text.match(label);
      if (!m || m.index !== 0) continue;
      // OCR text loses column gaps, so cut the value where the next label starts
      const rest = c.text
        .slice(m[0].length)
        .replace(/^[\s:;#.\-]+/, "")
        .split(/\s+(?=(?:bill(?:ed)?\s*to|ship\s*to|invoice\s*(?:no|number|date|#)|date|customer|due\s*date)\b)/i)[0]
        .trim();
      if (rest) return { value: rest, sameLine: true };

      // look below, same column
      for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
        const below = cells(lines[j]);
        if (!below.length) continue;
        const best = below.reduce((a, b) => (Math.abs(b.start - c.start) < Math.abs(a.start - c.start) ? b : a));
        if (Math.abs(best.start - c.start) <= 12 || below.length === 1) return { value: best.text, sameLine: false };
        break;
      }
    }
  }
  return null;
}

function findInvoiceNumber(text: string) {
  const strict = text.match(INVOICE_NO_RE);
  if (strict && /\d/.test(strict[1])) return { value: strict[1].replace(/[.,]$/, ""), conf: 0.92 };
  const loose = text.match(INVOICE_NO_LOOSE_RE);
  if (loose && /\d/.test(loose[1])) return { value: loose[1].replace(/[.,]$/, ""), conf: 0.75 };
  return null;
}

function findDate(lines: string[]) {
  const labels = [
    /^(?:invoice|inv|bill)\s*date/i,
    /^date\s*of\s*(?:issue|invoice)/i,
    /^issue(?:d)?\s*(?:date|on)/i,
    /^dated?\b/i,
  ];
  for (const [n, label] of labels.entries()) {
    const hit = valueForLabel(lines, label);
    const d = hit && parseDate(hit.value);
    if (d) return { value: d, conf: n === 0 ? 0.92 : 0.82 };
  }
  // any date in the top part of the document that is not a due date
  for (const line of lines.slice(0, 25)) {
    if (/due|expir|valid/i.test(line)) continue;
    const d = parseDate(line);
    if (d) return { value: d, conf: 0.55 };
  }
  return null;
}

const PARTY_STOP = /^(?:invoice|tax invoice|bill to|ship to|date|due|page|phone|tel|email|vat|tin|bin|gst)/i;

function findParty(lines: string[], labels: RegExp[]) {
  for (const label of labels) {
    const hit = valueForLabel(lines, label);
    const v = hit && cleanText(hit.value);
    if (v && !PARTY_STOP.test(v) && /[A-Za-z]{2}/.test(v)) return { value: v, conf: hit.sameLine ? 0.88 : 0.8 };
  }
  return null;
}

// no "From:" label - most invoices print the issuer's name as the letterhead
function guessSupplierFromHeader(lines: string[]) {
  const top = lines.filter((l) => l.trim()).slice(0, 8);
  for (const [idx, line] of top.entries()) {
    const first = cells(line)[0]?.text;
    if (!first) continue;
    if (/^(tax\s+)?invoice$/i.test(first) || /^(receipt|bill|statement)$/i.test(first)) continue;
    if (/\d{3,}/.test(first) || /@|www\.|https?:/i.test(first)) continue;
    if (/[A-Za-z]{3}/.test(first) && first.length <= 60) return { value: cleanText(first)!, conf: idx < 2 ? 0.65 : 0.5 };
  }
  return null;
}

function findAmount(lines: string[], label: RegExp, exclude?: RegExp) {
  let found: { value: number; conf: number } | null = null;
  for (const line of lines) {
    for (const c of cells(line)) {
      if (!label.test(c.text) || (exclude && exclude.test(c.text))) continue;
      // value sits in the same cell or further right on the same line; ignore "15%" style rates
      const tail = line.slice(c.start).replace(/\d+(?:\.\d+)?\s*%/g, "");
      const value = lastAmount(tail);
      if (value !== null) found = { value, conf: 0.9 };
    }
  }
  return found;
}

function findTotal(lines: string[]) {
  const strong = findAmount(lines, /\b(grand\s*total|total\s*(?:amount\s*)?due|amount\s*due|balance\s*due|total\s*payable|invoice\s*total)\b/i);
  if (strong) return strong;
  const plain = findAmount(lines, /^total\b|\btotal\s*(?:amount)?\s*[:(]|^total\s*\(?[A-Z]{3}\)?/i, /sub\s*-?\s*total|total\s*tax|total\s*vat/i);
  return plain;
}

function findTax(lines: string[]) {
  return findAmount(lines, /^(?:total\s+)?(?:tax|vat|gst|sales\s*tax)\b/i, /tax\s*(?:id|no|number|invoice)|vat\s*(?:reg|no|number)|excl/i);
}

function findSubtotal(lines: string[]) {
  return findAmount(lines, /^(?:sub\s*-?\s*total|net\s*(?:amount|total)|total\s*before\s*tax|amount\s*before\s*tax)\b/i);
}

const ITEM_HEADER = /\b(description|item|particulars|product|service|details)\b/i;
const ITEM_HEADER_NUM = /\b(qty|quantity|amount|total|price|rate|unit)\b/i;
const ITEM_END = /^(sub\s*-?\s*total|total|tax|vat|gst|net|amount\s*due|balance|notes?|terms|thank)/i;

const CURRENCY_TOKEN = /(?<![A-Za-z])(?:USD|EUR|GBP|BDT|INR|JPY|CAD|AUD|SGD|AED|Tk\.?)\s?(?=[\d(-])/g;

function parseItemLine(line: string): LineItem | null {
  const tokens = line.replace(CURRENCY_TOKEN, "").trim().split(/\s+/);
  const nums: number[] = [];
  while (tokens.length && nums.length < 3) {
    const t = tokens[tokens.length - 1];
    if (!/^\(?-?[$€£৳₹]?\d[\d,]*(?:\.\d+)?\)?$/.test(t)) break;
    const v = parseAmount(t);
    if (v === null) break;
    nums.unshift(v);
    tokens.pop();
  }
  if (nums.length < 2) return null;

  const description = cleanText(tokens.join(" ").replace(/^\d{1,3}[.)]?\s+/, ""));
  if (!description || !/[A-Za-z]{2}/.test(description)) return null;

  if (nums.length === 3) {
    const [quantity, unit_price, amount] = nums;
    return { description, quantity, unit_price, amount };
  }
  const [a, amount] = nums;
  // two numbers: either qty + amount or unit price + amount
  if (Number.isInteger(a) && a < 1000 && Math.abs(a - amount) > 0.001) {
    return { description, quantity: a, unit_price: null, amount };
  }
  return { description, quantity: null, unit_price: a, amount };
}

function findLineItems(lines: string[]): LineItem[] {
  const start = lines.findIndex((l) => ITEM_HEADER.test(l) && ITEM_HEADER_NUM.test(l));
  if (start === -1) return [];

  const items: LineItem[] = [];
  let pendingDescription = "";
  for (const raw of lines.slice(start + 1)) {
    const line = raw.trim();
    if (!line) continue;
    if (ITEM_END.test(line)) break;
    const item = parseItemLine(line);
    if (item) {
      if (pendingDescription && item.description && item.description.length < 4) {
        item.description = pendingDescription;
      }
      items.push(item);
      pendingDescription = "";
    } else if (/[A-Za-z]/.test(line) && !/\d{3,}/.test(line)) {
      // wrapped description continuation, attach to the previous item
      if (items.length && line.length < 80) {
        const last = items[items.length - 1];
        last.description = `${last.description ?? ""} ${line}`.trim();
      } else {
        pendingDescription = line;
      }
    }
    if (items.length > 500) break;
  }
  return items;
}

export function extractWithRules(text: string, opts: { ocrConfidence?: number | null } = {}) {
  const lines = text.split(/\r?\n/);
  const fields: InvoiceFields = emptyFields();
  const confidence: Confidence = {};

  const set = <K extends keyof InvoiceFields>(key: K, hit: { value: InvoiceFields[K]; conf: number } | null) => {
    if (!hit) return;
    fields[key] = hit.value;
    confidence[key] = hit.conf;
  };

  set("invoice_number", findInvoiceNumber(text));
  set("invoice_date", findDate(lines));
  set(
    "supplier_name",
    findParty(lines, [/^(?:supplier|vendor|seller|from|bill\s*from|issued\s*by|sold\s*by)\b\s*:?/i]) ??
      guessSupplierFromHeader(lines),
  );
  set("customer_name", findParty(lines, [/^(?:bill(?:ed)?\s*to|customer|client|sold\s*to|buyer)\b\s*(?:name)?\s*:?/i]));
  set("subtotal", findSubtotal(lines));
  set("tax", findTax(lines));
  set("total", findTotal(lines));

  const currency = detectCurrency(text);
  if (currency) {
    fields.currency = currency;
    confidence.currency = /\b[A-Z]{3}\b/.test(text) ? 0.85 : 0.7;
  }

  fields.line_items = findLineItems(lines).map((i) => ({
    ...i,
    amount: i.amount === null ? null : round2(i.amount),
  }));
  if (fields.line_items.length) confidence.line_items = 0.75;

  // poor scans: scale confidence down so these get looked at by a person
  if (opts.ocrConfidence != null && opts.ocrConfidence < 80) {
    const factor = Math.max(0.4, opts.ocrConfidence / 100);
    for (const k of Object.keys(confidence) as (keyof Confidence)[]) {
      confidence[k] = Math.round((confidence[k] ?? 0) * factor * 100) / 100;
    }
  }

  return { fields, confidence };
}

export function findInvoiceNumberInText(text: string) {
  return findInvoiceNumber(text)?.value ?? null;
}
