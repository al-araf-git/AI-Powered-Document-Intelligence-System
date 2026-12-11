import { describe, expect, it } from "vitest";
import { detectCurrency, normalizeName, parseAmount, parseDate } from "@/lib/normalize";

describe("parseAmount", () => {
  it.each([
    ["1,234.56", 1234.56],
    ["1.234,56", 1234.56],
    ["$ 99.90", 99.9],
    ["BDT 5,000/-", 5000],
    ["(45.00)", -45],
    ["-12.5", -12.5],
    ["€1.000,00", 1000],
    ["12,5", 12.5],
    [1999.999, 2000],
  ])("%s -> %s", (input, expected) => {
    expect(parseAmount(input)).toBe(expected);
  });

  it("returns null when there is no number", () => {
    expect(parseAmount("n/a")).toBeNull();
    expect(parseAmount("")).toBeNull();
    expect(parseAmount(null)).toBeNull();
    expect(parseAmount(Number.NaN)).toBeNull();
  });
});

describe("parseDate", () => {
  it("reads common invoice date formats", () => {
    expect(parseDate("2026-03-14")).toBe("2026-03-14");
    expect(parseDate("14/03/2026")).toBe("2026-03-14");
    expect(parseDate("03/14/2026")).toBe("2026-03-14"); // second part > 12, must be month/day
    expect(parseDate("14 March 2026")).toBe("2026-03-14");
    expect(parseDate("March 14th, 2026")).toBe("2026-03-14");
    expect(parseDate("14-Mar-26")).toBe("2026-03-14");
    expect(parseDate("Invoice Date: 1 Sept 2026")).toBe("2026-09-01");
  });

  it("uses day-month order for ambiguous dates by default", () => {
    expect(parseDate("04/05/2026")).toBe("2026-05-04");
  });

  it("converts excel serial numbers", () => {
    expect(parseDate(46095)).toBe("2026-03-14");
  });

  it("rejects impossible dates instead of rolling them over", () => {
    expect(parseDate("31/02/2026")).toBeNull();
    expect(parseDate("not a date")).toBeNull();
  });
});

describe("currency", () => {
  it("prefers explicit ISO codes", () => {
    expect(detectCurrency("Total USD 100")).toBe("USD");
    expect(detectCurrency("Amount: ৳ 500")).toBe("BDT");
    expect(detectCurrency("Total £20")).toBe("GBP");
    expect(detectCurrency("Total: 20.00")).toBeNull();
  });
});

it("normalizeName ignores company suffixes and punctuation", () => {
  expect(normalizeName("Acme Holdings Ltd.")).toBe(normalizeName("ACME HOLDINGS LIMITED"));
});
