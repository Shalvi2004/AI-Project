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

## Project layout

- `apps/api` — Express API and API tests
- `apps/web` — React + Vite frontend
- `infra` — local Docker Compose services
- `scripts` — development utilities
- `docs` — project documentation
