import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createPushRouter, type PushDependencies } from "./push.js";

const match = {
  id: "demo",
  home_team: "A",
  away_team: "B",
  format: "T20",
  status: "live",
  created_at: new Date(),
  updated_at: new Date(),
};

const createTestApp = (overrides: Partial<PushDependencies> = {}) => {
  const repository = {
    upsertSubscription: vi.fn(async () => undefined),
    listSubscriptions: vi.fn(async () => []),
    deleteSubscription: vi.fn(async () => undefined),
  };
  const dependencies: PushDependencies = {
    repository,
    service: { enabled: true, publicKey: "test-public-key" },
    matchRepository: { getMatchById: vi.fn(async () => match) },
    rateLimiter: { consume: vi.fn(async () => ({ allowed: true })) },
    ...overrides,
  };
  const app = express();
  app.use(express.json());
  app.use("/api/push", createPushRouter(dependencies, "test-secret"));
  app.use(
    (
      error: unknown,
      _request: express.Request,
      response: express.Response,
      _next: express.NextFunction,
    ) => {
      void error;
      void _next;
      response.status(500).json({ error: "Internal server error" });
    },
  );
  return { app, dependencies, repository };
};

describe("push routes", () => {
  it("returns the VAPID public key", async () => {
    const { app } = createTestApp();

    await request(app)
      .get("/api/push/public-key")
      .expect(200, { publicKey: "test-public-key" });
  });

  it("validates and saves a match subscription", async () => {
    const { app, repository } = createTestApp();
    const subscription = {
      endpoint: "https://push.example/subscription",
      keys: { p256dh: "p256dh-key", auth: "auth-key" },
    };

    await request(app)
      .post("/api/push/subscribe")
      .send({ subscription, matchId: "demo" })
      .expect(201, { subscribed: true });
    expect(repository.upsertSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        match_id: "demo",
        endpoint: subscription.endpoint,
        p256dh: "p256dh-key",
        auth: "auth-key",
      }),
    );
  });

  it("rejects malformed subscriptions and rate limits requests", async () => {
    const { app, dependencies } = createTestApp();
    await request(app)
      .post("/api/push/subscribe")
      .send({ subscription: {}, matchId: "demo" })
      .expect(400, { error: "Invalid push subscription" });

    vi.mocked(dependencies.rateLimiter.consume).mockResolvedValue({
      allowed: false,
      retryAfterSeconds: 9,
    });
    await request(app)
      .get("/api/push/public-key")
      .expect("Retry-After", "9")
      .expect(429, { error: "Too many push requests" });
  });

  it("deletes a subscription endpoint", async () => {
    const { app, repository } = createTestApp();
    const endpoint = "https://push.example/subscription";

    await request(app)
      .post("/api/push/unsubscribe")
      .send({ endpoint })
      .expect(200, { unsubscribed: true });
    expect(repository.deleteSubscription).toHaveBeenCalledWith(endpoint);
  });
});
