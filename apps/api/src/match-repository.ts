import type { Pool } from "pg";
import type { ScorecardBall, ScorecardMatch } from "./scorecard-service.js";

export interface MatchPublisher {
  publish(channel: string, message: string): Promise<unknown>;
}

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
  getBalls(
    matchId: string,
    since: number,
    includeCommentary?: boolean,
  ): Promise<ScorecardBall[]>;
  getLatestBall(matchId: string): Promise<ScorecardBall | undefined>;
  getCurrentCycleBalls(matchId: string): Promise<ScorecardBall[]>;
  appendBall(matchId: string, ball: NewBall): Promise<ScorecardBall>;
}

export interface CommentaryRepository {
  updateBallCommentary(
    matchId: string,
    seq: number,
    commentary: string,
  ): Promise<void>;
}

export interface InningsSummaryRecord {
  innings: number;
  runs: number;
  wickets: number;
  legal_balls: number;
  highlights: string[];
}

export interface InningsSummaryRepository {
  saveInningsSummary(
    matchId: string,
    summary: InningsSummaryRecord,
  ): Promise<void>;
}

export interface SimulationState {
  match_id: string;
  is_running: boolean;
  interval_ms: number;
  cycle_start_seq: number;
  speed_reverts_at: Date | null;
}

export interface SimulationStateRepository {
  ensureSimulationState(
    matchId: string,
    intervalMs: number,
  ): Promise<SimulationState>;
  getSimulationState(matchId: string): Promise<SimulationState | undefined>;
  updateSimulationState(state: SimulationState): Promise<void>;
  revertExpiredSimulationSpeed(
    matchId: string,
    defaultIntervalMs: number,
  ): Promise<void>;
  tryAcquireSimulationLock(
    matchId: string,
  ): Promise<(() => Promise<void>) | undefined>;
}

type MatchRow = MatchRecord;
type BallRow = ScorecardBall & { match_id: string };

