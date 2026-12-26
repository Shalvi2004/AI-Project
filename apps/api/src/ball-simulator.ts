import {
  ScorecardService,
  type ScorecardBall,
  type ScorecardInnings,
} from "./scorecard-service.js";
import type {
  MatchPublisher,
  MatchRepository,
  NewBall,
  SimulationState,
  SimulationStateRepository,
} from "./match-repository.js";
import type { CommentaryService } from "./commentary-service.js";
import type { InningsSummaryService } from "./innings-summary-service.js";
import type { WicketNotifier } from "./push-service.js";

export type BallPublisher = MatchPublisher;

export interface PredictionScorer {
  scoreCompletedOver(
    matchId: string,
    innings: number,
    over: number,
  ): Promise<boolean>;
}

export interface SimulationLeaderLock {
  readonly instanceId: string;
  readonly leaseMs: number;
  tryAcquire(): Promise<boolean>;
  renew(): Promise<boolean>;
  release(): Promise<void>;
  tryAcquireWatchdogExitPermit(cooldownMs: number): Promise<boolean>;
  getLeaderInstanceId?(): Promise<string | undefined>;
}

export interface SimulatorMetrics {
  running: boolean;
  paused: boolean;
  intervalMs: number;
  lastBallAt: number | null;
  leaderInstanceId: string | null;
}

const batters = [
  "Aarav Patel",
  "Ishan Mehta",
  "Kabir Shah",
  "Rohan Desai",
  "Dev Malhotra",
  "Neel Rao",
  "Arjun Nair",
  "Vivaan Kulkarni",
  "Reyansh Joshi",
  "Aditya Bose",
  "Kian Menon",
];
const bowlers = [
  "Samir Khan",
  "Ethan D'Souza",
  "Nikhil Verma",
  "Zayn Kapoor",
  "Milan Thomas",
];
const scorecards = new ScorecardService();

export const DEFAULT_SIMULATION_INTERVAL_MS = 3000;
export const MIN_SIMULATION_INTERVAL_MS = 250;
export const MAX_SIMULATION_INTERVAL_MS = 3000;
export const SIMULATION_SPEED_REVERT_DELAY_MS = 10 * 60 * 1000;
export const SIMULATION_WATCHDOG_STARTUP_GRACE_MS = 60000;
export const SIMULATION_WATCHDOG_EXIT_COOLDOWN_MS = 120000;
export const SIMULATION_WATCHDOG_MIN_STALL_MS = 30000;
const SIMULATION_WATCHDOG_CHECK_INTERVAL_MS = 1000;
const SIMULATION_WATCHDOG_INTERVAL_FACTOR = 5;

const getNextDelivery = (random: () => number) => {
  const roll = random();
  if (roll < 0.31) return { runs_bat: 0, extra_type: null, extra_runs: 0 };
  if (roll < 0.64) return { runs_bat: 1, extra_type: null, extra_runs: 0 };
  if (roll < 0.72) return { runs_bat: 2, extra_type: null, extra_runs: 0 };
  if (roll < 0.73) return { runs_bat: 3, extra_type: null, extra_runs: 0 };
  if (roll < 0.88) return { runs_bat: 4, extra_type: null, extra_runs: 0 };
  if (roll < 0.94) return { runs_bat: 6, extra_type: null, extra_runs: 0 };
  if (roll < 0.99) {
    return {
      runs_bat: 0,
      extra_type: null,
      extra_runs: 0,
      wicket_type: random() < 0.15 ? "run_out" : "caught",
    };
  }
  if (roll < 0.996) return { runs_bat: 0, extra_type: "wide", extra_runs: 1 };
  if (roll < 0.998)
    return { runs_bat: 0, extra_type: "no_ball", extra_runs: 1 };
  if (roll < 0.999) return { runs_bat: 0, extra_type: "bye", extra_runs: 1 };
  return { runs_bat: 0, extra_type: "leg_bye", extra_runs: 1 };
};

const swapStrike = (state: { striker: string; nonStriker: string }) => {
  [state.striker, state.nonStriker] = [state.nonStriker, state.striker];
};

