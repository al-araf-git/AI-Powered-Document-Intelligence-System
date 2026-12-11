import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ctx, req, resetDb } from "./helpers";
import { closePool, one, query } from "@/lib/db";
import { claimJob, completeJob } from "@/lib/queue";
import { processDocument } from "@/lib/pipeline/process";
import { makeInvoice, renderPdf } from "../scripts/dataset";

import * as register from "@/app/api/auth/register/route";
import * as login from "@/app/api/auth/login/route";
import * as me from "@/app/api/auth/me/route";
import * as documents from "@/app/api/documents/route";
import * as document from "@/app/api/documents/[id]/route";
import * as status from "@/app/api/documents/[id]/status/route";
import * as reprocess from "@/app/api/documents/[id]/reprocess/route";
import * as reprocessFailed from "@/app/api/documents/reprocess-failed/route";
import * as invoice from "@/app/api/invoices/[id]/route";
import * as invoices from "@/app/api/invoices/route";
import * as search from "@/app/api/search/route";
import * as compare from "@/app/api/compare/route";

let token = "";
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

async function upload(files: { name: string; data: Buffer }[]) {
  const form = new FormData();
  for (const f of files) form.append("files", new Blob([new Uint8Array(f.data)]), f.name);
  const res = await documents.POST(req("/api/documents", { method: "POST", token, body: form }), undefined as never);
  return { status: res.status, body: await res.json() };
}

// stands in for the worker process
async function runQueue() {
  for (let job = await claimJob("test"); job; job = await claimJob("test")) {
    try {
      await processDocument(job.document_id);
    } catch (err) {
      await query("UPDATE documents SET status = 'failed', error = $2 WHERE id = $1", [job.document_id, (err as Error).message]);
    }
    await completeJob(job.id);
  }
}

beforeAll(async () => {
  await resetDb();
});

afterAll(async () => {
  await closePool();
});

describe("auth", () => {
  it("registers the first user as admin and returns a JWT", async () => {
    const res = await register.POST(
      req("/api/auth/register", { method: "POST", json: { name: "Test Admin", email: "Admin@Test.dev", password: "correct horse" } }),
      undefined as never,
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.user.role).toBe("admin");
    expect(body.user.email).toBe("admin@test.dev");
    expect(res.headers.get("set-cookie")).toMatch(/docintel_token=.*HttpOnly/i);
  });

  it("rejects a wrong password and accepts the right one", async () => {
    const bad = await login.POST(req("/api/auth/login", { method: "POST", json: { email: "admin@test.dev", password: "nope" } }), undefined as never);
    expect(bad.status).toBe(401);
    const ok = await login.POST(
      req("/api/auth/login", { method: "POST", json: { email: "admin@test.dev", password: "correct horse" } }),
      undefined as never,
    );
    expect(ok.status).toBe(200);
    token = (await ok.json()).token;
  });

  it("protects endpoints", async () => {
    expect((await documents.GET(req("/api/documents"), undefined as never)).status).toBe(401);
    expect((await me.GET(req("/api/auth/me", { token: "garbage.token.here" }), undefined as never)).status).toBe(401);
    const res = await me.GET(req("/api/auth/me", { token }), undefined as never);
    expect((await res.json()).user.email).toBe("admin@test.dev");
  });

  it("blocks cross-origin cookie requests", async () => {
    const res = await documents.POST(
      req("/api/documents", { method: "POST", headers: { cookie: `docintel_token=${token}`, origin: "https://evil.example", host: "localhost:3000" } }),
      undefined as never,
    );
    expect(res.status).toBe(403);
  });
});

