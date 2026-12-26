# Krikbuzz Live

Real-time cricket match centre built as a TypeScript monorepo. The API persists
ball-by-ball match data, streams live events over WebSockets, and powers
scorecards, predictions, chat, and match questions. The React web app includes
an installable PWA experience.

## Live app

- **Web:** [https://web-production-b0b8e2e2.up.railway.app](https://web-production-b0b8e2e2.up.railway.app)
- **API:** [https://ai-project-production-4febc421.up.railway.app](https://ai-project-production-4febc421.up.railway.app)
- **API health:** [`/api/health`](https://ai-project-production-4febc421.up.railway.app/api/health)

### Lighthouse snapshot

Single Lighthouse run of the live match page (`/match/demo`), captured
December 26, 2026:

| Performance | Accessibility | Best Practices | SEO |
| ----------- | ------------- | -------------- | --- |
| 73          | 96            | 100            | 91  |

Scores are a snapshot and can vary with device, network, and audit conditions.

![Lighthouse report for the live match page](docs/images/lighthouse-match-page-2026-12-26.png)

To provision the admin account, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the
API service environment. The API startup seeder creates or updates that address
as an admin; use a strong password of at least 12 characters and share it only
through a private secret-management channel. No real admin password belongs in
this repository or its documentation. Public signup creates fan accounts only.

## Architecture

```mermaid
flowchart LR
  Browser[Web client / PWA]
  Admin[Admin client]
  Edge[Railway edge or nginx]
  API1[API instance A]
  API2[API instance B]
  Redis[(Redis<br/>pub/sub + simulator leader lock)]
  PG[(PostgreSQL)]
  LLM[LLM provider<br/>Gemini / Groq fallback / mock]
  Simulator[Simulator leader<br/>with watchdog]
  Push[Web Push service]

  Browser -->|HTTPS, REST, WSS| Edge
  Admin -->|HTTPS, REST, WSS| Edge
  Edge --> API1
  Edge --> API2
  API1 <--> Redis
  API2 <--> Redis
  API1 --> PG
  API2 --> PG
  Simulator -. lock-holder process .-> API1
  Simulator -. or .-> API2
  Simulator -->|persist sequenced balls| PG
  Simulator -->|publish live events| Redis
  API1 -->|Ask, commentary, moderation| LLM
  API2 -->|Ask, commentary, moderation| LLM
  Simulator -->|wicket notifications| Push
  Push --> Browser
```

In the local Compose stack, nginx balances requests and WebSocket upgrades
across two API instances. Each API subscribes to Redis match channels and fans
events out to its own connected clients. PostgreSQL is the source of truth for
ball history and sequence numbers. Redis also provides the owner-checked,
renewable simulator lease. The simulator watchdog exits a stalled leader so a
service restart can recover leadership safely.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for event flow, reconnect
behavior, reliability details, and scaling considerations.

## Feature map

The M1–M7 mappings below group the features implemented in the current code;
there is no checked-in authoritative requirement register. G1 and G2 are
descriptive names for the load-test delivery and replay checks, not labels
present in a project rubric.

| ID    | Feature                                                                                                            | Main implementation                                                                                                                                                                                                                                    |
| ----- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| M1    | Fan/admin identity, signup and login, JWT roles, PostgreSQL users, admin seeding                                   | [`apps/api/src/auth.ts`](apps/api/src/auth.ts), [`apps/api/src/auth-repository.ts`](apps/api/src/auth-repository.ts), [`apps/api/src/seed-admin.ts`](apps/api/src/seed-admin.ts), `apps/api/migrations/`                                               |
| M2    | Match list, persisted balls, derived batting/bowling scorecards and extras                                         | [`apps/api/src/matches.ts`](apps/api/src/matches.ts), [`apps/api/src/match-repository.ts`](apps/api/src/match-repository.ts), [`apps/api/src/scorecard-service.ts`](apps/api/src/scorecard-service.ts)                                                 |
| M3    | Demo ball simulator, monotonic sequence, WebSocket live feed, replay and reconnect                                 | [`apps/api/src/ball-simulator.ts`](apps/api/src/ball-simulator.ts), [`apps/api/src/websocket-hub.ts`](apps/api/src/websocket-hub.ts), [`apps/web/src/useMatchSocket.ts`](apps/web/src/useMatchSocket.ts)                                               |
| M4    | Per-over run predictions, scoring and leaderboard                                                                  | [`apps/api/src/prediction-repository.ts`](apps/api/src/prediction-repository.ts), [`apps/api/src/matches.ts`](apps/api/src/matches.ts)                                                                                                                 |
| M5    | Authenticated, rate-limited chat with keyword and LLM moderation                                                   | [`apps/api/src/chat-moderation.ts`](apps/api/src/chat-moderation.ts), [`apps/api/src/chat-rate-limiter.ts`](apps/api/src/chat-rate-limiter.ts), [`apps/api/src/matches.ts`](apps/api/src/matches.ts)                                                   |
| M6    | Ask-the-match, asynchronous ball commentary and innings summaries                                                  | [`apps/api/src/ask-service.ts`](apps/api/src/ask-service.ts), [`apps/api/src/commentary-service.ts`](apps/api/src/commentary-service.ts), [`apps/api/src/innings-summary-service.ts`](apps/api/src/innings-summary-service.ts)                         |
| M7    | React match centre, fan flows and admin simulator controls/metrics                                                 | [`apps/web/src/App.tsx`](apps/web/src/App.tsx), [`apps/api/src/ball-simulator.ts`](apps/api/src/ball-simulator.ts), [`apps/api/src/app.ts`](apps/api/src/app.ts)                                                                                       |
| G1    | Load gate: all requested clients connect and receive live balls; live latency must stay at or below 1,000 ms       | [`scripts/loadtest.mjs`](scripts/loadtest.mjs)                                                                                                                                                                                                         |
| G2    | Reconnect gate: disconnect up to 10 clients for 15 seconds and check replay for missing/duplicate sequence numbers | [`scripts/loadtest.mjs`](scripts/loadtest.mjs), [`scripts/loadtest-logic.mjs`](scripts/loadtest-logic.mjs)                                                                                                                                             |
| Bonus | Installable PWA with cached scorecard and ball history for offline reading                                         | [`apps/web/vite.config.ts`](apps/web/vite.config.ts), [`apps/web/src/sw.ts`](apps/web/src/sw.ts)                                                                                                                                                       |
| Bonus | Voice input for Ask-the-match and optional spoken answers                                                          | [`apps/web/src/App.tsx`](apps/web/src/App.tsx), [`apps/web/e2e/match-centre.spec.ts`](apps/web/e2e/match-centre.spec.ts)                                                                                                                               |
| Bonus | Web Push notification subscriptions and wicket notifications                                                       | [`apps/api/src/push.ts`](apps/api/src/push.ts), [`apps/api/src/push-service.ts`](apps/api/src/push-service.ts), [`apps/web/src/WicketNotificationsToggle.tsx`](apps/web/src/WicketNotificationsToggle.tsx), [`apps/web/src/sw.ts`](apps/web/src/sw.ts) |

The PWA caches the app shell and network-first GET responses for match lists,
scorecards, and ball history. It does not cache authentication, POST requests,
or the live socket. Voice recognition depends on browser/platform Web Speech API
support. Push requires valid VAPID keys and browser permission.

## Setup and run

### Prerequisites

- Node.js 22 or newer and npm 10 or newer
- Docker with Docker Compose for local PostgreSQL and Redis
- Chromium for Playwright browser tests

### Environment variables

Copy `.env.example` to `.env` and replace placeholders locally. Values below are
examples, not credentials. The API requires a `JWT_SECRET` of at least 32
characters; use a randomly generated secret. The admin password must be at
least 12 characters.

| Name                        | Purpose                                                                       | Example                                                  | Required                      |
| --------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------- | ----------------------------- |
| `NODE_ENV`                  | Runtime environment                                                           | `development`                                            | No                            |
| `PORT`                      | Platform-provided API or web container listen port                            | Set by Railway                                           | Deployment                    |
| `API_PORT`                  | Local API listen port; used if `PORT` is unset                                | `3000`                                                   | No                            |
| `WEB_PORT`                  | Local Vite development server port                                            | `5173`                                                   | No                            |
| `DATABASE_URL`              | PostgreSQL connection string                                                  | `postgres://postgres:postgres@localhost:5432/krikbuzz`   | Yes, API                      |
| `REDIS_URL`                 | Redis connection string                                                       | `redis://localhost:6379`                                 | Yes, API                      |
| `JWT_SECRET`                | JWT signing secret; minimum 32 characters                                     | `<generate-a-long-random-secret>`                        | Yes, API                      |
| `CORS_ORIGIN`               | Comma-separated exact browser origins, with scheme and optional port, no path | `https://web-production-b0b8e2e2.up.railway.app`         | Production cross-origin       |
| `INSTANCE_ID`               | Stable label for API metrics                                                  | `api-1`                                                  | No; generated if omitted      |
| `SIMULATION_INTERVAL_MS`    | Demo tick speed, 250–3000 ms                                                  | `3000`                                                   | No                            |
| `ADMIN_EMAIL`               | Admin account email; configure together with password                         | `admin@example.com`                                      | For admin seeding             |
| `ADMIN_PASSWORD`            | Admin password; minimum 12 characters                                         | `<set-in-secret-manager>`                                | For admin seeding             |
| `ADMIN_NAME`                | Admin display name, up to 100 characters                                      | `Administrator`                                          | No                            |
| `LLM_PROVIDER`              | Primary LLM: `mock`, `gemini`, or `groq`                                      | `mock`                                                   | No                            |
| `LLM_MAX_CALLS_PER_MINUTE`  | LLM request coordinator limit                                                 | `10`                                                     | No                            |
| `LLM_API_KEY`               | Shared provider key when provider-specific key is absent                      | `<provider-key>`                                         | If selected provider needs it |
| `GEMINI_API_KEY`            | Gemini key; can be primary or Groq-fallback companion                         | `<gemini-key>`                                           | If using Gemini               |
| `GROQ_API_KEY`              | Groq key; can be primary or Gemini fallback                                   | `<groq-key>`                                             | If using Groq/fallback        |
| `LLM_MODEL`                 | Model name override for the selected primary provider                         | `gemini-3.8-flash`                                       | No                            |
| `LLM_TIMEOUT_MS`            | LLM request timeout                                                           | `2000`                                                   | No                            |
| `CHAT_MODERATION_BLOCKLIST` | Additional comma-separated normalized terms blocked before an LLM check       | Empty                                                    | No                            |
| `VAPID_PUBLIC_KEY`          | Web Push public key                                                           | `<vapid-public-key>`                                     | No; needed for push           |
| `VAPID_PRIVATE_KEY`         | Web Push private key                                                          | `<vapid-private-key>`                                    | No; needed for push           |
| `VAPID_SUBJECT`             | VAPID contact URI (`mailto:` or HTTPS)                                        | `mailto:admin@example.com`                               | No; needed for push           |
| `VITE_API_URL`              | Web build-time API origin                                                     | `https://ai-project-production-4febc421.up.railway.app`  | Production web build          |
| `VITE_WS_URL`               | Web build-time WebSocket URL including `/ws`                                  | `wss://ai-project-production-4febc421.up.railway.app/ws` | Production web build          |

For production, configure `CORS_ORIGIN` to the exact web origin. Set
`VITE_API_URL` and `VITE_WS_URL` when building the web image; these are build
inputs, not runtime settings. If using Gemini with Groq fallback, set both
provider keys. With `LLM_PROVIDER=mock`, no external LLM request is made.
The mock provider is refused in production. A real provider key enables the
LLM moderation layer; without one, the API warns that keyword moderation is
the only available layer. Run database migrations before starting the API to
create the moderation audit and mute tables.

### Start local infrastructure and development servers

From the repository root in PowerShell:

```powershell
Copy-Item .env.example .env
docker compose -f infra/docker-compose.yml up postgres redis -d
npm ci
npm run dev
```

`npm run dev` migrates the database, runs the optional admin seeder, then starts
the API and Vite development server. Open the web app at
`http://localhost:5173`; the API health endpoint is
`http://localhost:3000/api/health`. The `.env` file starts with blank admin
values; set both admin values in it if you want a seeded admin account.

To run the full local container topology instead:

```powershell
Copy-Item .env.example .env
docker compose -f infra/docker-compose.yml up --build
```

This Compose file starts PostgreSQL, Redis, two API instances, and nginx on
`http://localhost:8080`. It does not include the web app.

### Migrations and admin seeding

The API production start script applies pending migrations and then seeds the
admin before starting the compiled server. For explicit local migration
commands:

```powershell
npm run migrate:up --workspace @krikbuzz/api
npm run migrate:down --workspace @krikbuzz/api
```

To seed manually after building the API, first set `ADMIN_EMAIL`,
`ADMIN_PASSWORD`, and `DATABASE_URL` in the process environment, then run:

```powershell
npm run build --workspace @krikbuzz/api
npm run seed:admin --workspace @krikbuzz/api
```

The seeder skips when both admin variables are unset; if only one is set or the
password is shorter than 12 characters, it fails rather than creating a
partial account. Seeding an existing admin email updates its name/password and
ensures its role remains `admin`.

## API reference

All HTTP paths below are under `/api`. JSON request bodies use
`Content-Type: application/json`. Authenticated requests use
`Authorization: Bearer <token>`. Signup and login tokens expire after one hour.
The demo match is seeded by migration; unknown match IDs return `404`.

### Health and metrics

| Method and path | Auth   | Purpose                                                         |
| --------------- | ------ | --------------------------------------------------------------- |
| `GET /health`   | Public | Liveness response                                               |
| `GET /metrics`  | Public | Instance, WebSocket-client, simulator-leader and uptime metrics |

```http
GET /api/health
```

```json
{ "status": "ok" }
```

`GET /api/metrics` returns `instanceId`, `connectedClients`,
`clientsPerMatch`, `isSimulatorLeader`, `simulator` (or `null` when unavailable),
and `uptime`. The simulator metrics are provided by the running API process.
Example response:

```json
{
  "instanceId": "api-1",
  "connectedClients": 2,
  "clientsPerMatch": { "demo": 2 },
  "isSimulatorLeader": true,
  "simulator": {
    "running": true,
    "paused": false,
    "intervalMs": 1500,
    "lastBallAt": 1767225600000,
    "leaderInstanceId": "api-1"
  },
  "uptime": 120
}
```

### Authentication

| Method and path     | Auth   | Request                                                              | Success response                                                                                   |
| ------------------- | ------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `POST /auth/signup` | Public | `{"email":"fan@example.com","password":"<password>","name":"A Fan"}` | `201 {"token":"<jwt>","user":{"id":"<id>","email":"fan@example.com","name":"A Fan","role":"fan"}}` |
| `POST /auth/login`  | Public | `{"email":"fan@example.com","password":"<password>"}`                | `200 {"token":"<jwt>","user":{"id":"<id>","email":"fan@example.com","name":"A Fan","role":"fan"}}` |

Signup always creates a `fan`, regardless of extra submitted fields. Admin
accounts are provisioned only through the environment-driven seeder.

### Matches, balls, scorecards, and questions

| Method and path                      | Auth   | Request                                            | Success response                                                                                                                                                                                                                                                                                             |
| ------------------------------------ | ------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /matches`                       | Public | None                                               | `{"matches":[{"id":"demo","home_team":"...","away_team":"...","format":"T20","status":"live","created_at":"...","updated_at":"..."}]}`                                                                                                                                                                       |
| `GET /matches/:id/balls?since=<seq>` | Public | `since` is a non-negative integer; defaults to `0` | `{"balls":[{"seq":1,"createdAt":1760000000000,"innings":1,"over":0,"ball_in_over":1,"batter":"...","bowler":"...","runs_bat":1,"extra_type":null,"extra_runs":0,"is_legal":true,"wicket_type":null,"player_out":null}]}`                                                                                     |
| `GET /matches/:id/scorecard`         | Public | None                                               | `{"match_id":"demo","innings":[{"innings":1,"runs":0,"wickets":0,"legal_balls":0,"overs":"0.0","run_rate":0,"batters":[],"current_batters":[],"bowlers":[],"current_bowler":null,"extras":{"total":0,"wides":0,"no_balls":0,"byes":0,"leg_byes":0,"penalty":0},"fall_of_wickets":[],"innings_over":false}]}` |
| `POST /matches/:id/ask`              | Public | `{"question":"Who scored the most?"}`              | `200 {"answer":"<answer grounded in match data>"}; LLM outage without a deterministic match is `{"answer":"I couldn't process that right now, please try again","unavailable":true}`                                                                                                                         |

Ball sequence numbers are strictly increasing per match. The balls endpoint
returns rows whose `seq` is greater than `since`, ascending, and retains history
across simulator cycles. Scorecards derive legal overs, totals, batting and
bowling figures, extras, and fall of wickets from the current match cycle.
Ask-the-match routes common stat questions deterministically before consulting
the LLM, and caches identical answers briefly per match sequence. Empty innings
report that no runs have been scored. Out-of-scope questions receive
`I can't answer that from this match's data.`; provider or processing failures
that cannot be handled deterministically return HTTP 200 with `unavailable:true`.

### Simulator administration

| Method and path              | Auth  | Request                                     | Success response                                        |
| ---------------------------- | ----- | ------------------------------------------- | ------------------------------------------------------- |
| `POST /matches/:id/simulate` | Admin | `{"action":"start"}` or `{"action":"stop"}` | `{"simulation":{"is_running":true,"interval_ms":3000}}` |
| `POST /matches/:id/simulate` | Admin | `{"action":"speed","intervalMs":1500}`      | `{"simulation":{"is_running":true,"interval_ms":1500}}` |

Only the `demo` match can be controlled. Speed must be an integer from 250
through 3000 milliseconds. Admin pause ends on process restart; a custom speed
reverts after ten minutes and to the configured default after restart.

### Predictions and leaderboard

| Method and path                 | Auth      | Request                                  | Success response                                                                                                                            |
| ------------------------------- | --------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /matches/:id/predictions` | Fan/admin | `{"innings":1,"over":2,"bucket":"6-10"}` | `201 {"prediction":{"id":"<id>","user_id":"<id>","match_id":"demo","innings":1,"over":2,"bucket":"6-10","points":null,"created_at":"..."}}` |
| `GET /matches/:id/predictions`  | Fan/admin | None                                     | `{"predictions":[{"id":"<id>","user_id":"<id>","match_id":"demo","innings":1,"over":2,"bucket":"6-10","points":null,"created_at":"..."}]}`  |
| `GET /matches/:id/leaderboard`  | Public    | None                                     | `{"leaderboard":[{"user_id":"<id>","name":"A Fan","points":10,"predictions":1}]}`                                                           |

Allowed buckets are `0-5`, `6-10`, and `11+`. A user may make one prediction
per match, innings, and over, before that over starts. Completed overs score
10 points for an exact bucket, 3 for an adjacent bucket, and 0 otherwise.

### Chat

| Method and path          | Auth      | Request               | Success response                                                                                                                     |
| ------------------------ | --------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /matches/:id/chat` | Fan/admin | `{"text":"Come on!"}` | `201 {"message":{"type":"chat","id":"<id>","match_id":"demo","user_id":"<id>","name":"A Fan","text":"Come on!","created_at":"..."}}` |
| `GET /matches/:id/chat`  | Public    | None                  | `{"messages":[{"id":"<id>","match_id":"demo","user_id":"<id>","name":"A Fan","text":"Come on!","created_at":"..."}]}`                |

Chat history returns up to the latest 100 messages in chronological order.
Posting is limited to five messages per user in a rolling 10-second window.
Messages are normalized and keyword-filtered before the configured strict-JSON
moderation provider; if the provider is unavailable, stricter heuristics run
alongside the keyword layer. Rejected content returns HTTP 422 with
`{"error":"message_blocked","reason":"..."}` and is neither stored nor
broadcast. Three blocks in ten minutes mute the user for five minutes and
return `429`. Audit events keep only an 80-character preview. WebSocket chat
is broadcast-only; clients must post through the authenticated REST route.

### Web Push

Push routes are available when the API initializes its push dependencies.
Requests are rate-limited by client IP.

| Method and path          | Auth                  | Request                                                                                                                               | Success response                     |
| ------------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `GET /push/public-key`   | Public                | None                                                                                                                                  | `{"publicKey":"<vapid-public-key>"}` |
| `POST /push/subscribe`   | Optional bearer token | `{"subscription":{"endpoint":"https://push.example.invalid/subscription","keys":{"p256dh":"<key>","auth":"<key>"}},"matchId":"demo"}` | `201 {"subscribed":true}`            |
| `POST /push/unsubscribe` | Public                | `{"endpoint":"https://push.example.invalid/subscription"}`                                                                            | `{"unsubscribed":true}`              |

The browser subscription is associated with the selected match. A wicket event
is sent to that match's subscriptions when VAPID is enabled. Missing/invalid
VAPID configuration disables push; the public-key and subscribe routes then
return `503`.

### WebSocket contract

Connect to:

```text
wss://ai-project-production-4febc421.up.railway.app/ws?matchId=demo&since=0
```

For local development use `ws://localhost:3000/ws?matchId=demo&since=0`. The
`matchId` query is required; `since` is an optional non-negative integer
sequence. Ball messages carry the persisted delivery data plus `type: "ball"`,
`seq`, and server `createdAt` milliseconds. Replayed messages also carry
`"replay":true`; live events include `sentAt`. Other event shapes are:

```json
{ "type": "commentary", "seq": 1, "text": "..." }
{ "type": "leaderboard" }
{ "type": "chat", "id": "...", "match_id": "demo", "user_id": "...", "name": "...", "text": "...", "created_at": "..." }
{ "type": "innings_summary", "innings": 1, "highlights": ["...", "...", "..."] }
```

The server replays persisted balls after `since`, buffers live arrivals during
replay, and drains them by sequence. The browser reconnects from its last
received sequence and deduplicates by `seq`.

### Error responses

Errors use JSON, generally `{"error":"<message>"}`. Validation errors may use a
more specific error message or include a `reason`.

| HTTP  | Meaning and representative cases                                                             |
| ----- | -------------------------------------------------------------------------------------------- |
| `400` | Invalid request body, query parameter, or push subscription                                  |
| `401` | Missing, invalid, or expired bearer token; invalid login                                     |
| `403` | Non-admin attempted a protected simulator action; disallowed CORS origin                     |
| `404` | Unknown match                                                                                |
| `409` | Duplicate signup email, duplicate prediction, or prediction submitted after its over started |
| `422` | Simulator speed outside 250–3000 ms; chat content rejected by moderation                     |
| `429` | Chat or push rate limit; `Retry-After` is set                                                |
| `503` | Optional simulator, chat, match questions, or Web Push dependency unavailable                |
| `500` | Unhandled server error                                                                       |

Signup/login validation failures return `400`; the status codes above are not an
exhaustive list of all possible transport or infrastructure failures.

## Testing and load results

### Test commands

```powershell
# API unit and HTTP contract tests
npm run test --workspace @krikbuzz/api

# Web unit tests
npm run test --workspace @krikbuzz/web

# Full test command (API, web, and load-test logic)
npm test

# Build all workspaces and lint
npm run build
npm run lint

# Browser end-to-end tests (install Chromium once)
npx playwright install chromium
npm run test:e2e

# End-to-end API contract smoke test (requires a running demo simulator)
npm run smoke -- --url http://localhost:3000
```

API HTTP contract assertions are part of the API Vitest suite; there is no
separate contract-test script. The PostgreSQL prediction integration test is
enabled when `DATABASE_URL` is set and requires a migrated test database.
`.github/workflows/ci.yml` runs `npm ci`, `npm run lint`, and `npm test` with
PostgreSQL and Redis services. CI does not currently run the build or Playwright
E2E suite.

The smoke runner takes an API base URL (`http://` or `https://`) and optionally
admin credentials:

```powershell
$env:SMOKE_ADMIN_EMAIL = "admin@example.com"
$env:SMOKE_ADMIN_PASSWORD = "<set-in-secret-manager>"
npm run smoke -- --url https://ai-project-production-4febc421.up.railway.app
```

You can instead pass `--admin-email` and `--admin-password`. Without admin
credentials, the admin authorization check is reported as `SKIP`; all other
checks still run. The smoke test creates a uniquely named fan, a prediction,
and chat messages in the demo match, so use it only against a deployment where
test data is acceptable. Its admin request uses an invalid speed as a
non-mutating authorization check.

### Load test

Start the demo simulator and a reachable API/WebSocket endpoint, then run from
the repository root:

```powershell
npm run loadtest -- --url ws://127.0.0.1:8080 --clients 50 --match demo --duration 60
```

`--url` is required and accepts `ws://` or `wss://`; the script uses the host
for both `/ws` and the balls API. Options are `--clients` (positive integer,
default `50`), `--match` (default `demo`), and `--duration` (positive seconds,
default `60`). It measures live deliveries, then disconnects up to 10 clients
for 15 seconds and checks replay continuity, missing/duplicate sequences, and
out-of-order replay. A fatal delivery or sequence failure exits non-zero.

Recorded benchmark results:

| Run             |         Clients | Deliveries |    p50 |    p95 |    p99 |    Max | Sequence/reconnect                                                                          |
| --------------- | --------------: | ---------: | -----: | -----: | -----: | -----: | ------------------------------------------------------------------------------------------- |
| Live deployment | 50/50 connected |  900 balls | 144 ms | 161 ms | 445 ms | 614 ms | 0 missing or duplicate sequence numbers, including 10 clients reconnecting after 15 seconds |
| Local run       |               — |          — |  14 ms |  24 ms |      — |      — | —                                                                                           |

Latency is measured as the test machine's receive time minus the ball's server
`createdAt` timestamp. Therefore the measured value includes any clock
difference between the test machine and server; it is not a network-only
measurement. These are recorded run results, not an availability or latency
guarantee.

## Design notes

### Catching up after a disconnect

The client remembers its last contiguous delivery `seq` and reconnects with
`since=<seq>`. The server replays persisted database rows where `seq > since`.
While reading replay data, it buffers incoming Redis live events, then drains
those buffered events in sequence order. Both server and client deduplicate by
sequence so a replay/live overlap cannot display a ball twice. This is the same
contract exposed by `GET /api/matches/:id/balls?since=<seq>`.

### Preventing invented AI statistics

The model does not author arbitrary SQL or query the database itself. For
Ask-the-match, deterministic keyword/regex rules first handle common questions
using vetted stat functions. The LLM is used only to select a validated
function and arguments when those rules do not match; its failure retries
looser deterministic matching before returning an explicit unavailable
response. The server executes functions against stored match data, templates
the answer, and verifies numeric claims against the returned results.
Unsupported or out-of-scope questions are refused. Commentary uses only the
individual ball's own data, is generated asynchronously, and has a
deterministic template fallback when generation fails or times out.

### What is likely to break first at 100,000 fans

This is a capacity assessment, not a result of a 100,000-client test. Likely
pressure points are:

1. WebSocket connection count and per-node CPU spent fanning events out.
2. Redis pub/sub fan-out as each event is distributed to every API instance.
3. PostgreSQL work during reconnect storms and `since=0` history replays.
4. LLM provider rate limits.

Mitigations to validate before that scale: add WebSocket nodes horizontally,
shard traffic by match, use a cached bounded ring buffer for replay with a replay
cap, batch/coalesce messages, cache `GET /balls` through a CDN where the
`since` cache key remains correct, and queue/cache eligible LLM calls.

### Reliability and restart safety

Redis holds a renewable owner-tagged simulator lease, so only one API instance
generates demo deliveries at a time. The 10-second lease expires if its owner
stops renewing; another instance can retry and acquire leadership. A watchdog
exits a stalled leader after startup grace and an inactivity threshold, with a
Redis permit limiting repeated watchdog exits to one per two minutes.

Each delivery is persisted with a transactionally allocated per-match sequence
before publication. On restart, simulation state is initialized from storage,
and clients reconnect from their last sequence to replay any persisted balls
they missed. Admin pause state is not durable across restart; simulator starts
again from persisted state. Speed overrides also reset to the configured
default after restart.

## Railway deployment guide

There is no Railway project configuration checked into the repository. The
following service setup follows the checked-in Dockerfiles and startup scripts;
configure the services and variables in the Railway project.

1. **API service:** build from `apps/api/Dockerfile`. Provide
   `DATABASE_URL`, `REDIS_URL`, and a `JWT_SECRET` of 32 or more characters.
   The API listens on platform `PORT` when set, otherwise `API_PORT` (default
   3000). Add the API's public domain.
2. **Web service:** build from `apps/web/Dockerfile`. Set build variables
   `VITE_API_URL=https://ai-project-production-4febc421.up.railway.app` and
   `VITE_WS_URL=wss://ai-project-production-4febc421.up.railway.app/ws` before
   building. The nginx template listens on Railway's `PORT`. Add the web public
   domain.
3. **PostgreSQL and Redis:** add Railway-managed services and connect their
   private/internal URLs to API `DATABASE_URL` and `REDIS_URL`. All API replicas
   must share the same database and Redis.
4. **CORS:** set API `CORS_ORIGIN` to the exact web origin, including `https://`
   and without a trailing path:
   `https://web-production-b0b8e2e2.up.railway.app`.
5. **Admin and optional services:** configure `ADMIN_EMAIL` and
   `ADMIN_PASSWORD` together for the startup seeder. Optionally add
   `ADMIN_NAME`, `SIMULATION_INTERVAL_MS`, LLM provider/key settings, and all
   three VAPID settings for push.
6. **Startup and restart:** the API container's start script runs migrations,
   seeds the configured admin, and then starts the compiled API. Configure the
   Railway service to restart after a failed process so the watchdog's
   non-zero exit can recover through a fresh process. On multiple replicas,
   ensure all replicas receive identical shared secrets/provider configuration.

Railway supplies the external edge/TLS and `PORT`; the checked-in local nginx
configuration is used only by Compose. Keep production credentials in Railway
variables, never in the repository. `VITE_*` values are compiled into static
assets, so changing them requires rebuilding/redeploying the web service.

## Known limitations and future work

- The simulator and admin controls currently target the seeded `demo` match.
- There is no checked-in Railway manifest/configuration; service wiring and
  domains are configured in Railway.
- The PWA's offline support is read-only and limited to cached app/match data;
  auth, mutations, and WebSockets need a connection.
- Voice recognition is browser-dependent and is not guaranteed on every
  platform.
- Push requires valid VAPID keys, browser permission, and a working browser push
  service; delivery is best-effort.
- The load test exercises the current WebSocket/replay flow, not 100,000 fans.
  At larger scale, bounded replay, per-match sharding, Redis and PostgreSQL
  capacity, and provider budgets need dedicated measurements.
- `.github/workflows/ci.yml` does not yet include a production build, compiled
  API startup smoke test, or browser E2E run.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for detailed subsystem
boundaries and scaling options.
