import { afterEach, describe, expect, it, vi } from "vitest";
import { BallSimulator, type BallPublisher } from "./ball-simulator.js";
import { CommentaryService } from "./commentary-service.js";
import { InningsSummaryService } from "./innings-summary-service.js";
import { MockProvider } from "./llm-provider.js";
import {
  RedisSimulationLock,
  type RedisSimulationLockClient,
} from "./redis-simulation-lock.js";
import type {
  InningsSummaryRecord,
  InningsSummaryRepository,
  MatchRecord,
  MatchRepository,
  NewBall,
  SimulationState,
  SimulationStateRepository,
} from "./match-repository.js";
import type { ScorecardBall } from "./scorecard-service.js";

const match: MatchRecord = {
  id: "demo",
  home_team: "A",
  away_team: "B",
  format: "T20",
  status: "live",
  created_at: new Date("2026-01-01T00:00:00Z"),
  updated_at: new Date("2026-01-01T00:00:00Z"),
};

class MemoryMatchRepository
  implements MatchRepository, SimulationStateRepository
{
  readonly balls: ScorecardBall[] = [];
  readonly commentaries = new Map<number, string>();
  state: SimulationState = {
    match_id: "demo",
    is_running: true,
    interval_ms: 3000,
    cycle_start_seq: 1,
    speed_reverts_at: null,
  };

  async listMatches() {
    return [match];
  }

  async getMatchById(id: string) {
    return id === "demo" ? match : undefined;
  }

  async getBalls(_matchId: string, since: number) {
    return this.balls.filter((ball) => ball.seq > since);
  }

  async getLatestBall() {
    return this.balls[this.balls.length - 1];
  }

  async getCurrentCycleBalls() {
    return this.balls.filter((ball) => ball.seq >= this.state.cycle_start_seq);
  }

  async appendBall(_matchId: string, ball: NewBall) {
    const extraType = ball.extra_type?.replace(/[-\s]/g, "_");
    const stored: ScorecardBall = {
      ...ball,
      seq: this.balls.length + 1,
      createdAt: Date.now(),
      is_legal: extraType !== "wide" && extraType !== "no_ball",
    };
    this.balls.push(stored);
    return stored;
  }

  async updateBallCommentary(
    _matchId: string,
    seq: number,
    commentary: string,
  ) {
    this.commentaries.set(seq, commentary);
  }

  async ensureSimulationState(_matchId: string, intervalMs: number) {
    this.state.interval_ms = this.state.interval_ms || intervalMs;
    return this.state;
  }

  async getSimulationState() {
    return this.state;
  }

  async updateSimulationState(state: SimulationState) {
    this.state = state;
  }

  async revertExpiredSimulationSpeed(
    _matchId: string,
    defaultIntervalMs: number,
  ) {
    if (
      this.state.speed_reverts_at &&
      this.state.speed_reverts_at.getTime() <= Date.now()
    ) {
      this.state = {
        ...this.state,
        interval_ms: defaultIntervalMs,
        speed_reverts_at: null,
      };
    }
  }

  async tryAcquireSimulationLock() {
    return async () => undefined;
  }
}

class MemoryRedis implements RedisSimulationLockClient {
  private readonly entries = new Map<
    string,
    { value: string; expiresAt: number }
  >();

  async get(key: string) {
    const entry = this.entries.get(key);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(
    key: string,
    value: string,
    _expiryMode: "PX",
    milliseconds: number,
    existenceMode: "NX",
  ): Promise<"OK" | null> {
    const entry = this.entries.get(key);
    if (entry && entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
    }
    if (existenceMode === "NX" && this.entries.has(key)) return null;
    this.entries.set(key, { value, expiresAt: Date.now() + milliseconds });
    return "OK";
  }

  async eval(
    script: string,
    _numberOfKeys: number,
    key: string | number,
    owner: string | number,
    milliseconds?: string | number,
  ): Promise<number> {
    const redisKey = String(key);
    const entry = this.entries.get(redisKey);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.entries.delete(redisKey);
      return 0;
    }
    if (entry.value !== owner) return 0;
    if (script.includes("pexpire")) {
      entry.expiresAt = Date.now() + Number(milliseconds);
      return 1;
    }
    if (script.includes("del")) {
      this.entries.delete(redisKey);
      return 1;
    }
    throw new Error("Unexpected Redis lock script");
  }
}

