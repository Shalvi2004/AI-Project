export interface ScorecardBall {
  seq: number;
  createdAt?: number;
  innings: number;
  over: number;
  ball_in_over: number;
  batter: string;
  bowler: string;
  runs_bat: number;
  extra_type: string | null;
  extra_runs: number;
  is_legal: boolean;
  wicket_type: string | null;
  player_out: string | null;
  commentary?: string | null;
}

export interface ScorecardMatch {
  id: string;
  format: string;
}

interface BattingStat {
  player: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strike_rate: number;
  is_out: boolean;
  dismissal: string | null;
}

interface BowlingStat {
  player: string;
  legal_balls: number;
  overs: string;
  maidens: number;
  runs_conceded: number;
  wickets: number;
  wides: number;
  no_balls: number;
  economy: number;
}

export interface ScorecardInnings {
  innings: number;
  runs: number;
  wickets: number;
  legal_balls: number;
  overs: string;
  run_rate: number;
  batters: BattingStat[];
  current_batters: BattingStat[];
  bowlers: BowlingStat[];
  current_bowler: BowlingStat | null;
  extras: {
    total: number;
    wides: number;
    no_balls: number;
    byes: number;
    leg_byes: number;
    penalty: number;
  };
  fall_of_wickets: Array<{
    wicket: number;
    score: number;
    overs: string;
    player: string | null;
    dismissal: string;
  }>;
  innings_over: boolean;
}

export interface Scorecard {
  match_id: string;
  innings: ScorecardInnings[];
}

const normalizeExtraType = (type: string | null) =>
  type?.toLowerCase().replace(/[-\s]/g, "_") ?? "";

const isWide = (ball: ScorecardBall) =>
  normalizeExtraType(ball.extra_type) === "wide";
const isNoBall = (ball: ScorecardBall) =>
  normalizeExtraType(ball.extra_type) === "no_ball";

export const isLegalDelivery = (ball: ScorecardBall) =>
  ball.is_legal && !isWide(ball) && !isNoBall(ball);

