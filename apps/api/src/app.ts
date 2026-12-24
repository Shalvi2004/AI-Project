import express from "express";
import { createAuthRouter, type AuthRepository } from "./auth.js";

export const createApp = (options: {
  authRepository: AuthRepository;
  jwtSecret: string;
}) => {
  const app = express();

  app.use(express.json());

  app.get("/api/health", (_request, response) => {
    response.json({ status: "ok" });
  });

  app.use(
    "/api/auth",
    createAuthRouter(options.authRepository, options.jwtSecret),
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
