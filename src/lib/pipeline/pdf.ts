import os from "node:os";
import { run, mapLimit } from "./exec";
import { ocrImage } from "./ocr";

export type ExtractedPage = {
  pageNo: number;
  content: string;
  method: "text" | "ocr" | "sheet";
  ocrConfidence?: number | null;
  sheetName?: string | null;
};

// below this many letters/digits a page is treated as scanned
const MIN_TEXT_CHARS = 40;

export async function pdfPageCount(file: string) {
  const info = (await run("pdfinfo", [file], { timeoutMs: 30_000 })).toString();
  if (/Incorrect password|Command Line Error/.test(info)) throw new Error("PDF is encrypted");
  const m = info.match(/^Pages:\s+(\d+)/m);
  if (!m) throw new Error("Could not read PDF page count - file may be corrupted");
  return Number(m[1]);
}

export async function pdfText(file: string): Promise<string[]> {
  const out = await run("pdftotext", ["-layout", "-enc", "UTF-8", file, "-"], { timeoutMs: 600_000 });
  const pages = out.toString("utf8").split("\f");
  // pdftotext ends with a trailing form feed
  if (pages.length && pages[pages.length - 1].trim() === "") pages.pop();
  return pages;
}

async function renderPage(file: string, page: number) {
  return run("pdftoppm", ["-r", "300", "-gray", "-png", "-f", String(page), "-l", String(page), "-singlefile", file], {
    timeoutMs: 120_000,
  });
}

function meaningfulChars(s: string) {
  return (s.match(/[\p{L}\p{N}]/gu) ?? []).length;
}

export async function extractPdf(
  file: string,
  onProgress?: (done: number, total: number) => Promise<void> | void,
): Promise<ExtractedPage[]> {
  const total = await pdfPageCount(file);
  const texts = await pdfText(file);

  const pages: ExtractedPage[] = [];
  const needsOcr: number[] = [];
  for (let i = 0; i < total; i++) {
    const content = texts[i] ?? "";
    if (meaningfulChars(content) < MIN_TEXT_CHARS) needsOcr.push(i + 1);
    pages.push({ pageNo: i + 1, content, method: "text" });
  }

  let done = total - needsOcr.length;
  await onProgress?.(done, total);

  const limit = Number(process.env.OCR_CONCURRENCY ?? Math.max(1, Math.floor(os.cpus().length / 2)));
  await mapLimit(needsOcr, limit, async (pageNo) => {
    try {
      const png = await renderPage(file, pageNo);
      const ocr = await ocrImage(png);
      // keep whatever pdftotext found if ocr produced less
      if (meaningfulChars(ocr.text) >= meaningfulChars(pages[pageNo - 1].content)) {
        pages[pageNo - 1] = { pageNo, content: ocr.text, method: "ocr", ocrConfidence: ocr.confidence };
      }
    } catch (err) {
      // one bad page should not sink a 1000 page document
      pages[pageNo - 1] = { pageNo, content: pages[pageNo - 1].content, method: "ocr", ocrConfidence: 0 };
      console.warn(`ocr failed on page ${pageNo}: ${(err as Error).message}`);
    }
    done++;
    if (done % 5 === 0 || done === total) await onProgress?.(done, total);
  });

  return pages;
}
