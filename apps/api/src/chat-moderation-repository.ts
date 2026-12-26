import type { Pool } from "pg";
import type {
  ModerationEvent,
  ModerationEventWriter,
} from "./chat-moderation.js";

export interface ModerationMetrics {
  blockedCount: number;
  skippedCheckCount: number;
}

export interface ChatModerationRepository extends ModerationEventWriter {
  getActiveMute(userId: string): Promise<{ mutedUntil: Date } | undefined>;
  getMetrics(): Promise<ModerationMetrics>;
}

export class PostgresChatModerationRepository implements ChatModerationRepository {
  constructor(private readonly pool: Pool) {}

  async recordDecision(event: ModerationEvent): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        event.userId,
      ]);
      await client.query(
        `INSERT INTO moderation_events
           (user_id, decision, layer, provider, preview)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          event.userId,
          event.decision,
          event.layer,
          event.provider,
          event.preview,
        ],
      );
      if (event.decision === "blocked") {
        const result = await client.query<{ total: string }>(
          `SELECT count(*) AS total
           FROM moderation_events
           WHERE user_id = $1
             AND decision = 'blocked'
             AND created_at >= now() - interval '10 minutes'`,
          [event.userId],
        );
        if (Number(result.rows[0]?.total ?? 0) >= 3) {
          await client.query(
            `INSERT INTO chat_user_mutes (user_id, muted_until)
             VALUES ($1, now() + interval '5 minutes')
             ON CONFLICT (user_id) DO UPDATE
             SET muted_until = GREATEST(
               chat_user_mutes.muted_until,
               EXCLUDED.muted_until
             )`,
            [event.userId],
          );
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async getActiveMute(
    userId: string,
  ): Promise<{ mutedUntil: Date } | undefined> {
    const result = await this.pool.query<{ muted_until: Date }>(
      `SELECT muted_until
       FROM chat_user_mutes
       WHERE user_id = $1 AND muted_until > now()`,
      [userId],
    );
    const mute = result.rows[0];
    return mute ? { mutedUntil: mute.muted_until } : undefined;
  }

  async getMetrics(): Promise<ModerationMetrics> {
    const result = await this.pool.query<{
      blocked_count: string;
      skipped_check_count: string;
    }>(
      `SELECT
         count(*) FILTER (WHERE decision = 'blocked') AS blocked_count,
         count(*) FILTER (WHERE provider = 'skipped') AS skipped_check_count
       FROM moderation_events`,
    );
    return {
      blockedCount: Number(result.rows[0]?.blocked_count ?? 0),
      skippedCheckCount: Number(result.rows[0]?.skipped_check_count ?? 0),
    };
  }
}
