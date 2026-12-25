import { createServer } from "node:http";
import { Redis } from "ioredis";
import { Pool } from "pg";
import { createApp } from "./app.js";
import { PostgresAuthRepository } from "./auth-repository.js";
import {
  BallSimulator,
  DEFAULT_SIMULATION_INTERVAL_MS,
  MAX_SIMULATION_INTERVAL_MS,
  MIN_SIMULATION_INTERVAL_MS,
} from "./ball-simulator.js";
import { PostgresMatchRepository } from "./match-repository.js";
import { PostgresPredictionRepository } from "./prediction-repository.js";
import { WebSocketHub } from "./websocket-hub.js";

const port = Number(process.env.API_PORT ?? 3000);
const jwtSecret = process.env.JWT_SECRET;
const redisUrl = process.env.REDIS_URL;
const simulationIntervalMs = Number(
  process.env.SIMULATION_INTERVAL_MS ?? DEFAULT_SIMULATION_INTERVAL_MS,
);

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
    `SIMULATION_INTERVAL_MS must be between ${MIN_SIMULATION_INTERVAL_MS} and ${MAX_SIMULATION_INTERVAL_MS}`,
  );
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const redisPublisher = new Redis(redisUrl);
const redisSubscriber = redisPublisher.duplicate();
const matchRepository = new PostgresMatchRepository(pool);
const predictionRepository = new PostgresPredictionRepository(pool);
const simulator = new BallSimulator(
  matchRepository,
  redisPublisher,
  "demo",
  simulationIntervalMs,
  Math.random,
  predictionRepository,
);
const websocketHub = new WebSocketHub(matchRepository, redisSubscriber);
const app = createApp({
  authRepository: new PostgresAuthRepository(pool),
  matchRepository,
  predictionRepository,
  jwtSecret,
  simulator,
});
const server = createServer(app);

const start = async () => {
  await simulator.initialize();
  await websocketHub.start(server);
  server.listen(port, () => {
    console.log(`API listening on port ${port}`);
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
