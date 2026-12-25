import type { Pool, PoolClient } from "pg";

export type PredictionBucket = "0-5" | "6-10" | "11+";

export interface PredictionRecord {
  id: string;
  user_id: string;
  match_id: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  points: number | null;
  created_at: Date;
}

export interface LeaderboardEntry {
  user_id: string;
  name: string;
  points: number;
  predictions: number;
}

export interface PredictionInput {
  user_id: string;
  match_id: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
}

export interface PredictionRepository {
  createPrediction(input: PredictionInput): Promise<PredictionRecord>;
  listPredictions(matchId: string, userId: string): Promise<PredictionRecord[]>;
  getLeaderboard(matchId: string): Promise<LeaderboardEntry[]>;
  scoreCompletedOver(
    matchId: string,
    innings: number,
    over: number,
  ): Promise<boolean>;
}

export class PredictionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PredictionConflictError";
  }
}

const bucketIndex: Record<PredictionBucket, number> = {
  "0-5": 0,
  "6-10": 1,
  "11+": 2,
};

export const predictionPoints = (
  predicted: PredictionBucket,
  actual: PredictionBucket,
) => {
  if (predicted === actual) return 10;
  return Math.abs(bucketIndex[predicted] - bucketIndex[actual]) === 1 ? 3 : 0;
};

export const bucketForRuns = (runs: number): PredictionBucket =>
  runs <= 5 ? "0-5" : runs <= 10 ? "6-10" : "11+";

type PredictionRow = Omit<PredictionRecord, "points"> & {
  points: number | null;
};

const isUniqueViolation = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "23505";

export class PostgresPredictionRepository implements PredictionRepository {
  constructor(private readonly pool: Pool) {}

  async createPrediction(input: PredictionInput): Promise<PredictionRecord> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [input.match_id],
      );
      const current = await client.query<{
        innings: number;
        over: number;
      }>(
        `SELECT b.innings, b.over
         FROM balls b
         LEFT JOIN match_simulations s ON s.match_id = b.match_id
         WHERE b.match_id = $1
           AND b.seq >= COALESCE(s.cycle_start_seq, 1)
         ORDER BY b.seq DESC
         LIMIT 1`,
        [input.match_id],
      );
      const latest = current.rows[0];
      if (
        latest &&
        (input.innings < latest.innings ||
          (input.innings === latest.innings && input.over <= latest.over))
      ) {
        throw new PredictionConflictError(
          "Predictions are closed for this over",
        );
      }

      const inserted = await client.query<PredictionRecord>(
        `INSERT INTO predictions (user_id, match_id, innings, over, bucket)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, user_id, match_id, innings, over, bucket,
                   NULL::integer AS points, created_at`,
        [
          input.user_id,
          input.match_id,
          input.innings,
          input.over,
          input.bucket,
        ],
      );
      await client.query("COMMIT");
      return inserted.rows[0];
    } catch (error) {
      await client.query("ROLLBACK");
      if (isUniqueViolation(error)) {
        throw new PredictionConflictError(
          "You already predicted for this over",
        );
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async listPredictions(
    matchId: string,
    userId: string,
  ): Promise<PredictionRecord[]> {
    const result = await this.pool.query<PredictionRow>(
      `SELECT p.id, p.user_id, p.match_id, p.innings, p.over, p.bucket,
              s.points, p.created_at
       FROM predictions p
       LEFT JOIN prediction_scores s ON s.prediction_id = p.id
       WHERE p.match_id = $1 AND p.user_id = $2
       ORDER BY p.innings, p.over`,
      [matchId, userId],
    );
    return result.rows;
  }

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    const result = await this.pool.query<LeaderboardEntry>(
      `SELECT u.id AS user_id, u.name,
              COALESCE(SUM(s.points), 0)::integer AS points,
              COUNT(p.id)::integer AS predictions
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN prediction_scores s ON s.prediction_id = p.id
       WHERE p.match_id = $1
       GROUP BY u.id, u.name
       ORDER BY points DESC, u.name ASC, u.id ASC`,
      [matchId],
    );
    return result.rows;
  }

  async scoreCompletedOver(
    matchId: string,
    innings: number,
    over: number,
  ): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [matchId],
      );
      const newlyScored = await this.scoreOverWithClient(
        client,
        matchId,
        innings,
        over,
      );
      await client.query("COMMIT");
      return newlyScored;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async scoreOverWithClient(
    client: PoolClient,
    matchId: string,
    innings: number,
    over: number,
  ): Promise<boolean> {
    const totals = await client.query<{ runs: number }>(
      `SELECT COALESCE(SUM(b.runs_bat + b.extra_runs), 0)::integer AS runs
       FROM balls b
       LEFT JOIN match_simulations s ON s.match_id = b.match_id
       WHERE b.match_id = $1 AND b.innings = $2 AND b.over = $3
         AND b.seq >= COALESCE(s.cycle_start_seq, 1)`,
      [matchId, innings, over],
    );
    const actualBucket = bucketForRuns(totals.rows[0].runs);
    const predictions = await client.query<{
      id: string;
      bucket: PredictionBucket;
    }>(
      `SELECT id, bucket FROM predictions
       WHERE match_id = $1 AND innings = $2 AND over = $3`,
      [matchId, innings, over],
    );
    let newlyScored = false;
    for (const prediction of predictions.rows) {
      const inserted = await client.query(
        `INSERT INTO prediction_scores (prediction_id, points)
         VALUES ($1, $2)
         ON CONFLICT (prediction_id) DO NOTHING`,
        [prediction.id, predictionPoints(prediction.bucket, actualBucket)],
      );
      newlyScored ||= inserted.rowCount === 1;
    }
    return newlyScored;
  }
}