export class PostgresMatchRepository
  implements
    MatchRepository,
    SimulationStateRepository,
    CommentaryRepository,
    InningsSummaryRepository
{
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

  async getBalls(
    matchId: string,
    since: number,
    includeCommentary = false,
  ): Promise<ScorecardBall[]> {
    const commentaryColumn = includeCommentary ? ", commentary" : "";
    const result = await this.pool.query<BallRow>(
      `SELECT seq,
              floor(extract(epoch FROM created_at) * 1000)::double precision AS "createdAt",
              innings, over, ball_in_over, batter, bowler, runs_bat,
              extra_type, extra_runs, is_legal, wicket_type, player_out${commentaryColumn}
       FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC`,
      [matchId, since],
    );
    return result.rows;
  }

  async getLatestBall(matchId: string): Promise<ScorecardBall | undefined> {
    const result = await this.pool.query<BallRow>(
      `SELECT seq,
              floor(extract(epoch FROM created_at) * 1000)::double precision AS "createdAt",
              innings, over, ball_in_over, batter, bowler, runs_bat,
              extra_type, extra_runs, is_legal, wicket_type, player_out
       FROM balls
       WHERE match_id = $1
       ORDER BY seq DESC
       LIMIT 1`,
      [matchId],
    );
    return result.rows[0];
  }

  async getCurrentCycleBalls(matchId: string): Promise<ScorecardBall[]> {
    const result = await this.pool.query<BallRow>(
      `SELECT b.seq, b.innings, b.over, b.ball_in_over, b.batter, b.bowler,
              b.runs_bat, b.extra_type, b.extra_runs, b.is_legal,
              b.wicket_type, b.player_out
       FROM balls b
       LEFT JOIN match_simulations s ON s.match_id = b.match_id
       WHERE b.match_id = $1
         AND (s.cycle_start_seq IS NULL OR b.seq >= s.cycle_start_seq)
       ORDER BY b.seq ASC`,
      [matchId],
    );
    return result.rows;
  }

  async ensureSimulationState(
    matchId: string,
    intervalMs: number,
  ): Promise<SimulationState> {
    await this.pool.query(
      `INSERT INTO match_simulations (match_id, interval_ms)
       VALUES ($1, $2)
       ON CONFLICT (match_id) DO NOTHING`,
      [matchId, intervalMs],
    );
    const state = await this.getSimulationState(matchId);
    if (!state)
      throw new Error(`Simulation state missing for match ${matchId}`);
    return state;
  }

  async getSimulationState(
    matchId: string,
  ): Promise<SimulationState | undefined> {
    const result = await this.pool.query<SimulationState>(
      `SELECT match_id, is_running, interval_ms, cycle_start_seq,
              speed_reverts_at
       FROM match_simulations WHERE match_id = $1`,
      [matchId],
    );
    return result.rows[0];
  }

  async revertExpiredSimulationSpeed(
    matchId: string,
    defaultIntervalMs: number,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE match_simulations
       SET interval_ms = $2, speed_reverts_at = NULL, updated_at = now()
       WHERE match_id = $1
         AND speed_reverts_at IS NOT NULL
         AND speed_reverts_at <= now()`,
      [matchId, defaultIntervalMs],
    );
  }

  async updateSimulationState(state: SimulationState): Promise<void> {
    const result = await this.pool.query(
      `UPDATE match_simulations
       SET is_running = $2, interval_ms = $3, cycle_start_seq = $4,
           speed_reverts_at = $5, updated_at = now()
       WHERE match_id = $1`,
      [
        state.match_id,
        state.is_running,
        state.interval_ms,
        state.cycle_start_seq,
        state.speed_reverts_at,
      ],
    );
    if (result.rowCount !== 1) {
      throw new Error(`Simulation state missing for match ${state.match_id}`);
    }
  }

  async tryAcquireSimulationLock(
    matchId: string,
  ): Promise<(() => Promise<void>) | undefined> {
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ acquired: boolean }>(
        "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired",
        [`simulation:${matchId}`],
      );
      if (!result.rows[0]?.acquired) {
        client.release();
        return undefined;
      }
      return async () => {
        try {
          await client.query(
            "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
            [`simulation:${matchId}`],
          );
        } finally {
          client.release();
        }
      };
    } catch (error) {
      client.release();
      throw error;
    }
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
      const createdAt = Date.now();
      const inserted = await client.query<ScorecardBall>(
        `INSERT INTO balls
           (match_id, seq, innings, over, ball_in_over, batter, bowler,
            runs_bat, extra_type, extra_runs, is_legal, wicket_type,
            player_out, commentary, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING seq,
                   floor(extract(epoch FROM created_at) * 1000)::double precision AS "createdAt",
                   innings, over, ball_in_over, batter, bowler, runs_bat,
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
          new Date(createdAt),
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

  async updateBallCommentary(
    matchId: string,
    seq: number,
    commentary: string,
  ): Promise<void> {
    const result = await this.pool.query(
      `UPDATE balls SET commentary = $3 WHERE match_id = $1 AND seq = $2`,
      [matchId, seq, commentary],
    );
    if (result.rowCount !== 1) {
      throw new Error(`Ball ${seq} missing for match ${matchId}`);
    }
  }

  async saveInningsSummary(
    matchId: string,
    summary: InningsSummaryRecord,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO innings_summaries
           (match_id, innings, runs, wickets, legal_balls, highlights, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (match_id, innings) DO UPDATE
         SET runs = EXCLUDED.runs, wickets = EXCLUDED.wickets,
             legal_balls = EXCLUDED.legal_balls, highlights = EXCLUDED.highlights,
             updated_at = now()`,
      [
        matchId,
        summary.innings,
        summary.runs,
        summary.wickets,
        summary.legal_balls,
        JSON.stringify(summary.highlights),
      ],
    );
  }
}
