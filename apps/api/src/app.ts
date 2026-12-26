import express from "express";
import { randomUUID } from "node:crypto";
import { createCorsMiddleware, createOriginAllowlist } from "./cors.js";
import { createAuthRouter, type AuthRepository } from "./auth.js";
import {
  createMatchesRouter,
  type ChatDependencies,
  type SimulationController,
} from "./matches.js";
import type { MatchRepository } from "./match-repository.js";
import type { PredictionRepository } from "./prediction-repository.js";
import { createPushRouter, type PushDependencies } from "./push.js";
import { getModerationMetrics } from "./chat-moderation.js";

export const createApp = (options: {
  authRepository: AuthRepository;
  matchRepository: MatchRepository;
  predictionRepository: PredictionRepository;
  jwtSecret: string;
  simulator?: SimulationController;
  chat: ChatDependencies;
  push?: PushDependencies;
  allowedOrigins?: ReadonlySet<string>;
  metrics?: {
    instanceId: string;
    getClientMetrics: () => {
      connectedClients: number;
      clientsPerMatch: Record<string, number>;
    };
    isSimulatorLeader: () => boolean;
  };
}) => {
  const app = express();
  const instanceId = options.metrics?.instanceId ?? randomUUID();

  app.use(
    createCorsMiddleware(options.allowedOrigins ?? createOriginAllowlist()),
  );
  app.use(express.json());

  app.get("/api/health", (_request, response) => {
    response.json({ status: "ok" });
  });

  app.get("/api/metrics", async (_request, response, next) => {
    try {
      const moderation = getModerationMetrics();
      const moderationCounts =
        (await options.chat.moderationRepository?.getMetrics()) ?? {
          blockedCount: moderation.blockedCount,
          skippedCheckCount: moderation.skippedCheckCount,
        };
      response.json({
        instanceId,
        ...(options.metrics?.getClientMetrics() ?? {
          connectedClients: 0,
          clientsPerMatch: {},
        }),
        isSimulatorLeader: options.metrics?.isSimulatorLeader() ?? false,
        simulator: (await options.simulator?.getMetrics?.()) ?? null,
        moderation: { ...moderation, ...moderationCounts },
        uptime: process.uptime(),
      });
    } catch (error) {
      next(error);
    }
  });

  app.use(
    "/api/auth",
    createAuthRouter(options.authRepository, options.jwtSecret),
  );

  if (options.push) {
    app.use("/api/push", createPushRouter(options.push, options.jwtSecret));
  }

  app.use(
    "/api/matches",
    createMatchesRouter(
      options.matchRepository,
      options.predictionRepository,
      options.jwtSecret,
      options.simulator,
      undefined,
      options.chat,
    ),
  );

  app.use(
    (
      error: unknown,
      _request: express.Request,
      response: express.Response,
      _next: express.NextFunction,
    ) => {
      void _next;
      console.error("Unhandled API error", error);
      response.status(500).json({ error: "Internal server error" });
    },
  );

  return app;
};
