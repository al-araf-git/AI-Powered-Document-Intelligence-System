import { describe, expect, it } from "vitest";
import { needsReview, validateInvoice } from "@/lib/validate";
import type { InvoiceFields } from "@/lib/types";

const good = (): InvoiceFields => ({
  invoice_number: "INV-1001",
  invoice_date: "2026-03-01",
  supplier_name: "Northwind Traders",
  customer_name: "Acme",
  subtotal: 150,
  tax: 15,
  total: 165,
  currency: "USD",
  line_items: [
    { description: "Paper", quantity: 2, unit_price: 50, amount: 100 },
    { description: "Toner", quantity: 1, unit_price: 50, amount: 50 },
  ],
});

const codes = (f: InvoiceFields, conf = {}) => validateInvoice(f, conf, { today: new Date("2026-06-01") }).map((i) => i.code);

describe("validateInvoice", () => {
  it("passes a consistent invoice", () => {
    const issues = validateInvoice(good(), {}, { today: new Date("2026-06-01") });
    expect(issues).toEqual([]);
    expect(needsReview(issues)).toBe(false);
  });

  it("flags missing required fields as errors", () => {
    const f = { ...good(), invoice_number: null, total: null };
    const issues = validateInvoice(f, {}, { today: new Date("2026-06-01") });
    expect(issues.filter((i) => i.code === "missing_field" && i.severity === "error").map((i) => i.field)).toEqual(
      expect.arrayContaining(["invoice_number", "total"]),
    );
    expect(needsReview(issues)).toBe(true);
  });

  it("only warns about optional fields", () => {
    const issues = validateInvoice({ ...good(), customer_name: null }, {}, { today: new Date("2026-06-01") });
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe("warning");
    expect(needsReview(issues)).toBe(false);
  });

  it("catches subtotal + tax != total", () => {
    expect(codes({ ...good(), total: 170 })).toContain("total_mismatch");
  });

  it("tolerates rounding differences of a cent", () => {
    expect(codes({ ...good(), total: 165.01 })).not.toContain("total_mismatch");
  });

  it("catches line items that don't add up to the subtotal", () => {
    expect(codes({ ...good(), subtotal: 140, total: 155 })).toContain("line_items_sum");
  });

  it("catches qty x price != amount on a line", () => {
    const f = good();
    f.line_items[0].amount = 90;
    expect(codes(f)).toContain("line_item_math");
  });

  it("warns on negative amounts and odd tax rates", () => {
    expect(codes({ ...good(), subtotal: -150, tax: -15, total: -165, line_items: [] })).toContain("negative_amount");
    expect(codes({ ...good(), tax: 100, total: 250 })).toContain("tax_rate");
  });

  it("warns about future dates", () => {
    expect(codes({ ...good(), invoice_date: "2027-01-01" })).toContain("future_date");
  });

  it("reports duplicates passed in from the database check", () => {
    const issues = validateInvoice(good(), {}, {
      today: new Date("2026-06-01"),
      duplicates: [{ invoiceId: "x", documentId: "d", documentName: "batch.pdf", reason: "number" }],
    });
    expect(issues.find((i) => i.code === "duplicate")?.severity).toBe("error");
  });

  it("sends low confidence fields to review", () => {
    const issues = validateInvoice(good(), { total: 0.3 }, { today: new Date("2026-06-01") });
    expect(issues.map((i) => i.code)).toContain("low_confidence");
    expect(needsReview(issues)).toBe(true);
  });
});
