import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { optionalAuthenticate } from "./auth.js";
import type { ChatRateLimiter } from "./chat-rate-limiter.js";
import type { MatchRepository } from "./match-repository.js";
import type { PushSubscriptionRepository } from "./push-repository.js";
import type { WebPushService } from "./push-service.js";

export interface PushDependencies {
  repository: PushSubscriptionRepository;
  service: Pick<WebPushService, "enabled" | "publicKey">;
  rateLimiter: ChatRateLimiter;
  matchRepository: Pick<MatchRepository, "getMatchById">;
}

const subscriptionSchema = z.object({
  endpoint: z
    .string()
    .url()
    .max(2048)
    .refine((endpoint) => {
      try {
        return new URL(endpoint).protocol === "https:";
      } catch {
        return false;
      }
    }),
  keys: z.object({
    p256dh: z.string().min(1).max(512),
    auth: z.string().min(1).max(512),
  }),
});

const subscribeSchema = z.object({
  subscription: subscriptionSchema,
  matchId: z.string().trim().min(1).max(100),
});

const unsubscribeSchema = z.object({
  endpoint: z.string().url().max(2048),
});

export const createPushRouter = (
  dependencies: PushDependencies,
  jwtSecret: string,
) => {
  const router = Router();
  const rateLimit: RequestHandler = (request, response, next) => {
    void dependencies.rateLimiter
      .consume(request.ip ?? "unknown")
      .then((result) => {
        if (result.allowed) {
          next();
          return;
        }
        response.set("Retry-After", String(result.retryAfterSeconds ?? 1));
        response.status(429).json({ error: "Too many push requests" });
      })
      .catch(next);
  };

  router.get("/public-key", rateLimit, async (_request, response, next) => {
    try {
      if (!dependencies.service.enabled || !dependencies.service.publicKey) {
        response.status(503).json({ error: "Web Push is unavailable" });
        return;
      }
      response.json({ publicKey: dependencies.service.publicKey });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/subscribe",
    rateLimit,
    optionalAuthenticate(jwtSecret),
    async (request, response, next) => {
      try {
        if (!dependencies.service.enabled) {
          response.status(503).json({ error: "Web Push is unavailable" });
          return;
        }
        const parsed = subscribeSchema.safeParse(request.body);
        if (!parsed.success) {
          response.status(400).json({ error: "Invalid push subscription" });
          return;
        }
        const match = await dependencies.matchRepository.getMatchById(
          parsed.data.matchId,
        );
        if (!match) {
          response.status(404).json({ error: "Match not found" });
          return;
        }
        await dependencies.repository.upsertSubscription({
          user_id: request.authUser?.id ?? null,
          match_id: match.id,
          endpoint: parsed.data.subscription.endpoint,
          p256dh: parsed.data.subscription.keys.p256dh,
          auth: parsed.data.subscription.keys.auth,
          user_agent: request.get("user-agent") ?? null,
        });
        response.status(201).json({ subscribed: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post("/unsubscribe", rateLimit, async (request, response, next) => {
    try {
      const parsed = unsubscribeSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(400).json({ error: "Invalid push endpoint" });
        return;
      }
      await dependencies.repository.deleteSubscription(parsed.data.endpoint);
      response.json({ unsubscribed: true });
    } catch (error) {
      next(error);
    }
  });

  return router;
};
