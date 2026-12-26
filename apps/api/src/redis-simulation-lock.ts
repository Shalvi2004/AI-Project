import type { SimulationLeaderLock } from "./ball-simulator.js";

const DEFAULT_LEASE_MS = 10000;
const RENEW_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";
const RELEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

export interface RedisSimulationLockClient {
  get(key: string): Promise<string | null>;
  set(
    key: string,
    value: string,
    expiryMode: "PX",
    milliseconds: number,
    existenceMode: "NX",
  ): Promise<"OK" | null>;
  eval(
    script: string,
    numberOfKeys: number,
    ...args: Array<string | number>
  ): Promise<unknown>;
}

export class RedisSimulationLock implements SimulationLeaderLock {
  private readonly key: string;
  private readonly watchdogExitKey: string;

  constructor(
    private readonly redis: RedisSimulationLockClient,
    matchId: string,
    readonly instanceId: string,
    readonly leaseMs = DEFAULT_LEASE_MS,
  ) {
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 3) {
      throw new Error(
        "Simulation lock lease must be an integer of at least 3 ms",
      );
    }
    this.key = `simulation:leader:${matchId}`;
    this.watchdogExitKey = `simulation:watchdog-exit:${matchId}`;
  }

  async tryAcquire(): Promise<boolean> {
    const result = await this.redis.set(
      this.key,
      this.instanceId,
      "PX",
      this.leaseMs,
      "NX",
    );
    return result === "OK";
  }

  async renew(): Promise<boolean> {
    const result = await this.redis.eval(
      RENEW_SCRIPT,
      1,
      this.key,
      this.instanceId,
      String(this.leaseMs),
    );
    return result === 1;
  }

  async release(): Promise<void> {
    await this.redis.eval(RELEASE_SCRIPT, 1, this.key, this.instanceId);
  }

  async tryAcquireWatchdogExitPermit(cooldownMs: number): Promise<boolean> {
    const result = await this.redis.set(
      this.watchdogExitKey,
      this.instanceId,
      "PX",
      cooldownMs,
      "NX",
    );
    return result === "OK";
  }

  async getLeaderInstanceId(): Promise<string | undefined> {
    return (await this.redis.get(this.key)) ?? undefined;
  }
}
