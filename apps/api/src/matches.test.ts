import request from "supertest";
import { describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import { createApp } from "./app.js";
import type { ChatMessageRecord, ChatRepository } from "./chat-repository.js";
import type { ChatRateLimiter } from "./chat-rate-limiter.js";
import type {
  ChatModerationRepository,
  ModerationMetrics,
} from "./chat-moderation-repository.js";
import type { ModerationEvent } from "./chat-moderation.js";
import { MockProvider, type LLMProvider } from "./llm-provider.js";
import type { ChatDependencies } from "./matches.js";
import type { MatchRecord, MatchRepository } from "./match-repository.js";
import {
  PredictionConflictError,
  type PredictionInput,
  type PredictionRecord,
  type PredictionRepository,
} from "./prediction-repository.js";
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
    createdAt: 1767225600000,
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
    createdAt: 1767225603000,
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

  async getLatestBall() {
    return balls[balls.length - 1];
  }

  async getCurrentCycleBalls() {
    return balls;
  }

  async appendBall() {
    throw new Error("Not implemented in this test");
  }
}

class MemoryPredictionRepository implements PredictionRepository {
  readonly predictions: PredictionRecord[] = [];
  latestOver: { innings: number; over: number } | undefined;

  async createPrediction(input: PredictionInput) {
    if (
      this.latestOver &&
      (input.innings < this.latestOver.innings ||
        (input.innings === this.latestOver.innings &&
          input.over <= this.latestOver.over))
    ) {
      throw new PredictionConflictError("Predictions are closed for this over");
    }
    if (
      this.predictions.some(
        (prediction) =>
          prediction.user_id === input.user_id &&
          prediction.match_id === input.match_id &&
          prediction.innings === input.innings &&
          prediction.over === input.over,
      )
    ) {
      throw new PredictionConflictError("You already predicted for this over");
    }
    const prediction: PredictionRecord = {
      ...input,
      id: `${input.user_id}-${input.innings}-${input.over}`,
      points: null,
      created_at: new Date("2026-01-01T00:00:00Z"),
    };
    this.predictions.push(prediction);
    return prediction;
  }

  async listPredictions(matchId: string, userId: string) {
    return this.predictions.filter(
      (prediction) =>
        prediction.match_id === matchId && prediction.user_id === userId,
    );
  }

  async getLeaderboard() {
    return [];
  }

  async scoreCompletedOver() {
    return false;
  }
}

class MemoryChatRepository implements ChatRepository {
  readonly messages: ChatMessageRecord[] = [];

  async createMessage(input: {
    match_id: string;
    user_id: string;
    text: string;
  }) {
    const message: ChatMessageRecord = {
      ...input,
      id: `chat-${this.messages.length + 1}`,
      name: "Match Fan",
      created_at: new Date("2026-01-01T00:00:00Z"),
    };
    this.messages.push(message);
    return message;
  }

  async listMessages(matchId: string, limit: number) {
    return this.messages
      .filter((message) => message.match_id === matchId)
      .slice(-limit);
  }
}

class MemoryChatRateLimiter implements ChatRateLimiter {
  private readonly counts = new Map<string, number>();

  async consume(userId: string) {
    const count = this.counts.get(userId) ?? 0;
    this.counts.set(userId, count + 1);
    return count < 5
      ? { allowed: true }
      : { allowed: false, retryAfterSeconds: 8 };
  }
}

class MemoryChatModerationRepository implements ChatModerationRepository {
  readonly events: ModerationEvent[] = [];
  private readonly blockedAt = new Map<string, number[]>();
  private readonly mutedUntil = new Map<string, Date>();

  async recordDecision(event: ModerationEvent) {
    this.events.push(event);
    if (event.decision !== "blocked") return;
    const now = Date.now();
    const recent = (this.blockedAt.get(event.userId) ?? []).filter(
      (timestamp) => now - timestamp < 10 * 60_000,
    );
    recent.push(now);
    this.blockedAt.set(event.userId, recent);
    if (recent.length >= 3) {
      this.mutedUntil.set(event.userId, new Date(now + 5 * 60_000));
    }
  }

  async getActiveMute(userId: string) {
    const mutedUntil = this.mutedUntil.get(userId);
    return mutedUntil && mutedUntil.getTime() > Date.now()
      ? { mutedUntil }
      : undefined;
  }

