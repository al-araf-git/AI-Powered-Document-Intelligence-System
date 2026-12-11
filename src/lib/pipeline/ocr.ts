import sharp from "sharp";
import { run } from "./exec";

export type OcrResult = { text: string; confidence: number };

const TESSERACT = process.env.TESSERACT_PATH ?? "tesseract";

/**
 * Basic clean-up before OCR. Phone photos and fax scans are usually small,
 * low contrast and slightly rotated, so we upscale, flatten to grayscale and
 * stretch the histogram. Tesseract handles skew itself well enough.
 */
export async function preprocess(input: Buffer, opts: { page?: number; binarize?: boolean } = {}) {
  let img = sharp(input, { page: opts.page ?? 0, failOn: "none", limitInputPixels: 20000 * 20000 }).rotate();
  const meta = await img.metadata();
  const width = meta.width ?? 0;

  if (width && width < 1600) img = img.resize({ width: Math.min(width * 2, 3200), kernel: "lanczos3" });
  img = img.flatten({ background: "#ffffff" }).grayscale().normalize().sharpen({ sigma: 1 });
  if (opts.binarize) img = img.threshold(150);

  return img.png().toBuffer();
}

export async function tesseract(png: Buffer): Promise<OcrResult> {
  const out = await run(TESSERACT, ["stdin", "stdout", "--dpi", "300", "--psm", "3", "-l", "eng", "tsv"], {
    input: png,
    timeoutMs: 180_000,
  });
  return parseTsv(out.toString("utf8"));
}

type Word = { text: string; left: number; top: number; width: number; height: number };

/**
 * Rebuild lines from tesseract's tsv output. Tesseract splits table columns
 * into separate blocks, so words are regrouped by vertical position instead
 * of block/line ids. Wide horizontal gaps become 3 spaces, which gives the
 * same column hints that `pdftotext -layout` produces for digital PDFs.
 */
export function parseTsv(tsv: string): OcrResult {
  const words: Word[] = [];
  let confSum = 0;
  let confCount = 0;

  for (const row of tsv.split("\n").slice(1)) {
    const cols = row.split("\t");
    if (cols.length < 12 || cols[0] !== "5") continue;
    const text = cols[11]?.trim();
    if (!text) continue;
    const conf = Number(cols[10]);
    if (conf >= 0) {
      confSum += conf;
      confCount++;
    }
    words.push({ text, left: +cols[6], top: +cols[7], width: +cols[8], height: +cols[9] });
  }

  words.sort((a, b) => a.top + a.height / 2 - (b.top + b.height / 2));
  const lines: { center: number; height: number; words: Word[] }[] = [];
  for (const w of words) {
    const center = w.top + w.height / 2;
    const line = lines.find((l) => Math.abs(l.center - center) < Math.max(l.height, w.height) * 0.55);
    if (line) {
      line.words.push(w);
      line.center = (line.center * (line.words.length - 1) + center) / line.words.length;
      line.height = Math.max(line.height, w.height);
    } else {
      lines.push({ center, height: w.height, words: [w] });
    }
  }

  const text = lines
    .sort((a, b) => a.center - b.center)
    .map((l) => {
      const ws = l.words.sort((a, b) => a.left - b.left);
      let out = ws[0].text;
      for (let i = 1; i < ws.length; i++) {
        const gap = ws[i].left - (ws[i - 1].left + ws[i - 1].width);
        out += gap > l.height * 1.5 ? "   " : " ";
        out += ws[i].text;
      }
      return out;
    })
    .join("\n");

  return { text, confidence: confCount ? Math.round((confSum / confCount) * 10) / 10 : 0 };
}

export async function ocrImage(input: Buffer, page = 0): Promise<OcrResult> {
  const first = await tesseract(await preprocess(input, { page }));
  if (first.confidence >= 65) return first;
  // poor result - a hard threshold sometimes rescues faded or noisy scans
  const second = await tesseract(await preprocess(input, { page, binarize: true }));
  return second.confidence > first.confidence ? second : first;
}

export async function imagePageCount(input: Buffer) {
  const meta = await sharp(input, { failOn: "none" }).metadata();
  return meta.pages ?? 1;
}
