import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { PostgresMatchRepository, type NewBall } from "./match-repository.js";

const newBall: NewBall = {
  innings: 1,
  over: 0,
  ball_in_over: 1,
  batter: "Batter",
  bowler: "Bowler",
  runs_bat: 0,
  extra_type: "no-ball",
  extra_runs: 1,
  wicket_type: null,
  player_out: null,
  commentary: null,
};

describe("PostgresMatchRepository.appendBall", () => {
  it("locks the match before selecting and inserting its next sequence", async () => {
    const statements: Array<{ sql: string; params?: unknown[] }> = [];
    const client = {
      query: async (sql: string, params?: unknown[]) => {
        statements.push({ sql, params });
        if (sql.includes("MAX(seq)")) return { rows: [{ seq: 10 }] };
        if (sql.startsWith("INSERT")) {
          return {
            rows: [
              {
                ...newBall,
                seq: params?.[1],
                is_legal: params?.[10],
              },
            ],
          };
        }
        return { rows: [] };
      },
      release: () => undefined,
    };
    const pool = {
      connect: async () => client,
    } as unknown as Pool;
    const repository = new PostgresMatchRepository(pool);

    const inserted = await repository.appendBall("demo", newBall);

    expect(inserted.seq).toBe(10);
    expect(inserted.is_legal).toBe(false);
    expect(statements.map(({ sql }) => sql)).toEqual([
      "BEGIN",
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      expect.stringContaining("MAX(seq)"),
      expect.stringContaining("INSERT INTO balls"),
      "COMMIT",
    ]);
    expect(statements[1].params).toEqual(["demo"]);
    expect(statements[3].params?.[1]).toBe(10);
  });

  it("rolls back a failed insert and releases its transaction client", async () => {
    const statements: string[] = [];
    let released = false;
    const client = {
      query: async (sql: string) => {
        statements.push(sql);
        if (sql.includes("MAX(seq)")) return { rows: [{ seq: 0 }] };
        if (sql.startsWith("INSERT")) throw new Error("insert failed");
        return { rows: [] };
      },
      release: () => {
        released = true;
      },
    };
    const pool = {
      connect: async () => client,
    } as unknown as Pool;
    const repository = new PostgresMatchRepository(pool);

    await expect(repository.appendBall("demo", newBall)).rejects.toThrow(
      "insert failed",
    );

    expect(statements).toContain("ROLLBACK");
    expect(released).toBe(true);
    expect(statements).not.toContain("COMMIT");
  });
});
