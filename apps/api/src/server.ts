import { Pool } from "pg";
import { createApp } from "./app.js";
import { PostgresAuthRepository } from "./auth-repository.js";
import { PostgresMatchRepository } from "./match-repository.js";

const port = Number(process.env.API_PORT ?? 3000);
const jwtSecret = process.env.JWT_SECRET;

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must be configured");
}
if (!jwtSecret || jwtSecret.length < 32) {
  throw new Error("JWT_SECRET must be configured with at least 32 characters");
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const app = createApp({
  authRepository: new PostgresAuthRepository(pool),
  matchRepository: new PostgresMatchRepository(pool),
  jwtSecret,
});

app.listen(port, () => {
  console.log(`API listening on port ${port}`);
});
