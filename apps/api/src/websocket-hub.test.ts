import { createServer } from "node:http";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { BallSimulator } from "./ball-simulator.js";
import { WebSocketHub } from "./websocket-hub.js";
import type {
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

const makeBall = (seq: number): ScorecardBall => ({
  seq,
  innings: 1,
  over: Math.floor((seq - 1) / 6),
  ball_in_over: ((seq - 1) % 6) + 1,
  batter: "Batter",
  bowler: "Bowler",
  runs_bat: 1,
  extra_type: null,
  extra_runs: 0,
  is_legal: true,
  wicket_type: null,
  player_out: null,
});

const makeNewBall = (): NewBall => ({
  innings: 1,
  over: 0,
  ball_in_over: 1,
  batter: "Batter",
  bowler: "Bowler",
  runs_bat: 1,
  extra_type: null,
  extra_runs: 0,
  wicket_type: null,
  player_out: null,
  commentary: null,
});

class MemoryMatchRepository
  implements MatchRepository, SimulationStateRepository
{
  readonly balls: ScorecardBall[] = [];
  beforeRead: (() => Promise<void>) | undefined;
  readStarted: (() => void) | undefined;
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
    return id === match.id ? match : undefined;
  }

  async getBalls(_matchId: string, since: number, includeCommentary = false) {
    const snapshot = this.balls.filter((ball) => ball.seq > since);
    this.readStarted?.();
    await this.beforeRead?.();
    return includeCommentary
      ? snapshot
      : snapshot.map((ball) => {
          const withoutCommentary = { ...ball };
          delete withoutCommentary.commentary;
          return withoutCommentary;
        });
  }

  async getLatestBall() {
    return this.balls[this.balls.length - 1];
  }

  async getCurrentCycleBalls() {
    return this.balls;
  }

  async appendBall(_matchId: string, ball: NewBall) {
    const stored = {
      ...makeBall(this.balls.length + 1),
      ...ball,
      createdAt: Date.now(),
    };
    this.balls.push(stored);
    return stored;
  }

  async ensureSimulationState(_matchId: string, intervalMs: number) {
    this.state.interval_ms ||= intervalMs;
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

class SharedRedisBus {
  readonly subscribers = new Set<MemoryRedisSubscriber>();

  async publish(channel: string, message: string) {
    for (const subscriber of this.subscribers) {
      subscriber.receive(channel, message);
    }
    return this.subscribers.size;
  }
}

class MemoryRedisSubscriber {
  private listener:
    ((pattern: string, channel: string, message: string) => void) | undefined;

  constructor(private readonly bus?: SharedRedisBus) {
    bus?.subscribers.add(this);
  }

  async psubscribe() {}
  async punsubscribe() {}

  on(
    _event: "pmessage",
    listener: (pattern: string, channel: string, message: string) => void,
  ) {
    this.listener = listener;
  }

  publish(seq: number) {
    this.listener?.(
      "match:*",
      "match:demo",
      JSON.stringify({
        type: "ball",
        ...makeBall(seq),
        createdAt: Date.now(),
      }),
    );
  }

  publishLeaderboard() {
    this.listener?.(
      "match:*",
      "match:demo",
      JSON.stringify({ type: "leaderboard" }),
    );
  }

  publishChat(message: {
    id: string;
    match_id: string;
    user_id: string;
    name: string;
    text: string;
    created_at: string;
  }) {
    this.listener?.(
      "match:*",
      "match:demo",
      JSON.stringify({ type: "chat", ...message }),
    );
  }

  publishMatchUpdate(message: object) {
    this.listener?.("match:*", "match:demo", JSON.stringify(message));
  }

  receive(channel: string, message: string) {
    this.listener?.("match:*", channel, message);
  }
}

const startHub = async (
  repository: MemoryMatchRepository,
  subscriber = new MemoryRedisSubscriber(),
  allowedOrigins: ReadonlySet<string> = new Set(),
) => {
  const server = createServer();
  const hub = new WebSocketHub(repository, subscriber, 60000, allowedOrigins);
  await hub.start(server);
  server.listen(0);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected an ephemeral TCP server address");
  }
  const url = `ws://127.0.0.1:${address.port}/ws?matchId=demo&since=0`;
  return { hub, server, subscriber, url };
};

const connect = async (url: string, headers?: Record<string, string>) => {
  const socket = headers ? new WebSocket(url, { headers }) : new WebSocket(url);
  const messages: Array<{
    type: string;
    seq?: number;
    text?: string;
    createdAt?: number;
    sentAt?: number;
    replay?: boolean;
  }> = [];
  socket.on("message", (data) => {
    messages.push(JSON.parse(data.toString()));
  });
  await once(socket, "open");
  return { socket, messages };
};

const waitFor = async (condition: () => boolean) => {
  const end = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > end)
      throw new Error("Timed out waiting for WebSocket data");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const closeFixture = async (
  hub: WebSocketHub,
  server: ReturnType<typeof createServer>,
  sockets: WebSocket[],
) => {
  for (const socket of sockets) socket.terminate();
  await hub.close();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
};

describe("WebSocketHub integration", () => {
  it("uses the configured origin allowlist for WebSocket upgrades", async () => {
    const fixture = await startHub(
      new MemoryMatchRepository(),
      undefined,
      new Set(["https://web.example"]),
    );
    const client = await connect(fixture.url, {
      Origin: "https://web.example",
      "X-Client-Test": "accepted",
    });

    await closeFixture(fixture.hub, fixture.server, [client.socket]);
  });

  it("rejects WebSocket upgrades from blocked origins", async () => {
    const fixture = await startHub(
      new MemoryMatchRepository(),
      undefined,
      new Set(["https://web.example"]),
    );
    const client = new WebSocket(fixture.url, {
      headers: { Origin: "https://blocked.example" },
    });
    const responseStatus = new Promise<number>((resolve, reject) => {
      client.once("unexpected-response", (_request, response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      client.once("error", reject);
    });

    expect(await responseStatus).toBe(403);
    await closeFixture(fixture.hub, fixture.server, []);
  });

  it("delivers every published ball to 50 concurrent local clients", async () => {
    const repository = new MemoryMatchRepository();
    const fixture = await startHub(repository);
    const clients = await Promise.all(
      Array.from({ length: 50 }, () => connect(fixture.url)),
    );
    expect(fixture.hub.getClientMetrics()).toEqual({
      connectedClients: 50,
      clientsPerMatch: { demo: 50 },
    });

    for (let seq = 1; seq <= 4; seq += 1) {
      await repository.appendBall("demo", makeNewBall());
    }
    for (let seq = 4; seq >= 1; seq -= 1) fixture.subscriber.publish(seq);

    await Promise.all(
      clients.map((client) => waitFor(() => client.messages.length === 4)),
    );
    for (const client of clients) {
      expect(client.messages.map((message) => message.seq)).toEqual([
        1, 2, 3, 4,
      ]);
    }

    await closeFixture(
      fixture.hub,
      fixture.server,
      clients.map((client) => client.socket),
    );
  });

  it("delivers a simulator ball once to clients on two API instances", async () => {
    const repository = new MemoryMatchRepository();
    const bus = new SharedRedisBus();
    const first = await startHub(repository, new MemoryRedisSubscriber(bus));
    const second = await startHub(repository, new MemoryRedisSubscriber(bus));
    const firstClient = await connect(first.url);
    const secondClient = await connect(second.url);
    const simulator = new BallSimulator(
      repository,
      bus,
      "demo",
      3000,
      () => 0.4,
    );

    try {
      await simulator.initialize();
      await simulator.tickNow();
      await Promise.all([
        waitFor(() => firstClient.messages.length === 1),
        waitFor(() => secondClient.messages.length === 1),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(firstClient.messages).toHaveLength(1);
      expect(secondClient.messages).toHaveLength(1);
      expect(firstClient.messages[0]).toMatchObject({ type: "ball", seq: 1 });
      expect(firstClient.messages[0]?.createdAt).toEqual(expect.any(Number));
      expect(firstClient.messages[0]?.sentAt).toEqual(expect.any(Number));
      expect(firstClient.messages[0]?.createdAt).toBe(
        secondClient.messages[0]?.createdAt,
      );
      expect(secondClient.messages[0]?.sentAt).toEqual(expect.any(Number));
      expect(firstClient.messages[0]?.createdAt).toBe(
        repository.balls[0]?.createdAt,
      );
    } finally {
      await simulator.close();
      await closeFixture(first.hub, first.server, [firstClient.socket]);
      await closeFixture(second.hub, second.server, [secondClient.socket]);
    }
  });

  it("reconnects from since and replays exactly the missed balls", async () => {
    const repository = new MemoryMatchRepository();
    await repository.appendBall("demo", makeNewBall());
    await repository.appendBall("demo", makeNewBall());
    await repository.appendBall("demo", makeNewBall());
    const fixture = await startHub(repository);
    const first = await connect(fixture.url.replace("since=0", "since=1"));
    await waitFor(() => first.messages.length === 2);
    expect(first.messages.map((message) => message.seq)).toEqual([2, 3]);
    expect(first.messages.every((message) => message.replay === true)).toBe(
      true,
    );
    const firstClosed = once(first.socket, "close");
    first.socket.close();
    await firstClosed;

    await repository.appendBall("demo", makeNewBall());
    await repository.appendBall("demo", makeNewBall());
    const resumed = await connect(fixture.url.replace("since=0", "since=3"));
    await waitFor(() => resumed.messages.length === 2);
    expect(resumed.messages.map((message) => message.seq)).toEqual([4, 5]);

    await closeFixture(fixture.hub, fixture.server, [resumed.socket]);
  });

  it("includes saved commentary in replayed balls", async () => {
    const repository = new MemoryMatchRepository();
    const createdAt = Date.now();
    repository.balls.push({
      ...makeBall(1),
      createdAt,
      commentary: "A crisp boundary!",
    });
    const fixture = await startHub(repository);
    const client = await connect(fixture.url);

    await waitFor(() => client.messages.length === 1);
    expect(client.messages[0]).toMatchObject({
      type: "ball",
      seq: 1,
      commentary: "A crisp boundary!",
      replay: true,
    });
    expect(client.messages[0]?.createdAt).toBe(createdAt);
    expect(client.messages[0]?.sentAt).toBeUndefined();

    await closeFixture(fixture.hub, fixture.server, [client.socket]);
  });

  it("buffers a publish during DB replay and sends it once", async () => {
    const repository = new MemoryMatchRepository();
    let releaseRead!: () => void;
    let markReadStarted!: () => void;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const readStarted = new Promise<void>((resolve) => {
      markReadStarted = resolve;
    });
    repository.beforeRead = () => readGate;
    repository.readStarted = markReadStarted;
    const fixture = await startHub(repository);
    const client = await connect(fixture.url);

    await readStarted;
    await repository.appendBall("demo", makeNewBall());
    fixture.subscriber.publish(1);
    releaseRead();
    await waitFor(() => client.messages.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.messages.map((message) => message.seq)).toEqual([1]);

    await closeFixture(fixture.hub, fixture.server, [client.socket]);
  });

  it("broadcasts leaderboard updates to connected match clients", async () => {
    const repository = new MemoryMatchRepository();
    const fixture = await startHub(repository);
    const client = await connect(fixture.url);

    fixture.subscriber.publishLeaderboard();
    await waitFor(() => client.messages.length === 1);
    expect(client.messages[0]).toEqual({ type: "leaderboard" });

    await closeFixture(fixture.hub, fixture.server, [client.socket]);
  });

  it("broadcasts chat messages to connected match clients", async () => {
    const repository = new MemoryMatchRepository();
    const fixture = await startHub(repository);
    const client = await connect(fixture.url);

    fixture.subscriber.publishChat({
      id: "chat-1",
      match_id: "demo",
      user_id: "fan-1",
      name: "Match Fan",
      text: "Great shot!",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    await waitFor(() => client.messages.length === 1);
    expect(client.messages[0]).toMatchObject({
      type: "chat",
      text: "Great shot!",
    });

    await closeFixture(fixture.hub, fixture.server, [client.socket]);
  });

  it("rejects client-originated chat frames instead of broadcasting them", async () => {
    const repository = new MemoryMatchRepository();
    const fixture = await startHub(repository);
    const sender = await connect(fixture.url);
    const observer = await connect(fixture.url);

    sender.socket.send(JSON.stringify({ type: "chat", text: "abusive text" }));
    await waitFor(() => sender.messages.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(sender.messages[0]).toEqual({
      type: "error",
      error: "chat_over_websocket_unsupported",
      message: "Send chat through the authenticated chat API.",
    });
    expect(observer.messages).toHaveLength(0);

    await closeFixture(fixture.hub, fixture.server, [
      sender.socket,
      observer.socket,
    ]);
  });

  it("broadcasts commentary and innings summaries to connected match clients", async () => {
    const repository = new MemoryMatchRepository();
    const fixture = await startHub(repository);
    const client = await connect(fixture.url);

    fixture.subscriber.publishMatchUpdate({
      type: "commentary",
      seq: 1,
      text: "A crisp boundary!",
    });
    fixture.subscriber.publishMatchUpdate({
      type: "innings_summary",
      innings: 1,
      highlights: ["First", "Second", "Third"],
    });
    await waitFor(() => client.messages.length === 2);

    expect(client.messages).toEqual([
      { type: "commentary", seq: 1, text: "A crisp boundary!" },
      {
        type: "innings_summary",
        innings: 1,
        highlights: ["First", "Second", "Third"],
      },
    ]);
    await closeFixture(fixture.hub, fixture.server, [client.socket]);
  });
});