  async getMetrics(): Promise<ModerationMetrics> {
    return {
      blockedCount: this.events.filter((event) => event.decision === "blocked")
        .length,
      skippedCheckCount: this.events.filter(
        (event) => event.provider === "skipped",
      ).length,
    };
  }
}

const jwtSecret = "contract-test-secret-at-least-32-characters";
const app = (
  predictionRepository = new MemoryPredictionRepository(),
  chatOverrides: Partial<ChatDependencies> = {},
) =>
  createApp({
    authRepository: {
      findUserByEmail: async () => undefined,
      createUser: async () => {
        throw new Error("Not implemented in this test");
      },
    },
    matchRepository: new MemoryMatchRepository(),
    predictionRepository,
    jwtSecret,
    simulator: {
      start: async () => ({ is_running: true, interval_ms: 3000 }),
      stop: async () => ({ is_running: false, interval_ms: 3000 }),
      setSpeed: async (interval_ms) => ({ is_running: true, interval_ms }),
    },
    chat: {
      repository: new MemoryChatRepository(),
      rateLimiter: new MemoryChatRateLimiter(),
      provider: new MockProvider(),
      publisher: { publish: async () => 1 },
      moderationRepository: new MemoryChatModerationRepository(),
      ...chatOverrides,
    },
  });