const getBattingState = (inningsBalls: ScorecardBall[]) => {
  const batting = { striker: batters[0], nonStriker: batters[1], next: 2 };
  for (const ball of inningsBalls) {
    if (ball.batter === batting.nonStriker) swapStrike(batting);
    else if (ball.batter !== batting.striker) batting.striker = ball.batter;

    if (ball.wicket_type && ball.player_out) {
      if (ball.player_out === batting.striker) {
        batting.striker = batters[batting.next] ?? `Batter ${batting.next + 1}`;
      } else if (ball.player_out === batting.nonStriker) {
        batting.nonStriker =
          batters[batting.next] ?? `Batter ${batting.next + 1}`;
      }
      batting.next += 1;
    }

    if ((ball.runs_bat + ball.extra_runs) % 2 === 1) swapStrike(batting);
    if (ball.is_legal && ball.ball_in_over === 6) swapStrike(batting);
  }

  return batting;
};

export class BallSimulator {
  private timeout: ReturnType<typeof setTimeout> | undefined;
  private state: SimulationState | undefined;
  private releaseLeaderLock: (() => Promise<void>) | undefined;
  private leaderLeaseExpiresAt: number | undefined;
  private renewalInterval: ReturnType<typeof setInterval> | undefined;
  private watchdogInterval: ReturnType<typeof setInterval> | undefined;
  private startedAt: number | undefined;
  private lastBallAt: number | undefined;
  private lastWatchdogExitAt = 0;
  private checkingWatchdog = false;
  private watchdogExitInProgress = false;
  private ticking = false;
  private closed = false;

  constructor(
    private readonly repository: MatchRepository & SimulationStateRepository,
    private readonly publisher: BallPublisher,
    private readonly matchId = "demo",
    private readonly initialIntervalMs = DEFAULT_SIMULATION_INTERVAL_MS,
    private readonly random: () => number = Math.random,
    private readonly predictionScorer?: PredictionScorer,
    private readonly commentaryService?: CommentaryService,
    private readonly inningsSummaryService?: InningsSummaryService,
    private readonly leaderLock?: SimulationLeaderLock,
    private readonly exitProcess: (code: number) => void = (code) =>
      process.exit(code),
    private readonly wicketNotifier?: WicketNotifier,
  ) {
    if (
      !Number.isInteger(initialIntervalMs) ||
      initialIntervalMs < MIN_SIMULATION_INTERVAL_MS ||
      initialIntervalMs > MAX_SIMULATION_INTERVAL_MS
    ) {
      throw new Error(
        `Simulation interval must be between ${MIN_SIMULATION_INTERVAL_MS} and ${MAX_SIMULATION_INTERVAL_MS} ms (0.25 and 3 seconds)`,
      );
    }
  }

  async initialize(): Promise<void> {
    const state = await this.repository.ensureSimulationState(
      this.matchId,
      this.initialIntervalMs,
    );
    this.state = {
      ...state,
      is_running: true,
      interval_ms: this.initialIntervalMs,
      speed_reverts_at: null,
    };
    if (
      !state.is_running ||
      state.interval_ms !== this.initialIntervalMs ||
      state.speed_reverts_at !== null
    ) {
      await this.repository.updateSimulationState(this.state);
    }
    const latestBall = await this.repository.getLatestBall(this.matchId);
    this.lastBallAt = latestBall?.createdAt ?? Date.now();
    await this.acquireLeaderLock();
    if (this.leaderLock) {
      this.renewalInterval = setInterval(
        () => {
          void this.renewLeaderLock();
        },
        Math.floor(this.leaderLock.leaseMs / 3),
      );
      this.renewalInterval.unref();
    }
    this.startedAt = Date.now();
    this.watchdogInterval = setInterval(() => {
      void this.checkWatchdog().catch((error: unknown) => {
        console.error("Demo match simulation watchdog failed", error);
      });
    }, SIMULATION_WATCHDOG_CHECK_INTERVAL_MS);
    this.watchdogInterval.unref();
    this.schedule();
  }

  get isLeader(): boolean {
    return (
      this.releaseLeaderLock !== undefined &&
      (this.leaderLeaseExpiresAt === undefined ||
        Date.now() < this.leaderLeaseExpiresAt)
    );
  }

  async getState(): Promise<SimulationState> {
    await this.repository.revertExpiredSimulationSpeed(
      this.matchId,
      this.initialIntervalMs,
    );
    const state = await this.repository.getSimulationState(this.matchId);
    if (!state) throw new Error(`Simulation state missing for ${this.matchId}`);
    this.state = state;
    return state;
  }

  async getMetrics(): Promise<SimulatorMetrics> {
    const state = await this.getState();
    const lastBall = await this.repository.getLatestBall(this.matchId);
    const leaderInstanceId =
      (await this.leaderLock?.getLeaderInstanceId?.()) ??
      (this.isLeader ? (this.leaderLock?.instanceId ?? null) : null);
    return {
      running: state.is_running,
      paused: !state.is_running,
      intervalMs: state.interval_ms,
      lastBallAt: lastBall?.createdAt ?? null,
      leaderInstanceId,
    };
  }

