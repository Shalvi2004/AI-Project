# Decisions

- The initial scaffold implements only the requested health endpoint. Other routes and product behavior remain future work.
- The API keeps its health handler independent of Postgres and Redis so liveness checks work while dependencies recover.
- The Vite frontend is configured with Tailwind CSS and a PWA manifest; its initial screen is intentionally a placeholder.
