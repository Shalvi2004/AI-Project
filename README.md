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

The API is available through nginx at `http://localhost:8080`; the web app is
not part of this Compose stack. The stack runs two API instances behind the
proxy.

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
- `npm run test:e2e` — run Playwright browser tests (install Chromium with `npx playwright install chromium` first)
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
automatically on API startup and resumes from stored deliveries after a restart.
An admin pause applies only until the next API restart. Non-default admin speed
changes revert to the configured default after 10 minutes and always reset on
restart. The delivery interval is limited to 250-3000 ms (0.25-3 seconds), so
the demo produces a ball at least every 3 seconds while running. Set
`SIMULATION_INTERVAL_MS` (250-3000, default `3000`) to configure the default
tick speed. A renewable Redis lease ensures only one API instance runs the
simulator at a time; lock acquisition keeps retrying, and stale leases expire
after 10 seconds. A watchdog exits a stalled leader with a non-zero code after
60 seconds of startup grace and no ball progress for at least the larger of 30
seconds or five configured tick intervals. Watchdog exits are limited to one
per two minutes across restarts. `GET /api/metrics` reports the instance ID,
connected WebSocket clients, simulator leadership, uptime, and the simulator's
running/paused state, interval, last-ball time, and leader instance ID. An
admin can control the demo with `POST /api/matches/demo/simulate` and a bearer
token; interval values outside the supported range return HTTP 422:

- `{ "action": "start" }`
- `{ "action": "stop" }`
- `{ "action": "speed", "intervalMs": 1500 }`

Connect to `/ws?matchId=demo&since=<seq>` to receive ball events. The server
replays stored balls after `since` in order, then streams Redis-published live
balls and `{ "type": "leaderboard" }` updates after prediction scores change.
API instances subscribe to match channels and fan events out to their local
WebSocket clients. Each ball's commentary is generated and persisted
asynchronously, then broadcast as
`{ "type": "commentary", "seq": 1, "text": "..." }`; it never holds up the ball
event and falls back to a short template if generation fails or takes over two
seconds. Completed innings also publish a persisted
`{ "type": "innings_summary", "innings": 1, "highlights": ["...", "...", "..."] }`
event.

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

  ## Ask the match

  `POST /api/matches/:id/ask` accepts `{ "question": "Who scored the most?" }`
  and returns `{ "answer": "..." }`. The LLM can only select from vetted,
  Zod-validated match-stat functions; the API executes the selected function
  against stored balls and uses those results to phrase the answer. Numeric claims
  are checked against the results, with a data-only template fallback. Questions
  outside the available match statistics return
  `I can't answer that from this match's data.`

## Match chat

- `POST /api/matches/:id/chat` requires a bearer token and accepts
  `{ "text": "..." }`. Messages are limited to five per user in a rolling
  10-second window; excess requests return `429` with `Retry-After`.
- Chat is prefiltered by keywords and then classified by the configured LLM
  provider. Abusive messages return `422` and are neither stored nor broadcast.
  If moderation times out or fails, the keyword filter is used as the fallback.
  Configure `LLM_PROVIDER` (`mock`, `gemini`, or `groq`), the matching
  `GEMINI_API_KEY` or `GROQ_API_KEY` (or shared `LLM_API_KEY`), `LLM_MODEL`,
  and `LLM_TIMEOUT_MS`; `mock` never makes an external API call.
- `GET /api/matches/:id/chat` returns the latest 100 stored messages in
  chronological order. Chat events are broadcast on `/ws` as
  `{ "type": "chat", ... }`.

## Web app

The mobile-first React app includes login and signup, live match listings,
match centre, predictions, leaderboard, fan chat, match questions, and an
admin-only simulator screen. Configure `VITE_API_URL` as the API origin and
`VITE_WS_URL` as the WebSocket endpoint (including `/ws`). They default to
`http://localhost:3000` and `ws://localhost:3000/ws` in development. Vite proxies
API requests to the configured origin; the socket uses the configured URL and
automatically upgrades to `wss://` on HTTPS pages. Live balls are replayed from
the last received sequence after reconnecting, while connection, loading,
empty, and retryable error states are shown in the interface.

