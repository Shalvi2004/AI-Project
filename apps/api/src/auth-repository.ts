import type { Pool } from "pg";
import {
  DuplicateEmailError,
  type AuthRepository,
  type StoredUser,
} from "./auth.js";

type UserRow = {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  role: "fan" | "admin";
  created_at: Date;
};

export class PostgresAuthRepository implements AuthRepository {
  constructor(private readonly pool: Pool) {}

  async findUserByEmail(email: string): Promise<StoredUser | undefined> {
    const result = await this.pool.query<UserRow>(
      `SELECT id, email, password_hash, name, role, created_at
       FROM users WHERE email = $1`,
      [email],
    );
    return result.rows[0];
  }

  async createUser(input: {
    email: string;
    password_hash: string;
    name: string;
  }): Promise<StoredUser> {
    try {
      const result = await this.pool.query<UserRow>(
        `INSERT INTO users (email, password_hash, name)
         VALUES ($1, $2, $3)
         RETURNING id, email, password_hash, name, role, created_at`,
        [input.email, input.password_hash, input.name],
      );
      return result.rows[0];
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "23505"
      ) {
        throw new DuplicateEmailError();
      }
      throw error;
    }
  }
}
