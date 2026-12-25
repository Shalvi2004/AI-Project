import { createServer } from "node:http";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { WebSocketHub } from "./websocket-hub.js";
import type {
  MatchRecord,
  MatchRepository,
  NewBall,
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

class MemoryMatchRepository implements MatchRepository {
  readonly balls: ScorecardBall[] = [];
  beforeRead: (() => Promise<void>) | undefined;
  readStarted: (() => void) | undefined;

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

  async getCurrentCycleBalls() {
    return this.balls;
  }

  async appendBall(_matchId: string, ball: NewBall) {
    const stored = { ...makeBall(this.balls.length + 1), ...ball };
    this.balls.push(stored);
    return stored;
  }
}

class MemoryRedisSubscriber {
  private listener:
    ((pattern: string, channel: string, message: string) => void) | undefined;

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
      JSON.stringify({ type: "ball", ...makeBall(seq) }),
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
  const messages: Array<{ type: string; seq?: number; text?: string }> = [];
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

  it("reconnects from since and replays exactly the missed balls", async () => {
    const repository = new MemoryMatchRepository();
    await repository.appendBall("demo", makeNewBall());
    await repository.appendBall("demo", makeNewBall());
    await repository.appendBall("demo", makeNewBall());
    const fixture = await startHub(repository);
    const first = await connect(fixture.url.replace("since=0", "since=1"));
    await waitFor(() => first.messages.length === 2);
    expect(first.messages.map((message) => message.seq)).toEqual([2, 3]);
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
    repository.balls.push({
      ...makeBall(1),
      commentary: "A crisp boundary!",
    });
    const fixture = await startHub(repository);
    const client = await connect(fixture.url);

    await waitFor(() => client.messages.length === 1);
    expect(client.messages[0]).toMatchObject({
      type: "ball",
      seq: 1,
      commentary: "A crisp boundary!",
    });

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