  async start(): Promise<SimulationState> {
    const state = await this.getState();
    this.state = { ...state, is_running: true };
    await this.repository.updateSimulationState(this.state);
    if (this.releaseLeaderLock) this.schedule();
    return this.state;
  }

  async stop(): Promise<SimulationState> {
    const state = await this.getState();
    this.state = { ...state, is_running: false };
    await this.repository.updateSimulationState(this.state);
    this.schedule();
    return this.state;
  }

  async setSpeed(intervalMs: number): Promise<SimulationState> {
    if (
      !Number.isInteger(intervalMs) ||
      intervalMs < MIN_SIMULATION_INTERVAL_MS ||
      intervalMs > MAX_SIMULATION_INTERVAL_MS
    ) {
      throw new Error(
        `Simulation interval must be between ${MIN_SIMULATION_INTERVAL_MS} and ${MAX_SIMULATION_INTERVAL_MS} ms (0.25 and 3 seconds)`,
      );
    }
    const state = await this.getState();
    this.state = { ...state, interval_ms: intervalMs };
    this.state.speed_reverts_at =
      intervalMs === this.initialIntervalMs
        ? null
        : new Date(Date.now() + SIMULATION_SPEED_REVERT_DELAY_MS);
    await this.repository.updateSimulationState(this.state);
    if (this.releaseLeaderLock) this.schedule();
    return this.state;
  }

