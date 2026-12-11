import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { detectFile } from "@/lib/pipeline/detect";
import { extractPdf } from "@/lib/pipeline/pdf";
import { ocrImage, parseTsv } from "@/lib/pipeline/ocr";
import { parseSpreadsheet } from "@/lib/pipeline/spreadsheet";
import { compareInvoiceSets } from "@/lib/compare";
import { degrade, makeInvoice, renderCsv, renderImage, renderPdf, renderWorkbook, scannedPdf } from "../scripts/dataset";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "docintel-proc-"));
const write = (name: string, data: Buffer) => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, data);
  return p;
};

let n = 0;
const rand = () => ((n = (n * 9301 + 49297) % 233280) / 233280);
const inv = () => makeInvoice(rand, Math.floor(rand() * 1000));

describe("file type detection", () => {
  it("trusts magic bytes, not the extension", async () => {
    const pdf = await renderPdf([inv()]);
    expect(detectFile("a.pdf", pdf)?.kind).toBe("pdf");
    expect(detectFile("a.png", await sharp({ create: { width: 2, height: 2, channels: 3, background: "#fff" } }).png().toBuffer())?.kind).toBe("image");
    // an executable renamed to .pdf is rejected
    expect(detectFile("invoice.pdf", Buffer.from("MZ\x90\x00\x03\x00\x00\x00"))).toBeNull();
    expect(detectFile("notes.txt", Buffer.from("hello"))).toBeNull();
    expect(detectFile("data.csv", Buffer.from("a,b\n1,2"))?.kind).toBe("csv");
    expect(detectFile("data.csv", Buffer.from([0, 1, 2, 3]))).toBeNull();
  });
});

describe("pdf pipeline", () => {
  it("reads the text layer of digital PDFs page by page", async () => {
    const invoices = [inv(), inv(), inv()];
    const pages = await extractPdf(write("multi.pdf", await renderPdf(invoices)));
    expect(pages).toHaveLength(3);
    expect(pages.every((p) => p.method === "text")).toBe(true);
    expect(pages[1].content).toContain(invoices[1].invoice_number!);
  });

  it("falls back to OCR for scanned pages", async () => {
    const i = inv();
    const pages = await extractPdf(write("scan.pdf", await scannedPdf(await renderImage(i))));
    expect(pages[0].method).toBe("ocr");
    expect(pages[0].ocrConfidence).toBeGreaterThan(60);
    expect(pages[0].content).toContain(i.invoice_number!);
  });

  it("reports progress while working", async () => {
    const calls: number[] = [];
    await extractPdf(write("p.pdf", await renderPdf([inv(), inv()])), (done) => {
      calls.push(done);
    });
    expect(calls.at(-1)).toBe(2);
  });

  it("throws a clear error for corrupted files", async () => {
    const good = await renderPdf([inv()]);
    const broken = Buffer.concat([good.subarray(0, 50), Buffer.alloc(200, 0x41)]);
    await expect(extractPdf(write("broken.pdf", broken))).rejects.toThrow();
  });
});

describe("ocr", () => {
  let photo: Buffer;
  beforeAll(async () => {
    photo = await renderImage({ ...inv(), invoice_number: "INV-OCR-4821" });
  });

  it("reads text from a clean image", async () => {
    const r = await ocrImage(photo);
    expect(r.text).toContain("INV-OCR-4821");
    expect(r.confidence).toBeGreaterThan(80);
  });

  it("still reads a degraded, rotated low-res photo", async () => {
    const r = await ocrImage(await degrade(photo));
    expect(r.text).toMatch(/INV-OCR-48\d1/);
  });

  it("handles multi-page tiff", async () => {
    const tiff = await sharp(photo).tiff().toBuffer();
    const r = await ocrImage(tiff, 0);
    expect(r.text.length).toBeGreaterThan(50);
  });

  it("rebuilds table rows from tesseract tsv", () => {
    const head = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext";
    const w = (block: number, left: number, top: number, text: string) =>
      `5\t1\t${block}\t1\t1\t1\t${left}\t${top}\t40\t20\t90\t${text}`;
    // same visual row split over two tesseract blocks
    const tsv = [head, w(1, 10, 100, "Total"), w(2, 400, 102, "190.10"), w(1, 10, 140, "Thanks")].join("\n");
    const r = parseTsv(tsv);
    expect(r.text.split("\n")).toEqual(["Total   190.10", "Thanks"]);
    expect(r.confidence).toBe(90);
  });
});

describe("spreadsheet parsing", () => {
  it("groups line item rows into invoices across multiple sheets", () => {
    const a = [inv(), inv()];
    const b = [inv()];
    const res = parseSpreadsheet(renderWorkbook({ Jan: a, Feb: b }, "xlsx"));
    expect(res.pages.map((p) => p.sheetName)).toEqual(["Jan", "Feb"]);
    expect(res.invoices.map((i) => i.invoice_number)).toEqual([...a, ...b].map((i) => i.invoice_number));
    expect(res.invoices[0].line_items).toHaveLength(a[0].line_items.length);
    expect(res.invoices[0].total).toBe(a[0].total);
    expect(res.invoices[2].page_from).toBe(2);
  });

  it("reads legacy .xls", () => {
    const a = [inv()];
    const res = parseSpreadsheet(renderWorkbook({ Sheet1: a }, "biff8"));
    expect(res.invoices[0].invoice_date).toBe(a[0].invoice_date);
  });

  it("reads csv", () => {
    const a = [inv(), inv()];
    const res = parseSpreadsheet(renderCsv(a), true);
    expect(res.invoices).toHaveLength(2);
    expect(res.invoices[1].supplier_name).toBe(a[1].supplier_name);
  });

  it("leaves free-form sheets to text extraction", () => {
    const csv = Buffer.from("Some report\nnothing,that,looks\nlike,an,invoice");
    const res = parseSpreadsheet(csv, true);
    expect(res.invoices).toEqual([]);
    expect(res.pages[0].content).toContain("Some report");
  });

  it("rejects garbage", () => {
    expect(() => parseSpreadsheet(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]))).toThrow();
  });
});

describe("cross verification", () => {
  it("pairs invoices by number and reports differences", () => {
    const x = { ...inv(), id: "a1" };
    const y = { ...inv(), id: "a2" };
    const z = { ...inv(), id: "a3" };
    const ledger = [
      { ...x, id: "b1" },
      { ...y, id: "b2", total: y.total! + 10 },
    ];
    const res = compareInvoiceSets([x, y, z], ledger);
    expect(res.summary).toEqual({ matched: 2, consistent: 1, mismatched: 1, onlyA: 1, onlyB: 0 });
    const bad = res.pairs.find((p) => !p.ok)!;
    expect(bad.fields.filter((f) => !f.match).map((f) => f.field)).toEqual(["total"]);
  });
});
