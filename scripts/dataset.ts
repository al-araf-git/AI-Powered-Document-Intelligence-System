/*
 * Builds a labeled evaluation set: synthetic but realistic invoices rendered
 * as digital PDFs, scanned PDFs, photos/scans (png/jpg/tiff), CSV and Excel.
 * Every file gets ground truth in labels.json so evaluate.ts can score the
 * pipeline field by field.
 *
 *   npx tsx scripts/dataset.ts [outDir]
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import * as XLSX from "xlsx";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { InvoiceFields } from "../src/lib/types";

export type Label = { file: string; kind: string; expectFailure?: boolean; invoices: InvoiceFields[] };

// small deterministic PRNG so the dataset is reproducible
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

const SUPPLIERS = [
  "Northwind Traders Ltd",
  "Blue River Supplies",
  "Meghna Packaging Industries",
  "Atlas Office Solutions",
  "Greenleaf Catering Co",
  "Dhaka Print House",
  "Summit Medical Supply",
  "Harbor Logistics LLC",
];
const CUSTOMERS = ["Cottage Care Services", "Riverside Clinic", "Acme Holdings", "Sunrise Home Health", "Lakeview Hospital"];
const ITEMS: [string, number][] = [
  ["A4 Copy Paper (box)", 24.5],
  ["Nitrile Gloves - M", 12.75],
  ["Printer Toner HP 26A", 89.0],
  ["Office Chair Ergonomic", 215.0],
  ["Delivery Charge", 35.0],
  ["Hand Sanitizer 500ml", 4.2],
  ["Consulting Hours", 75.0],
  ["Thermometer Digital", 18.9],
  ["Shipping Cartons Large", 2.35],
  ["Software License (annual)", 499.0],
];
const CURRENCIES = [
  { code: "USD", sym: "$" },
  { code: "EUR", sym: "€" },
  { code: "GBP", sym: "£" },
  { code: "BDT", sym: "BDT " },
];

const r2 = (n: number) => Math.round(n * 100) / 100;

export function makeInvoice(rand: () => number, n: number): InvoiceFields {
  const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)];
  const count = 1 + Math.floor(rand() * 5);
  const items = Array.from({ length: count }, () => {
    const [description, price] = pick(ITEMS);
    const quantity = 1 + Math.floor(rand() * 12);
    return { description, quantity, unit_price: price, amount: r2(quantity * price) };
  });
  const subtotal = r2(items.reduce((s, i) => s + i.amount, 0));
  const rate = pick([0, 0.05, 0.075, 0.1, 0.15]);
  const tax = r2(subtotal * rate);
  const month = 1 + Math.floor(rand() * 11);
  const day = 1 + Math.floor(rand() * 27);
  return {
    invoice_number: `INV-${2026}${String(month).padStart(2, "0")}-${String(1000 + n)}`,
    invoice_date: `2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    supplier_name: pick(SUPPLIERS),
    customer_name: pick(CUSTOMERS),
    subtotal,
    tax,
    total: r2(subtotal + tax),
    currency: pick(CURRENCIES).code,
    line_items: items,
  };
}

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function dateText(iso: string, style: number) {
  const [y, m, d] = iso.split("-");
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  if (style === 0) return iso;
  if (style === 1) return `${d}/${m}/${y}`;
  return `${Number(d)} ${months[Number(m) - 1]} ${y}`;
}

/** plain text lines of a printed invoice. Used for both PDF and image rendering */
export function invoiceLines(inv: InvoiceFields, style = 0): string[][] {
  const sym = CURRENCIES.find((c) => c.code === inv.currency)?.sym ?? "";
  const lines: string[][] = [
    [inv.supplier_name!],
    ["12 Commerce Street, Suite 4"],
    [""],
    [style === 2 ? "TAX INVOICE" : "INVOICE"],
    [style === 1 ? `Invoice #: ${inv.invoice_number}` : `Invoice No: ${inv.invoice_number}`],
    [`${style === 1 ? "Date" : "Invoice Date"}: ${dateText(inv.invoice_date!, style)}`],
    [`Currency: ${inv.currency}`],
    [""],
    ...(inv.customer_name ? [["Bill To:"], [inv.customer_name], [""]] : []),
    ["Description", "Qty", "Unit Price", "Amount"],
  ];
  for (const i of inv.line_items) {
    lines.push([i.description!, String(i.quantity), `${sym}${money(i.unit_price!)}`, `${sym}${money(i.amount!)}`]);
  }
  lines.push([""]);
  lines.push(["", "", "Subtotal", `${sym}${money(inv.subtotal!)}`]);
  if (inv.tax !== null) lines.push(["", "", style === 2 ? "VAT" : "Tax", `${sym}${money(inv.tax)}`]);
  lines.push(["", "", "Total", `${sym}${money(inv.total!)}`]);
  lines.push([""]);
  lines.push(["Thank you for your business."]);
  return lines;
}

