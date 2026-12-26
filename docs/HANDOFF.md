# Krikbuzz Live - Agent Handoff

## State and source of truth

- This document describes the current working tree. The simulator speed/metrics
  work is present in source but not yet committed; preserve those changes.
- No authoritative `M1`-`M7` / `G1`-`G2` requirement register is checked in.
  The mapping below groups the implemented features by the commit history and
  current code. Confirm against the original rubric before treating the IDs as
  exact acceptance criteria.
- Current source passed `npm test` (95 API, 5 web, 4 load-logic tests),
  `npm run build`, `npm run lint`, and Prettier checks. Latest API build emits
  `apps/api/dist`; latest web build uses injectManifest and precaches 15 assets.

## Built and working

| Requirement                    | Status / implementation                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| M1 - Identity and roles        | Signup/login, JWT auth, fan/admin role checks, admin seed, PostgreSQL repositories. See [auth.ts](../apps/api/src/auth.ts), [auth-repository.ts](../apps/api/src/auth-repository.ts), [seed-admin.ts](../apps/api/src/seed-admin.ts), and `apps/api/migrations/`.                                                                                                                                                                                                                    |
| M2 - Match data and scorecards | Match/ball APIs and scorecards derived from stored deliveries, including batting, bowling, extras and wickets. See [matches.ts](../apps/api/src/matches.ts), [match-repository.ts](../apps/api/src/match-repository.ts), and [scorecard-service.ts](../apps/api/src/scorecard-service.ts).                                                                                                                                                                                           |
| M3 - Live feed                 | Demo simulator, persisted monotonically increasing per-match sequence, WebSocket replay/catch-up and live fan-out. See [ball-simulator.ts](../apps/api/src/ball-simulator.ts), [websocket-hub.ts](../apps/api/src/websocket-hub.ts), and [match-repository.ts](../apps/api/src/match-repository.ts).                                                                                                                                                                                 |
| M4 - Predictions               | One prediction per user/match/innings/over, closed when the over starts, scored after the over, leaderboard endpoint. See [prediction-repository.ts](../apps/api/src/prediction-repository.ts) and [matches.ts](../apps/api/src/matches.ts).                                                                                                                                                                                                                                         |
| M5 - Fan chat                  | Authenticated, rate-limited chat; keyword prefilter plus LLM moderation; message history and WebSocket events. See [chat-moderation.ts](../apps/api/src/chat-moderation.ts), [chat-rate-limiter.ts](../apps/api/src/chat-rate-limiter.ts), and [matches.ts](../apps/api/src/matches.ts).                                                                                                                                                                                             |
| M6 - Match AI                  | Asynchronous commentary and innings summaries; ask-the-match only selects from a strict Zod-validated registry of nine stat functions, then executes against stored balls and checks numeric claims. See [commentary-service.ts](../apps/api/src/commentary-service.ts), [innings-summary-service.ts](../apps/api/src/innings-summary-service.ts), and [ask-service.ts](../apps/api/src/ask-service.ts).                                                                             |
| M7 - Web app / admin           | React match centre, auth, predictions, chat, questions, leaderboard, admin simulator controls. Admin polls `/api/metrics` every 3 seconds; demo speed is limited to 250-3000 ms, reverts to default after 10 minutes, and resets on restart. See [App.tsx](../apps/web/src/App.tsx), [ball-simulator.ts](../apps/api/src/ball-simulator.ts), and migration `1735000005000_simulation-speed-revert.mjs`.                                                                              |
| G1 - Live delivery gate*       | Load tool checks all requested clients connect, receive live balls, and no live latency sample exceeds 1000 ms. See [loadtest.mjs](../scripts/loadtest.mjs).                                                                                                                                                                                                                                                                                                                         |
| G2 - Replay/reconnect gate*    | Load tool disconnects up to 10 clients for 15 seconds and verifies replay sequence continuity/no duplicates; out-of-order replay is reported. See [loadtest.mjs](../scripts/loadtest.mjs) and [loadtest-logic.mjs](../scripts/loadtest-logic.mjs).                                                                                                                                                                                                                                   |
| PWA                            | `vite-plugin-pwa` injectManifest worker; app-shell precache, network-first cache for match list/scorecards/balls, offline navigation fallback and update prompt. Auth/mutations/WebSocket are not cached. See [vite.config.ts](../apps/web/vite.config.ts), [sw.ts](../apps/web/src/sw.ts), and [README.md](../README.md).                                                                                                                                                           |
| Voice                          | Browser Web Speech API speech recognition fills/submits the match question; optional speech synthesis reads the answer. E2E mocks recognition; real availability depends on browser/platform. See [App.tsx](../apps/web/src/App.tsx) and [match-centre.spec.ts](../apps/web/e2e/match-centre.spec.ts).                                                                                                                                                                               |
| Push                           | VAPID Web Push routes/storage, async wicket notification after broadcast, 8 concurrent sends, 5s send timeout, 404/410 cleanup; worker tolerates malformed payloads and catches notification errors. Unit tests cover payload, cleanup, missing keys and worker cases. See [push-service.ts](../apps/api/src/push-service.ts), [push.ts](../apps/api/src/push.ts), [push-notification-handler.ts](../apps/web/src/push-notification-handler.ts), and [sw.ts](../apps/web/src/sw.ts). |

