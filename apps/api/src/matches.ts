import { Router } from "express";
import { z } from "zod";
import { authenticate, requireRole } from "./auth.js";
import type { MatchRepository } from "./match-repository.js";
import {
  PredictionConflictError,
  type PredictionRepository,
} from "./prediction-repository.js";
import { ScorecardService } from "./scorecard-service.js";

export interface SimulationController {
  start(): Promise<{ is_running: boolean; interval_ms: number }>;
  stop(): Promise<{ is_running: boolean; interval_ms: number }>;
  setSpeed(
    intervalMs: number,
  ): Promise<{ is_running: boolean; interval_ms: number }>;
}

const sinceSchema = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .refine(Number.isSafeInteger);

const simulationCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("stop") }),
  z.object({
    action: z.literal("speed"),
    intervalMs: z.number().int().min(250).max(60000),
  }),
]);

const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(0),
  bucket: z.enum(["0-5", "6-10", "11+"]),
});

export const createMatchesRouter = (
  repository: MatchRepository,
  predictionRepository: PredictionRepository,
  jwtSecret: string,
  simulator?: SimulationController,
  scorecardService = new ScorecardService(),
) => {
  const router = Router();

  router.get("/", async (_request, response, next) => {
    try {
      response.json({ matches: await repository.listMatches() });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/:id/simulate",
    authenticate(jwtSecret),
    requireRole("admin"),
    async (request, response, next) => {
      const parsed = simulationCommandSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(400).json({ error: "Invalid simulation command" });
        return;
      }
      if (request.params.id !== "demo") {
        response.status(404).json({ error: "Match not found" });
        return;
      }
      if (!simulator) {
        response.status(503).json({ error: "Simulation is unavailable" });
        return;
      }
      try {
        const simulation =
          parsed.data.action === "start"
            ? await simulator.start()
            : parsed.data.action === "stop"
              ? await simulator.stop()
              : await simulator.setSpeed(parsed.data.intervalMs);
        response.json({ simulation });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get("/:id/balls", async (request, response, next) => {
    const parsedSince = sinceSchema.safeParse(request.query.since ?? "0");
    if (!parsedSince.success) {
      response
        .status(400)
        .json({ error: "since must be a non-negative integer" });
      return;
    }
    try {
      const match = await repository.getMatchById(request.params.id);
      if (!match) {
        response.status(404).json({ error: "Match not found" });
        return;
      }
      response.json({
        balls: await repository.getBalls(match.id, parsedSince.data),
      });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id/scorecard", async (request, response, next) => {
    try {
      const match = await repository.getMatchById(request.params.id);
      if (!match) {
        response.status(404).json({ error: "Match not found" });
        return;
      }
      const balls = await repository.getCurrentCycleBalls(match.id);
      response.json(scorecardService.build(match, balls));
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/:id/predictions",
    authenticate(jwtSecret),
    async (request, response, next) => {
      const parsed = predictionSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(400).json({ error: "Invalid prediction" });
        return;
      }
      try {
        const matchId = request.params.id;
        if (typeof matchId !== "string") {
          response.status(400).json({ error: "Invalid match id" });
          return;
        }
        const match = await repository.getMatchById(matchId);
        if (!match) {
          response.status(404).json({ error: "Match not found" });
          return;
        }
        const prediction = await predictionRepository.createPrediction({
          ...parsed.data,
          match_id: match.id,
          user_id: request.authUser!.id,
        });
        response.status(201).json({ prediction });
      } catch (error) {
        if (error instanceof PredictionConflictError) {
          response.status(409).json({ error: error.message });
          return;
        }
        next(error);
      }
    },
  );

  router.get(
    "/:id/predictions",
    authenticate(jwtSecret),
    async (request, response, next) => {
      try {
        const matchId = request.params.id;
        if (typeof matchId !== "string") {
          response.status(400).json({ error: "Invalid match id" });
          return;
        }
        const match = await repository.getMatchById(matchId);
        if (!match) {
          response.status(404).json({ error: "Match not found" });
          return;
        }
        response.json({
          predictions: await predictionRepository.listPredictions(
            match.id,
            request.authUser!.id,
          ),
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get("/:id/leaderboard", async (request, response, next) => {
    try {
      const match = await repository.getMatchById(request.params.id);
      if (!match) {
        response.status(404).json({ error: "Match not found" });
        return;
      }
      response.json({
        leaderboard: await predictionRepository.getLeaderboard(match.id),
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
};
