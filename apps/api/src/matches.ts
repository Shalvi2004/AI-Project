import { Router } from "express";
import { z } from "zod";
import { authenticate, requireRole } from "./auth.js";
import { moderateMessage } from "./chat-moderation.js";
import type { ChatModerationRepository } from "./chat-moderation-repository.js";
import { AskService } from "./ask-service.js";
import type { ChatRepository } from "./chat-repository.js";
import type { ChatRateLimiter } from "./chat-rate-limiter.js";
import type { LLMProvider } from "./llm-provider.js";
import type { MatchRepository } from "./match-repository.js";
import {
  PredictionConflictError,
  type PredictionRepository,
} from "./prediction-repository.js";
import { ScorecardService } from "./scorecard-service.js";
import type { SimulatorMetrics } from "./ball-simulator.js";

export interface SimulationController {
  start(): Promise<{ is_running: boolean; interval_ms: number }>;
  stop(): Promise<{ is_running: boolean; interval_ms: number }>;
  setSpeed(
    intervalMs: number,
  ): Promise<{ is_running: boolean; interval_ms: number }>;
  getMetrics?(): Promise<SimulatorMetrics>;
}

export interface ChatPublisher {
  publish(channel: string, message: string): Promise<unknown>;
}

export interface ChatDependencies {
  repository: ChatRepository;
  rateLimiter: ChatRateLimiter;
  provider: LLMProvider;
  moderationProvider?: LLMProvider | null;
  publisher: ChatPublisher;
  moderationRepository?: ChatModerationRepository;
  providerName?: string;
  moderationTimeoutMs?: number;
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
    intervalMs: z.number().int().min(250).max(3000),
  }),
]);
const simulationSpeedRangeError =
  "Delivery interval must be between 0.25 and 3 seconds (250-3000 ms).";

const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(0),
  bucket: z.enum(["0-5", "6-10", "11+"]),
});

const chatSchema = z.object({
  text: z.string().trim().min(1).max(1000),
});
const askSchema = z.object({
  question: z.string().trim().min(1).max(1000),
});

export const createMatchesRouter = (
  repository: MatchRepository,
  predictionRepository: PredictionRepository,
  jwtSecret: string,
  simulator?: SimulationController,
  scorecardService = new ScorecardService(),
  chat?: ChatDependencies,
) => {
  const router = Router();
  const askService = chat
    ? new AskService(repository, chat.provider)
    : undefined;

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
        const body = request.body;
        if (
          typeof body === "object" &&
          body !== null &&
          "action" in body &&
          body.action === "speed" &&
          "intervalMs" in body &&
          typeof body.intervalMs === "number"
        ) {
          response.status(422).json({ error: simulationSpeedRangeError });
          return;
        }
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

  router.post("/:id/ask", async (request, response, next) => {
    const parsed = askSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: "Invalid match question" });
      return;
    }
    if (!askService) {
      response.status(503).json({ error: "Match questions are unavailable" });
      return;
    }
    try {
      const match = await repository.getMatchById(request.params.id);
      if (!match) {
        response.status(404).json({ error: "Match not found" });
        return;
      }
      response.json(await askService.answer(match.id, parsed.data.question));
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

  router.post(
    "/:id/chat",
    authenticate(jwtSecret),
    async (request, response, next) => {
      if (!chat) {
        response.status(503).json({ error: "Chat is unavailable" });
        return;
      }
      try {
        const userId = request.authUser!.id;
        const rateLimit = await chat.rateLimiter.consume(userId);
        const mute = await chat.moderationRepository?.getActiveMute(userId);
        if (mute) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((mute.mutedUntil.getTime() - Date.now()) / 1000),
          );
          response.set("Retry-After", String(retryAfterSeconds));
          response.status(429).json({
            error: "chat_muted",
            message:
              "Chat is muted for 5 minutes after repeated blocked messages.",
          });
          return;
        }
        if (!rateLimit.allowed) {
          response.set("Retry-After", String(rateLimit.retryAfterSeconds ?? 1));
          response.status(429).json({ error: "Too many chat messages" });
          return;
        }
        const parsed = chatSchema.safeParse(request.body);
        if (!parsed.success) {
          response.status(400).json({ error: "Invalid chat message" });
          return;
        }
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

        const moderation = await moderateMessage(
          parsed.data.text,
          chat.moderationProvider === null
            ? undefined
            : (chat.moderationProvider ?? chat.provider),
          {
            userId,
            eventWriter: chat.moderationRepository,
            providerName: chat.providerName,
            timeoutMs: chat.moderationTimeoutMs,
          },
        );
        if (moderation.abusive) {
          response.status(422).json({
            error: "message_blocked",
            reason: moderation.reason || "Message violates chat guidelines.",
          });
          return;
        }

        const record = await chat.repository.createMessage({
          match_id: match.id,
          user_id: request.authUser!.id,
          text: parsed.data.text,
        });
        const message = {
          type: "chat" as const,
          ...record,
          created_at: record.created_at.toISOString(),
        };
        await chat.publisher.publish(
          `match:${match.id}`,
          JSON.stringify(message),
        );
        response.status(201).json({ message });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get("/:id/chat", async (request, response, next) => {
    if (!chat) {
      response.status(503).json({ error: "Chat is unavailable" });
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
      const messages = await chat.repository.listMessages(match.id, 100);
      response.json({ messages });
    } catch (error) {
      next(error);
    }
  });

  return router;
};
