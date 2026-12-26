import type { Pool } from "pg";

export interface PushSubscriptionRecord {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushSubscriptionInput extends PushSubscriptionRecord {
  user_id: string | null;
  match_id: string;
  user_agent: string | null;
}

export interface PushSubscriptionRepository {
  upsertSubscription(input: PushSubscriptionInput): Promise<void>;
  listSubscriptions(matchId: string): Promise<PushSubscriptionRecord[]>;
  deleteSubscription(endpoint: string): Promise<void>;
}

export class PostgresPushSubscriptionRepository implements PushSubscriptionRepository {
  constructor(private readonly pool: Pool) {}

  async upsertSubscription(input: PushSubscriptionInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO push_subscriptions
         (user_id, match_id, endpoint, p256dh, auth, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (endpoint) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         match_id = EXCLUDED.match_id,
         p256dh = EXCLUDED.p256dh,
         auth = EXCLUDED.auth,
         user_agent = EXCLUDED.user_agent`,
      [
        input.user_id,
        input.match_id,
        input.endpoint,
        input.p256dh,
        input.auth,
        input.user_agent,
      ],
    );
  }

  async listSubscriptions(matchId: string): Promise<PushSubscriptionRecord[]> {
    const result = await this.pool.query<PushSubscriptionRecord>(
      `SELECT endpoint, p256dh, auth
       FROM push_subscriptions
       WHERE match_id = $1
       ORDER BY created_at, id`,
      [matchId],
    );
    return result.rows;
  }

  async deleteSubscription(endpoint: string): Promise<void> {
    await this.pool.query(
      "DELETE FROM push_subscriptions WHERE endpoint = $1",
      [endpoint],
    );
  }
}
