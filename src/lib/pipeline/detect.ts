export type FileKind = "pdf" | "image" | "spreadsheet" | "csv";

export type Detected = { kind: FileKind; mime: string; ext: string };

const ALLOWED_EXT = new Set(["pdf", "jpg", "jpeg", "png", "tif", "tiff", "xlsx", "xls", "csv"]);

export function extensionOf(name: string) {
  const i = name.lastIndexOf(".");
  return i === -1 ? "" : name.slice(i + 1).toLowerCase();
}

function startsWith(buf: Buffer, bytes: number[]) {
  return bytes.every((b, i) => buf[i] === b);
}

/**
 * Works out what a file really is from its first bytes. The extension is only
 * trusted for CSV since plain text has no signature.
 */
export function detectFile(name: string, head: Buffer): Detected | null {
  const ext = extensionOf(name);
  if (!ALLOWED_EXT.has(ext)) return null;

  if (startsWith(head, [0x25, 0x50, 0x44, 0x46])) return { kind: "pdf", mime: "application/pdf", ext: "pdf" };
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47])) return { kind: "image", mime: "image/png", ext: "png" };
  if (startsWith(head, [0xff, 0xd8, 0xff])) return { kind: "image", mime: "image/jpeg", ext: "jpg" };
  if (startsWith(head, [0x49, 0x49, 0x2a, 0x00]) || startsWith(head, [0x4d, 0x4d, 0x00, 0x2a])) {
    return { kind: "image", mime: "image/tiff", ext: "tiff" };
  }
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04]) && ext === "xlsx") {
    return {
      kind: "spreadsheet",
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ext: "xlsx",
    };
  }
  if (startsWith(head, [0xd0, 0xcf, 0x11, 0xe0]) && ext === "xls") {
    return { kind: "spreadsheet", mime: "application/vnd.ms-excel", ext: "xls" };
  }
  if (ext === "csv" && looksLikeText(head)) return { kind: "csv", mime: "text/csv", ext: "csv" };

  // older excel exports are sometimes just html/text with an .xls name
  if (ext === "xls" && looksLikeText(head)) return { kind: "spreadsheet", mime: "application/vnd.ms-excel", ext: "xls" };

  return null;
}

function looksLikeText(buf: Buffer) {
  const sample = buf.subarray(0, 4096);
  if (sample.length === 0) return false;
  let weird = 0;
  for (const b of sample) {
    if (b === 0) return false;
    if (b < 9 || (b > 13 && b < 32)) weird++;
  }
  return weird / sample.length < 0.02;
}
