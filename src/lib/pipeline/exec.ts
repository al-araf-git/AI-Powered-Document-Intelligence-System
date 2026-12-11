import { spawn } from "node:child_process";

type RunOpts = { input?: Buffer; timeoutMs?: number; maxBuffer?: number };

/** spawn without a shell, collect stdout as a buffer */
export function run(cmd: string, args: string[], opts: RunOpts = {}): Promise<Buffer> {
  const { input, timeoutMs = 120_000, maxBuffer = 256 * 1024 * 1024 } = opts;
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let size = 0;
    let stderr = "";
    let killed = false;

    const timer = setTimeout(() => {
      killed = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (d: Buffer) => {
      size += d.length;
      if (size > maxBuffer) {
        killed = true;
        child.kill("SIGKILL");
        return;
      }
      out.push(d);
    });
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 4000) stderr += d.toString();
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (killed) return reject(new Error(`${cmd} timed out or produced too much output`));
      if (code !== 0) return reject(new Error(`${cmd} exited with ${code}: ${stderr.trim().slice(0, 500)}`));
      resolve(Buffer.concat(out));
    });

    child.stdin.on("error", () => {});
    if (input) child.stdin.end(input);
    else child.stdin.end();
  });
}

/** run async tasks with a fixed number in flight */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>) {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}
