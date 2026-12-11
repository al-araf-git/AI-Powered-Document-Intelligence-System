import "dotenv/config";
import bcrypt from "bcryptjs";
import { closePool, one } from "../src/lib/db";

// creates (or resets the password of) the admin account from .env
async function main() {
  const email = (process.env.SEED_ADMIN_EMAIL ?? "").toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD ?? "";
  if (!email || password.length < 8) throw new Error("Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (8+ chars) in .env");

  const hash = await bcrypt.hash(password, 12);
  const row = await one<{ email: string }>(
    `INSERT INTO users (email, name, password_hash, role) VALUES ($1, 'Administrator', $2, 'admin')
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'admin'
     RETURNING email`,
    [email, hash],
  );
  console.log(`admin account ready: ${row?.email}`);
}

main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(closePool);
