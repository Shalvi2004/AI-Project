import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";
import { Pool as PostgresPool } from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { PostgresAuthRepository } from "./auth-repository.js";
import { PostgresChatRepository } from "./chat-repository.js";
import { MockProvider } from "./llm-provider.js";
import { PostgresMatchRepository } from "./match-repository.js";
import { PostgresPredictionRepository } from "./prediction-repository.js";

const envPath = fileURLToPath(new URL("../../../.env", import.meta.url));
if (!process.env.DATABASE_URL && existsSync(envPath)) {
  loadEnvFile(envPath);
}

const databaseUrl = process.env.DATABASE_URL;
const jwtSecret = "postgres-integration-test-secret-32-characters";
const createdUserIds: string[] = [];
const createdMatchIds: string[] = [];
let pool: Pool | undefined;
let api: ReturnType<typeof createApp> | undefined;

const getPool = () => {
  if (!pool) throw new Error("Postgres integration test pool is unavailable");
  return pool;
};

const getApp = () => {
  if (!api) throw new Error("Postgres integration test app is unavailable");
  return api;
};

const createFixture = async (
  matchId = `m4-${randomUUID()}`,
  createMatch = true,
) => {
  const testPool = getPool();
  const signup = await request(getApp())
    .post("/api/auth/signup")
    .send({
      email: `m4-${randomUUID()}@example.test`,
      password: "integration-test-password",
      name: "M4 Integration Fan",
    })
    .expect(201);
  const userId = signup.body.user.id as string;
  createdUserIds.push(userId);

  if (createMatch) {
    await testPool.query(
      `INSERT INTO matches (id, home_team, away_team, format, status)
       VALUES ($1, 'Integration Home', 'Integration Away', 'T20', 'live')`,
      [matchId],
    );
    createdMatchIds.push(matchId);
  }

  return {
    matchId,
    userId,
    token: signup.body.token as string,
  };
};

describe.skipIf(!databaseUrl)("Postgres prediction integration", () => {
  beforeAll(async () => {
    pool = new PostgresPool({ connectionString: databaseUrl, max: 20 });
    await pool.query("SELECT 1");
    const predictionRepository = new PostgresPredictionRepository(pool);
    api = createApp({
      authRepository: new PostgresAuthRepository(pool),
      matchRepository: new PostgresMatchRepository(pool),
      predictionRepository,
      jwtSecret,
      chat: {
        repository: new PostgresChatRepository(pool),
        rateLimiter: { consume: async () => ({ allowed: true }) },
        provider: new MockProvider(),
        publisher: { publish: async () => 1 },
      },
    });
  });

  afterEach(async () => {
    const testPool = getPool();
    if (createdMatchIds.length > 0) {
      await testPool.query("DELETE FROM matches WHERE id = ANY($1::text[])", [
        createdMatchIds.splice(0),
      ]);
    }
    if (createdUserIds.length > 0) {
      await testPool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [
        createdUserIds.splice(0),
      ]);
    }
  });

  afterAll(async () => {
    await pool?.end();
    pool = undefined;
  });

  it("allows exactly one of ten concurrent submissions for a user and over", async () => {
    const { userId, token } = await createFixture("demo", false);
    const current = await getPool().query<{ innings: number; over: number }>(
      `SELECT b.innings, b.over
       FROM balls b
       LEFT JOIN match_simulations s ON s.match_id = b.match_id
       WHERE b.match_id = 'demo'
         AND b.seq >= COALESCE(s.cycle_start_seq, 1)
       ORDER BY b.seq DESC
       LIMIT 1`,
    );
    const innings = current.rows[0]?.innings ?? 1;
    const over = current.rows[0] ? current.rows[0].over + 1 : 0;
    const matchId = "demo";
    const submissions = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(getApp())
          .post(`/api/matches/${matchId}/predictions`)
          .set("Authorization", `Bearer ${token}`)
          .send({ innings, over, bucket: "6-10" }),
      ),
    );

    expect(
      submissions.filter((response) => response.status === 201),
    ).toHaveLength(1);
    expect(
      submissions.filter((response) => response.status === 409),
    ).toHaveLength(9);

    const rows = await getPool().query<{ count: number }>(
      `SELECT COUNT(*)::integer AS count
       FROM predictions
       WHERE user_id = $1 AND match_id = $2 AND innings = $3 AND over = $4`,
      [userId, matchId, innings, over],
    );
    expect(rows.rows[0].count).toBe(1);
  });

  it("does not add points twice when the same over is scored twice", async () => {
    const { matchId, userId, token } = await createFixture();
    await request(getApp())
      .post(`/api/matches/${matchId}/predictions`)
      .set("Authorization", `Bearer ${token}`)
      .send({ innings: 1, over: 0, bucket: "6-10" })
      .expect(201);

    for (let ballInOver = 1; ballInOver <= 6; ballInOver += 1) {
      const runsBat = ballInOver === 1 ? 4 : ballInOver === 2 ? 1 : 0;
      const extraRuns = ballInOver === 1 ? 1 : 0;
      await getPool().query(
        `INSERT INTO balls
           (match_id, seq, innings, over, ball_in_over, batter, bowler,
            runs_bat, extra_type, extra_runs, is_legal)
         VALUES ($1, $2, 1, 0, $3, 'Integration Batter', 'Integration Bowler',
                 $4, $5, $6, true)`,
        [
          matchId,
          ballInOver,
          ballInOver,
          runsBat,
          extraRuns > 0 ? "bye" : null,
          extraRuns,
        ],
      );
    }

    const predictionRepository = new PostgresPredictionRepository(getPool());
    await expect(
      predictionRepository.scoreCompletedOver(matchId, 1, 0),
    ).resolves.toBe(true);
    await expect(
      predictionRepository.scoreCompletedOver(matchId, 1, 0),
    ).resolves.toBe(false);

    const points = await getPool().query<{
      points: number;
      score_rows: number;
    }>(
      `SELECT COALESCE(SUM(s.points), 0)::integer AS points,
              COUNT(s.prediction_id)::integer AS score_rows
       FROM predictions p
       LEFT JOIN prediction_scores s ON s.prediction_id = p.id
       WHERE p.user_id = $1 AND p.match_id = $2 AND p.innings = 1 AND p.over = 0`,
      [userId, matchId],
    );
    expect(points.rows[0]).toEqual({ points: 10, score_rows: 1 });
  });
});
