# Krikbuzz Live

Real-time cricket match centre built as a TypeScript monorepo.

## Requirements

- Node.js 22+
- npm 10+
- Docker with Docker Compose (for local Postgres and Redis)

## Start the API and infrastructure with Docker

```powershell
Copy-Item .env.example .env
docker compose -f infra/docker-compose.yml up --build
```

The API is available at `http://localhost:3000`; the web app is not part of this Compose stack.

## Run the full development setup

Start only the data services with Compose, then run the API and web app locally:

```powershell
Copy-Item .env.example .env
docker compose -f infra/docker-compose.yml up postgres redis -d
npm install
npm run dev
```

API health check: `http://localhost:3000/api/health`  
Web app: `http://localhost:5173`

## Scripts

- `npm run dev` — start API and web development servers
- `npm run build` — build all workspaces
- `npm test` — run API tests
- `npm run lint` — lint the repository
- `npm run loadtest` — make concurrent requests to the health endpoint
- `npm run migrate:up --workspace @krikbuzz/api` — apply PostgreSQL migrations
- `npm run migrate:down --workspace @krikbuzz/api` — roll back the latest migration
- `npm run seed:admin --workspace @krikbuzz/api` — seed or update the admin from environment variables (build first)

The API's production start script applies migrations and seeds the admin before
listening. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` to enable the seed; the
password must be at least 12 characters. Public signup always creates a `fan`
account, regardless of any extra `role` field in the request.

Authentication uses `POST /api/auth/signup` with
`{ "email": "...", "password": "...", "name": "..." }` and
`POST /api/auth/login` with `{ "email": "...", "password": "..." }`. Both
return `{ "token", "user" }`; send the token as `Authorization: Bearer <token>`.
`JWT_SECRET` must be at least 32 characters.

## Live demo match and WebSockets

The `demo` T20 match is seeded by the API migration. Its ball simulator starts
automatically, persists its running state and speed in PostgreSQL, and resumes
from stored deliveries after an API restart. Set `SIMULATION_INTERVAL_MS`
(250–60000, default `3000`) to configure the initial tick speed. An admin can
control the demo with `POST /api/matches/demo/simulate` and a bearer token:

- `{ "action": "start" }`
- `{ "action": "stop" }`
- `{ "action": "speed", "intervalMs": 1500 }`

Connect to `/ws?matchId=demo&since=<seq>` to receive ball events. The server
replays stored balls after `since` in order, then streams Redis-published live
balls and `{ "type": "leaderboard" }` updates after prediction scores change.
API instances subscribe to match channels and fan events out to their local
WebSocket clients.

## Over predictions

- `POST /api/matches/:id/predictions` (bearer token) accepts
  `{ "innings": 1, "over": 2, "bucket": "6-10" }`. Buckets are `0-5`, `6-10`,
  and `11+`. A prediction is rejected with `409` once its over has started or
  if the user already predicted for that match, innings, and over.
- `GET /api/matches/:id/predictions` (bearer token) returns the caller's
  predictions and their points once scored.
- `GET /api/matches/:id/leaderboard` returns users ranked by accumulated points.

Completed overs are scored once: 10 points for the exact runs bucket, 3 for an
adjacent bucket, and 0 otherwise.

## Match scorecards

- `GET /api/matches` returns `{ "matches": [...] }`.
- `GET /api/matches/:id/balls?since=<seq>` returns balls with `seq` greater
  than `since` in ascending order; `since` defaults to `0`.
- `GET /api/matches/:id/scorecard` derives innings totals, batting and bowling
  figures, extras, and fall of wickets from stored balls. Overs count legal
  deliveries only, and a zero-ball run rate is `0`. It displays the current
  simulated match cycle; the balls endpoint and WebSocket sequence retain the
  complete per-match history across cycles.

## Match chat

- `POST /api/matches/:id/chat` requires a bearer token and accepts
  `{ "text": "..." }`. Messages are limited to five per user in a rolling
  10-second window; excess requests return `429` with `Retry-After`.
- Chat is prefiltered by keywords and then classified by the configured LLM
  provider. Abusive messages return `422` and are neither stored nor broadcast.
  If moderation times out or fails, the keyword filter is used as the fallback.
  Configure `LLM_PROVIDER` (`mock`, `gemini`, or `groq`), `LLM_API_KEY`,
  `LLM_MODEL`, and `LLM_TIMEOUT_MS`; `mock` never makes an external API call.
- `GET /api/matches/:id/chat` returns the latest 100 stored messages in
  chronological order. Chat events are broadcast on `/ws` as
  `{ "type": "chat", ... }`.

## Project layout

- `apps/api` — Express API and API tests
- `apps/web` — React + Vite frontend
- `infra` — local Docker Compose services
- `scripts` — development utilities
- `docs` — project documentation
