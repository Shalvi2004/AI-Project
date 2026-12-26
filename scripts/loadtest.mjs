import WebSocket from "ws";
import {
  inspectClientDelivery,
  inspectReplaySequences,
  measureBallLatency,
} from "./loadtest-logic.mjs";

const defaults = { clients: 50, match: "demo", duration: 60 };
const args = process.argv.slice(2);
const options = { ...defaults };
let urlValue;

for (let index = 0; index < args.length; index += 1) {
  const argument = args[index];
  if (!["--url", "--clients", "--match", "--duration"].includes(argument)) {
    throw new Error(`Unknown option: ${argument}`);
  }
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${argument}`);
  }
  index += 1;

  if (argument === "--url") urlValue = value;
  else if (argument === "--clients") options.clients = Number(value);
  else if (argument === "--match") options.match = value;
  else options.duration = Number(value);
}

if (!urlValue)
  throw new Error("Usage: npm run loadtest -- --url ws://localhost:3000");
if (!Number.isInteger(options.clients) || options.clients < 1) {
  throw new Error("--clients must be a positive integer");
}
if (!Number.isFinite(options.duration) || options.duration <= 0) {
  throw new Error("--duration must be a positive number of seconds");
}
if (!options.match) throw new Error("--match must not be empty");

const websocketBase = new URL(urlValue);
if (websocketBase.protocol !== "ws:" && websocketBase.protocol !== "wss:") {
  throw new Error("--url must use ws:// or wss://");
}
if (websocketBase.username || websocketBase.password) {
  throw new Error("--url must not include credentials");
}

const websocketUrl = (since) => {
  const url = new URL(websocketBase);
  url.pathname = "/ws";
  url.search = "";
  url.searchParams.set("matchId", options.match);
  url.searchParams.set("since", String(since));
  return url;
};

const apiUrl = () => {
  const url = new URL(websocketBase);
  url.protocol = websocketBase.protocol === "wss:" ? "https:" : "http:";
  url.pathname = `/api/matches/${encodeURIComponent(options.match)}/balls`;
  url.search = "";
  url.searchParams.set("since", "0");
  return url;
};

const sleep = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
const failures = new Map();
const reportedFailureKeys = new Set();
const latencies = [];
let ballCount = 0;
let shuttingDown = false;
let hasFatalFailure = false;
let measurementActive = false;
let connectedClientCount = 0;
let unexpectedCloseCount = 0;
const unexpectedCloseCodes = new Map();

function recordFailure(type, example, fatal = false, key) {
  if (key && reportedFailureKeys.has(key)) return;
  if (key) reportedFailureKeys.add(key);
  const failure = failures.get(type) ?? {
    count: 0,
    examples: [],
    fatal: false,
  };
  failure.count += 1;
  failure.fatal ||= fatal;
  if (failure.examples.length < 3) failure.examples.push(example);
  failures.set(type, failure);
  hasFatalFailure ||= fatal;
}

async function getLatestSeq() {
  const response = await fetch(apiUrl());
  if (!response.ok) {
    throw new Error(
      `Could not read current ball sequence: HTTP ${response.status}`,
    );
  }
  const body = await response.json();
  if (!Array.isArray(body.balls)) {
    throw new Error("Ball endpoint returned an invalid response");
  }
  return body.balls.reduce((latest, ball) => {
    if (!Number.isSafeInteger(ball.seq) || ball.seq < 1) {
      throw new Error("Ball endpoint returned an invalid sequence number");
    }
    return Math.max(latest, ball.seq);
  }, 0);
}

function createClient(id, since) {
  return {
    id,
    lastSeq: since,
    seenSeqs: new Set(),
    socket: undefined,
    expectedClose: false,
    connectedSuccessfully: false,
    liveBallsDuringMeasurement: 0,
  };
}

async function connect(client, reconnectStage) {
  client.expectedClose = false;
  const socket = new WebSocket(websocketUrl(client.lastSeq));
  client.socket = socket;

  const open = new Promise((resolve, reject) => {
    let opened = false;
    socket.on("open", () => {
      opened = true;
      if (!client.connectedSuccessfully) {
        client.connectedSuccessfully = true;
        connectedClientCount += 1;
      }
      resolve();
    });
    socket.on("error", (error) => {
      if (!opened) reject(error);
    });
  });

  socket.on("message", (data) => {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch (error) {
      recordFailure("invalid JSON", `client ${client.id}: ${error.message}`);
      return;
    }
    if (message.type !== "ball") return;

    ballCount += 1;
    if (measurementActive && message.replay !== true) {
      client.liveBallsDuringMeasurement += 1;
    }
    const receivedAt = Date.now();
    const latency = measureBallLatency(message, receivedAt);
    if (latency.kind === "live") {
      latencies.push(latency.latency);
      if (latency.latency > 1000) {
        recordFailure(
          "live latency over 1000 ms",
          `client ${client.id} seq ${message.seq}: ${latency.latency} ms`,
          true,
        );
      }
    } else if (latency.kind === "invalid-created-at") {
      recordFailure(
        "live ball missing/invalid createdAt",
        `client ${client.id} seq ${message.seq}`,
      );
    }

    if (!Number.isSafeInteger(message.seq) || message.seq < 1) {
      recordFailure(
        "invalid ball sequence",
        `client ${client.id}: ${message.seq}`,
      );
      return;
    }
    if (client.seenSeqs.has(message.seq)) {
      recordFailure(
        "duplicated sequence",
        `client ${client.id}: seq ${message.seq}`,
        true,
        `duplicate:${client.id}:${message.seq}`,
      );
    } else {
      client.seenSeqs.add(message.seq);
    }

    while (client.seenSeqs.has(client.lastSeq + 1)) client.lastSeq += 1;
    if (
      reconnectStage &&
      message.replay === true &&
      message.seq > reconnectStage.since &&
      message.seq <= reconnectStage.through
    ) {
      reconnectStage.sequences.push(message.seq);
    }
  });

  socket.on("error", (error) => {
    if (client.socket === socket && !client.expectedClose && !shuttingDown) {
      recordFailure("WebSocket error", `client ${client.id}: ${error.message}`);
    }
  });
  socket.on("close", (code, reason) => {
    if (client.socket === socket && !client.expectedClose && !shuttingDown) {
      unexpectedCloseCount += 1;
      unexpectedCloseCodes.set(code, (unexpectedCloseCodes.get(code) ?? 0) + 1);
      recordFailure(
        "unexpected disconnect",
        `client ${client.id}: ${code} ${reason.toString()}`,
      );
    }
  });

  await open;
}

async function closeClient(client) {
  const socket = client.socket;
  if (!socket || socket.readyState === WebSocket.CLOSED) return;
  client.expectedClose = true;
  await new Promise((resolve) => {
    socket.once("close", resolve);
    if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
    else socket.close();
  });
}

async function waitForSeq(clients, target, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (clients.some((client) => client.lastSeq < target)) {
    if (Date.now() >= deadline) {
      const behind = clients
        .filter((client) => client.lastSeq < target)
        .map((client) => `${client.id}:${client.lastSeq}`)
        .join(", ");
      recordFailure(
        "sequence wait timeout",
        `target ${target}; behind clients ${behind}`,
      );
      return false;
    }
    await sleep(10);
  }
  return true;
}

function percentile(values, fraction) {
  if (values.length === 0) return undefined;
  return values[Math.max(0, Math.ceil(values.length * fraction) - 1)];
}

async function run() {
  const initialSeq = await getLatestSeq();
  const clients = Array.from({ length: options.clients }, (_, index) =>
    createClient(index + 1, initialSeq),
  );

  try {
    const connectionResults = await Promise.allSettled(
      clients.map((client) => connect(client)),
    );
    for (const [index, result] of connectionResults.entries()) {
      if (result.status === "rejected") {
        recordFailure(
          "client connection failed",
          `client ${clients[index].id}: ${result.reason instanceof Error ? result.reason.message : result.reason}`,
        );
      }
    }
    const measurementClients = clients.filter(
      (client) => client.connectedSuccessfully,
    );
    console.log(
      `Connected ${connectedClientCount}/${options.clients} clients to ${websocketUrl(initialSeq)}; measuring for ${options.duration} seconds.`,
    );
    measurementActive = true;
    await sleep(options.duration * 1000);
    measurementActive = false;

    const reconnecting = measurementClients.slice(
      0,
      Math.min(10, measurementClients.length),
    );
    await Promise.all(reconnecting.map(closeClient));
    console.log(`Disconnected ${reconnecting.length} clients for 15 seconds.`);
    await sleep(15000);

    const reconnectHighSeq = await getLatestSeq();
    const reconnectStages = new Map();
    for (const client of reconnecting) {
      const stage = {
        since: client.lastSeq,
        through: reconnectHighSeq,
        sequences: [],
      };
      reconnectStages.set(client.id, stage);
      await connect(client, stage);
    }
    await waitForSeq(reconnecting, reconnectHighSeq);

    for (const client of reconnecting) {
      const stage = reconnectStages.get(client.id);
      const replay = inspectReplaySequences(
        stage.sequences,
        stage.since,
        stage.through,
      );
      for (const seq of replay.missing) {
        recordFailure(
          "missing sequence",
          `client ${client.id}: replay seq ${seq}`,
          true,
          `missing:${client.id}:${seq}`,
        );
      }
      for (const seq of replay.duplicates) {
        recordFailure(
          "duplicated sequence",
          `client ${client.id}: replay seq ${seq}`,
          true,
          `duplicate:${client.id}:${seq}`,
        );
      }
      for (const seq of replay.outOfOrder) {
        recordFailure(
          "replay out of order",
          `client ${client.id}: replay seq ${seq}`,
        );
      }
    }

    const finalSeq = await getLatestSeq();
    await waitForSeq(measurementClients, finalSeq);

    for (const client of measurementClients) {
      for (let seq = initialSeq + 1; seq <= finalSeq; seq += 1) {
        if (!client.seenSeqs.has(seq)) {
          recordFailure(
            "missing sequence",
            `client ${client.id}: seq ${seq}`,
            true,
            `missing:${client.id}:${seq}`,
          );
        }
      }
    }

    const delivery = inspectClientDelivery(
      options.clients,
      clients.map((client) => ({
        id: client.id,
        connected: client.connectedSuccessfully,
        liveBalls: client.liveBallsDuringMeasurement,
      })),
    );
    if (delivery.hasNoLiveBalls) {
      recordFailure(
        "received 0 balls",
        "is the simulator running?",
        true,
        "received-zero-live-balls",
      );
    }
    if (delivery.hasInsufficientConnections) {
      recordFailure(
        "fewer than requested clients connected",
        `${delivery.connectedCount}/${options.clients} clients connected`,
        true,
        "insufficient-client-connections",
      );
    }
    for (const clientId of delivery.clientsWithNoBalls) {
      recordFailure(
        "client received 0 balls",
        `client ${clientId}`,
        true,
        `client-received-zero-balls:${clientId}`,
      );
    }

    console.log("\nLoad test results");
    console.log(
      `Clients connected successfully: ${connectedClientCount}/${options.clients}`,
    );
    const closeCodes =
      [...unexpectedCloseCodes]
        .sort(([left], [right]) => left - right)
        .map(([code, count]) => `${code}=${count}`)
        .join(", ") || "none";
    console.log(
      `Unexpected client closes: ${unexpectedCloseCount}; close codes: ${closeCodes}`,
    );
    console.log(`Balls received: ${ballCount}`);
    const sortedLatencies = [...latencies].sort((left, right) => left - right);
    const maxLatency = sortedLatencies.reduce(
      (maximum, latency) => Math.max(maximum, latency),
      Number.NEGATIVE_INFINITY,
    );
    console.log(
      `Live latency p50 / p95 / p99 / max: ${
        percentile(sortedLatencies, 0.5)?.toFixed(0) ?? "n/a"
      } / ${percentile(sortedLatencies, 0.95)?.toFixed(0) ?? "n/a"} / ${
        percentile(sortedLatencies, 0.99)?.toFixed(0) ?? "n/a"
      } / ${sortedLatencies.length ? maxLatency.toFixed(0) : "n/a"} ms`,
    );
  } finally {
    measurementActive = false;
    shuttingDown = true;
    await Promise.all(clients.map(closeClient));
  }

  for (const [type, failure] of failures) {
    const level = failure.fatal ? "FAIL" : "WARN";
    if (type === "received 0 balls") {
      console.error("FAIL: received 0 balls; is the simulator running?");
      continue;
    }
    console.error(
      `${level}: ${type}: ${failure.count} occurrence(s); examples: ${failure.examples.join("; ")}`,
    );
  }

  if (hasFatalFailure) {
    process.exitCode = 1;
  } else {
    console.log("PASS: live latency and sequence checks passed.");
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
