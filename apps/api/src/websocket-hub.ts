import type { IncomingMessage, Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { createOriginAllowlist, isOriginAllowed } from "./cors.js";
import type { ChatMessageRecord } from "./chat-repository.js";
import type { MatchRepository } from "./match-repository.js";
import type { ScorecardBall } from "./scorecard-service.js";

interface RedisSubscriber {
  psubscribe(pattern: string): Promise<unknown>;
  punsubscribe?(pattern: string): Promise<unknown>;
  on(
    event: "pmessage",
    listener: (pattern: string, channel: string, message: string) => void,
  ): unknown;
}

interface BallMessage extends ScorecardBall {
  type: "ball";
  createdAt: number;
  sentAt?: number;
  replay?: true;
}

interface LeaderboardMessage {
  type: "leaderboard";
}

interface ChatMessage extends Omit<ChatMessageRecord, "created_at"> {
  type: "chat";
  created_at: string;
}

interface CommentaryMessage {
  type: "commentary";
  seq: number;
  text: string;
}

interface InningsSummaryMessage {
  type: "innings_summary";
  innings: number;
  highlights: string[];
}

type MatchMessage =
  | BallMessage
  | ChatMessage
  | LeaderboardMessage
  | CommentaryMessage
  | InningsSummaryMessage;

interface LocalClient {
  socket: WebSocket;
  replaying: boolean;
  lastSeq: number;
  buffered: Map<number, BallMessage>;
  pending: Map<number, BallMessage>;
  alive: boolean;
}

const parseMatchMessage = (message: string): MatchMessage | undefined => {
  try {
    const parsed: unknown = JSON.parse(message);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "type" in parsed &&
      parsed.type === "chat" &&
      "id" in parsed &&
      typeof parsed.id === "string" &&
      "match_id" in parsed &&
      typeof parsed.match_id === "string" &&
      "user_id" in parsed &&
      typeof parsed.user_id === "string" &&
      "name" in parsed &&
      typeof parsed.name === "string" &&
      "text" in parsed &&
      typeof parsed.text === "string" &&
      "created_at" in parsed &&
      typeof parsed.created_at === "string"
    ) {
      return parsed as ChatMessage;
    }
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "type" in parsed &&
      parsed.type === "leaderboard"
    ) {
      return { type: "leaderboard" };
    }
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "type" in parsed &&
      parsed.type === "commentary" &&
      "seq" in parsed &&
      typeof parsed.seq === "number" &&
      Number.isSafeInteger(parsed.seq) &&
      parsed.seq > 0 &&
      "text" in parsed &&
      typeof parsed.text === "string"
    ) {
      return parsed as CommentaryMessage;
    }
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "type" in parsed &&
      parsed.type === "innings_summary" &&
      "innings" in parsed &&
      typeof parsed.innings === "number" &&
      Number.isSafeInteger(parsed.innings) &&
      parsed.innings > 0 &&
      "highlights" in parsed &&
      Array.isArray(parsed.highlights) &&
      parsed.highlights.every((highlight) => typeof highlight === "string")
    ) {
      return parsed as InningsSummaryMessage;
    }
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "type" in parsed &&
      parsed.type === "ball" &&
      "seq" in parsed &&
      typeof parsed.seq === "number" &&
      Number.isSafeInteger(parsed.seq) &&
      parsed.seq > 0 &&
      "createdAt" in parsed &&
      typeof parsed.createdAt === "number" &&
      Number.isFinite(parsed.createdAt)
    ) {
      return parsed as BallMessage;
    }
  } catch (error) {
    console.error("Ignoring invalid Redis match message", error);
  }
  return undefined;
};

const validateConnectionQuery = (
  request: IncomingMessage,
):
  | { valid: true; matchId: string; since: number }
  | { valid: false; reason: string } => {
  let url: URL;
  try {
    url = new URL(request.url ?? "/", "http://localhost");
  } catch {
    return { valid: false, reason: "invalid_request_url" };
  }
  const matchId = url.searchParams.get("matchId");
  const rawSince = url.searchParams.get("since") ?? "0";
  if (url.pathname !== "/ws")
    return { valid: false, reason: `unexpected_path:${url.pathname}` };
  if (!matchId) return { valid: false, reason: "missing_match_id" };
  if (matchId.length > 100)
    return { valid: false, reason: "match_id_too_long" };
  if (!/^\d+$/.test(rawSince)) return { valid: false, reason: "invalid_since" };
  const since = Number(rawSince);
  if (!Number.isSafeInteger(since))
    return { valid: false, reason: "since_out_of_range" };
  return { valid: true, matchId, since };
};

export class WebSocketHub {
  private readonly server = new WebSocketServer({ noServer: true });
  private readonly clients = new Map<string, Set<LocalClient>>();
  private readonly connectionQueries = new WeakMap<
    WebSocket,
    { matchId: string; since: number }
  >();
  private readonly allowedOrigins: ReadonlySet<string>;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private started = false;

