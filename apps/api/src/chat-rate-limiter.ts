import { randomUUID } from "node:crypto";

export interface ChatRateLimitResult {
  allowed: boolean;
  retryAfterSeconds?: number;
}

export interface ChatRateLimiter {
  consume(userId: string): Promise<ChatRateLimitResult>;
}

interface RedisEvaluator {
  eval(
    script: string,
    numberOfKeys: number,
    ...arguments_: (string | number)[]
  ): Promise<unknown>;
}

const slidingWindowScript = `
local time = redis.call("TIME")
local now = (tonumber(time[1]) * 1000) + math.floor(tonumber(time[2]) / 1000)
local windowMs = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", now - windowMs)
local count = redis.call("ZCARD", KEYS[1])
if count >= limit then
  local oldest = redis.call("ZRANGE", KEYS[1], 0, 0, "WITHSCORES")
  local retryAfter = math.ceil((tonumber(oldest[2]) + windowMs - now) / 1000)
  return {0, math.max(1, retryAfter)}
end
redis.call("ZADD", KEYS[1], now, ARGV[3])
redis.call("PEXPIRE", KEYS[1], windowMs)
return {1, 0}
`;

export class RedisSlidingWindowRateLimiter implements ChatRateLimiter {
  constructor(
    private readonly redis: RedisEvaluator,
    private readonly limit = 5,
    private readonly windowMs = 10_000,
    private readonly keyPrefix = "chat:rate",
  ) {}

  async consume(userId: string): Promise<ChatRateLimitResult> {
    const result: unknown = await this.redis.eval(
      slidingWindowScript,
      1,
      `${this.keyPrefix}:${userId}`,
      this.windowMs,
      this.limit,
      randomUUID(),
    );
    if (
      !Array.isArray(result) ||
      result.length !== 2 ||
      (result[0] !== 0 && result[0] !== 1) ||
      typeof result[1] !== "number"
    ) {
      throw new Error("Redis returned an invalid chat rate-limit result");
    }
    return result[0] === 1
      ? { allowed: true }
      : { allowed: false, retryAfterSeconds: result[1] };
  }
}
