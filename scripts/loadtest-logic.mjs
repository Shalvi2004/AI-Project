export function measureBallLatency(message, receivedAt) {
  if (message.replay === true) return { kind: "replay" };
  if (
    typeof message.createdAt !== "number" ||
    !Number.isFinite(message.createdAt)
  ) {
    return { kind: "invalid-created-at" };
  }
  return { kind: "live", latency: receivedAt - message.createdAt };
}

export function inspectReplaySequences(sequences, since, through) {
  const seen = new Set();
  const duplicates = [];
  const outOfOrder = new Set();
  let previous = since;

  for (const seq of sequences) {
    if (seen.has(seq)) duplicates.push(seq);
    seen.add(seq);
    if (seq < previous) outOfOrder.add(seq);
    previous = seq;
  }

  const missing = [];
  for (let seq = since + 1; seq <= through; seq += 1) {
    if (!seen.has(seq)) missing.push(seq);
  }

  return { missing, duplicates, outOfOrder: [...outOfOrder] };
}

export function inspectClientDelivery(requestedClients, clients) {
  const connected = clients.filter((client) => client.connected);
  const liveBallCount = connected.reduce(
    (count, client) => count + client.liveBalls,
    0,
  );
  return {
    connectedCount: connected.length,
    liveBallCount,
    hasNoLiveBalls: liveBallCount === 0,
    clientsWithNoBalls: connected
      .filter((client) => client.liveBalls === 0)
      .map((client) => client.id),
    hasInsufficientConnections: connected.length < requestedClients,
  };
}
