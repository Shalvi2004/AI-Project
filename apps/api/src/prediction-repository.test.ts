import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import {
  PostgresPredictionRepository,
  PredictionConflictError,
  predictionPoints,
} from "./prediction-repository.js";

describe("predictionPoints", () => {
  it.each([
    ["0-5", "0-5", 10],
    ["0-5", "6-10", 3],
    ["0-5", "11+", 0],
    ["6-10", "0-5", 3],
    ["6-10", "6-10", 10],
    ["6-10", "11+", 3],
    ["11+", "0-5", 0],
    ["11+", "6-10", 3],
    ["11+", "11+", 10],
  ] as const)(
    "scores %s against %s as %i points",
    (predicted, actual, points) => {
      expect(predictionPoints(predicted, actual)).toBe(points);
    },
  );
});

describe("PostgresPredictionRepository", () => {
  it("uses the database unique constraint to reject duplicate predictions", async () => {
    const statements: string[] = [];
    const client = {
      query: async (sql: string) => {
        statements.push(sql);
        if (sql.startsWith("INSERT INTO predictions")) {
          throw Object.assign(new Error("duplicate key"), { code: "23505" });
        }
        return { rows: [] };
      },
      release: () => undefined,
    };
    const pool = {
      connect: async () => client,
    } as unknown as Pool;
    const repository = new PostgresPredictionRepository(pool);

    await expect(
      repository.createPrediction({
        user_id: "user-1",
        match_id: "demo",
        innings: 1,
        over: 0,
        bucket: "0-5",
      }),
    ).rejects.toBeInstanceOf(PredictionConflictError);
    expect(statements).toContain(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
    );
    expect(statements).toContain("ROLLBACK");
  });

  it("scores each prediction once even when an over is scored repeatedly", async () => {
    const scores = new Map<string, number>();
    const client = {
      query: async (sql: string, params?: unknown[]) => {
        if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
          return { rows: [] };
        }
        if (sql.includes("pg_advisory_xact_lock")) return { rows: [] };
        if (sql.includes("SUM(b.runs_bat + b.extra_runs)")) {
          return { rows: [{ runs: 11 }] };
        }
        if (sql.includes("SELECT id, bucket FROM predictions")) {
          return {
            rows: [
              { id: "p0", bucket: "0-5" },
              { id: "p1", bucket: "6-10" },
              { id: "p2", bucket: "11+" },
            ],
          };
        }
        if (sql.includes("INSERT INTO prediction_scores")) {
          const [id, points] = params as [string, number];
          if (scores.has(id)) return { rowCount: 0, rows: [] };
          scores.set(id, points);
          return { rowCount: 1, rows: [] };
        }
        throw new Error(`Unexpected query: ${sql}`);
      },
      release: () => undefined,
    };
    const pool = {
      connect: async () => client,
    } as unknown as Pool;
    const repository = new PostgresPredictionRepository(pool);

    await expect(repository.scoreCompletedOver("demo", 1, 0)).resolves.toBe(
      true,
    );
    await expect(repository.scoreCompletedOver("demo", 1, 0)).resolves.toBe(
      false,
    );
    expect([...scores.entries()]).toEqual([
      ["p0", 0],
      ["p1", 3],
      ["p2", 10],
    ]);
  });
});
