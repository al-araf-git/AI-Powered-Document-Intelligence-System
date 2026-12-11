/*
 * Runs the real pipeline over the labeled dataset and reports measured
 * accuracy, timing and success/failure rates.
 *
 *   npm run eval                       -> uses TEST_DATABASE_URL, wipes it first
 *   npm run eval -- eval/dataset 3     -> custom dataset dir / size
 *
 * Results go to eval/out/results.json and docs/evaluation-results.md
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2] ?? "eval/dataset";
const size = Number(process.argv[3] ?? 3);

const dbUrl = process.env.EVAL_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
if (!dbUrl) throw new Error("Set TEST_DATABASE_URL (or EVAL_DATABASE_URL) - the eval wipes the database it runs on");
process.env.DATABASE_URL = dbUrl;
process.env.UPLOAD_DIR = path.resolve("eval/out/uploads");

type Fields = Record<string, unknown> & { line_items: { amount: number | null }[] };
const SCALARS = ["invoice_number", "invoice_date", "supplier_name", "customer_name", "subtotal", "tax", "total", "currency"];

function equal(a: unknown, b: unknown) {
  if (a === null || a === undefined) return b === null || b === undefined;
  if (typeof b === "number") return typeof a === "number" && Math.abs(a - b) < 0.011;
  return String(a).trim().toLowerCase().replace(/\s+/g, " ") === String(b).trim().toLowerCase().replace(/\s+/g, " ");
}

function pct(n: number, d: number) {
  return d ? Math.round((n / d) * 1000) / 10 : 0;
}

function percentile(xs: number[], p: number) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

async function main() {
  const { buildDataset } = await import("./dataset");
  const { migrate } = await import("./migrate");
  const { query, one, closePool } = await import("../src/lib/db");
  const { storeUpload } = await import("../src/lib/documents");
  const { processDocument } = await import("../src/lib/pipeline/process");
  const { extractorMode } = await import("../src/lib/pipeline/extract");

  if (!fs.existsSync(path.join(dir, "labels.json"))) {
    console.log(`building dataset in ${dir} ...`);
    await buildDataset(dir, size);
  }
  const labels: { file: string; kind: string; expectFailure?: boolean; invoices: Fields[] }[] = JSON.parse(
    fs.readFileSync(path.join(dir, "labels.json"), "utf8"),
  );

  await migrate(false);
  await query(
    "TRUNCATE chunks, corrections, validation_issues, invoices, document_pages, processing_events, jobs, documents, users CASCADE",
  );
  fs.rmSync(process.env.UPLOAD_DIR!, { recursive: true, force: true });
  const user = await one<{ id: string }>(
    "INSERT INTO users (email, name, password_hash, role) VALUES ('eval@local', 'Evaluation', 'x', 'admin') RETURNING id",
  );

  const fieldHits: Record<string, { ok: number; n: number }> = Object.fromEntries(
    [...SCALARS, "line_items"].map((f) => [f, { ok: 0, n: 0 }]),
  );
  const byKind: Record<string, { files: number; ok: number; fields: number; fieldsOk: number; ms: number[] }> = {};
  const rows: unknown[] = [];
  let invoicesExpected = 0;
  let invoicesFound = 0;
  let processedOk = 0;
  let unexpectedFailures = 0;
  let expectedFailuresCaught = 0;
  let expectedFailures = 0;
  let flaggedForReview = 0;
  const errors: { file: string; error: string }[] = [];

  for (const label of labels) {
    const data = fs.readFileSync(path.join(dir, label.file));
    const kind = (byKind[label.kind] ??= { files: 0, ok: 0, fields: 0, fieldsOk: 0, ms: [] });
    kind.files++;
    if (label.expectFailure) expectedFailures++;

    const t = Date.now();
    let failed: string | null = null;
    const up = await storeUpload(label.file, data, user!.id);
    if (!up.ok) failed = up.error;
    else {
      try {
        await processDocument(up.id);
      } catch (err) {
        failed = (err as Error).message;
        await query("UPDATE documents SET status = 'failed', error = $2 WHERE id = $1", [up.id, failed]);
      }
    }
    const ms = Date.now() - t;

    if (label.expectFailure) {
      if (failed) expectedFailuresCaught++;
      rows.push({ file: label.file, kind: label.kind, ms, expectedFailure: true, rejected: Boolean(failed), error: failed });
      console.log(`${failed ? "ok  " : "MISS"} ${label.file} (expected failure) ${failed ?? "was not rejected"}`);
      continue;
    }

    if (failed) {
      unexpectedFailures++;
      errors.push({ file: label.file, error: failed });
      rows.push({ file: label.file, kind: label.kind, ms, failed });
      console.log(`FAIL ${label.file}: ${failed}`);
      continue;
    }

    processedOk++;
    kind.ok++;
    kind.ms.push(ms);

    const got = await query<Fields & { status: string }>(
      "SELECT * FROM invoices WHERE document_id = $1 ORDER BY seq",
      [up.ok ? up.id : null],
    );
    invoicesExpected += label.invoices.length;
    invoicesFound += Math.min(got.length, label.invoices.length);
    flaggedForReview += got.filter((g) => g.status === "needs_review").length;

    let docFields = 0;
    let docOk = 0;
    const misses: string[] = [];
    label.invoices.forEach((expected, i) => {
      const actual = got[i];
      for (const f of SCALARS) {
        const ok = actual ? equal(actual[f], expected[f]) : false;
        fieldHits[f].n++;
        docFields++;
        if (ok) {
          fieldHits[f].ok++;
          docOk++;
        } else misses.push(`#${i + 1}.${f}: got ${JSON.stringify(actual?.[f] ?? null)} want ${JSON.stringify(expected[f])}`);
      }
      const li = actual?.line_items ?? [];
      const liOk =
        li.length === expected.line_items.length &&
        expected.line_items.every((e, j) => equal(li[j]?.amount, e.amount));
      fieldHits.line_items.n++;
      docFields++;
      if (liOk) {
        fieldHits.line_items.ok++;
        docOk++;
      } else misses.push(`#${i + 1}.line_items: got ${li.length} want ${expected.line_items.length}`);
    });
    kind.fields += docFields;
    kind.fieldsOk += docOk;

    rows.push({ file: label.file, kind: label.kind, ms, invoices: got.length, expected: label.invoices.length, accuracy: pct(docOk, docFields), misses });
    console.log(`${misses.length ? "part" : "ok  "} ${label.file} ${pct(docOk, docFields)}% in ${ms}ms${misses.length ? "  " + misses.slice(0, 3).join("; ") : ""}`);
  }

  const totalFields = Object.values(fieldHits).reduce((s, f) => s + f.n, 0);
  const okFields = Object.values(fieldHits).reduce((s, f) => s + f.ok, 0);
  const allMs = Object.values(byKind).flatMap((k) => k.ms);
  const realDocs = labels.length - expectedFailures;

  const summary = {
    ranAt: new Date().toISOString(),
    extractor: extractorMode(),
    model: extractorMode() === "llm" ? process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5" : null,
    files: labels.length,
    invoicesExpected,
    invoicesFound,
    fieldAccuracy: pct(okFields, totalFields),
    perField: Object.fromEntries(Object.entries(fieldHits).map(([k, v]) => [k, pct(v.ok, v.n)])),
    documentSuccessRate: pct(processedOk, realDocs),
    failureRate: pct(unexpectedFailures, realDocs),
    corruptedFilesRejected: `${expectedFailuresCaught}/${expectedFailures}`,
    flaggedForReview,
    timing: { avgMs: Math.round(allMs.reduce((a, b) => a + b, 0) / (allMs.length || 1)), p50Ms: percentile(allMs, 50), p95Ms: percentile(allMs, 95) },
    byKind: Object.fromEntries(
      Object.entries(byKind).map(([k, v]) => [
        k,
        {
          files: v.files,
          processed: v.ok,
          accuracy: v.fields ? pct(v.fieldsOk, v.fields) : null,
          avgMs: v.ms.length ? Math.round(v.ms.reduce((a, b) => a + b, 0) / v.ms.length) : null,
        },
      ]),
    ),
    errors,
  };

  fs.mkdirSync("eval/out", { recursive: true });
  fs.writeFileSync("eval/out/results.json", JSON.stringify({ summary, rows }, null, 2));
  fs.writeFileSync("docs/evaluation-results.md", toMarkdown(summary));
  console.log("\n" + JSON.stringify(summary, null, 2));
  await closePool();
}

type KindRow = { files: number; processed: number; accuracy: number | null; avgMs: number | null };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toMarkdown(s: Record<string, any>) {
  const kinds = Object.entries(s.byKind as Record<string, KindRow>)
    .map(([k, v]) => `| ${k} | ${v.files} | ${v.processed} | ${v.accuracy ?? "n/a"}${v.accuracy !== null ? "%" : ""} | ${v.avgMs ?? "—"} |`)
    .join("\n");
  const fields = Object.entries(s.perField as Record<string, number>)
    .map(([k, v]) => `| ${k} | ${v}% |`)
    .join("\n");
  return `# Evaluation results

Generated by \`npm run eval\` on ${s.ranAt.slice(0, 16).replace("T", " ")} UTC.
Extractor: **${s.extractor}**${s.model ? ` (${s.model})` : ""}.

| Metric | Value |
| --- | --- |
| Files | ${s.files} |
| Invoices expected / found | ${s.invoicesExpected} / ${s.invoicesFound} |
| Field level accuracy | **${s.fieldAccuracy}%** |
| Document success rate | ${s.documentSuccessRate}% |
| Unexpected failure rate | ${s.failureRate}% |
| Corrupted / unreadable files rejected | ${s.corruptedFilesRejected} |
| Invoices flagged for review | ${s.flaggedForReview} |
| Avg / p50 / p95 time per file | ${s.timing.avgMs} / ${s.timing.p50Ms} / ${s.timing.p95Ms} ms |

## Accuracy per field

| Field | Accuracy |
| --- | --- |
${fields}

## By file type

| Type | Files | Processed | Field accuracy | Avg ms |
| --- | --- | --- | --- | --- |
${kinds}
${s.errors.length ? `\n## Unexpected failures\n\n${(s.errors as { file: string; error: string }[]).map((e) => `- ${e.file}: ${e.error}`).join("\n")}\n` : ""}`;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
