import { query } from "@/lib/db";
import { requeue } from "@/lib/documents";
import { json, requireUser, route } from "@/lib/http";

export const POST = route(async (req) => {
  await requireUser(req);
  const failed = await query<{ id: string }>("SELECT id FROM documents WHERE status = 'failed' ORDER BY created_at LIMIT 500");
  let queued = 0;
  for (const { id } of failed) if (await requeue(id)) queued++;
  return json({ queued }, 202);
});
