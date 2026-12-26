# Krikbuzz Live

A real-time, mobile-first cricket match centre built with React, Vite, Express, WebSockets (`ws`), SQLite (`node:sqlite`), and server-side Gemini (`@google/genai` Interactions API).

## Quick start

```bash
npm install
npm run dev
```

Open `http://localhost:3000`. The always-live `demo` match (`IND vs AUS`, 6-over T20 Blitz) delivers one ball every 2.6 seconds, looping continuously with monotonic sequence numbers.

### Environment variables

Only `GEMINI_API_KEY` and `APP_URL` are in `.env.example` (both injected automatically by AI Studio). All other settings are optional overrides with working built-in defaults in `server/env.ts`:

- `GEMINI_MODEL` — default `gemini-3.5-flash-lite` (also supports `gemini-helium`).
- `GEMINI_COMMENTARY_EVERY_BALL` — default `true` (generates grounded non-blocking AI commentary for every ball; set `false` to enrich only wickets and boundaries).
- `JWT_SECRET` — optional >=16-char HMAC-SHA256 signing key (defaults to a 256-bit ephemeral in-memory key).
- `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_NAME` — optional server-side admin seed; `ADMIN_SETUP_TOKEN` gates one-time claiming in production.
- `REDIS_URL` — optional Redis URL (`redis://` or `rediss://`) to enable multi-instance pub/sub fan-out (`redis` package is pre-installed).
- `KRIKBUZZ_DB_PATH` — optional SQLite file path (default `./data/krikbuzz.sqlite`).

### Tests

```bash
npm test              # Unit tests: overs math, extras, prediction locking/scoring, JWT/scrypt auth
npm run test:contract # Live API contract tests + 50-client WebSocket fan-out & replay test
```

## API & WebSocket contract

| Method & Path | Auth | Description |
|---|---|---|
| `GET /api/health` | Public | `{ "status": "ok", pubsub, wsClients, uptimeSeconds }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `{ token, user }` (always `fan`) |
| `POST /api/auth/login` | Public | `{ email, password }` → `{ token, user }` |
| `GET /api/matches` | Public | Live scorecards computed strictly from stored balls |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Every ball after `seq`, ascending by `seq` |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Replays missed balls in order, then streams `{ type: "ball", seq, ... }` |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`), locks when over starts |
| `GET /api/matches/:id/leaderboard` | Public | Live rankings (10 pts exact, 3 pts adjacent) |
| `POST /api/matches/:id/chat` | Bearer | Rate-limited (5 / 10s), AI-moderated (HTTP `422` on abuse) |
| `POST /api/matches/:id/ask` | Public | Strictly grounded Q&A (`{ answer, refused, citedFacts }`) |
| `POST /api/matches/:id/simulate` | Admin | Step/pause/resume/reset simulation (`401` unauth, `403` fan) |

## Architecture walkthrough notes

### 1. How a reconnecting fan gets missed balls
Every delivery receives a strictly increasing integer `seq` per match (preserved forever across match cycles via a separate `cycle_id`). When a client disconnects, it retains `lastSeqRef.current`. On reconnect, it connects to `/ws?matchId=<id>&since=<lastSeq>`.

On the server (`server/wsHub.ts`):
1. The client socket is placed into `replaying = true`.
2. Any live balls broadcast while replay runs are appended to that socket's `pendingLive` buffer instead of racing ahead of missed balls.
3. The server queries SQLite for `seq > since ORDER BY seq ASC`, sends every missed frame, and advances `lastSentSeq`.
4. The server flushes `pendingLive` while dropping any frame with `seq <= lastSentSeq`, then sets `replaying = false`.

Result: zero dropped balls, zero duplicates, strict ascending order.

### 2. How we stop the AI from inventing stats
- **Ball commentary (`M6a`)**: Receives ONLY the single-ball JSON payload plus exact current score/overs, with `system_instruction` forbidding invented shot types, pitch reports, crowd size, speeds, or career records. Generated asynchronously *after* the ball is saved and broadcast so AI latency never blocks the live feed.
- **Ask the match (`M6b`)**: Builds a deterministic `MATCH_DOSSIER` directly from persisted SQLite deliveries (`buildMatchDossier` in `server/engine.ts`) and enforces structured JSON `{ answer, refused, citedFacts }`. Questions outside stored match data (weather, future winners, career stats, pitch report) return `refused: true` with an explicit explanation of what live stats are available.

### 3. What breaks first at 100,000 fans
1. **Single-process WebSocket fan-out & memory**: At ~100k concurrent sockets, one Node event loop hits file-descriptor limits, TLS termination overhead, and memory pressure (~5–10 KB per socket = 0.5–1 GB+ just in socket buffers). *Fix*: Terminate WS across horizontally scaled gateway nodes connected via Redis pub/sub (`server/pubsub.ts` already implements the adapter) behind an L4/L7 load balancer.
2. **SQLite single-writer bottleneck**: `node:sqlite` writes lock the database file under heavy chat + prediction spikes (thousands of predictions right before an over locks). *Fix*: Move hot relational writes to PostgreSQL with connection pooling (PgBouncer), keep replay reads cached in Redis Streams / sorted sets (`ZRANGEBYSCORE`), and append ball events asynchronously.
3. **LLM rate limits & cold reconnect replay storms**: 100k fans reconnecting after a stadium cell drop would hammer `GET /balls?since=...` and chat moderation. *Fix*: Serve recent replay windows from Redis/CDN edge cache (immutable per `seq` range), shard match fan-out into pub/sub clusters, and rate-limit/batch AI moderation.
4. **Full scorecard payload amplification**: Sending full scorecard tables on every ball wastes bandwidth at 100k fans. *Fix*: Broadcast compact delta frames (`{ type: "ball", seq, runs, wickets, overs, batter, bowler }`) and let clients apply idempotent local reducers with periodic full-snapshot checks.
