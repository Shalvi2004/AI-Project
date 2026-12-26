import assert from "node:assert/strict";
import test from "node:test";
import {
  inspectClientDelivery,
  inspectReplaySequences,
  measureBallLatency,
} from "./loadtest-logic.mjs";

test("measures live ball latency from createdAt", () => {
  assert.deepEqual(measureBallLatency({ createdAt: 1234 }, 1300), {
    kind: "live",
    latency: 66,
  });
});

test("does not measure replayed balls", () => {
  assert.deepEqual(
    measureBallLatency({ replay: true, createdAt: 1234 }, 1300),
    { kind: "replay" },
  );
});

test("reports replay gaps, duplicates, and out-of-order sequences", () => {
  assert.deepEqual(inspectReplaySequences([3, 2, 2, 5], 1, 5), {
    missing: [4],
    duplicates: [2],
    outOfOrder: [2],
  });
});

test("detects insufficient connections and clients with no live balls", () => {
  assert.deepEqual(
    inspectClientDelivery(3, [
      { id: 1, connected: true, liveBalls: 0 },
      { id: 2, connected: true, liveBalls: 2 },
      { id: 3, connected: false, liveBalls: 0 },
    ]),
    {
      connectedCount: 2,
      liveBallCount: 2,
      hasNoLiveBalls: false,
      clientsWithNoBalls: [1],
      hasInsufficientConnections: true,
    },
  );

  assert.equal(
    inspectClientDelivery(2, [
      { id: 1, connected: true, liveBalls: 0 },
      { id: 2, connected: true, liveBalls: 0 },
    ]).hasNoLiveBalls,
    true,
  );
});
