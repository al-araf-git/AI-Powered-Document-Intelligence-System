import { Pool, type PoolClient, type QueryResultRow, types } from "pg";

// numeric -> js number. Amounts are stored as numeric(14,2) so this is safe.
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
// keep `date` columns as plain YYYY-MM-DD strings instead of shifting them through local time
types.setTypeParser(1082, (v) => v);

const g = globalThis as unknown as { __pgPool?: Pool };

export function pool(): Pool {
  if (!g.__pgPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not set");
    g.__pgPool = new Pool({ connectionString, max: Number(process.env.PG_POOL_SIZE ?? 10) });
  }
  return g.__pgPool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) {
  const res = await pool().query<T>(text, params);
  return res.rows;
}

export async function one<T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []) {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

export async function tx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function closePool() {
  if (g.__pgPool) {
    await g.__pgPool.end();
    g.__pgPool = undefined;
  }
}
