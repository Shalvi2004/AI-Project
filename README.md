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

## Match scorecards

- `GET /api/matches` returns `{ "matches": [...] }`.
- `GET /api/matches/:id/balls?since=<seq>` returns balls with `seq` greater
  than `since` in ascending order; `since` defaults to `0`.
- `GET /api/matches/:id/scorecard` derives innings totals, batting and bowling
  figures, extras, and fall of wickets from stored balls. Overs count legal
  deliveries only, and a zero-ball run rate is `0`.

## Project layout

- `apps/api` — Express API and API tests
- `apps/web` — React + Vite frontend
- `infra` — local Docker Compose services
- `scripts` — development utilities
- `docs` — project documentation
