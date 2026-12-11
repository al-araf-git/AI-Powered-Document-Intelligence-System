import type { PoolClient } from "pg";
import { one, query } from "./db";

export type Job = {
  id: number;
  document_id: string;
  kind: string;
  attempts: number;
  max_attempts: number;
};

export async function enqueue(documentId: string, client?: PoolClient) {
  const sql = "INSERT INTO jobs (document_id) VALUES ($1) RETURNING id";
  if (client) return (await client.query(sql, [documentId])).rows[0].id as number;
  return (await one<{ id: number }>(sql, [documentId]))!.id;
}

export async function claimJob(workerId: string): Promise<Job | null> {
  return one<Job>(
    `UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_at = now(), locked_by = $1
      WHERE id = (
        SELECT id FROM jobs
         WHERE status = 'queued' AND run_after <= now()
         ORDER BY run_after, id
         FOR UPDATE SKIP LOCKED
         LIMIT 1)
      RETURNING id, document_id, kind, attempts, max_attempts`,
    [workerId],
  );
}

export async function completeJob(id: number) {
  await query("UPDATE jobs SET status = 'done', finished_at = now(), locked_at = NULL WHERE id = $1", [id]);
}

/** returns true if the job will be retried */
export async function failJob(job: Job, error: string, retryable: boolean) {
  const retry = retryable && job.attempts < job.max_attempts;
  const backoffSeconds = 15 * 2 ** (job.attempts - 1);
  await query(
    `UPDATE jobs SET status = $2, last_error = $3, locked_at = NULL,
            run_after = now() + make_interval(secs => $4), finished_at = CASE WHEN $2 = 'failed' THEN now() END
      WHERE id = $1`,
    [job.id, retry ? "queued" : "failed", error.slice(0, 2000), backoffSeconds],
  );
  return retry;
}

/** jobs whose worker died mid-way go back to the queue */
export async function releaseStaleJobs(minutes = 20) {
  const rows = await query<{ id: number }>(
    `UPDATE jobs SET status = 'queued', locked_at = NULL, locked_by = NULL
      WHERE status = 'running' AND locked_at < now() - make_interval(mins => $1)
      RETURNING id`,
    [minutes],
  );
  return rows.length;
}