  async tickNow(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (!this.isLeader) return;
      const state = await this.getState();
      if (!state.is_running) return;

      const cycleBalls = await this.repository.getBalls(
        this.matchId,
        state.cycle_start_seq - 1,
      );
      let currentBalls = cycleBalls.filter(
        (ball) => ball.seq >= state.cycle_start_seq,
      );
      const lastBall = currentBalls[currentBalls.length - 1];
      if (
        lastBall?.is_legal &&
        lastBall.ball_in_over === 6 &&
        (await this.predictionScorer?.scoreCompletedOver(
          this.matchId,
          lastBall.innings,
          lastBall.over,
        ))
      ) {
        await this.publishLeaderboard();
      }
      let innings = Math.max(1, ...currentBalls.map((ball) => ball.innings));
      const inningsBalls = currentBalls.filter(
        (ball) => ball.innings === innings,
      );
      let card: ScorecardInnings | undefined = scorecards.build(
        { id: this.matchId, format: "T20" },
        inningsBalls,
      ).innings[0];
      const firstInnings = scorecards.build(
        { id: this.matchId, format: "T20" },
        currentBalls.filter((ball) => ball.innings === 1),
      ).innings[0];
      const chaseComplete =
        innings === 2 &&
        firstInnings !== undefined &&
        card !== undefined &&
        card.runs > firstInnings.runs;

      if (card?.innings_over || chaseComplete) {
        void this.inningsSummaryService
          ?.summarize(
            this.matchId,
            innings,
            currentBalls,
            state.cycle_start_seq,
          )
          .catch((error: unknown) => {
            console.error("Innings summary persistence failed", error);
          });
        if (innings !== 1) {
          const lastSeq = Math.max(
            state.cycle_start_seq - 1,
            ...currentBalls.map((ball) => ball.seq),
          );
          this.state = { ...state, cycle_start_seq: lastSeq + 1 };
          await this.repository.updateSimulationState(this.state);
          currentBalls = [];
          innings = 1;
          card = undefined;
        }
      }

      const nextInnings = card?.innings_over ? 2 : innings;
      const nextInningsBalls = currentBalls.filter(
        (ball) => ball.innings === nextInnings,
      );
      const nextCard = scorecards.build(
        { id: this.matchId, format: "T20" },
        nextInningsBalls,
      ).innings[0];
      if (nextCard?.innings_over) return;
      const legalBalls = nextCard?.legal_balls ?? 0;
      const delivery = getNextDelivery(this.random);
      const batting = getBattingState(nextInningsBalls);
      const wicketType =
        "wicket_type" in delivery ? delivery.wicket_type : null;
      const ball: NewBall = {
        innings: nextInnings,
        over: Math.floor(legalBalls / 6),
        ball_in_over: (legalBalls % 6) + 1,
        batter: batting.striker,
        bowler: bowlers[Math.floor(legalBalls / 6) % bowlers.length],
        runs_bat: delivery.runs_bat,
        extra_type: delivery.extra_type,
        extra_runs: delivery.extra_runs,
        wicket_type: wicketType ?? null,
        player_out: wicketType ? batting.striker : null,
        commentary: null,
      };

      if (!this.isLeader) return;
      const storedBall = await this.repository.appendBall(this.matchId, ball);
      this.lastBallAt = storedBall.createdAt ?? Date.now();
      const storedCycleBalls = [...currentBalls, storedBall];
      const updatedCard = scorecards.build(
        { id: this.matchId, format: "T20" },
        storedCycleBalls.filter((ball) => ball.innings === nextInnings),
      ).innings[0];
      const updatedFirstInnings = scorecards.build(
        { id: this.matchId, format: "T20" },
        storedCycleBalls.filter((ball) => ball.innings === 1),
      ).innings[0];
      await this.publisher.publish(
        `match:${this.matchId}`,
        JSON.stringify({
          type: "ball",
          ...storedBall,
          commentary: null,
        }),
      );
      if (storedBall.wicket_type) {
        void Promise.resolve()
          .then(() =>
            this.wicketNotifier?.notifyWicket(this.matchId, storedBall, {
              runs: updatedCard?.runs ?? 0,
              wickets: updatedCard?.wickets ?? 0,
              overs: updatedCard?.overs ?? "0.0",
            }),
          )
          .catch((error: unknown) => {
            console.error("Wicket push notification failed", {
              matchId: this.matchId,
              seq: storedBall.seq,
              error,
            });
          });
      }
      if (
        updatedCard?.innings_over ||
        (nextInnings === 2 &&
          updatedFirstInnings !== undefined &&
          updatedCard !== undefined &&
          updatedCard.runs > updatedFirstInnings.runs)
      ) {
        void this.inningsSummaryService
          ?.summarize(
            this.matchId,
            nextInnings,
            storedCycleBalls,
            state.cycle_start_seq,
          )
          .catch((error: unknown) => {
            console.error("Innings summary persistence failed", error);
          });
      }
      const commentaryState = updatedCard
        ? {
            innings: updatedCard.innings,
            runs: updatedCard.runs,
            wickets: updatedCard.wickets,
            overs: updatedCard.overs,
          }
        : {
            innings: storedBall.innings,
            runs: storedBall.runs_bat + storedBall.extra_runs,
            wickets: storedBall.wicket_type ? 1 : 0,
            overs: "0.0",
          };
      void this.commentaryService
        ?.createForBall(this.matchId, storedBall, commentaryState)
        .catch((error: unknown) => {
          console.error("Ball commentary persistence failed", error);
        });
      if (
        storedBall.is_legal &&
        storedBall.ball_in_over === 6 &&
        (await this.predictionScorer?.scoreCompletedOver(
          this.matchId,
          storedBall.innings,
          storedBall.over,
        ))
      ) {
        await this.publishLeaderboard();
      }
    } finally {
      this.ticking = false;
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.clearTimer();
    if (this.renewalInterval) clearInterval(this.renewalInterval);
    this.renewalInterval = undefined;
    if (this.watchdogInterval) clearInterval(this.watchdogInterval);
    this.watchdogInterval = undefined;
    const wasLeader = this.isLeader;
    try {
      await this.releaseLeaderLock?.();
      if (wasLeader) {
        console.info("Simulation leadership lost", {
          matchId: this.matchId,
          instanceId: this.leaderLock?.instanceId ?? "unknown",
          reason: "shutdown",
        });
      }
    } catch (error) {
      console.error("Failed to release simulation leadership on shutdown", {
        matchId: this.matchId,
        instanceId: this.leaderLock?.instanceId ?? "unknown",
        error,
      });
      throw error;
    } finally {
      this.releaseLeaderLock = undefined;
      this.leaderLeaseExpiresAt = undefined;
    }
  }

  private clearTimer(): void {
    if (this.timeout) clearTimeout(this.timeout);
    this.timeout = undefined;
  }

  private async publishLeaderboard(): Promise<void> {
    await this.publisher.publish(
      `match:${this.matchId}`,
      JSON.stringify({ type: "leaderboard" }),
    );
  }

  private schedule(): void {
    this.clearTimer();
    if (this.closed) return;
    const delay = this.isLeader
      ? (this.state?.interval_ms ?? this.initialIntervalMs)
      : this.leaderLock
        ? Math.floor(this.leaderLock.leaseMs / 3)
        : this.initialIntervalMs;
    this.timeout = setTimeout(() => {
      void this.monitor()
        .catch((error: unknown) => {
          console.error("Demo match simulation monitor failed", error);
        })
        .finally(() => this.schedule());
    }, delay);
    this.timeout.unref();
  }

