import { NextRequest } from "next/server";
import { migrate } from "../scripts/migrate";
import { query } from "@/lib/db";

export async function resetDb() {
  await migrate(false);
  await query(
    "TRUNCATE chunks, corrections, validation_issues, invoices, document_pages, processing_events, jobs, documents, users CASCADE",
  );
}

export function req(url: string, init: { method?: string; token?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  let body = init.body;
  if (init.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.json);
  }
  return new NextRequest(new URL(url, "http://localhost:3000"), { method: init.method ?? "GET", headers, body });
}

export const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
