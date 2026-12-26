# Krikbuzz Live architecture

## System overview

```mermaid
flowchart LR
  Fan[Fan browser / PWA]
  Admin[Admin browser]
  Edge[Railway edge / nginx]
  API1[API instance A]
  API2[API instance B]
  Redis[(Redis)]
  PG[(PostgreSQL)]
  LLM[LLM provider<br/>Gemini or Groq]
  Push[Browser push service]
  Leader[Simulator leader<br/>watchdog]

  Fan -->|HTTPS, REST, WSS| Edge
  Admin -->|HTTPS, REST, WSS| Edge
  Edge --> API1
  Edge --> API2
  API1 <-->|match pub/sub| Redis
  API2 <-->|match pub/sub| Redis
  API1 <-->|leader lease| Redis
  API2 <-->|leader lease| Redis
  API1 --> PG
  API2 --> PG
  Leader -. runs within the lock-holding API instance .-> API1
  Leader -. or .-> API2
  Leader -->|persist sequenced balls| PG
  Leader -->|publish live events| Redis
  API1 -->|moderation, Ask, commentary| LLM
  API2 -->|moderation, Ask, commentary| LLM
  Leader -->|wicket notifications| Push
  Push -->|Web Push| Fan
```

In the local Compose stack, nginx routes HTTP and WebSocket traffic to two API
instances. In a Railway deployment, the web and API are separate services with
their own public domains; the API replicas share Railway PostgreSQL and Redis.
The deployment domains documented in the root [README](../README.md) are the
configured live origins, not a guarantee of uptime.

## Request and event flow

### Persisted live deliveries

1. The simulator leader generates a delivery and asks the PostgreSQL match
   repository to append it.
2. `appendBall` serializes sequence allocation for a match with a PostgreSQL
   transaction-level advisory lock and stores the next monotonically increasing
   `seq`.
3. Only after persistence succeeds, the simulator publishes the ball on the
   Redis `match:<matchId>` channel.
4. Every API instance subscribes to `match:*` and sends events to the WebSocket
   clients connected to that instance. Other event kinds include leaderboard
   updates, commentary, innings summaries, and chat messages.

This makes PostgreSQL the source of truth for delivery history; Redis pub/sub is
the low-latency distribution path, not the replay store.

### Reconnect and catch-up

A browser connects to `/ws?matchId=<id>&since=<seq>`, where `since` is its last
contiguously processed ball sequence. The API reads persisted rows with a higher
sequence from PostgreSQL, sorts and sends them as replay events, and buffers
concurrent Redis deliveries while replay is in progress. It then drains buffered
live events in sequence order. Per-client sequence checks suppress deliveries
at or below the last sequence, and the client resumes from its last received
sequence after a disconnect. The HTTP equivalent is
`GET /api/matches/:id/balls?since=<seq>`.

### Simulator leadership and recovery

Every API process can compete for the demo simulator lease in Redis. The lock
uses an owner-tagged `SET NX PX` lease with a 10-second expiry and owner-checked
renewal and release; a process that does not own the lease does not simulate.
Acquisition is retried, allowing another instance to take over after a leader
stops renewing or exits.

The simulator initializes from persisted state so process restarts continue the
ball sequence rather than creating duplicate sequence numbers. Its watchdog
allows 60 seconds of startup grace, then exits a stalled leader if no ball has
progressed for at least the larger of 30 seconds or five configured tick
intervals. A Redis permit limits watchdog exits to one per two minutes across
restarts. An admin pause is process-local and ends on restart; a temporary speed
override reverts after ten minutes and also resets to the configured default on
restart.

### AI boundaries and fallback behavior

The Ask-the-match provider can choose only a function and arguments from a
Zod-validated registry of vetted statistics. The API executes the function
against match data and verifies numeric claims in the response against those
results. It refuses questions outside the available statistics. It does not
give the model SQL or unrestricted access to the database.

Commentary generation is asynchronous and does not delay delivery publication.
It receives only the current ball's data and falls back to a short template if
generation fails or exceeds its timeout. Gemini is supported as the primary
provider with optional Groq fallback; `mock` is the no-network default. A
request coordinator bounds provider calls, prioritizes moderation, honors
cancellation, and opens a circuit after provider rate limiting.

### Storage and other services

- **PostgreSQL** stores accounts, matches, deliveries, simulation state,
  predictions and scores, chat history, innings summaries, and push
  subscriptions. Migrations are in `apps/api/migrations/`.
- **Redis** carries cross-instance match events, the simulator lease and
  watchdog permit, and sliding-window rate-limit state.
- **Web Push** sends wicket notifications to saved browser subscriptions. It is
  optional: missing or invalid VAPID configuration disables push without
  preventing normal API startup.
- **PWA service worker** caches the app shell and network-first GET responses
  for match lists, scorecards, and ball history. It does not cache sign-in,
  mutations, or the live WebSocket.

## Scaling considerations at 100,000 fans

The first practical bottlenecks are expected to be per-node WebSocket connection
capacity and CPU spent fanning events out to local sockets. Redis pub/sub then
multiplies each match event across API instances. PostgreSQL may be stressed by
reconnect storms and unbounded `since=0` history replays; LLM provider
rate-limits are another independent ceiling. These are capacity risks, not
measured 100,000-fan results.

Mitigations to evaluate and load-test:

- Add API/WebSocket nodes horizontally and shard fan traffic by match where
  practical.
- Maintain a bounded cached ring buffer for recent replay, retain PostgreSQL as
  the durable history, and cap how much replay one reconnect can request.
- Batch and coalesce non-ball updates and avoid unnecessary per-client work.
- Put cacheable `GET /api/matches/:id/balls` responses behind a CDN only with
  cache keys and freshness rules that preserve the requested `since` semantics.
- Queue and cache eligible LLM calls; keep rate limits and provider fallbacks.

These are future scale measures. They are not represented as implemented
features.

## Code map

| Concern                                 | Implementation                                                                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| HTTP composition and health/metrics     | [`apps/api/src/app.ts`](../apps/api/src/app.ts)                                                                                    |
| API startup, integrations, shutdown     | [`apps/api/src/server.ts`](../apps/api/src/server.ts)                                                                              |
| Match and prediction contracts          | [`apps/api/src/matches.ts`](../apps/api/src/matches.ts)                                                                            |
| Persistence and ball sequence           | [`apps/api/src/match-repository.ts`](../apps/api/src/match-repository.ts)                                                          |
| Simulator and watchdog                  | [`apps/api/src/ball-simulator.ts`](../apps/api/src/ball-simulator.ts)                                                              |
| Redis simulator lease                   | [`apps/api/src/redis-simulation-lock.ts`](../apps/api/src/redis-simulation-lock.ts)                                                |
| WebSocket replay, buffering and fan-out | [`apps/api/src/websocket-hub.ts`](../apps/api/src/websocket-hub.ts)                                                                |
| Authentication and role checks          | [`apps/api/src/auth.ts`](../apps/api/src/auth.ts)                                                                                  |
| Ask-the-match and LLM providers         | [`apps/api/src/ask-service.ts`](../apps/api/src/ask-service.ts), [`apps/api/src/llm-provider.ts`](../apps/api/src/llm-provider.ts) |
| PWA, match centre, voice entry          | [`apps/web/src/App.tsx`](../apps/web/src/App.tsx), [`apps/web/src/sw.ts`](../apps/web/src/sw.ts)                                   |
