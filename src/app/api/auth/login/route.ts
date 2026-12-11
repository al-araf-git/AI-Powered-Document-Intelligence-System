import bcrypt from "bcryptjs";
import { z } from "zod";
import { one } from "@/lib/db";
import { AUTH_COOKIE, cookieOptions, signToken, type Role } from "@/lib/auth";
import { HttpError, json, route } from "@/lib/http";
import { tooManyAttempts, recordFailure, clearFailures } from "@/lib/rate-limit";

// used when the email is unknown so the response time looks the same
const DUMMY_HASH = bcrypt.hashSync("dummy-password-for-timing", 10);

const Body = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(200),
});

export const POST = route(async (req) => {
  const { email, password } = Body.parse(await req.json());
  const key = `${req.headers.get("x-forwarded-for") ?? "local"}:${email}`;
  if (tooManyAttempts(key)) throw new HttpError(429, "Too many failed attempts. Try again in a few minutes.");

  const user = await one<{ id: string; email: string; name: string; role: Role; password_hash: string }>(
    "SELECT id, email, name, role, password_hash FROM users WHERE email = $1",
    [email],
  );
  // compare even when the user doesn't exist so timing doesn't leak which emails are registered
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) {
    recordFailure(key);
    throw new HttpError(401, "Email or password is incorrect");
  }
  clearFailures(key);

  const session = { id: user.id, email: user.email, name: user.name, role: user.role };
  const token = await signToken(session);
  const res = json({ user: session, token });
  res.cookies.set(AUTH_COOKIE, token, cookieOptions);
  return res;
});