export const formatOvers = (legalBalls: number) =>
  `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

export const calculateRunRate = (runs: number, legalBalls: number) =>
  legalBalls === 0 ? 0 : Math.round((runs / (legalBalls / 6)) * 100) / 100;

const roundedRatio = (numerator: number, denominator: number) =>
  denominator === 0 ? 0 : Math.round((numerator / denominator) * 100) / 100;

const bowlerWicketTypesNotCredited = new Set([
  "run_out",
  "retired_hurt",
  "retired_out",
  "obstructing_the_field",
  "timed_out",
]);

const maxOversForFormat = (format: string) => {
  const normalized = format.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (normalized.includes("t20")) return 20;
  if (normalized.includes("odi") || normalized.includes("oneday")) return 50;
  return null;
};

export class ScorecardService {
  build(match: ScorecardMatch, balls: ScorecardBall[]): Scorecard {
    const inningsNumbers = [...new Set(balls.map((ball) => ball.innings))].sort(
      (a, b) => a - b,
    );

    return {
      match_id: match.id,
      innings: inningsNumbers.map((innings) =>
        this.buildInnings(
          innings,
          balls
            .filter((ball) => ball.innings === innings)
            .sort((a, b) => a.seq - b.seq),
          match.format,
        ),
      ),
    };
  }

  private buildInnings(
    innings: number,
    balls: ScorecardBall[],
    format: string,
  ): ScorecardInnings {
    let runs = 0;
    let wickets = 0;
    let legalBalls = 0;
    let currentBowlerName: string | null = null;
    const batting = new Map<
      string,
      {
        runs: number;
        balls: number;
        fours: number;
        sixes: number;
        is_out: boolean;
        dismissal: string | null;
      }
    >();
    const bowling = new Map<
      string,
      {
        legal_balls: number;
        runs_conceded: number;
        wickets: number;
        wides: number;
        no_balls: number;
      }
    >();
    const overBowling = new Map<
      string,
      { legal_balls: number; runs_conceded: number }
    >();
    const extras = {
      total: 0,
      wides: 0,
      no_balls: 0,
      byes: 0,
      leg_byes: 0,
      penalty: 0,
    };
    const fallOfWickets: ScorecardInnings["fall_of_wickets"] = [];

    for (const ball of balls) {
      const extraType = normalizeExtraType(ball.extra_type);
      const legal = isLegalDelivery(ball);
      runs += ball.runs_bat + ball.extra_runs;
      extras.total += ball.extra_runs;

      if (extraType === "wide") extras.wides += ball.extra_runs;
      else if (extraType === "no_ball") extras.no_balls += ball.extra_runs;
      else if (extraType === "bye" || extraType === "byes")
        extras.byes += ball.extra_runs;
      else if (extraType === "leg_bye" || extraType === "leg_byes")
        extras.leg_byes += ball.extra_runs;
      else if (extraType === "penalty") extras.penalty += ball.extra_runs;

      let batter = batting.get(ball.batter);
      if (!batter) {
        batter = {
          runs: 0,
          balls: 0,
          fours: 0,
          sixes: 0,
          is_out: false,
          dismissal: null,
        };
        batting.set(ball.batter, batter);
      }
      batter.runs += ball.runs_bat;
      if (!isWide(ball)) batter.balls += 1;
      if (ball.runs_bat === 4) batter.fours += 1;
      if (ball.runs_bat === 6) batter.sixes += 1;

      let bowler = bowling.get(ball.bowler);
      if (!bowler) {
        bowler = {
          legal_balls: 0,
          runs_conceded: 0,
          wickets: 0,
          wides: 0,
          no_balls: 0,
        };
        bowling.set(ball.bowler, bowler);
      }
      currentBowlerName = ball.bowler;
      if (legal) {
        legalBalls += 1;
        bowler.legal_balls += 1;
      }
      const overKey = `${ball.bowler}:${ball.over}`;
      let over = overBowling.get(overKey);
      if (!over) {
        over = { legal_balls: 0, runs_conceded: 0 };
        overBowling.set(overKey, over);
      }
      if (legal) over.legal_balls += 1;

      const chargedExtras =
        isWide(ball) || isNoBall(ball) ? ball.extra_runs : 0;
      const chargedRuns = ball.runs_bat + chargedExtras;
      bowler.runs_conceded += chargedRuns;
      over.runs_conceded += chargedRuns;
      if (isWide(ball)) bowler.wides += ball.extra_runs;
      if (isNoBall(ball)) bowler.no_balls += ball.extra_runs;

      if (ball.wicket_type) {
        wickets += 1;
        const dismissal = normalizeExtraType(ball.wicket_type);
        if (
          !bowlerWicketTypesNotCredited.has(dismissal) &&
          !dismissal.startsWith("run_out")
        ) {
          bowler.wickets += 1;
        }
        if (ball.player_out) {
          const dismissed = batting.get(ball.player_out);
          if (dismissed) {
            dismissed.is_out = true;
            dismissed.dismissal = ball.wicket_type;
          } else {
            batting.set(ball.player_out, {
              runs: 0,
              balls: 0,
              fours: 0,
              sixes: 0,
              is_out: true,
              dismissal: ball.wicket_type,
            });
          }
        }
        fallOfWickets.push({
          wicket: wickets,
          score: runs,
          overs: formatOvers(legalBalls),
          player: ball.player_out,
          dismissal: ball.wicket_type,
        });
      }
    }

    const batters = [...batting.entries()].map(([player, stat]) => ({
      player,
      ...stat,
      strike_rate: roundedRatio(stat.runs * 100, stat.balls),
    }));
    const bowlers = [...bowling.entries()].map(([player, stat]) => ({
      player,
      ...stat,
      overs: formatOvers(stat.legal_balls),
      maidens: [...overBowling.entries()].filter(
        ([key, over]) =>
          key.startsWith(`${player}:`) &&
          over.legal_balls === 6 &&
          over.runs_conceded === 0,
      ).length,
      economy: roundedRatio(stat.runs_conceded * 6, stat.legal_balls),
    }));
    const maxOvers = maxOversForFormat(format);

    return {
      innings,
      runs,
      wickets,
      legal_balls: legalBalls,
      overs: formatOvers(legalBalls),
      run_rate: calculateRunRate(runs, legalBalls),
      batters,
      current_batters: batters.filter(
        (batter) => !batter.is_out && batter.balls > 0,
      ),
      bowlers,
      current_bowler:
        bowlers.find((bowler) => bowler.player === currentBowlerName) ?? null,
      extras,
      fall_of_wickets: fallOfWickets,
      innings_over:
        wickets >= 10 || (maxOvers !== null && legalBalls >= maxOvers * 6),
    };
  }
}
