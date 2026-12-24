import argon2 from "argon2";
import { Pool } from "pg";
import { z } from "zod";

const emailSchema = z.string().email().max(254);

const seedAdmin = async () => {
  const emailValue = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  const name = process.env.ADMIN_NAME ?? "Administrator";

  if (!emailValue && !password) {
    console.log("Admin seed skipped; ADMIN_EMAIL and ADMIN_PASSWORD are unset");
    return;
  }
  if (!emailValue || !password || password.length < 12 || name.length > 100) {
    throw new Error(
      "Set a valid ADMIN_EMAIL, ADMIN_NAME (up to 100 characters), and ADMIN_PASSWORD (at least 12 characters)",
    );
  }

  const email = emailSchema.parse(emailValue).toLowerCase();
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL must be configured to seed an admin");
  }

  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const passwordHash = await argon2.hash(password);
    await pool.query(
      `INSERT INTO users (email, password_hash, name, role)
       VALUES ($1, $2, $3, 'admin')
       ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           name = EXCLUDED.name,
           role = 'admin'`,
      [email, passwordHash, name],
    );
    console.log(`Admin account seeded for ${email}`);
  } finally {
    await pool.end();
  }
};

seedAdmin().catch((error: unknown) => {
  console.error("Admin seed failed", error);
  process.exitCode = 1;
});