### Wicket push notifications

Generate one VAPID key pair and configure `VAPID_PUBLIC_KEY`,
`VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` in `.env`:

```powershell
npx web-push generate-vapid-keys
```

The subject must be a `mailto:` address or an HTTPS URL. If any VAPID setting is
missing or invalid, the API logs a warning and disables push without preventing
startup. Open a match centre and select **Notify me about wickets**; the browser
will request notification permission only after that click. Each browser
subscription is stored for the selected match and can be removed with the same
toggle. The API exposes rate-limited `GET /api/push/public-key`,
`POST /api/push/subscribe` (`{ "subscription": ..., "matchId": "demo" }`), and
`POST /api/push/unsubscribe` (`{ "endpoint": "..." }`) routes. A signed-in
user's association is cleared if their account is deleted; anonymous
subscriptions are supported as well.

The worker accepts JSON with string `title` and `body` fields, plus optional
`data` (`matchId`, `seq`, and `url`). For a DevTools smoke test, open the
production preview, reload after the service worker activates, then run this in
the page's Console (notification permission must be granted):

```js
const registration = await navigator.serviceWorker.ready;
registration.active.postMessage({
  type: "krikbuzz:test-wicket-push",
  payload: {
    title: "WICKET!",
    body: "Ravi Patel out, Samir Khan strikes. Score 54/3 (6.2 ov)",
    data: { matchId: "demo", seq: 42, url: "/match/demo" },
  },
});
```

`npm run test:e2e` launches the web app and runs the Playwright signup, live
score update, reconnect catch-up, and 360px viewport layout scenarios using
isolated API and socket fixtures.

### Installable PWA and offline checks

Production builds include the install manifest, app-shell precache, and a
network-first cache for the match list, scorecards, and ball history. Open the
app online once to cache the matches you need; offline, the scorecard and ball
feed use the latest cached responses. Sign-in, other API requests, POST
requests, and the `/ws` live socket are not cached. The custom precaching worker
also displays wicket pushes and opens or focuses the notified match when
clicked. A banner shows the time of
the last cached match-data response, and an update prompt appears when a new
service worker is ready.

Regenerate the PWA icons from `apps/web/public/pwa-icon.svg` with
`npm run icons:generate --workspace @krikbuzz/web`.

Build and serve the production app before testing PWA installation and offline
behavior (service workers are not enabled by the Vite development server):

```powershell
npm run build --workspace @krikbuzz/web
npm run preview --workspace @krikbuzz/web
```

With the preview open in Chrome:

1. Lighthouse 12 and newer no longer include the PWA audit category. To run
   Lighthouse's legacy PWA checks, use Lighthouse 11:

   ```powershell
   npx --yes --package=lighthouse@11.7.1 lighthouse http://localhost:4173 --only-categories=pwa
   ```

   Confirm the manifest, installability, and service-worker audits pass.

2. In DevTools → **Application** → **Manifest**, confirm the app identity,
   standalone display mode, and all three icons. Under **Service Workers**,
   confirm the worker is activated.
3. Visit a match while online and wait for its scorecard and ball feed to load.
   In DevTools → **Network**, select **Offline**, then reload the match. The
   offline banner should show the last update time, and the cached scorecard
   and ball feed should remain readable. Restore **Online** when finished.
4. To verify the update prompt, deploy a newer production build while the old
   page is still open; accept the prompt to activate and reload the new worker.

## Project layout

- `apps/api` — Express API and API tests
- `apps/web` — React + Vite frontend and Playwright browser tests
- `infra` — local Docker Compose services
- `scripts` — development utilities
- `docs` — project documentation
