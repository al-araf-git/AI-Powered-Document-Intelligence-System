import type { ExtractedPage } from "./pdf";
import { findInvoiceNumberInText } from "./extract/rules";

export type Segment = { pageFrom: number; pageTo: number; text: string; ocrConfidence: number | null };

/**
 * Big PDFs are usually many invoices scanned/printed into one file.
 * A new segment starts on a page that carries an invoice number different
 * from the one we are currently collecting. Continuation pages (no number,
 * or the same number, e.g. "page 2 of 3") are attached to the current one.
 */
export function segmentPages(pages: ExtractedPage[]): Segment[] {
  const segments: (Segment & { number: string | null; confs: number[] })[] = [];

  for (const page of pages) {
    const number = findInvoiceNumberInText(page.content);
    const current = segments[segments.length - 1];

    const startsNew = !current || (number !== null && current.number !== null && number !== current.number);

    if (startsNew) {
      segments.push({
        pageFrom: page.pageNo,
        pageTo: page.pageNo,
        text: page.content,
        number,
        ocrConfidence: null,
        confs: page.ocrConfidence != null ? [page.ocrConfidence] : [],
      });
    } else {
      current.pageTo = page.pageNo;
      current.text += `\n\n--- page ${page.pageNo} ---\n\n${page.content}`;
      current.number ??= number;
      if (page.ocrConfidence != null) current.confs.push(page.ocrConfidence);
    }
  }

  return segments
    .filter((s) => s.text.trim().length > 0)
    .map(({ pageFrom, pageTo, text, confs }) => ({
      pageFrom,
      pageTo,
      text,
      ocrConfidence: confs.length ? Math.round((confs.reduce((a, b) => a + b, 0) / confs.length) * 10) / 10 : null,
    }));
}