*G1/G2 labels are descriptive mappings to the gates implemented by the script,
not labels found in project requirements.

## Architecture and design decisions

- `PostgresMatchRepository.appendBall` starts a transaction, takes
  `pg_advisory_xact_lock(hashtextextended(matchId, 0))`, selects
  `COALESCE(MAX(seq), 0) + 1`, inserts, and commits. This serializes sequence
  assignment for concurrent writers to one match.
- The creator stores the ball before publishing `match:<matchId>` to Redis.
  Each API subscribes to `match:*` and fans messages out only to its own
  WebSocket clients. A new socket replays DB rows after `since`; pub/sub balls
  arriving during replay are buffered and drained in sequence order.
- Redis leader lock is owner-tagged `SET NX PX` with a 10-second lease and
  owner-checked Lua renewal/release. One simulator leader writes balls and sends
  wicket pushes. The watchdog exits a stalled leader after 60 seconds startup
  grace and at least `max(30 seconds, 5 tick intervals)` without progress; a
  Redis permit rate-limits exits to one per 2 minutes.
- `LLMRequestCoordinator` bounds provider calls per minute, prioritizes
  moderation over ask/commentary, respects cancellation and opens a circuit on
  provider 429s. Gemini/Groq are supported with fallback; `mock` is the
  no-network default. See [llm-provider.ts](../apps/api/src/llm-provider.ts)
  and [llm-request-coordinator.ts](../apps/api/src/llm-request-coordinator.ts).
- Ask-the-match's registry is `top_scorer`, `top_wicket_taker`, `current_score`,
  `run_rate`, `boundary_count`, `extras`, `last_n_balls`, `partnership`, and
  `runs_in_over`. Model output cannot supply SQL or arbitrary functions;
  validated function results are the source for answers.

## Run, test, load-test, deploy

From repository root (Node 22+, npm 10+):

```powershell
Copy-Item .env.example .env
docker compose -f infra/docker-compose.yml up postgres redis -d
npm ci
npm run dev
```

- Dev URLs: web `http://localhost:5173`, API `http://localhost:3000`,
  WebSocket `ws://localhost:3000/ws`.
- Full local Docker stack: `docker compose -f infra/docker-compose.yml up --build`.
  It starts Postgres, Redis, two API replicas and nginx on port 8080.
- `npm test` runs API tests, web unit tests and load-tool logic tests.
  `npm run build` builds both workspaces; `npm run lint` runs ESLint.
- `npm run test:e2e` runs Playwright; install its browser first with
  `npx playwright install chromium`.
- Run the load tool directly (50 clients / 60 seconds by default):
  `node scripts/loadtest.mjs --url ws://127.0.0.1:8080 --clients 50 --duration 60`.
  It then reconnects up to 10 clients after a 15-second gap.