describe("match read routes", () => {
  it("lists matches", async () => {
    const response = await request(app()).get("/api/matches").expect(200);

    expect(response.body.matches).toHaveLength(1);
    expect(response.body.matches[0].id).toBe("demo");
  });

  describe("match chat routes", () => {
    const token = jwt.sign(
      { email: "fan@example.com", role: "fan" },
      jwtSecret,
      { subject: "fan-id", issuer: "krikbuzz-live" },
    );

    it("moderates, stores, broadcasts, and returns allowed chat messages", async () => {
      const repository = new MemoryChatRepository();
      const published: string[] = [];
      const api = app(new MemoryPredictionRepository(), {
        repository,
        publisher: {
          publish: async (_channel, message) => published.push(message),
        },
      });

      const response = await request(api)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${token}`)
        .send({ text: "Great shot!" })
        .expect(201);

      expect(response.body.message).toMatchObject({
        type: "chat",
        match_id: "demo",
        user_id: "fan-id",
        name: "Match Fan",
        text: "Great shot!",
      });
      expect(repository.messages).toHaveLength(1);
      expect(JSON.parse(published[0])).toEqual(response.body.message);
      await request(api)
        .get("/api/matches/demo/chat")
        .expect(200)
        .expect((history) => {
          expect(history.body.messages).toHaveLength(1);
          expect(history.body.messages[0].text).toBe("Great shot!");
        });
    });

    it("rejects abusive keyword and LLM classifications without storing or broadcasting", async () => {
      const keywordRepository = new MemoryChatRepository();
      const keywordPublished: string[] = [];
      const keywordApi = app(new MemoryPredictionRepository(), {
        repository: keywordRepository,
        publisher: {
          publish: async (_channel, message) => keywordPublished.push(message),
        },
      });
      await request(keywordApi)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${token}`)
        .send({ text: "You are an idiot" })
        .expect(422);
      expect(keywordRepository.messages).toHaveLength(0);
      expect(keywordPublished).toHaveLength(0);

      const llmRepository = new MemoryChatRepository();
      const llmPublished: string[] = [];
      const llmApi = app(new MemoryPredictionRepository(), {
        repository: llmRepository,
        provider: new MockProvider(
          '{"abusive":true,"category":"harassment","confidence":0.95}',
        ),
        publisher: {
          publish: async (_channel, message) => llmPublished.push(message),
        },
      });
      await request(llmApi)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${token}`)
        .send({ text: "A normal-looking message" })
        .expect(422);
      expect(llmRepository.messages).toHaveLength(0);
      expect(llmPublished).toHaveLength(0);
    });

    it("blocks obfuscated and Hinglish abuse while allowing cricket phrases", async () => {
      for (const text of [
        "i.d.i.o.t",
        "1d10t",
        "fuuuuuck",
        "b@stard",
        "You are a chutiya",
        "मादरचोद",
      ]) {
        const repository = new MemoryChatRepository();
        const moderationRepository = new MemoryChatModerationRepository();
        const api = app(new MemoryPredictionRepository(), {
          repository,
          moderationRepository,
        });
        await request(api)
          .post("/api/matches/demo/chat")
          .set("Authorization", `Bearer ${token}`)
          .send({ text })
          .expect(422, {
            error: "message_blocked",
            reason: "Message contains language that violates chat guidelines.",
          });
        expect(repository.messages).toHaveLength(0);
        expect(moderationRepository.events[0]).toMatchObject({
          decision: "blocked",
          layer: "keyword",
          provider: "skipped",
          preview: text,
        });
      }

      const repository = new MemoryChatRepository();
      const api = app(new MemoryPredictionRepository(), { repository });
      for (const text of [
        "What a catch, well played!",
        "Grapes after the match sound good.",
      ]) {
        await request(api)
          .post("/api/matches/demo/chat")
          .set("Authorization", `Bearer ${token}`)
          .send({ text })
          .expect(201);
      }
      expect(repository.messages).toHaveLength(2);
    });

    it("skips the LLM after a keyword hit and still blocks during an outage", async () => {
      let calls = 0;
      const provider: LLMProvider = {
        classify: async () => {
          calls += 1;
          throw new Error("LLM unavailable");
        },
        generate: async () => {
          throw new Error("LLM unavailable");
        },
      };
      const repository = new MemoryChatRepository();
      const api = app(new MemoryPredictionRepository(), {
        repository,
        provider,
      });

      await request(api)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${token}`)
        .send({ text: "You are an idiot" })
        .expect(422);

      expect(calls).toBe(0);
      expect(repository.messages).toHaveLength(0);
    });

    it("blocks targeted insults when the LLM response is invalid", async () => {
      const repository = new MemoryChatRepository();
      const moderationRepository = new MemoryChatModerationRepository();
      const api = app(new MemoryPredictionRepository(), {
        repository,
        moderationRepository,
        provider: new MockProvider("not JSON"),
      });

      await request(api)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${token}`)
        .send({ text: "YOU are a LOSER" })
        .expect(422);

      expect(repository.messages).toHaveLength(0);
      expect(moderationRepository.events[0]).toMatchObject({
        decision: "blocked",
        layer: "heuristic",
        provider: "skipped",
      });
    });

    it("mutes a repeat offender after three blocked messages", async () => {
      const repository = new MemoryChatRepository();
      const api = app(new MemoryPredictionRepository(), { repository });
      const submit = () =>
        request(api)
          .post("/api/matches/demo/chat")
          .set("Authorization", `Bearer ${token}`)
          .send({ text: "You are an idiot" });

      await submit().expect(422);
      await submit().expect(422);
      await submit().expect(422);
      const muted = await submit().expect(429);

      expect(muted.body).toMatchObject({
        error: "chat_muted",
        message: expect.stringContaining("muted for 5 minutes"),
      });
      expect(muted.headers["retry-after"]).toBeDefined();
      expect(repository.messages).toHaveLength(0);
    });

    it("blocks obvious abuse even when the mock provider is timed out or malformed", async () => {
      const failureProviders = [
        new MockProvider(undefined, 50),
        new MockProvider("not valid JSON"),
      ];

      for (const provider of failureProviders) {
        const repository = new MemoryChatRepository();
        const published: string[] = [];
        const api = app(new MemoryPredictionRepository(), {
          repository,
          provider,
          moderationTimeoutMs: 5,
          publisher: {
            publish: async (_channel, message) => published.push(message),
          },
        });

        await request(api)
          .post("/api/matches/demo/chat")
          .set("Authorization", `Bearer ${token}`)
          .send({ text: "You are a fucking idiot" })
          .expect(422);
        expect(repository.messages).toHaveLength(0);
        expect(published).toHaveLength(0);
      }
    });

    it("rate-limits after five messages and returns Retry-After", async () => {
      const repository = new MemoryChatRepository();
      const api = app(new MemoryPredictionRepository(), { repository });
      const submit = () =>
        request(api)
          .post("/api/matches/demo/chat")
          .set("Authorization", `Bearer ${token}`)
          .send({ text: "Go team!" });

      for (let index = 0; index < 5; index += 1) {
        await submit().expect(201);
      }
      const limited = await submit().expect(429);

      expect(limited.headers["retry-after"]).toBe("8");
      expect(repository.messages).toHaveLength(5);
    });

    it("uses the keyword fallback when LLM moderation times out", async () => {
      const repository = new MemoryChatRepository();
      const api = app(new MemoryPredictionRepository(), {
        repository,
        provider: new MockProvider(undefined, 50),
        moderationTimeoutMs: 5,
      });
      const response = await request(api)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${token}`)
        .send({ text: "A clean message during an LLM outage" })
        .expect(201);

      expect(response.body.message.text).toBe(
        "A clean message during an LLM outage",
      );
      expect(repository.messages).toHaveLength(1);
    });
  });

  it("returns balls after the requested sequence in order", async () => {
    const response = await request(app())
      .get("/api/matches/demo/balls?since=1")
      .expect(200);

    expect(response.body.balls.map((ball: ScorecardBall) => ball.seq)).toEqual([
      2,
    ]);
    expect(response.body.balls[0].createdAt).toBe(1767225603000);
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

  it("validates match questions and returns the configured refusal for unknown intent", async () => {
    const api = app();
    await request(api)
      .post("/api/matches/demo/ask")
      .send({ question: "" })
      .expect(400);

    const response = await request(api)
      .post("/api/matches/demo/ask")
      .send({ question: "What is the weather today?" })
      .expect(200);
    expect(response.body.answer).toBe(
      "I can't answer that from this match's data.",
    );
  });

  it("answers routed questions without the LLM and marks provider failures unavailable", async () => {
    const generate = async () => {
      throw new Error("Provider unavailable");
    };
    const provider: LLMProvider = {
      classify: async () => {
        throw new Error("Provider unavailable");
      },
      generate,
    };
    const api = app(new MemoryPredictionRepository(), { provider });

    const routed = await request(api)
      .post("/api/matches/demo/ask")
      .send({ question: "Who is the top scorer?" })
      .expect(200);
    expect(routed.body.answer).toContain(
      "Batter is the top scorer with 4 runs.",
    );
    expect(routed.body).not.toHaveProperty("unavailable");

    const unavailable = await request(api)
      .post("/api/matches/demo/ask")
      .send({ question: "Tell me an unexpected match fact." })
      .expect(200);
    expect(unavailable.body).toEqual({
      answer: "I couldn't process that right now, please try again",
      unavailable: true,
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
      .send({ action: "speed", intervalMs: 250 })
      .expect(200);
    await request(api)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ action: "speed", intervalMs: 3000 })
      .expect(200);
    await request(api)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ action: "speed", intervalMs: 249 })
      .expect(422)
      .expect({
        error:
          "Delivery interval must be between 0.25 and 3 seconds (250-3000 ms).",
      });
    await request(api)
      .post("/api/matches/demo/simulate")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ action: "speed", intervalMs: 3001 })
      .expect(422);
  });

  it("closes predictions once their over starts and returns a user's predictions", async () => {
    const predictionRepository = new MemoryPredictionRepository();
    const api = app(predictionRepository);
    const token = jwt.sign(
      { email: "fan@example.com", role: "fan" },
      jwtSecret,
      { subject: "fan-id", issuer: "krikbuzz-live" },
    );

    await request(api)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${token}`)
      .send({ innings: 1, over: 0, bucket: "6-10" })
      .expect(201);
    predictionRepository.latestOver = { innings: 1, over: 0 };

    await request(api)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${token}`)
      .send({ innings: 1, over: 0, bucket: "11+" })
      .expect(409);
    await request(api)
      .post("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${token}`)
      .send({ innings: 1, over: 1, bucket: "invalid" })
      .expect(400);

    const mine = await request(api)
      .get("/api/matches/demo/predictions")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    expect(mine.body.predictions).toMatchObject([
      { innings: 1, over: 0, bucket: "6-10", points: null },
    ]);
    await request(api)
      .get("/api/matches/demo/leaderboard")
      .expect(200, { leaderboard: [] });
  });

  it("returns 409 for concurrent duplicate predictions", async () => {
    const api = app();
    const token = jwt.sign(
      { email: "fan@example.com", role: "fan" },
      jwtSecret,
      { subject: "fan-id", issuer: "krikbuzz-live" },
    );
    const submit = () =>
      request(api)
        .post("/api/matches/demo/predictions")
        .set("Authorization", `Bearer ${token}`)
        .send({ innings: 1, over: 0, bucket: "0-5" });

    const responses = await Promise.all([submit(), submit()]);
    expect(responses.map((response) => response.status).sort()).toEqual([
      201, 409,
    ]);
  });
});
