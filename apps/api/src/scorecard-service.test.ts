import { describe, expect, it } from "vitest";
import {
  calculateRunRate,
  ScorecardService,
  type ScorecardBall,
} from "./scorecard-service.js";

const service = new ScorecardService();
const match = { id: "demo", format: "T20" };

const ball = (
  seq: number,
  overrides: Partial<ScorecardBall> = {},
): ScorecardBall => ({
  seq,
  innings: 1,
  over: 0,
  ball_in_over: seq,
  batter: "Batter A",
  bowler: "Bowler A",
  runs_bat: 0,
  extra_type: null,
  extra_runs: 0,
  is_legal: true,
  wicket_type: null,
  player_out: null,
  ...overrides,
});

describe("ScorecardService", () => {
  it("counts wides and no-balls as extras but not legal balls", () => {
    const result = service.build(match, [
      ball(1, {
        extra_type: "wide",
        extra_runs: 2,
        is_legal: false,
      }),
      ball(2, {
        extra_type: "no-ball",
        extra_runs: 1,
        runs_bat: 1,
        is_legal: false,
      }),
      ball(3, { runs_bat: 1 }),
    ]).innings[0];

    expect(result).toMatchObject({
      runs: 5,
      wickets: 0,
      legal_balls: 1,
      overs: "0.1",
      run_rate: 30,
      extras: { total: 3, wides: 2, no_balls: 1 },
    });
    expect(result.bowlers[0]).toMatchObject({
      legal_balls: 1,
      overs: "0.1",
      runs_conceded: 5,
      wides: 2,
      no_balls: 1,
    });
    expect(result.batters[0]).toMatchObject({ runs: 2, balls: 2 });
  });

  it("counts byes and leg-byes as extras while crediting neither to the bowler", () => {
    const result = service.build(match, [
      ball(1, { extra_type: "bye", extra_runs: 2 }),
      ball(2, { extra_type: "leg-bye", extra_runs: 1 }),
      ball(3, { runs_bat: 4 }),
    ]).innings[0];

    expect(result).toMatchObject({
      runs: 7,
      legal_balls: 3,
      extras: { total: 3, byes: 2, leg_byes: 1 },
    });
    expect(result.bowlers[0]).toMatchObject({
      legal_balls: 3,
      runs_conceded: 4,
      economy: 8,
    });
    expect(result.batters[0]).toMatchObject({
      runs: 4,
      balls: 3,
      fours: 1,
      is_out: false,
    });
  });

  it("records wickets, batting dismissals, fall of wickets, and bowler credit", () => {
    const result = service.build(match, [
      ball(1, { runs_bat: 2 }),
      ball(2, {
        wicket_type: "run_out",
        player_out: "Batter A",
        runs_bat: 1,
      }),
      ball(3, {
        batter: "Batter B",
        wicket_type: "caught",
        player_out: "Batter B",
      }),
    ]).innings[0];

    expect(result).toMatchObject({
      runs: 3,
      wickets: 2,
      legal_balls: 3,
      fall_of_wickets: [
        {
          wicket: 1,
          score: 3,
          overs: "0.2",
          player: "Batter A",
          dismissal: "run_out",
        },
        {
          wicket: 2,
          score: 3,
          overs: "0.3",
          player: "Batter B",
          dismissal: "caught",
        },
      ],
    });
    expect(result.bowlers[0].wickets).toBe(1);
    expect(result.current_batters).toEqual([]);
  });

  it("rolls overs over using legal balls only, even when wides occur", () => {
    const balls = Array.from({ length: 6 }, (_, index) =>
      ball(index + 1, { over: 0, ball_in_over: index + 1 }),
    );
    balls.push(
      ball(7, {
        over: 1,
        ball_in_over: 1,
        extra_type: "wide",
        extra_runs: 1,
        is_legal: false,
      }),
      ball(8, { over: 1, ball_in_over: 1 }),
    );

    const result = service.build(match, balls).innings[0];

    expect(result.legal_balls).toBe(7);
    expect(result.overs).toBe("1.1");
    expect(result.current_bowler?.overs).toBe("1.1");
  });

  it("ends an innings at ten wickets and retains every fall of wicket", () => {
    const balls = Array.from({ length: 10 }, (_, index) =>
      ball(index + 1, {
        batter: `Batter ${index + 1}`,
        wicket_type: index === 4 ? "run_out" : "bowled",
        player_out: `Batter ${index + 1}`,
      }),
    );

    const result = service.build(match, balls).innings[0];

    expect(result.innings_over).toBe(true);
    expect(result.wickets).toBe(10);
    expect(result.fall_of_wickets).toHaveLength(10);
    expect(result.bowlers[0].wickets).toBe(9);
  });

  it("ends a limited-overs innings at its over limit", () => {
    const balls = Array.from({ length: 120 }, (_, index) =>
      ball(index + 1, {
        over: Math.floor(index / 6),
        ball_in_over: (index % 6) + 1,
      }),
    );

    expect(service.build(match, balls).innings[0].innings_over).toBe(true);
  });

  it("returns zero run rate and economy before any legal balls", () => {
    expect(calculateRunRate(12, 0)).toBe(0);
    const innings = service.build(match, [
      ball(1, { extra_type: "wide", extra_runs: 1, is_legal: false }),
    ]).innings[0];

    expect(innings).toMatchObject({
      legal_balls: 0,
      overs: "0.0",
      run_rate: 0,
    });
    expect(innings.bowlers[0].economy).toBe(0);
  });
});