- API production container: [apps/api/Dockerfile](../apps/api/Dockerfile).
  Its start command applies migrations and seeds the admin before starting the
  compiled server. Web static nginx container:
  [apps/web/Dockerfile](../apps/web/Dockerfile); API and WebSocket origins are
  build-time inputs.
- Railway topology expected from these artifacts: Web, API, PostgreSQL and
  Redis services; API replicas share PostgreSQL/Redis. Compose documents the
  two-replica topology, but no Railway project config or production domains are
  committed. Obtain actual service domains from Railway before publishing them.
- Environment variable **names only**: `PORT`, `API_PORT`, `WEB_PORT`,
  `NODE_ENV`, `CORS_ORIGIN`, `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`,
  `INSTANCE_ID`, `SIMULATION_INTERVAL_MS`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`,
  `ADMIN_NAME`, `LLM_PROVIDER`, `LLM_MAX_CALLS_PER_MINUTE`, `LLM_API_KEY`,
  `GEMINI_API_KEY`, `GROQ_API_KEY`, `LLM_MODEL`, `LLM_TIMEOUT_MS`,
  `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `VITE_API_URL`,
  `VITE_WS_URL`. Never copy `.env` values into handoff/docs or commit `.env`.

## Live URLs and observed load result

- Verified local API/proxy: `http://127.0.0.1:8080/api/health` returned
  `{"status":"ok"}`. Direct port 3000 was unavailable at verification time.
- Shared browser tab points at `http://127.0.0.1:4173/match/demo`, but port
  4173 was unavailable to the shell probe; rebuild and run the preview to
  verify it. No production/Railway URLs are present in the repository.
- Load test run against the local nginx/WebSocket endpoint at
  `ws://127.0.0.1:8080`: 50/50 clients connected, 0 unexpected closes,
  700 ball messages received; live latency p50/p95/p99/max was
  16/21/22/23 ms; sequence/reconnect checks passed.
- **Important:** the running local API reported `simulator: null` from
  `/api/metrics`, although current source supplies simulator metrics. Treat
  that Compose image as stale relative to the working tree; rebuild it before
  validating the latest simulator changes. The load result measures that
  currently running stack, not necessarily the current source revision.

## Unfinished / known issues / prioritized TODO

1. **Compiled startup protection:** `.github/workflows/ci.yml` runs lint and
   tests, but not build, browser E2E, or a compiled-server health smoke test.
   Add a script/CI step that builds, starts `apps/api/dist/server.js` against
   CI Postgres/Redis, and asserts `/api/health` returns `{"status":"ok"}`.
2. **Push import failure isolation:** `push-service.ts` statically imports
   `web-push`. Missing/failed module resolution occurs before its VAPID
   fallback can run and may stop server startup. Use a guarded dynamic load or
   equivalent optional initialization; test unavailable module and no VAPID.
   Audit compiled ESM imports for similar CJS/default-export assumptions.
3. **Rebuild and smoke the latest tree:** rebuild the local Compose services,
   apply migration `1735000005000_simulation-speed-revert.mjs`, and verify
   `/api/metrics.simulator` is populated, speed limits/expiry work, and health
   stays green. Preserve the uncommitted changes already in this working tree.
4. **Final UI/PWA checks:** run `npm run test:e2e`, exercise admin metric polling
   and 422 feedback, then build/preview and repeat the README's offline
   scorecard and push-click checks. Real browser push delivery has not been
   demonstrated by the unit tests.
5. **Deployment documentation:** obtain actual Railway service names/domains,
   confirm API/Web/DB/Redis environment wiring and CORS, then record URLs here.
   Current Compose does not pass every optional environment setting through
   (notably VAPID and provider-specific LLM keys).
6. **README cleanup:** its Scripts section describes `npm test` as API-only,
   while it runs API, web and load-logic tests; document voice coverage and
   verify the load-test invocation in PowerShell. Update after Railway URLs
   are confirmed.
