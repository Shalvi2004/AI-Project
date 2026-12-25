import express from "express";
import { createCorsMiddleware, createOriginAllowlist } from "./cors.js";
import { createAuthRouter, type AuthRepository } from "./auth.js";
import {
  createMatchesRouter,
  type ChatDependencies,
  type SimulationController,
} from "./matches.js";
import type { MatchRepository } from "./match-repository.js";
import type { PredictionRepository } from "./prediction-repository.js";

export const createApp = (options: {
  authRepository: AuthRepository;
  matchRepository: MatchRepository;
  predictionRepository: PredictionRepository;
  jwtSecret: string;
  simulator?: SimulationController;
  chat: ChatDependencies;
  allowedOrigins?: ReadonlySet<string>;
}) => {
  const app = express();

  app.use(
    createCorsMiddleware(options.allowedOrigins ?? createOriginAllowlist()),
  );
  app.use(express.json());

  app.get("/api/health", (_request, response) => {
    response.json({ status: "ok" });
  });

  app.use(
    "/api/auth",
    createAuthRouter(options.authRepository, options.jwtSecret),
  );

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
