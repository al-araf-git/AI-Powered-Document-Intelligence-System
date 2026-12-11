import { afterEach, describe, expect, it, vi } from "vitest";
import { extractWithRules } from "@/lib/pipeline/extract/rules";
import { groundCheck } from "@/lib/pipeline/extract";
import { segmentPages } from "@/lib/pipeline/segment";

const SAMPLE = `Blue River Supplies
12 Commerce Street

TAX INVOICE
Invoice No: INV-2026-0042                         Invoice Date: 14/03/2026
Bill To:                                          Due Date: 13/04/2026
Riverside Clinic

Description              Qty     Unit Price      Amount
Nitrile Gloves - M        10       $12.75       $127.50
Thermometer Digital        2       $18.90        $37.80

                                   Subtotal      $165.30
                                   VAT (15%)      $24.80
                                   Total         $190.10
`;

describe("rule based extractor", () => {
  it("pulls header fields, totals and line items from a printed invoice", () => {
    const { fields, confidence } = extractWithRules(SAMPLE);
    expect(fields).toMatchObject({
      invoice_number: "INV-2026-0042",
      invoice_date: "2026-03-14",
      supplier_name: "Blue River Supplies",
      customer_name: "Riverside Clinic",
      subtotal: 165.3,
      tax: 24.8,
      total: 190.1,
      currency: "USD",
    });
    expect(fields.line_items).toEqual([
      { description: "Nitrile Gloves - M", quantity: 10, unit_price: 12.75, amount: 127.5 },
      { description: "Thermometer Digital", quantity: 2, unit_price: 18.9, amount: 37.8 },
    ]);
    expect(confidence.invoice_number).toBeGreaterThan(0.8);
  });

  it("does not use the due date as invoice date", () => {
    const { fields } = extractWithRules("ACME LTD\nInvoice #: A-77\nDue date: 2026-05-01\nTotal: 10.00");
    expect(fields.invoice_date).toBeNull();
  });

  it("returns null for fields that are not on the document", () => {
    const { fields, confidence } = extractWithRules("Some letter\nHello there, thanks for the meeting.");
    expect(fields.invoice_number).toBeNull();
    expect(fields.total).toBeNull();
    expect(fields.tax).toBeNull();
    expect(fields.line_items).toEqual([]);
    expect(confidence.total).toBeUndefined();
  });

  it("lowers confidence for poor OCR", () => {
    const good = extractWithRules(SAMPLE, { ocrConfidence: 95 });
    const bad = extractWithRules(SAMPLE, { ocrConfidence: 50 });
    expect(bad.confidence.total!).toBeLessThan(good.confidence.total!);
  });
});

describe("grounding check", () => {
  it("flags values the model returned that are not in the source text", () => {
    const fields = {
      invoice_number: "INV-9999",
      invoice_date: "2026-03-14",
      supplier_name: "Blue River Supplies",
      customer_name: null,
      subtotal: 165.3,
      tax: 24.8,
      total: 999.99,
      currency: "USD",
      line_items: [],
    };
    const confidence = { invoice_number: 0.95, total: 0.9, subtotal: 0.9 };
    const notes = groundCheck(fields, confidence, SAMPLE);
    expect(notes).toEqual(expect.arrayContaining(["invoice_number", "total"]));
    expect(notes).not.toContain("subtotal");
    expect(confidence.total).toBeLessThanOrEqual(0.3);
  });
});

describe("llm extractor", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/pipeline/extract/llm");
    vi.resetModules();
    process.env.EXTRACTOR = "rules";
  });

  it("falls back to rules when the model call fails", async () => {
    vi.resetModules();
    vi.doMock("@/lib/pipeline/extract/llm", () => ({
      llmAvailable: () => true,
      extractWithLlm: vi.fn().mockRejectedValue(new Error("overloaded")),
    }));
    process.env.EXTRACTOR = "llm";
    const { extractInvoice } = await import("@/lib/pipeline/extract");
    const res = await extractInvoice({ text: SAMPLE, pageFrom: 1, pageTo: 1, sourceHint: "test" });
    expect(res.extractor).toBe("rules");
    expect(res.total).toBe(190.1);
    expect((res.raw as { llmError: string }).llmError).toBe("overloaded");
  });

  it("uses model output and boosts fields both extractors agree on", async () => {
    vi.resetModules();
    vi.doMock("@/lib/pipeline/extract/llm", () => ({
      llmAvailable: () => true,
      extractWithLlm: vi.fn().mockResolvedValue({
        fields: {
          invoice_number: "INV-2026-0042",
          invoice_date: "2026-03-14",
          supplier_name: "Blue River Supplies",
          customer_name: "Riverside Clinic",
          subtotal: 165.3,
          tax: 24.8,
          total: 190.1,
          currency: "USD",
          line_items: [],
        },
        confidence: { invoice_number: 0.7, total: 0.8 },
        raw: { model: "mock" },
      }),
    }));
    process.env.EXTRACTOR = "llm";
    const { extractInvoice } = await import("@/lib/pipeline/extract");
    const res = await extractInvoice({ text: SAMPLE, pageFrom: 1, pageTo: 1, sourceHint: "test" });
    expect(res.extractor).toBe("llm");
    expect(res.confidence.invoice_number).toBeGreaterThanOrEqual(0.95);
  });
});

describe("segmentPages", () => {
  it("splits a batch PDF into invoices and keeps continuation pages together", () => {
    const pages = [
      { pageNo: 1, content: "Invoice No: A-1\nitems...", method: "text" as const },
      { pageNo: 2, content: "page 2 of 2\nTotal 10.00", method: "text" as const },
      { pageNo: 3, content: "Invoice No: A-2\nTotal 5.00", method: "text" as const },
      { pageNo: 4, content: "Invoice No: A-2 (continued)", method: "text" as const },
    ];
    const segs = segmentPages(pages);
    expect(segs.map((s) => [s.pageFrom, s.pageTo])).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });
});