describe("BallSimulator", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts running after a previously paused state is loaded", async () => {
    const repository = new MemoryMatchRepository();
    repository.state.is_running = false;
    repository.state.interval_ms = 1000;
    repository.state.speed_reverts_at = new Date(Date.now() + 1000);
    const simulator = new BallSimulator(repository, {
      publish: async () => undefined,
    });

    await simulator.initialize();
    try {
      expect(repository.state.is_running).toBe(true);
      expect(repository.state.interval_ms).toBe(3000);
      expect(repository.state.speed_reverts_at).toBeNull();
      expect((await simulator.getState()).is_running).toBe(true);
    } finally {
      await simulator.close();
    }
  });

  it("reverts a temporary speed change after ten minutes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const repository = new MemoryMatchRepository();
    const simulator = new BallSimulator(repository, {
      publish: async () => undefined,
    });
    await simulator.initialize();
    try {
      await simulator.setSpeed(250);
      expect(repository.state.interval_ms).toBe(250);
      expect(repository.state.speed_reverts_at).toEqual(
        new Date("2026-01-01T00:10:00Z"),
      );

      vi.setSystemTime(new Date("2026-01-01T00:10:00Z"));
      expect((await simulator.getState()).interval_ms).toBe(3000);
      expect(repository.state.speed_reverts_at).toBeNull();
    } finally {
      await simulator.close();
    }
  });

  it("elects one Redis leader and transfers leadership after shutdown", async () => {
    const repository = new MemoryMatchRepository();
    const redis = new MemoryRedis();
    const publisher: BallPublisher = { publish: async () => undefined };
    const leader = new BallSimulator(
      repository,
      publisher,
      "demo",
      3000,
      Math.random,
      undefined,
      undefined,
      undefined,
      new RedisSimulationLock(redis, "demo", "api1", 300),
    );
    const contender = new BallSimulator(
      repository,
      publisher,
      "demo",
      3000,
      Math.random,
      undefined,
      undefined,
      undefined,
      new RedisSimulationLock(redis, "demo", "api2", 300),
    );

    try {
      await Promise.all([leader.initialize(), contender.initialize()]);
      expect(
        [leader.isLeader, contender.isLeader].filter(Boolean),
      ).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect(
        [leader.isLeader, contender.isLeader].filter(Boolean),
      ).toHaveLength(1);

      const nonLeader = leader.isLeader ? contender : leader;
      await nonLeader.tickNow();
      expect(repository.balls).toHaveLength(0);

      await (leader.isLeader ? leader : contender).close();
      const takeoverDeadline = Date.now() + 300;
      while (!nonLeader.isLeader && Date.now() < takeoverDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(nonLeader.isLeader).toBe(true);
      expect(
        [leader.isLeader, contender.isLeader].filter(Boolean),
      ).toHaveLength(1);
      const tickDeadline = Date.now() + 300;
      while (repository.balls.length === 0 && Date.now() < tickDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(repository.balls).toHaveLength(1);
    } finally {
      await Promise.all([leader.close(), contender.close()]);
    }
  });

  it("sends a wicket push only from the instance that created the ball", async () => {
    const repository = new MemoryMatchRepository();
    const redis = new MemoryRedis();
    const publisher: BallPublisher = { publish: async () => undefined };
    const leaderNotifier = { notifyWicket: vi.fn(async () => undefined) };
    const contenderNotifier = { notifyWicket: vi.fn(async () => undefined) };
    const leader = new BallSimulator(
      repository,
      publisher,
      "demo",
      3000,
      () => 0.94,
      undefined,
      undefined,
      undefined,
      new RedisSimulationLock(redis, "demo", "api1", 300),
      undefined,
      leaderNotifier,
    );
    const contender = new BallSimulator(
      repository,
      publisher,
      "demo",
      3000,
      () => 0.94,
      undefined,
      undefined,
      undefined,
      new RedisSimulationLock(redis, "demo", "api2", 300),
      undefined,
      contenderNotifier,
    );

    try {
      await Promise.all([leader.initialize(), contender.initialize()]);
      const creatingInstance = leader.isLeader ? leader : contender;
      await creatingInstance.tickNow();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(repository.balls[0]?.wicket_type).toBe("caught");
      expect(leaderNotifier.notifyWicket.mock.calls.length).toBe(
        leader.isLeader ? 1 : 0,
      );
      expect(contenderNotifier.notifyWicket.mock.calls.length).toBe(
        contender.isLeader ? 1 : 0,
      );
    } finally {
      await Promise.all([leader.close(), contender.close()]);
    }
  });

  it("exits a stalled leader only after grace and stall limits, releasing its lock", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const repository = new MemoryMatchRepository();
    repository.state.interval_ms = 3000;
    repository.getBalls = async () => new Promise(() => undefined);
    const redis = new MemoryRedis();
    const exitCodes: number[] = [];
    const simulator = new BallSimulator(
      repository,
      { publish: async () => undefined },
      "demo",
      3000,
      Math.random,
      undefined,
      undefined,
      undefined,
      new RedisSimulationLock(redis, "demo", "watchdog-test"),
      (code) => exitCodes.push(code),
    );

    await simulator.initialize();
    await vi.advanceTimersByTimeAsync(59000);
    expect(exitCodes).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);

    expect(exitCodes).toEqual([1]);
    expect(simulator.isLeader).toBe(false);
    expect(
      await new RedisSimulationLock(redis, "demo", "replacement").tryAcquire(),
    ).toBe(true);
  });

  it("limits watchdog exits across lock instances to one per cooldown", async () => {
    vi.useFakeTimers();
    const redis = new MemoryRedis();
    const first = new RedisSimulationLock(redis, "demo", "api1");
    const second = new RedisSimulationLock(redis, "demo", "api2");

    expect(await first.tryAcquireWatchdogExitPermit(120000)).toBe(true);
    expect(await second.tryAcquireWatchdogExitPermit(120000)).toBe(false);
    await vi.advanceTimersByTimeAsync(120001);
    expect(await second.tryAcquireWatchdogExitPermit(120000)).toBe(true);
  });

  it("progresses legal balls across overs and publishes only after persistence", async () => {
    const repository = new MemoryMatchRepository();
    const published: string[] = [];
    const publisher: BallPublisher = {
      publish: async (_channel, message) => {
        expect(repository.balls).not.toHaveLength(0);
        published.push(message);
      },
    };
    const simulator = new BallSimulator(
      repository,
      publisher,
      "demo",
      3000,
      () => 0.4,
    );
    await simulator.initialize();

    try {
      for (let tick = 0; tick < 7; tick += 1) {
        await simulator.tickNow();
      }
      expect(
        repository.balls.map(({ over, ball_in_over }) => [over, ball_in_over]),
      ).toEqual([
        [0, 1],
        [0, 2],
        [0, 3],
        [0, 4],
        [0, 5],
        [0, 6],
        [1, 1],
      ]);
      expect(published).toHaveLength(7);
      expect(JSON.parse(published[0])).toMatchObject({
        type: "ball",
        seq: 1,
        commentary: null,
        createdAt: expect.any(Number),
      });
    } finally {
      await simulator.close();
    }
  });

  it("broadcasts the ball without waiting for slow asynchronous commentary", async () => {
    const repository = new MemoryMatchRepository();
    const published: string[] = [];
    const commentary = new CommentaryService(
      new MockProvider("Late commentary", 100),
      repository,
      { publish: async (_channel, message) => void published.push(message) },
    );
    const simulator = new BallSimulator(
      repository,
      { publish: async (_channel, message) => void published.push(message) },
      "demo",
      3000,
      () => 0.8,
      undefined,
      commentary,
    );
    await simulator.initialize();

    try {
      await simulator.tickNow();
      expect(published.map((message) => JSON.parse(message).type)).toEqual([
        "ball",
      ]);
      expect(JSON.parse(published[0])).toHaveProperty("commentary", null);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(published.map((message) => JSON.parse(message).type)).toEqual([
        "ball",
        "commentary",
      ]);
      expect(repository.commentaries.get(1)).toBe("Late commentary");
    } finally {
      await simulator.close();
    }
  });

  it("scores a completed over and publishes a leaderboard update", async () => {
    const repository = new MemoryMatchRepository();
    const published: string[] = [];
    const simulator = new BallSimulator(
      repository,
      { publish: async (_channel, message) => void published.push(message) },
      "demo",
      3000,
      () => 0.4,
      {
        scoreCompletedOver: async (_matchId, innings, over) => {
          expect([innings, over]).toEqual([1, 0]);
          return true;
        },
      },
    );
    await simulator.initialize();

    try {
      for (let tick = 0; tick < 6; tick += 1) await simulator.tickNow();
      expect(published.map((message) => JSON.parse(message).type)).toEqual([
        "ball",
        "ball",
        "ball",
        "ball",
        "ball",
        "ball",
        "leaderboard",
      ]);
    } finally {
      await simulator.close();
    }
  });

  it("starts a fresh match cycle immediately after the second innings completes", async () => {
    const repository = new MemoryMatchRepository();
    repository.balls.push(
      ...Array.from({ length: 120 }, (_, index) => ({
        seq: index + 1,
        innings: 2,
        over: Math.floor(index / 6),
        ball_in_over: (index % 6) + 1,
        batter: "Batter",
        bowler: "Bowler",
        runs_bat: 0,
        extra_type: null,
        extra_runs: 0,
        is_legal: true,
        wicket_type: null,
        player_out: null,
      })),
    );
    let publishCount = 0;
    const simulator = new BallSimulator(
      repository,
      { publish: async () => void (publishCount += 1) },
      "demo",
    );
    await simulator.initialize();

    try {
      await simulator.tickNow();
      expect(repository.state.cycle_start_seq).toBe(121);
      expect(repository.balls).toHaveLength(121);
      expect(repository.balls[120]).toMatchObject({
        seq: 121,
        innings: 1,
        over: 0,
        ball_in_over: 1,
      });
      expect(publishCount).toBe(1);
    } finally {
      await simulator.close();
    }
  });

  it("summarizes and broadcasts an innings when its final ball is reached", async () => {
    const repository = new MemoryMatchRepository();
    repository.balls.push(
      ...Array.from({ length: 120 }, (_, index) => ({
        seq: index + 1,
        innings: 1,
        over: Math.floor(index / 6),
        ball_in_over: (index % 6) + 1,
        batter: "Batter",
        bowler: "Bowler",
        runs_bat: 0,
        extra_type: null,
        extra_runs: 0,
        is_legal: true,
        wicket_type: null,
        player_out: null,
      })),
    );
    const saved: InningsSummaryRecord[] = [];
    const published: string[] = [];
    let resolveSummary: () => void = () => undefined;
    const summaryPublished = new Promise<void>((resolve) => {
      resolveSummary = resolve;
    });
    const publisher: BallPublisher = {
      publish: async (_channel, message) => {
        published.push(message);
        if (JSON.parse(message).type === "innings_summary") {
          resolveSummary();
        }
      },
    };
    const summaryRepository: InningsSummaryRepository = {
      saveInningsSummary: async (_matchId, summary) => {
        saved.push(summary);
      },
    };
    const summaryService = new InningsSummaryService(
      new MockProvider(
        JSON.stringify({
          highlights: [
            "The scheduled innings is complete.",
            "Batting contributions are recorded.",
            "Bowling figures are recorded.",
          ],
        }),
      ),
      summaryRepository,
      publisher,
    );
    const simulator = new BallSimulator(
      repository,
      publisher,
      "demo",
      3000,
      () => 0.4,
      undefined,
      undefined,
      summaryService,
    );
    await simulator.initialize();

    try {
      await simulator.tickNow();
      await summaryPublished;
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({
        innings: 1,
        legal_balls: 120,
        highlights: [
          "The scheduled innings is complete.",
          "Batting contributions are recorded.",
          "Bowling figures are recorded.",
        ],
      });
      expect(published.map((message) => JSON.parse(message).type)).toContain(
        "innings_summary",
      );
    } finally {
      await simulator.close();
    }
  });

  it("resumes its innings and over position from persisted deliveries", async () => {
    const repository = new MemoryMatchRepository();
    const publisher: BallPublisher = { publish: async () => undefined };
    const firstRun = new BallSimulator(
      repository,
      publisher,
      "demo",
      3000,
      () => 0.4,
    );
    await firstRun.initialize();
    await firstRun.tickNow();
    await firstRun.tickNow();
    await firstRun.tickNow();
    await firstRun.close();

    const restarted = new BallSimulator(
      repository,
      publisher,
      "demo",
      3000,
      () => 0.4,
    );
    await restarted.initialize();
    try {
      await restarted.tickNow();
      expect(repository.balls[3]).toMatchObject({
        seq: 4,
        innings: 1,
        over: 0,
        ball_in_over: 4,
      });
    } finally {
      await restarted.close();
    }
  });
});
