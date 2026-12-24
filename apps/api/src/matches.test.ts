import request from "supertest";
import { describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import { createApp } from "./app.js";
import type { MatchRecord, MatchRepository } from "./match-repository.js";
import type { ScorecardBall } from "./scorecard-service.js";

const match: MatchRecord = {
  id: "demo",
  home_team: "A",
  away_team: "B",
  format: "T20",
  status: "live",
  created_at: new Date("2026-01-01T00:00:00Z"),
  updated_at: new Date("2026-01-01T00:00:00Z"),
};
const balls: ScorecardBall[] = [
  {
    seq: 1,
    innings: 1,
    over: 0,
    ball_in_over: 1,
    batter: "Batter",
    bowler: "Bowler",
    runs_bat: 4,
    extra_type: null,
    extra_runs: 0,
    is_legal: true,
    wicket_type: null,
    player_out: null,
  },
  {
    seq: 2,
    innings: 1,
    over: 0,
    ball_in_over: 2,
    batter: "Batter",
    bowler: "Bowler",
    runs_bat: 0,
    extra_type: "wide",
    extra_runs: 1,
    is_legal: false,
    wicket_type: null,
    player_out: null,
  },
];

class MemoryMatchRepository implements MatchRepository {
  async listMatches() {
    return [match];
  }

  async getMatchById(id: string) {
    return id === match.id ? match : undefined;
  }

  async getBalls(_matchId: string, since: number) {
    return balls.filter((ball) => ball.seq > since);
  }

  async getCurrentCycleBalls() {
    return balls;
  }

  async appendBall() {
    throw new Error("Not implemented in this test");
  }
}

const jwtSecret = "contract-test-secret-at-least-32-characters";
const app = () =>
  createApp({
    authRepository: {
      findUserByEmail: async () => undefined,
      createUser: async () => {
        throw new Error("Not implemented in this test");
      },
    },
    matchRepository: new MemoryMatchRepository(),
    jwtSecret,
    simulator: {
      start: async () => ({ is_running: true, interval_ms: 3000 }),
      stop: async () => ({ is_running: false, interval_ms: 3000 }),
      setSpeed: async (interval_ms) => ({ is_running: true, interval_ms }),
    },
  });

describe("match read routes", () => {
  it("lists matches", async () => {
    const response = await request(app()).get("/api/matches").expect(200);

    expect(response.body.matches).toHaveLength(1);
    expect(response.body.matches[0].id).toBe("demo");
  });

  it("returns balls after the requested sequence in order", async () => {
    const response = await request(app())
      .get("/api/matches/demo/balls?since=1")
      .expect(200);

    expect(response.body.balls.map((ball: ScorecardBall) => ball.seq)).toEqual([
      2,
    ]);
  });

  it("rejects an invalid since value and reports unknown matches", async () => {
    await request(app()).get("/api/matches/demo/balls?since=-1").expect(400);
    await request(app()).get("/api/matches/demo/balls?since=").expect(400);
    await request(app()).get("/api/matches/demo/balls?since=1.5").expect(400);
    await request(app()).get("/api/matches/missing/scorecard").expect(404);
  });

  it("returns a scorecard derived from the match's stored balls", async () => {
    const response = await request(app())
      .get("/api/matches/demo/scorecard")
      .expect(200);

    expect(response.body).toMatchObject({
      match_id: "demo",
      innings: [
        {
          runs: 5,
          wickets: 0,
          legal_balls: 1,
          overs: "0.1",
          extras: { total: 1, wides: 1 },
        },
      ],
    });
  });

  it("restricts simulator control to admins and accepts supported commands", async () => {
    const api = app();
    const fanToken = jwt.sign(
      { email: "fan@example.com", role: "fan" },
      jwtSecret,
      { subject: "fan-id", issuer: "krikbuzz-live" },
    );
    const adminToken = jwt.sign(
      { email: "admin@example.com", role: "admin" },
      jwtSecret,
      { subject: "admin-id", issuer: "krikbuzz-live" },
    );

    await request(api)
      .post("/api/matches/demo/simulate")
      .send({ action: "start" })
      .expect(401);
    await request(api)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ action: "start" })
      .expect(403);
    await request(api)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ action: "speed", intervalMs: 1200 })
      .expect(200)
      .expect({
        simulation: { is_running: true, interval_ms: 1200 },
      });
    await request(api)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ action: "speed", intervalMs: 99 })
      .expect(400);
  });
});