  private async monitor(): Promise<void> {
    if (!this.isLeader) {
      await this.acquireLeaderLock();
    }
    this.state = await this.getState();
    if (this.isLeader && this.state.is_running) {
      await this.tickNow();
    }
  }

  private async checkWatchdog(): Promise<void> {
    if (
      this.checkingWatchdog ||
      this.watchdogExitInProgress ||
      !this.isLeader ||
      !this.state?.is_running ||
      this.startedAt === undefined ||
      this.lastBallAt === undefined
    ) {
      return;
    }
    this.checkingWatchdog = true;
    try {
      const now = Date.now();
      const stallThreshold = Math.max(
        SIMULATION_WATCHDOG_MIN_STALL_MS,
        this.state.interval_ms * SIMULATION_WATCHDOG_INTERVAL_FACTOR,
      );
      if (
        now - this.startedAt < SIMULATION_WATCHDOG_STARTUP_GRACE_MS ||
        now - this.lastBallAt < stallThreshold ||
        now - this.lastWatchdogExitAt < SIMULATION_WATCHDOG_EXIT_COOLDOWN_MS
      ) {
        return;
      }
      if (
        this.leaderLock &&
        !(await this.leaderLock.tryAcquireWatchdogExitPermit(
          SIMULATION_WATCHDOG_EXIT_COOLDOWN_MS,
        ))
      ) {
        return;
      }

      this.lastWatchdogExitAt = now;
      this.watchdogExitInProgress = true;
      const instanceId = this.leaderLock?.instanceId ?? "unknown";
      console.error("Simulation watchdog exiting stalled leader", {
        matchId: this.matchId,
        instanceId,
        reason: "no_ball_progress",
        stallThresholdMs: stallThreshold,
        lastBallAt: this.lastBallAt,
      });
      try {
        await this.close();
      } catch (error) {
        console.error(
          "Failed to release simulation leadership before watchdog exit",
          {
            matchId: this.matchId,
            instanceId,
            error,
          },
        );
      }
      this.exitProcess(1);
    } finally {
      this.checkingWatchdog = false;
    }
  }

  private async acquireLeaderLock(): Promise<void> {
    if (this.releaseLeaderLock && !this.isLeader) this.loseLeadership();
    if (this.isLeader) return;
    if (this.leaderLock) {
      const acquiredAt = Date.now();
      if (await this.leaderLock.tryAcquire()) {
        const leaderLock = this.leaderLock;
        this.releaseLeaderLock = () => leaderLock.release();
        this.leaderLeaseExpiresAt = acquiredAt + leaderLock.leaseMs;
        console.info("Simulation leadership acquired", {
          matchId: this.matchId,
          instanceId: leaderLock.instanceId,
        });
      }
      return;
    }
    this.releaseLeaderLock = await this.repository.tryAcquireSimulationLock(
      this.matchId,
    );
  }

  private async renewLeaderLock(): Promise<void> {
    if (!this.releaseLeaderLock || !this.leaderLock) return;
    if (!this.isLeader) {
      console.warn("Simulation leadership renewal failed", {
        matchId: this.matchId,
        instanceId: this.leaderLock.instanceId,
        reason: "lease_expired",
      });
      this.loseLeadership();
      return;
    }
    try {
      const renewedAt = Date.now();
      if (await this.leaderLock.renew()) {
        this.leaderLeaseExpiresAt = renewedAt + this.leaderLock.leaseMs;
        return;
      }
      console.warn("Simulation leadership renewal failed", {
        matchId: this.matchId,
        instanceId: this.leaderLock.instanceId,
        reason: "lease_not_owned",
      });
      this.loseLeadership();
    } catch (error) {
      console.error("Simulation leadership renewal failed", {
        matchId: this.matchId,
        instanceId: this.leaderLock.instanceId,
        error,
      });
      this.loseLeadership();
    }
  }

  private loseLeadership(): void {
    if (!this.releaseLeaderLock) return;
    this.releaseLeaderLock = undefined;
    this.leaderLeaseExpiresAt = undefined;
    console.warn("Simulation leadership lost", {
      matchId: this.matchId,
      instanceId: this.leaderLock?.instanceId ?? "unknown",
    });
    this.schedule();
  }
}
