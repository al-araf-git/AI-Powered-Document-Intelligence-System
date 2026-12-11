import path from "node:path";

/*
 * Local sentence embeddings (all-MiniLM-L6-v2, 384 dims) through
 * transformers.js. The model is ~23MB and is downloaded once into .cache/.
 * Kept local on purpose: invoice text should not leave the network just to
 * build a search index.
 */

const MODEL = "Xenova/all-MiniLM-L6-v2";

type Extractor = (texts: string[], opts: object) => Promise<{ tolist(): number[][] }>;
let loading: Promise<Extractor | null> | null = null;
let failedAt = 0;
const RETRY_AFTER_MS = 5 * 60 * 1000;

export function embeddingsEnabled() {
  return process.env.ENABLE_EMBEDDINGS !== "false";
}

async function load(): Promise<Extractor | null> {
  if (!embeddingsEnabled()) return null;
  // a failed download (offline, rate limited) is retried after a while instead of forever
  if (failedAt && Date.now() - failedAt > RETRY_AFTER_MS) {
    loading = null;
    failedAt = 0;
  }
  loading ??= (async () => {
    try {
      const { pipeline, env } = await import("@huggingface/transformers");
      env.cacheDir = path.join(process.cwd(), ".cache", "models");
      // for offline servers: put the model files under EMBEDDING_MODEL_DIR/Xenova/all-MiniLM-L6-v2
      if (process.env.EMBEDDING_MODEL_DIR) {
        env.localModelPath = path.resolve(process.env.EMBEDDING_MODEL_DIR);
        env.allowRemoteModels = false;
      }
      const fe = await pipeline("feature-extraction", MODEL, { dtype: "fp32" });
      return fe as unknown as Extractor;
    } catch (err) {
      console.warn(`embedding model unavailable, semantic search will use trigram fallback: ${(err as Error).message}`);
      failedAt = Date.now();
      return null;
    }
  })();
  return loading;
}

export async function embed(texts: string[]): Promise<number[][] | null> {
  const fe = await load();
  if (!fe || !texts.length) return null;
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 16) {
    const batch = texts.slice(i, i + 16).map((t) => t.slice(0, 2000));
    const res = await fe(batch, { pooling: "mean", normalize: true });
    out.push(...res.tolist());
  }
  return out;
}

export function cosine(a: number[], b: number[]) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** split text into overlapping ~800 char chunks on line boundaries */
export function chunkText(text: string, size = 800, overlap = 150): string[] {
  const clean = text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (!clean) return [];
  if (clean.length <= size) return [clean];

  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + size);
    if (end < clean.length) {
      const nl = clean.lastIndexOf("\n", end);
      if (nl > start + size / 2) end = nl;
    }
    chunks.push(clean.slice(start, end).trim());
    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks.filter(Boolean);
}
