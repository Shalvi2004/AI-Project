import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import {
  authenticate,
  DuplicateEmailError,
  requireRole,
  type AuthRepository,
  type StoredUser,
} from "./auth.js";
import { createApp } from "./app.js";
import { createOriginAllowlist } from "./cors.js";
import { MockProvider } from "./llm-provider.js";
import type { SimulationController } from "./matches.js";

const jwtSecret = "contract-test-secret-at-least-32-characters";

class MemoryAuthRepository implements AuthRepository {
  private readonly users = new Map<string, StoredUser>();
  private nextId = 1;

  async findUserByEmail(email: string) {
    return this.users.get(email);
  }

  async createUser(input: {
    email: string;
    password_hash: string;
    name: string;
  }) {
    if (this.users.has(input.email)) {
      throw new DuplicateEmailError();
    }

    const user: StoredUser = {
      id: String(this.nextId++),
      email: input.email,
      password_hash: input.password_hash,
      name: input.name,
      role: "fan",
      created_at: new Date("2026-01-01T00:00:00.000Z"),
    };
    this.users.set(user.email, user);
    return user;
  }
}

const createTestApp = (
  repository = new MemoryAuthRepository(),
  allowedOrigins: ReadonlySet<string> = new Set(),
  metrics?: {
    instanceId: string;
    getClientMetrics: () => {
      connectedClients: number;
      clientsPerMatch: Record<string, number>;
    };
    isSimulatorLeader: () => boolean;
  },
  simulator?: SimulationController,
) =>
  createApp({
    authRepository: repository,
    matchRepository: {
      listMatches: async () => [],
      getMatchById: async () => undefined,
      getBalls: async () => [],
      getCurrentCycleBalls: async () => [],
      appendBall: async () => {
        throw new Error("Ball insertion is not configured in this test");
      },
    },
    predictionRepository: {
      createPrediction: async () => {
        throw new Error("Prediction insertion is not configured in this test");
      },
      listPredictions: async () => [],
      getLeaderboard: async () => [],
      scoreCompletedOver: async () => false,
    },
    jwtSecret,
    allowedOrigins,
    metrics,
    simulator,
    chat: {
      repository: {
        createMessage: async () => {
          throw new Error("Chat insertion is not configured in this test");
        },
        listMessages: async () => [],
      },
      rateLimiter: { consume: async () => ({ allowed: true }) },
      provider: new MockProvider(),
      publisher: { publish: async () => 1 },
    },
  });

describe("GET /api/health", () => {
  it("returns the health contract", async () => {
    const response = await request(createTestApp()).get("/api/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });
});

describe("GET /api/metrics", () => {
  it("returns per-instance runtime and WebSocket metrics", async () => {
    const response = await request(
      createTestApp(undefined, undefined, {
        instanceId: "api-test",
        getClientMetrics: () => ({
          connectedClients: 2,
          clientsPerMatch: { demo: 2 },
        }),
        isSimulatorLeader: () => true,
      }),
    ).get("/api/metrics");

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      instanceId: "api-test",
      connectedClients: 2,
      clientsPerMatch: { demo: 2 },
      isSimulatorLeader: true,
      uptime: expect.any(Number),
      moderation: {
        layerAvailability: { keyword: true, llm: expect.any(Boolean) },
        llmProvider: expect.any(String),
        blockedCount: expect.any(Number),
        skippedCheckCount: expect.any(Number),
      },
    });
    expect(response.body.moderation).toHaveProperty("lastLlmSuccessAt");
  });

  it("includes current demo simulator metrics", async () => {
    const simulator: SimulationController = {
      start: async () => ({ is_running: true, interval_ms: 3000 }),
      stop: async () => ({ is_running: false, interval_ms: 3000 }),
      setSpeed: async (interval_ms) => ({
        is_running: true,
        interval_ms,
      }),
      getMetrics: async () => ({
        running: true,
        paused: false,
        intervalMs: 1500,
        lastBallAt: 1767225600000,
        leaderInstanceId: "api-leader",
      }),
    };
    const response = await request(
      createTestApp(undefined, undefined, undefined, simulator),
    )
      .get("/api/metrics")
      .expect(200);

    expect(response.body.simulator).toEqual({
      running: true,
      paused: false,
      intervalMs: 1500,
      lastBallAt: 1767225600000,
      leaderInstanceId: "api-leader",
    });
  });
});

describe("CORS", () => {
  const allowedOrigins = createOriginAllowlist(
    "https://web.example, https://admin.example",
    "production",
  );
  const app = createTestApp(undefined, allowedOrigins);

  it("allows a configured origin", async () => {
    const response = await request(app)
      .get("/api/health")
      .set("Origin", "https://web.example")
      .expect(200);

    expect(response.headers["access-control-allow-origin"]).toBe(
      "https://web.example",
    );
  });

  it("blocks an origin outside the allowlist", async () => {
    await request(app)
      .get("/api/health")
      .set("Origin", "https://blocked.example")
      .expect(403, { error: "Origin not allowed" });
  });

  it("handles preflight requests with the required headers", async () => {
    const response = await request(app)
      .options("/api/matches")
      .set("Origin", "https://web.example")
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "authorization, content-type")
      .expect(204);

    expect(response.headers["access-control-allow-origin"]).toBe(
      "https://web.example",
    );
    expect(response.headers["access-control-allow-headers"]).toBe(
      "Authorization, Content-Type",
    );
    expect(response.headers["access-control-allow-methods"]).toBe(
      "GET, POST, OPTIONS",
    );
  });

  it("allows localhost only in development", () => {
    expect(
      createOriginAllowlist("", "development").has("http://localhost:5173"),
    ).toBe(true);
    expect(
      createOriginAllowlist("", "production").has("http://localhost:5173"),
    ).toBe(false);
  });
});

