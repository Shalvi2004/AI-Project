import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { Pool } from "pg";
import { createApp } from "./app.js";
import { PostgresAuthRepository } from "./auth-repository.js";
import {
  assertModerationProviderAllowed,
  CHAT_MODERATION_TIMEOUT_MS,
  configureModerationLayer,
} from "./chat-moderation.js";
import { PostgresChatRepository } from "./chat-repository.js";
import { PostgresChatModerationRepository } from "./chat-moderation-repository.js";
import { RedisSlidingWindowRateLimiter } from "./chat-rate-limiter.js";
import { createOriginAllowlist } from "./cors.js";
import {
  createGroqFallbackProvider,
  createLLMProvider,
  type LLMProvider,
} from "./llm-provider.js";
import { LLMRequestCoordinator } from "./llm-request-coordinator.js";
import { CommentaryService } from "./commentary-service.js";
import { InningsSummaryService } from "./innings-summary-service.js";
import {
  BallSimulator,
  DEFAULT_SIMULATION_INTERVAL_MS,
  MAX_SIMULATION_INTERVAL_MS,
  MIN_SIMULATION_INTERVAL_MS,
} from "./ball-simulator.js";
import { PostgresMatchRepository } from "./match-repository.js";
import { PostgresPredictionRepository } from "./prediction-repository.js";
import { WebSocketHub } from "./websocket-hub.js";
import { RedisSimulationLock } from "./redis-simulation-lock.js";
import { PostgresPushSubscriptionRepository } from "./push-repository.js";
import { WebPushService } from "./push-service.js";

const port = Number(process.env.PORT ?? process.env.API_PORT ?? 3000);
const jwtSecret = process.env.JWT_SECRET;
const redisUrl = process.env.REDIS_URL;
const simulationIntervalMs = Number(
  process.env.SIMULATION_INTERVAL_MS ?? DEFAULT_SIMULATION_INTERVAL_MS,
);
const llmTimeoutMs = Number(
  process.env.LLM_TIMEOUT_MS ?? CHAT_MODERATION_TIMEOUT_MS,
);
const instanceId = process.env.INSTANCE_ID ?? randomUUID();
const llmProviderName = process.env.LLM_PROVIDER ?? "mock";
const hasSelectedLlmKey =
  llmProviderName === "gemini"
    ? Boolean(
        process.env.GEMINI_API_KEY?.trim() || process.env.LLM_API_KEY?.trim(),
      )
    : llmProviderName === "groq"
      ? Boolean(
          process.env.GROQ_API_KEY?.trim() || process.env.LLM_API_KEY?.trim(),
        )
      : false;

if (!hasSelectedLlmKey) {
  console.warn(
    "No real LLM key configured; only the keyword layer is available for moderation.",
  );
}
assertModerationProviderAllowed(process.env.NODE_ENV, llmProviderName);
if (!["mock", "gemini", "groq"].includes(llmProviderName)) {
  throw new Error(`Unsupported LLM_PROVIDER: ${llmProviderName}`);
}

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must be configured");
}
if (!jwtSecret || jwtSecret.length < 32) {
  throw new Error("JWT_SECRET must be configured with at least 32 characters");
}
if (!redisUrl) {
  throw new Error("REDIS_URL must be configured");
}
if (
  !Number.isInteger(simulationIntervalMs) ||
  simulationIntervalMs < MIN_SIMULATION_INTERVAL_MS ||
  simulationIntervalMs > MAX_SIMULATION_INTERVAL_MS
) {
  throw new Error(
    `SIMULATION_INTERVAL_MS must be between ${MIN_SIMULATION_INTERVAL_MS} and ${MAX_SIMULATION_INTERVAL_MS} ms`,
  );
}
if (!Number.isSafeInteger(llmTimeoutMs) || llmTimeoutMs < 1) {
  throw new Error("LLM_TIMEOUT_MS must be a positive integer");
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const redisPublisher = new Redis(redisUrl);
const redisSubscriber = redisPublisher.duplicate();
const matchRepository = new PostgresMatchRepository(pool);
const pushSubscriptionRepository = new PostgresPushSubscriptionRepository(pool);
const pushService = new WebPushService(pushSubscriptionRepository, {
  publicKey: process.env.VAPID_PUBLIC_KEY,
  privateKey: process.env.VAPID_PRIVATE_KEY,
  subject: process.env.VAPID_SUBJECT,
});
const predictionRepository = new PostgresPredictionRepository(pool);
const chatRepository = new PostgresChatRepository(pool);
const moderationRepository = new PostgresChatModerationRepository(pool);
const unavailableProvider: LLMProvider = {
  classify: async () => {
    throw new Error("No LLM moderation key is configured");
  },
  generate: async () => {
    throw new Error("No LLM provider key is configured");
  },
};
const primaryProvider = hasSelectedLlmKey
  ? createLLMProvider(llmProviderName)
  : llmProviderName === "mock"
    ? createLLMProvider("mock")
    : unavailableProvider;
const llmProvider = new LLMRequestCoordinator(primaryProvider, {
  fallbackProvider: createGroqFallbackProvider(),
  primaryName: llmProviderName,
  fallbackName: "Groq",
});
configureModerationLayer(hasSelectedLlmKey, llmProviderName);
const commentaryService = new CommentaryService(
  llmProvider,
  matchRepository,
  redisPublisher,
);
const inningsSummaryService = new InningsSummaryService(
  llmProvider,
  matchRepository,
  redisPublisher,
);
const simulator = new BallSimulator(
  matchRepository,
  redisPublisher,
  "demo",
  simulationIntervalMs,
  Math.random,
  predictionRepository,
  commentaryService,
  inningsSummaryService,
  new RedisSimulationLock(redisPublisher, "demo", instanceId),
  undefined,
  pushService,
);
const allowedOrigins = createOriginAllowlist();
const websocketHub = new WebSocketHub(
  matchRepository,
  redisSubscriber,
  undefined,
  allowedOrigins,
);
const app = createApp({
  authRepository: new PostgresAuthRepository(pool),
  matchRepository,
  predictionRepository,
  jwtSecret,
  simulator,
  chat: {
    repository: chatRepository,
    rateLimiter: new RedisSlidingWindowRateLimiter(redisPublisher),
    provider: llmProvider,
    moderationProvider: hasSelectedLlmKey ? llmProvider : null,
    moderationRepository,
    providerName: llmProviderName,
    publisher: redisPublisher,
    moderationTimeoutMs: llmTimeoutMs,
  },
  push: {
    repository: pushSubscriptionRepository,
    service: pushService,
    matchRepository,
    rateLimiter: new RedisSlidingWindowRateLimiter(
      redisPublisher,
      30,
      60_000,
      "push:rate",
    ),
  },
  allowedOrigins,
  metrics: {
    instanceId,
    getClientMetrics: () => websocketHub.getClientMetrics(),
    isSimulatorLeader: () => simulator.isLeader,
  },
});
const server = createServer(app);

const start = async () => {
  await simulator.initialize();
  await websocketHub.start(server);
  server.listen(port, "0.0.0.0", () => {
    console.log(`API listening on 0.0.0.0:${port}`);
  });
};

const stop = async () => {
  await simulator.close();
  await websocketHub.close();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await Promise.all([
    pool.end(),
    redisPublisher.quit(),
    redisSubscriber.quit(),
  ]);
};

process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());

void start().catch((error: unknown) => {
  console.error("API startup failed", error);
  process.exitCode = 1;
});
