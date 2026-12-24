import { Router } from "express";
import { z } from "zod";
import type { MatchRepository } from "./match-repository.js";
import { ScorecardService } from "./scorecard-service.js";

const sinceSchema = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .refine(Number.isSafeInteger);

export const createMatchesRouter = (
  repository: MatchRepository,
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
      const balls = await repository.getBalls(match.id, 0);
      response.json(scorecardService.build(match, balls));
    } catch (error) {
      next(error);
    }
  });

  return router;
};