  constructor(
    private readonly repository: MatchRepository,
    private readonly subscriber: RedisSubscriber,
    private readonly heartbeatMs = 30000,
    allowedOrigins = createOriginAllowlist(),
  ) {
    this.allowedOrigins = allowedOrigins;
    this.server.on("connection", (socket) => {
      const query = this.connectionQueries.get(socket);
      if (!query) {
        socket.close(1008, "Invalid connection");
        return;
      }
      const { matchId, since } = query;
      const client: LocalClient = {
        socket,
        replaying: true,
        lastSeq: since,
        buffered: new Map(),
        pending: new Map(),
        alive: true,
      };
      let matchClients = this.clients.get(matchId);
      if (!matchClients) {
        matchClients = new Set();
        this.clients.set(matchId, matchClients);
      }
      matchClients.add(client);

      socket.on("pong", () => {
        client.alive = true;
      });
      socket.on("message", (data) => {
        let isChatMessage = false;
        try {
          const parsed: unknown = JSON.parse(data.toString());
          isChatMessage =
            typeof parsed === "object" &&
            parsed !== null &&
            "type" in parsed &&
            parsed.type === "chat";
        } catch {
          return;
        }
        if (!isChatMessage || socket.readyState !== WebSocket.OPEN) return;
        socket.send(
          JSON.stringify({
            type: "error",
            error: "chat_over_websocket_unsupported",
            message: "Send chat through the authenticated chat API.",
          }),
        );
      });
      socket.on("close", (code, reason) => {
        console.info("WebSocket client closed", {
          matchId,
          code,
          reason: reason.toString(),
        });
        this.removeClient(matchId, client);
      });
      socket.on("error", (error) => {
        console.error("WebSocket client error", error);
        this.removeClient(matchId, client);
      });
      void this.replay(matchId, client);
    });
    this.server.on("wsClientError", (error, socket, request) => {
      console.warn("Rejected WebSocket handshake", {
        reason: error.message,
        origin: request.headers.origin ?? null,
        path: request.url ?? null,
      });
      const response =
        request.method === "GET" ? "400 Bad Request" : "405 Method Not Allowed";
      socket.end(`HTTP/1.1 ${response}\r\nConnection: close\r\n\r\n`);
    });
  }

