# Decisions

- The initial scaffold implements only the requested health endpoint. Other routes and product behavior remain future work.
- The API keeps its health handler independent of Postgres and Redis so liveness checks work while dependencies recover.
- The Vite frontend is configured with Tailwind CSS and a PWA manifest; its initial screen is intentionally a placeholder.
- The initial PostgreSQL schema uses text match IDs to support the required stable `demo` ID, UUIDs for generated entities, and a composite key for per-innings summaries.
- User signup discards unknown fields rather than rejecting them; this keeps the signup contract tolerant while ensuring a submitted `role` can never be applied.
- Scorecards derive solely from stored deliveries. Since the delivery schema has no non-striker column, `current_batters` lists faced batters not dismissed in the recorded innings.
- Limited-overs innings end at the format's configured standard (20 overs for T20, 50 for ODI) or ten wickets; formats without a defined over limit end at ten wickets.
- Chat history is publicly readable like other match data and returns the latest 100 messages in chronological order. Chat submissions require authentication, and failed LLM moderation falls back to the keyword filter so a provider outage does not prevent chat.
