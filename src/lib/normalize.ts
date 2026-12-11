export function round2(n: number) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Parses amounts the way they show up on real invoices:
 * "1,234.56", "1.234,56", "(45.00)", "$ 1 200", "BDT 5,000/-", "-12.5"
 */
export function parseAmount(input: unknown): number | null {
  if (input === null || input === undefined || input === "") return null;
  if (typeof input === "number") return Number.isFinite(input) ? round2(input) : null;

  let s = String(input).trim();
  if (!/\d/.test(s)) return null;

  const negative = /^\(.*\)$/.test(s) || /^[^\d]*-\s*\d/.test(s);
  s = s.replace(/\/-\s*$/, "").replace(/[^\d.,]/g, "");
  if (!s) return null;

  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");

  if (lastDot !== -1 && lastComma !== -1) {
    // whichever separator comes last is the decimal one
    if (lastComma > lastDot) s = s.replace(/\./g, "").replace(",", ".");
    else s = s.replace(/,/g, "");
  } else if (lastComma !== -1) {
    const decimals = s.length - lastComma - 1;
    const commaCount = (s.match(/,/g) ?? []).length;
    s = commaCount === 1 && decimals > 0 && decimals <= 2 ? s.replace(",", ".") : s.replace(/,/g, "");
  } else if ((s.match(/\./g) ?? []).length > 1) {
    s = s.replace(/\./g, "");
  }

  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return round2(negative ? -n : n);
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function iso(y: number, m: number, d: number) {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1) return null; // 31 Feb etc
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** returns YYYY-MM-DD or null. Ambiguous numeric dates use DATE_ORDER (DMY by default). */
export function parseDate(input: unknown): string | null {
  if (input === null || input === undefined || input === "") return null;

  if (input instanceof Date) {
    if (isNaN(input.getTime())) return null;
    return iso(input.getFullYear(), input.getMonth() + 1, input.getDate());
  }

  if (typeof input === "number") {
    // excel serial date
    if (input > 20000 && input < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + input * 86400000);
      return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
    return null;
  }

  const s = String(input).trim().replace(/(\d)(st|nd|rd|th)\b/gi, "$1");
  let m: RegExpMatchArray | null;

  if ((m = s.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/))) return iso(+m[1], +m[2], +m[3]);

  if ((m = s.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/))) {
    const a = +m[1];
    const b = +m[2];
    const y = +m[3];
    if (a > 12) return iso(y, b, a);
    if (b > 12) return iso(y, a, b);
    return (process.env.DATE_ORDER ?? "DMY") === "MDY" ? iso(y, a, b) : iso(y, b, a);
  }

  // 12 March 2026, 12-Mar-26
  if ((m = s.match(/\b(\d{1,2})[\s\-.]+([A-Za-z]{3,9})[\s\-.,]+(\d{2,4})\b/))) {
    const mon = MONTHS[m[2].slice(0, 4).toLowerCase()] ?? MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (mon) return iso(+m[3], mon, +m[1]);
  }

  // March 12, 2026
  if ((m = s.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/))) {
    const mon = MONTHS[m[1].slice(0, 4).toLowerCase()] ?? MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mon) return iso(+m[3], mon, +m[2]);
  }

  return null;
}

const SYMBOLS: [RegExp, string][] = [
  [/৳|\bTk\.?(?=\s|\d)|\bTaka\b/i, "BDT"],
  [/€/, "EUR"],
  [/£/, "GBP"],
  [/₹|\bRs\.?(?=\s|\d)/, "INR"],
  [/¥/, "JPY"],
  [/US\$|\$/, "USD"],
];

const CODES = /\b(USD|EUR|GBP|BDT|INR|JPY|CAD|AUD|SGD|AED|CHF|CNY|SAR|MYR|NZD)\b/;

export function detectCurrency(text: string | null | undefined): string | null {
  if (!text) return null;
  const code = text.match(CODES);
  if (code) return code[1];
  for (const [re, cur] of SYMBOLS) if (re.test(text)) return cur;
  return null;
}

export function normalizeCurrency(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(s)) return s;
  return detectCurrency(String(v));
}

export function cleanText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, " ").trim();
  return s ? s : null;
}

export function normalizeName(s: string | null | undefined) {
  return (s ?? "")
    .toLowerCase()
    .replace(/\b(ltd|limited|llc|inc|co|corp|corporation|plc|pvt|private)\b\.?/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
