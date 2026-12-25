import type { Pool } from "pg";

export interface ChatMessageRecord {
  id: string;
  match_id: string;
  user_id: string;
  name: string;
  text: string;
  created_at: Date;
}

export interface ChatRepository {
  createMessage(input: {
    match_id: string;
    user_id: string;
    text: string;
  }): Promise<ChatMessageRecord>;
  listMessages(matchId: string, limit: number): Promise<ChatMessageRecord[]>;
}

export class PostgresChatRepository implements ChatRepository {
  constructor(private readonly pool: Pool) {}

  async createMessage(input: {
    match_id: string;
    user_id: string;
    text: string;
  }): Promise<ChatMessageRecord> {
    const result = await this.pool.query<ChatMessageRecord>(
      `WITH inserted AS (
         INSERT INTO chat_messages (match_id, user_id, text)
         VALUES ($1, $2, $3)
         RETURNING id, match_id, user_id, text, created_at
       )
       SELECT i.id, i.match_id, i.user_id, u.name, i.text, i.created_at
       FROM inserted i
       JOIN users u ON u.id = i.user_id`,
      [input.match_id, input.user_id, input.text],
    );
    const message = result.rows[0];
    if (!message) throw new Error("Chat message was not returned after insert");
    return message;
  }

  async listMessages(
    matchId: string,
    limit: number,
  ): Promise<ChatMessageRecord[]> {
    const result = await this.pool.query<ChatMessageRecord>(
      `SELECT id, match_id, user_id, name, text, created_at
       FROM (
         SELECT cm.id, cm.match_id, cm.user_id, u.name, cm.text, cm.created_at
         FROM chat_messages cm
         JOIN users u ON u.id = cm.user_id
         WHERE cm.match_id = $1
         ORDER BY cm.created_at DESC, cm.id DESC
         LIMIT $2
       ) recent
       ORDER BY created_at ASC, id ASC`,
      [matchId, limit],
    );
    return result.rows;
  }
}
