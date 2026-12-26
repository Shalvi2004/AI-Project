At the start of every session, read docs/HANDOFF.md for current project status, and update it at the end of each task.
# Project: Krikbuzz Live — real-time cricket match centre (hackathon, judged on a live link)

## Stack (fixed, do not change)
- Monorepo: /apps/api (Node 22, TypeScript, Express, `ws`, zod, pg, ioredis, argon2, jsonwebtoken), /apps/web (React + Vite + TypeScript + Tailwind, PWA), /infra (docker-compose, nginx), /scripts (loadtest), /docs
- Postgres 16 (SQL migrations via node-pg-migrate), Redis 7 (pub/sub + rate limit)
- LLM behind an interface `LLMProvider` with GeminiProvider, GroqProvider and MockProvider (env `LLM_PROVIDER`). Tests always use Mock.
- Tests: vitest + supertest (API), Playwright (e2e). Lint: eslint + prettier. CI: GitHub Actions.

## Non-negotiable contract (automated graders call these exactly)
- GET /api/health -> {"status":"ok"}
- POST /api/auth/signup {email,password,name}, POST /api/auth/login {email,password} -> {"token","user"}; Bearer JWT
- GET /api/matches ; GET /api/matches/:id/balls?since=<seq> -> {"balls":[...]} every ball with seq > since, ascending
- WS /ws?matchId=<id>&since=<seq>; each ball is JSON with "type":"ball" and an increasing integer "seq"
- POST /api/matches/:id/predictions {innings,over,bucket} bucket in "0-5"|"6-10"|"11+"
- GET /api/matches/:id/leaderboard ; POST /api/matches/:id/chat {text} ; POST /api/matches/:id/ask {question} -> {"answer"}
- POST /api/matches/:id/simulate admin only (401 no token, 403 fan)
- Always-live demo match with id "demo": simulator emits >= 1 ball every 3 s, loops forever, resumes from DB after restart.

## Engineering rules
- Server enforces roles; never trust the client. Validate all input with zod. Parameterized SQL only.
- A ball is written to Postgres FIRST, then published to Redis, then broadcast. seq is per-match, monotonic, gapless, assigned inside a transaction.
- Scoreboard is always derived from stored balls. Overs count LEGAL balls only (wide/no-ball do not count). Run rate = runs / (legalBalls/6).
- AI must never block the live feed: broadcast the ball immediately, attach commentary asynchronously (2 s timeout, template fallback).
- "Ask the match": deterministic keyword/regex routing handles common stat questions first; otherwise the LLM may only choose a vetted stat function + args. Server runs it, templates the answer, and verifies numbers against the result. On LLM failure retry loose deterministic routing; if unavailable, reply with `unavailable:true`, not the out-of-scope refusal "I can't answer that from this match's data."
- Chat: rate limit 5 msgs / 10 s / user (429 + Retry-After); moderation via LLM + keyword prefilter; abusive -> HTTP 422 and not stored.
- Every feature ships with tests. Run `npm test` before declaring a task done. Never leave failing tests.
- Small, focused commits (conventional commits). Update README/docs as you go. No secrets in git; keep `.env.example` current.
- Accessibility and responsive mobile-first UI are mandatory (aria-live for score, keyboard focus, loading/empty/error states).
- When unsure, make a sensible decision, note it in /docs/decisions.md, and continue. Do not stop to ask unless an API key is missing.