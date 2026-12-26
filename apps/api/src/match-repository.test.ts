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
    expect(statements[3].sql).toContain("created_at");
    expect(statements[3].params?.[14]).toBeInstanceOf(Date);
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

describe("PostgresMatchRepository.getBalls", () => {
  it("includes persisted commentary only for WebSocket replay reads", async () => {
    const statements: string[] = [];
    const pool = {
      query: async (sql: string) => {
        statements.push(sql);
        return { rows: [] };
      },
    } as unknown as Pool;
    const repository = new PostgresMatchRepository(pool);

    await repository.getBalls("demo", 10);
    await repository.getBalls("demo", 10, true);

    expect(statements[0]).not.toContain("commentary");
    expect(statements[1]).toContain("player_out, commentary");
    expect(statements[0]).toContain('"createdAt"');
  });
});

describe("PostgresMatchRepository AI persistence", () => {
  it("stores generated commentary and innings highlights as parameterized values", async () => {
    const statements: Array<{ sql: string; params?: unknown[] }> = [];
    const pool = {
      query: async (sql: string, params?: unknown[]) => {
        statements.push({ sql, params });
        return { rowCount: 1, rows: [] };
      },
    } as unknown as Pool;
    const repository = new PostgresMatchRepository(pool);

    await repository.updateBallCommentary("demo", 12, "A crisp boundary!");
    await repository.saveInningsSummary("demo", {
      innings: 1,
      runs: 42,
      wickets: 3,
      legal_balls: 30,
      highlights: ["First", "Second", "Third"],
    });

    expect(statements[0].sql).toContain("UPDATE balls SET commentary");
    expect(statements[0].params).toEqual(["demo", 12, "A crisp boundary!"]);
    expect(statements[1].sql).toContain("INSERT INTO innings_summaries");
    expect(statements[1].params).toEqual([
      "demo",
      1,
      42,
      3,
      30,
      '["First","Second","Third"]',
    ]);
  });
});