const COLS = [50, 300, 360, 470];

async function addInvoicePage(pdf: PDFDocument, inv: InvoiceFields, style: number) {
  // standard fonts are WinAnsi only - no taka sign, so currencies are written as codes there
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([595, 842]);
  let y = 790;
  for (const row of invoiceLines(inv, style)) {
    const heading = row[0] === "INVOICE" || row[0] === "TAX INVOICE" || row[0] === inv.supplier_name;
    row.forEach((cell, i) => {
      if (!cell) return;
      page.drawText(cell, {
        x: row.length === 1 ? 50 : COLS[i],
        y,
        size: heading ? 14 : 10,
        font: heading ? bold : font,
        color: rgb(0.1, 0.1, 0.15),
      });
    });
    y -= heading ? 22 : 16;
  }
}

export async function renderPdf(invoices: InvoiceFields[], style = 0) {
  const pdf = await PDFDocument.create();
  for (const inv of invoices) await addInvoicePage(pdf, inv, style);
  return Buffer.from(await pdf.save());
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function renderImage(inv: InvoiceFields, style = 0, width = 1240) {
  const scale = width / 595;
  const rows = invoiceLines(inv, style);
  const height = Math.round((60 + rows.length * 18) * scale);
  let y = 40;
  const texts: string[] = [];
  for (const row of rows) {
    row.forEach((cell, i) => {
      if (!cell) return;
      const x = row.length === 1 ? 50 : COLS[i];
      texts.push(
        `<text x="${x * scale}" y="${y * scale}" font-family="DejaVu Sans, Arial, sans-serif" font-size="${11 * scale}">${esc(cell)}</text>`,
      );
    });
    y += 18;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#fff"/>${texts.join("")}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** simulate a bad phone photo / fax: low res, slight rotation, blur, heavy jpeg */
export async function degrade(png: Buffer) {
  const small = await sharp(png).resize({ width: 900 }).blur(0.8).rotate(1.2, { background: "#f4f1ea" }).jpeg({ quality: 35 }).toBuffer();
  return small;
}

export async function scannedPdf(png: Buffer) {
  const pdf = await PDFDocument.create();
  const img = await pdf.embedPng(png);
  const page = pdf.addPage([595, (595 * img.height) / img.width]);
  page.drawImage(img, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
  return Buffer.from(await pdf.save());
}

function sheetRows(invoices: InvoiceFields[]) {
  const rows: (string | number)[][] = [
    ["Invoice No", "Invoice Date", "Supplier", "Customer", "Description", "Qty", "Unit Price", "Amount", "Subtotal", "Tax", "Total", "Currency"],
  ];
  for (const inv of invoices) {
    for (const i of inv.line_items) {
      rows.push([
        inv.invoice_number!,
        inv.invoice_date!,
        inv.supplier_name!,
        inv.customer_name!,
        i.description!,
        i.quantity!,
        i.unit_price!,
        i.amount!,
        inv.subtotal!,
        inv.tax!,
        inv.total!,
        inv.currency!,
      ]);
    }
  }
  return rows;
}

export function renderCsv(invoices: InvoiceFields[]) {
  return Buffer.from(
    sheetRows(invoices)
      .map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(","))
      .join("\n"),
  );
}

export function renderWorkbook(sheets: Record<string, InvoiceFields[]>, type: "xlsx" | "biff8") {
  const wb = XLSX.utils.book_new();
  for (const [name, invs] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheetRows(invs)), name);
  }
  return XLSX.write(wb, { type: "buffer", bookType: type }) as Buffer;
}

export async function buildDataset(outDir: string, size = 1) {
  fs.mkdirSync(outDir, { recursive: true });
  const rand = rng(42);
  let n = 0;
  const next = () => makeInvoice(rand, n++);
  const labels: Label[] = [];
  const write = (file: string, data: Buffer, kind: string, invoices: InvoiceFields[], expectFailure = false) => {
    fs.writeFileSync(path.join(outDir, file), data);
    labels.push({ file, kind, invoices, expectFailure });
  };

  for (let k = 0; k < size; k++) {
    for (let s = 0; s < 3; s++) {
      const a = next();
      write(`digital_${k}_${s}.pdf`, await renderPdf([a], s), "pdf-digital", [a]);
    }

    const multi = Array.from({ length: 4 }, next);
    write(`multi_invoice_${k}.pdf`, await renderPdf(multi, k % 3), "pdf-multi", multi);

    const sc = next();
    write(`scanned_${k}.pdf`, await scannedPdf(await renderImage(sc, 1)), "pdf-scanned", [sc]);

    const im = next();
    const png = await renderImage(im, 0);
    write(`photo_${k}.png`, png, "image-png", [im]);

    const jp = next();
    write(`scan_${k}.jpg`, await sharp(await renderImage(jp, 2)).jpeg({ quality: 85 }).toBuffer(), "image-jpg", [jp]);

    const tf = next();
    write(`fax_${k}.tiff`, await sharp(await renderImage(tf, 1)).tiff({ compression: "lzw" }).toBuffer(), "image-tiff", [tf]);

    const bad = next();
    write(`poor_quality_${k}.jpg`, await degrade(await renderImage(bad, 0)), "image-poor", [bad]);

    // customer and tax are simply not printed - the right answer is null, not a guess
    const inc = { ...next(), customer_name: null, tax: null };
    inc.total = inc.subtotal;
    write(`incomplete_${k}.pdf`, await renderPdf([inc], k % 3), "pdf-incomplete", [inc]);

    const csvInv = Array.from({ length: 3 }, next);
    write(`export_${k}.csv`, renderCsv(csvInv), "csv", csvInv);

    const x1 = Array.from({ length: 2 }, next);
    const x2 = Array.from({ length: 2 }, next);
    write(`ledger_${k}.xlsx`, renderWorkbook({ January: x1, February: x2 }, "xlsx"), "xlsx", [...x1, ...x2]);

    const xl = Array.from({ length: 2 }, next);
    write(`legacy_${k}.xls`, renderWorkbook({ Sheet1: xl }, "biff8"), "xls", xl);
  }

  // cross verification pair: the supplier's PDF batch and our own ledger export.
  // One invoice total was keyed in wrong in the ledger and one invoice is missing from it.
  const batch = Array.from({ length: 3 }, next);
  write("crosscheck_supplier.pdf", await renderPdf(batch, 0), "pdf-multi", batch);
  const ledger = batch.slice(0, 2).map((inv, i) => (i === 1 ? { ...inv, total: r2(inv.total! + 10) } : inv));
  write("crosscheck_ledger.xlsx", renderWorkbook({ Ledger: ledger }, "xlsx"), "xlsx", ledger);

  // failure scenarios
  const good = await renderPdf([makeInvoice(rand, 999)]);
  write("corrupted.pdf", Buffer.concat([good.subarray(0, 40), Buffer.alloc(400, 0x41)]), "corrupted", [], true);
  write("blank.png", await sharp({ create: { width: 800, height: 1000, channels: 3, background: "#ffffff" } }).png().toBuffer(), "blank", [], true);

  fs.writeFileSync(path.join(outDir, "labels.json"), JSON.stringify(labels, null, 2));
  return labels;
}

if (process.argv[1]?.endsWith("dataset.ts")) {
  const out = process.argv[2] ?? "eval/dataset";
  const size = Number(process.argv[3] ?? 2);
  buildDataset(out, size).then((l) => console.log(`wrote ${l.length} files to ${out}`));
}