describe("documents", () => {
  const a = makeInvoice(rand, 1);
  const b = makeInvoice(rand, 2);
  let docId = "";
  let invoiceId = "";

  it("accepts multiple files and rejects unsupported ones", async () => {
    const pdf = await renderPdf([a, b]);
    const res = await upload([
      { name: "batch.pdf", data: pdf },
      { name: "evil.pdf", data: Buffer.from("MZ not a pdf") },
    ]);
    expect(res.status).toBe(202);
    expect(res.body.accepted).toBe(1);
    expect(res.body.results[1]).toMatchObject({ ok: false, name: "evil.pdf" });
    docId = res.body.results[0].id;

    const st = await (await status.GET(req(`/api/documents/${docId}/status`, { token }), ctx(docId))).json();
    expect(st.status).toBe("queued");
  });

  it("processes in the background and exposes results", async () => {
    await runQueue();
    const res = await document.GET(req(`/api/documents/${docId}`, { token }), ctx(docId));
    const body = await res.json();
    expect(body.document.status).toBe("processed");
    expect(body.document.stored_path).toBeUndefined();
    expect(body.invoices.map((i: { invoice_number: string }) => i.invoice_number)).toEqual([a.invoice_number, b.invoice_number]);
    expect(body.events.map((e: { stage: string }) => e.stage)).toEqual(expect.arrayContaining(["upload", "read", "extract", "validate", "done"]));
    invoiceId = body.invoices[0].id;
  });

  it("filters the document list", async () => {
    const hit = await (await documents.GET(req(`/api/documents?supplier=${encodeURIComponent(a.supplier_name!)}`, { token }), undefined as never)).json();
    expect(hit.total).toBe(1);
    const miss = await (await documents.GET(req("/api/documents?status=failed", { token }), undefined as never)).json();
    expect(miss.total).toBe(0);
    const bad = await documents.GET(req("/api/documents?status=bogus", { token }), undefined as never);
    expect(bad.status).toBe(400);
  });

  it("searches by keyword", async () => {
    const res = await (await search.GET(req(`/api/search?q=${a.invoice_number}`, { token }), undefined as never)).json();
    expect(res.hits[0].invoice_number).toBe(a.invoice_number);
  });

  it("falls back to fuzzy matching for semantic search without a model", async () => {
    const res = await (await search.GET(req(`/api/search?q=${encodeURIComponent(a.line_items[0].description!)}&mode=semantic`, { token }), undefined as never)).json();
    expect(res.mode).toBe("trigram");
    expect(res.hits.length).toBeGreaterThan(0);
  });

  it("flags a re-sent invoice as duplicate", async () => {
    const res = await upload([{ name: "resent.pdf", data: await renderPdf([a]) }]);
    expect(res.body.results[0].duplicateOf).toBeNull(); // different bytes, same invoice
    await runQueue();
    const dupe = await one<{ status: string }>(
      "SELECT i.status FROM invoices i JOIN documents d ON d.id = i.document_id WHERE d.original_name = 'resent.pdf'",
    );
    expect(dupe?.status).toBe("needs_review");
    const list = await (await invoices.GET(req("/api/invoices?status=needs_review", { token }), undefined as never)).json();
    expect(list.items[0].codes).toContain("duplicate");
  });

  it("records manual corrections and re-validates", async () => {
    const res = await invoice.PATCH(
      req(`/api/invoices/${invoiceId}`, { method: "PATCH", token, json: { changes: { total: 1 } } }),
      ctx(invoiceId),
    );
    const body = await res.json();
    expect(body.status).toBe("needs_review");
    expect(body.issues.map((i: { code: string }) => i.code)).toContain("total_mismatch");

    const fixed = await invoice.PATCH(
      req(`/api/invoices/${invoiceId}`, { method: "PATCH", token, json: { changes: { total: a.total }, markReviewed: true } }),
      ctx(invoiceId),
    );
    expect((await fixed.json()).status).toBe("reviewed");

    const detail = await (await invoice.GET(req(`/api/invoices/${invoiceId}`, { token }), ctx(invoiceId))).json();
    expect(detail.corrections).toHaveLength(2);
    expect(detail.invoice.confidence.total).toBe(1);
  });

  it("validates correction input", async () => {
    const res = await invoice.PATCH(
      req(`/api/invoices/${invoiceId}`, { method: "PATCH", token, json: { changes: { invoice_date: "32/13/2026" } } }),
      ctx(invoiceId),
    );
    expect(res.status).toBe(400);
  });

  it("cross checks two documents", async () => {
    const docs = await query<{ id: string }>("SELECT id FROM documents ORDER BY created_at");
    const res = await (await compare.POST(req("/api/compare", { method: "POST", token, json: { a: docs[0].id, b: docs[1].id } }), undefined as never)).json();
    expect(res.summary.matched).toBe(1);
    expect(res.summary.onlyA).toBe(1);
  });
});

describe("failures and reprocessing", () => {
  it("marks corrupted files as failed and can requeue them", async () => {
    const good = await renderPdf([makeInvoice(rand, 3)]);
    const res = await upload([{ name: "broken.pdf", data: Buffer.concat([good.subarray(0, 60), Buffer.alloc(300, 0x20)]) }]);
    const id = res.body.results[0].id;
    await runQueue();

    const doc = await one<{ status: string; error: string }>("SELECT status, error FROM documents WHERE id = $1", [id]);
    expect(doc?.status).toBe("failed");
    expect(doc?.error).toMatch(/damaged|corrupt/i);

    const again = await reprocessFailed.POST(req("/api/documents/reprocess-failed", { method: "POST", token }), undefined as never);
    expect((await again.json()).queued).toBe(1);
    const job = await one<{ status: string }>("SELECT status FROM jobs WHERE document_id = $1 ORDER BY id DESC LIMIT 1", [id]);
    expect(job?.status).toBe("queued");
    await runQueue();
  });

  it("reprocess returns 404 for unknown documents", async () => {
    const id = "00000000-0000-4000-8000-000000000000";
    const res = await reprocess.POST(req(`/api/documents/${id}/reprocess`, { method: "POST", token }), ctx(id));
    expect(res.status).toBe(404);
  });

  it("does not crash on malformed ids", async () => {
    const res = await document.GET(req("/api/documents/../../etc/passwd", { token }), ctx("../../etc/passwd"));
    expect(res.status).toBe(404);
  });
});

describe("duplicate uploads", () => {
  it("flags only the later copy and links it to the original", async () => {
    const { storeUpload } = await import("@/lib/documents");
    const pdf = await renderPdf([makeInvoice(() => 0.42, 777)], 1);
    const [{ id: admin }] = await query<{ id: string }>("SELECT id FROM users LIMIT 1");

    const first = await storeUpload("a.pdf", pdf, admin);
    const second = await storeUpload("b.pdf", pdf, admin);
    if (!first.ok || !second.ok) throw new Error("upload failed");
    expect(second.duplicateOf).toBe(first.id);
    await processDocument(first.id);
    await processDocument(second.id);

    const dupCodes = async (doc: string) =>
      query<{ related_invoice_id: string | null }>(
        `SELECT v.related_invoice_id FROM validation_issues v JOIN invoices i ON i.id = v.invoice_id
          WHERE i.document_id = $1 AND v.code = 'duplicate'`,
        [doc],
      );
    expect(await dupCodes(first.id)).toHaveLength(0);
    const hits = await dupCodes(second.id);
    expect(hits).toHaveLength(1);
    const [orig] = await query<{ document_id: string }>("SELECT document_id FROM invoices WHERE id = $1", [hits[0].related_invoice_id]);
    expect(orig.document_id).toBe(first.id);
  });
});
