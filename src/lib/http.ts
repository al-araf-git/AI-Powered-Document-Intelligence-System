import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { AUTH_COOKIE, verifyToken, type SessionUser } from "./auth";

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

export function json(data: unknown, init?: number | ResponseInit) {
  return NextResponse.json(data, typeof init === "number" ? { status: init } : init);
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export async function requireUser(req: NextRequest | Request): Promise<SessionUser> {
  const header = req.headers.get("authorization");
  let token: string | undefined;
  let viaCookie = false;

  if (header?.toLowerCase().startsWith("bearer ")) {
    token = header.slice(7).trim();
  } else {
    token = readCookie(req, AUTH_COOKIE);
    viaCookie = true;
  }
  if (!token) throw new HttpError(401, "Not signed in");

  const user = await verifyToken(token);
  if (!user) throw new HttpError(401, "Session expired, please sign in again");

  // cookie auth from a browser: make sure the request came from our own pages
  if (viaCookie && MUTATING.has(req.method)) {
    const origin = req.headers.get("origin");
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    if (origin && host && new URL(origin).host !== host) {
      throw new HttpError(403, "Cross-origin request rejected");
    }
  }
  return user;
}

export function requireAdmin(user: SessionUser) {
  if (user.role !== "admin") throw new HttpError(403, "Admin access required");
}

function readCookie(req: Request, name: string) {
  const raw = req.headers.get("cookie");
  if (!raw) return undefined;
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

type Handler<C> = (req: NextRequest, ctx: C) => Promise<Response>;

// wraps a route handler so thrown errors become proper JSON responses
export function route<C>(fn: Handler<C>): Handler<C> {
  return async (req, ctx) => {
    try {
      return await fn(req, ctx);
    } catch (err) {
      if (err instanceof HttpError) {
        return json({ error: err.message, details: err.details }, err.status);
      }
      if (err instanceof ZodError) {
        return json({ error: "Invalid request", details: err.issues }, 400);
      }
      console.error(`[api] ${req.method} ${req.nextUrl?.pathname}`, err);
      return json({ error: "Something went wrong on our side" }, 500);
    }
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertUuid(id: string) {
  if (!UUID_RE.test(id)) throw new HttpError(404, "Not found");
  return id;
}
