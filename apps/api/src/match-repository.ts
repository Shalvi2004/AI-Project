import type { Pool } from "pg";
import type { ScorecardBall, ScorecardMatch } from "./scorecard-service.js";

export interface MatchRecord extends ScorecardMatch {
  home_team: string;
  away_team: string;
  status: string;
  created_at: Date;
  updated_at: Date;
}

export interface NewBall {
  innings: number;
  over: number;
  ball_in_over: number;
  batter: string;
  bowler: string;
  runs_bat: number;
  extra_type: string | null;
  extra_runs: number;
  wicket_type: string | null;
  player_out: string | null;
  commentary: string | null;
}

export interface MatchRepository {
  listMatches(): Promise<MatchRecord[]>;
  getMatchById(id: string): Promise<MatchRecord | undefined>;
  getBalls(matchId: string, since: number): Promise<ScorecardBall[]>;
  appendBall(matchId: string, ball: NewBall): Promise<ScorecardBall>;
}

type MatchRow = MatchRecord;
type BallRow = ScorecardBall & { match_id: string };

export class PostgresMatchRepository implements MatchRepository {
  constructor(private readonly pool: Pool) {}

  async listMatches(): Promise<MatchRecord[]> {
    const result = await this.pool.query<MatchRow>(
      `SELECT id, home_team, away_team, format, status, created_at, updated_at
       FROM matches
       ORDER BY created_at DESC, id`,
    );
    return result.rows;
  }

  async getMatchById(id: string): Promise<MatchRecord | undefined> {
    const result = await this.pool.query<MatchRow>(
      `SELECT id, home_team, away_team, format, status, created_at, updated_at
       FROM matches WHERE id = $1`,
      [id],
    );
    return result.rows[0];
  }

  async getBalls(matchId: string, since: number): Promise<ScorecardBall[]> {
    const result = await this.pool.query<BallRow>(
      `SELECT seq, innings, over, ball_in_over, batter, bowler, runs_bat,
              extra_type, extra_runs, is_legal, wicket_type, player_out
       FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC`,
      [matchId, since],
    );
    return result.rows;
  }

  async appendBall(matchId: string, ball: NewBall): Promise<ScorecardBall> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [matchId],
      );
      const sequence = await client.query<{ seq: number }>(
        `SELECT COALESCE(MAX(seq), 0) + 1 AS seq
         FROM balls WHERE match_id = $1`,
        [matchId],
      );
      const extraType = ball.extra_type?.toLowerCase().replace(/[-\s]/g, "_");
      const isLegal = extraType !== "wide" && extraType !== "no_ball";
      const inserted = await client.query<ScorecardBall>(
        `INSERT INTO balls
           (match_id, seq, innings, over, ball_in_over, batter, bowler,
            runs_bat, extra_type, extra_runs, is_legal, wicket_type,
            player_out, commentary)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING seq, innings, over, ball_in_over, batter, bowler, runs_bat,
                   extra_type, extra_runs, is_legal, wicket_type, player_out`,
        [
          matchId,
          sequence.rows[0].seq,
          ball.innings,
          ball.over,
          ball.ball_in_over,
          ball.batter,
          ball.bowler,
          ball.runs_bat,
          ball.extra_type,
          ball.extra_runs,
          isLegal,
          ball.wicket_type,
          ball.player_out,
          ball.commentary,
        ],
      );
      await client.query("COMMIT");
      return inserted.rows[0];
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
