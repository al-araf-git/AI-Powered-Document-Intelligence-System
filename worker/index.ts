import "dotenv/config";
import os from "node:os";
import { claimJob, completeJob, failJob, releaseStaleJobs, type Job } from "@/lib/queue";
import { processDocument, PipelineError } from "@/lib/pipeline/process";
import { closePool, query } from "@/lib/db";

const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 2);
const workerId = `${os.hostname()}:${process.pid}`;
let stopping = false;
let running = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function handle(job: Job) {
  const t = Date.now();
  try {
    const res = await processDocument(job.document_id);
    await completeJob(job.id);
    console.log(`[job ${job.id}] done in ${Date.now() - t}ms - ${res.invoices} invoice(s), ${res.flagged} flagged`);
  } catch (err) {
    const message = (err as Error).message || String(err);
    const retryable = err instanceof PipelineError ? err.retryable : true;
    const willRetry = await failJob(job, message, retryable);

    await query(
      `UPDATE documents SET status = $2, error = $3, progress = 0, updated_at = now() WHERE id = $1`,
      [job.document_id, willRetry ? "queued" : "failed", message.slice(0, 1000)],
    ).catch(() => {});
    await query(
      "INSERT INTO processing_events (document_id, stage, level, message) VALUES ($1, 'error', 'error', $2)",
      [job.document_id, `${message}${willRetry ? ` (attempt ${job.attempts}, will retry)` : ""}`],
    ).catch(() => {});

    console.error(`[job ${job.id}] failed (attempt ${job.attempts}): ${message}`);
  }
}

async function loop(slot: number) {
  while (!stopping) {
    let job: Job | null = null;
    try {
      job = await claimJob(`${workerId}#${slot}`);
    } catch (err) {
      console.error("could not poll jobs:", (err as Error).message);
      await sleep(5000);
      continue;
    }
    if (!job) {
      await sleep(1500);
      continue;
    }
    running++;
    await handle(job);
    running--;
  }
}

async function main() {
  const released = await releaseStaleJobs();
  if (released) console.log(`re-queued ${released} stale job(s)`);
  setInterval(() => releaseStaleJobs().catch(() => {}), 5 * 60 * 1000).unref();

  console.log(`worker ${workerId} started with ${concurrency} slot(s)`);
  await Promise.all(Array.from({ length: concurrency }, (_, i) => loop(i)));
}

async function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log("stopping, waiting for running jobs...");
  while (running > 0) await sleep(250);
  await closePool();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