  async start(httpServer: Server): Promise<void> {
    if (this.started) return;
    this.subscriber.on("pmessage", (_pattern, channel, message) => {
      const matchId = channel.slice("match:".length);
      const event = parseMatchMessage(message);
      if (!matchId || !event) return;
      if (event.type === "ball") this.broadcast(matchId, event);
      else if (event.type === "leaderboard") {
        this.broadcastLeaderboard(matchId, event);
      } else if (event.type === "chat") {
        this.broadcastChat(matchId, event);
      } else {
        this.broadcastSupplement(matchId, event);
      }
    });
    await this.subscriber.psubscribe("match:*");
    httpServer.on("upgrade", (request, socket, head) => {
      if (!isOriginAllowed(request.headers.origin, this.allowedOrigins)) {
        console.warn("Rejected WebSocket upgrade", {
          reason: "origin_not_allowed",
          origin: request.headers.origin ?? null,
          path: request.url ?? null,
        });
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      const validation = validateConnectionQuery(request);
      if (!validation.valid) {
        console.warn("Rejected WebSocket upgrade", {
          reason: validation.reason,
          origin: request.headers.origin ?? null,
          path: request.url ?? null,
        });
        socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
        socket.destroy();
        return;
      }
      const query = {
        matchId: validation.matchId,
        since: validation.since,
      };
      this.server.handleUpgrade(request, socket, head, (webSocket) => {
        console.info("Accepted WebSocket upgrade", {
          origin: request.headers.origin ?? null,
          matchId: query.matchId,
          since: query.since,
        });
        this.connectionQueries.set(webSocket, query);
        this.server.emit("connection", webSocket, request);
      });
    });
    this.heartbeat = setInterval(() => this.pingClients(), this.heartbeatMs);
    this.heartbeat.unref();
    this.started = true;
  }

  async close(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    for (const clients of this.clients.values()) {
      for (const client of clients) client.socket.terminate();
    }
    this.clients.clear();
    if (this.started) await this.subscriber.punsubscribe?.("match:*");
    this.started = false;
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  getClientMetrics(): {
    connectedClients: number;
    clientsPerMatch: Record<string, number>;
  } {
    const clientsPerMatch: Record<string, number> = {};
    let connectedClients = 0;
    for (const [matchId, clients] of this.clients) {
      clientsPerMatch[matchId] = clients.size;
      connectedClients += clients.size;
    }
    return { connectedClients, clientsPerMatch };
  }

  private async replay(matchId: string, client: LocalClient): Promise<void> {
    try {
      const match = await this.repository.getMatchById(matchId);
      if (!match) {
        client.socket.close(1008, "Unknown match");
        return;
      }
      const balls = await this.repository.getBalls(
        matchId,
        client.lastSeq,
        true,
      );
      for (const ball of balls.sort((left, right) => left.seq - right.seq)) {
        if (
          typeof ball.createdAt !== "number" ||
          !Number.isFinite(ball.createdAt)
        ) {
          console.error("Cannot replay ball without a valid createdAt", {
            matchId,
            seq: ball.seq,
          });
          client.socket.close(1011, "Replay data invalid");
          return;
        }
        this.sendBall(
          client,
          { type: "ball", ...ball, createdAt: ball.createdAt },
          true,
        );
      }

      const buffered = [...client.buffered.values()].sort(
        (left, right) => left.seq - right.seq,
      );
      client.buffered.clear();
      client.replaying = false;
      for (const ball of buffered) {
        if (ball.seq > client.lastSeq) client.pending.set(ball.seq, ball);
      }
      this.drainLive(client);
    } catch (error) {
      console.error(`WebSocket replay failed for match ${matchId}`, error);
      client.socket.close(1011, "Replay failed");
    }
  }

  private broadcast(matchId: string, ball: BallMessage): void {
    const clients = this.clients.get(matchId);
    if (!clients) return;
    for (const client of clients) {
      if (ball.seq <= client.lastSeq) continue;
      if (client.replaying) {
        client.buffered.set(ball.seq, ball);
      } else {
        client.pending.set(ball.seq, ball);
        this.drainLive(client);
      }
    }
  }

  private broadcastLeaderboard(
    matchId: string,
    message: LeaderboardMessage,
  ): void {
    const clients = this.clients.get(matchId);
    if (!clients) return;
    for (const client of clients) {
      if (client.socket.readyState !== WebSocket.OPEN) continue;
      client.socket.send(JSON.stringify(message), (error?: Error) => {
        if (error) {
          console.error(
            "Failed to send leaderboard to WebSocket client",
            error,
          );
          client.socket.terminate();
        }
      });
    }
  }

  private broadcastChat(matchId: string, message: ChatMessage): void {
    const clients = this.clients.get(matchId);
    if (!clients) return;
    for (const client of clients) {
      if (client.socket.readyState !== WebSocket.OPEN) continue;
      client.socket.send(JSON.stringify(message), (error?: Error) => {
        if (error) {
          console.error("Failed to send chat to WebSocket client", error);
          client.socket.terminate();
        }
      });
    }
  }

  private broadcastSupplement(
    matchId: string,
    message: CommentaryMessage | InningsSummaryMessage,
  ): void {
    const clients = this.clients.get(matchId);
    if (!clients) return;
    for (const client of clients) {
      if (client.socket.readyState !== WebSocket.OPEN) continue;
      client.socket.send(JSON.stringify(message), (error?: Error) => {
        if (error) {
          console.error(
            "Failed to send match update to WebSocket client",
            error,
          );
          client.socket.terminate();
        }
      });
    }
  }

  private drainLive(client: LocalClient): void {
    if (client.replaying || client.socket.readyState !== WebSocket.OPEN) return;
    while (true) {
      const next = client.pending.get(client.lastSeq + 1);
      if (!next) return;
      client.pending.delete(next.seq);
      this.sendBall(client, next);
    }
  }

  private sendBall(
    client: LocalClient,
    ball: BallMessage,
    replay = false,
  ): void {
    if (
      ball.seq <= client.lastSeq ||
      client.socket.readyState !== WebSocket.OPEN
    ) {
      return;
    }
    const message = replay
      ? { ...ball, replay: true as const }
      : { ...ball, sentAt: Date.now() };
    client.socket.send(JSON.stringify(message), (error?: Error) => {
      if (error) {
        console.error("Failed to send ball to WebSocket client", error);
        client.socket.terminate();
      }
    });
    client.lastSeq = ball.seq;
  }

  private pingClients(): void {
    for (const [matchId, clients] of this.clients) {
      for (const client of clients) {
        if (!client.alive) {
          client.socket.terminate();
          this.removeClient(matchId, client);
          continue;
        }
        client.alive = false;
        client.socket.ping((error?: Error) => {
          if (error) {
            console.error("WebSocket heartbeat failed", error);
            client.socket.terminate();
          }
        });
      }
    }
  }

  private removeClient(matchId: string, client: LocalClient): void {
    const matchClients = this.clients.get(matchId);
    if (!matchClients) return;
    matchClients.delete(client);
    if (matchClients.size === 0) this.clients.delete(matchId);
  }
}