describe("POST /api/auth/signup and /login", () => {
  it("creates a fan account and never accepts a caller-selected role", async () => {
    const response = await request(createTestApp())
      .post("/api/auth/signup")
      .send({
        email: "Fan@Example.com",
        password: "correct-horse-battery",
        name: "Match Fan",
        role: "admin",
      });

    expect(response.status).toBe(201);
    expect(response.body.user).toMatchObject({
      email: "fan@example.com",
      name: "Match Fan",
      role: "fan",
    });
    expect(response.body.user.password_hash).toBeUndefined();
    expect(response.body.token).toEqual(expect.any(String));
  });

  it("rejects duplicate email addresses", async () => {
    const app = createTestApp();
    const user = {
      email: "fan@example.com",
      password: "correct-horse-battery",
      name: "Match Fan",
    };

    await request(app).post("/api/auth/signup").send(user).expect(201);
    const response = await request(app)
      .post("/api/auth/signup")
      .send(user)
      .expect(409);

    expect(response.body).toEqual({ error: "Email already registered" });
  });

  it("rejects invalid signup and login input", async () => {
    const app = createTestApp();

    await request(app)
      .post("/api/auth/signup")
      .send({ email: "not-an-email", password: "short", name: "" })
      .expect(400);
    await request(app)
      .post("/api/auth/login")
      .send({ email: "not-an-email", password: "" })
      .expect(400);
  });

  it("rejects an incorrect password", async () => {
    const app = createTestApp();
    await request(app)
      .post("/api/auth/signup")
      .send({
        email: "fan@example.com",
        password: "correct-horse-battery",
        name: "Match Fan",
      })
      .expect(201);

    const response = await request(app)
      .post("/api/auth/login")
      .send({ email: "fan@example.com", password: "incorrect-password" })
      .expect(401);

    expect(response.body).toEqual({ error: "Invalid email or password" });
  });

  it("logs in with the stored password and returns a bearer token", async () => {
    const app = createTestApp();
    await request(app)
      .post("/api/auth/signup")
      .send({
        email: "fan@example.com",
        password: "correct-horse-battery",
        name: "Match Fan",
      })
      .expect(201);

    const response = await request(app)
      .post("/api/auth/login")
      .send({ email: "fan@example.com", password: "correct-horse-battery" })
      .expect(200);

    expect(response.body.user).toMatchObject({
      email: "fan@example.com",
      role: "fan",
    });
    expect(response.body.token).toEqual(expect.any(String));
  });
});

const createAdminTestApp = () => {
  const app = express();
  app.use(
    "/api/admin",
    authenticate(jwtSecret),
    requireRole("admin"),
    (_request, response) => response.json({ status: "ok" }),
  );
  return app;
};

describe("authentication and admin authorization middleware", () => {
  it("rejects missing and invalid bearer tokens", async () => {
    const app = createAdminTestApp();

    await request(app)
      .get("/api/admin/probe")
      .expect(401)
      .expect({ error: "Authentication required" });
    await request(app)
      .get("/api/admin/probe")
      .set("Authorization", "Bearer invalid-token")
      .expect(401)
      .expect({ error: "Invalid or expired token" });
  });

  it("blocks a fan from admin routes while allowing admins", async () => {
    const fanToken = (
      await request(createTestApp()).post("/api/auth/signup").send({
        email: "fan@example.com",
        password: "correct-horse-battery",
        name: "Match Fan",
      })
    ).body.token;
    const app = createAdminTestApp();
    await request(app)
      .get("/api/admin/probe")
      .set("Authorization", `Bearer ${fanToken}`)
      .expect(403)
      .expect({ error: "Forbidden" });

    const adminToken = jwt.sign(
      { email: "admin@example.com", role: "admin" },
      jwtSecret,
      { subject: "admin-id", issuer: "krikbuzz-live" },
    );
    await request(app)
      .get("/api/admin/probe")
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200)
      .expect({ status: "ok" });
  });
});
