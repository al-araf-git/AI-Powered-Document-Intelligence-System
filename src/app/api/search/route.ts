import { z } from "zod";
import { HttpError, json, requireUser, route } from "@/lib/http";
import { keywordSearch, semanticSearch } from "@/lib/search";

const Params = z.object({
  q: z.string().trim().min(1).max(300),
  mode: z.enum(["keyword", "semantic"]).default("keyword"),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const GET = route(async (req) => {
  await requireUser(req);
  const parsed = Params.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) throw new HttpError(400, "Enter something to search for");
  const { q, mode, limit } = parsed.data;

  const started = Date.now();
  if (mode === "semantic") {
    const res = await semanticSearch(q, limit);
    return json({ ...res, tookMs: Date.now() - started });
  }
  return json({ mode, hits: await keywordSearch(q, limit), tookMs: Date.now() - started });
});
