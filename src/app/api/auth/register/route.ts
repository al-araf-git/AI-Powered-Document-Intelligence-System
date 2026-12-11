import bcrypt from "bcryptjs";
import { z } from "zod";
import { one } from "@/lib/db";
import { AUTH_COOKIE, cookieOptions, signToken, type Role } from "@/lib/auth";
import { HttpError, json, route } from "@/lib/http";

const Body = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
});

export const POST = route(async (req) => {
  if (process.env.ALLOW_REGISTRATION === "false") throw new HttpError(403, "Registration is disabled");
  const body = Body.parse(await req.json());

  const exists = await one("SELECT 1 FROM users WHERE email = $1", [body.email]);
  if (exists) throw new HttpError(409, "An account with this email already exists");

  const hash = await bcrypt.hash(body.password, 12);
  // first account on a fresh install becomes the admin
  const user = await one<{ id: string; email: string; name: string; role: Role }>(
    `INSERT INTO users (email, name, password_hash, role)
     VALUES ($1, $2, $3, CASE WHEN EXISTS (SELECT 1 FROM users) THEN 'reviewer' ELSE 'admin' END)
     RETURNING id, email, name, role`,
    [body.email, body.name, hash],
  );

  const token = await signToken(user!);
  const res = json({ user, token }, 201);
  res.cookies.set(AUTH_COOKIE, token, cookieOptions);
  return res;
});
