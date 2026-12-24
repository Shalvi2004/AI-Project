# Decisions

- The initial scaffold implements only the requested health endpoint. Other routes and product behavior remain future work.
- The API keeps its health handler independent of Postgres and Redis so liveness checks work while dependencies recover.
- The Vite frontend is configured with Tailwind CSS and a PWA manifest; its initial screen is intentionally a placeholder.
- The initial PostgreSQL schema uses text match IDs to support the required stable `demo` ID, UUIDs for generated entities, and a composite key for per-innings summaries.
- User signup discards unknown fields rather than rejecting them; this keeps the signup contract tolerant while ensuring a submitted `role` can never be applied.
