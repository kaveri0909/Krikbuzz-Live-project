# Krikbuzz Live — Vercel Deployment Guide

## Architecture Split (What Runs Where)

Vercel excels at hosting fast static React/Vite frontends and PWAs, but **Vercel Serverless Functions are stateless and short-lived** — they cannot hold open persistent WebSocket (`/ws`) servers, run an infinite 2.6-second ball simulator loop, or keep a persistent SQLite file on disk.

| Component | Where It Runs | Why |
|---|---|---|
| React + Vite + Tailwind UI | **Vercel** | Global CDN static hosting (`dist/`), SPA routing, HTTPS |
| PWA (`manifest.webmanifest`, `sw.js`, icons, offline cache) | **Vercel** | Service worker served with `no-cache` headers from `vercel.json` |
| Express REST API (`/api/*`) | **Persistent Node.js host** (Render, Railway, Fly.io, or Cloud Run) | Shares memory/auth/DB with WebSockets and keeps all contracts intact |
| WebSocket Hub (`/ws?matchId=demo&since=<seq>`) | **Persistent Node.js host** | Requires long-lived TCP/WebSocket upgrades |
| Always-live ball simulator (`demo`, every 2.6s) | **Persistent Node.js host** (or standalone `npm run worker`) | Requires continuous background timer |
| Database | **SQLite** (single-node persistent disk) or **PostgreSQL** (`db/schema.sql` + `server/db.postgres.ts` on Neon/Supabase/Railway) | Survives deploys and restarts |
| Multi-instance Pub/Sub (optional) | **Redis** (Upstash / Railway Redis via `REDIS_URL`) | Fans out balls/chat/leaderboard across 2+ WS instances |

> Zero secrets ever go into Vercel frontend env vars or `dist/`. All Gemini, JWT, admin, DB, and Redis credentials live **exclusively** on the persistent Node.js backend host.

---

## Step 1 — Push to GitHub

Make sure `.env` and `data/` are excluded (already in `.gitignore`):

```bash
git add .
git commit -m "Prepare Krikbuzz Live for Vercel + persistent backend deployment"
git push origin main
```

---

## Step 2 — Deploy the Persistent Backend (Node.js 22+)

Using the included `Dockerfile` (or `render.yaml` Blueprint for Render):

1. Go to **Render** (https://render.com) → **New** → **Blueprint** (or **Web Service** using Docker) and connect your GitHub repo.
2. Confirm health check path is `/api/health`.
3. Set these **Backend Environment Variables** (never put them in Vercel!):

| Variable | Required | Value / Notes |
|---|---|---|
| `NODE_ENV` | Yes | `production` |
| `PORT` | Yes | `3000` (or platform-assigned port) |
| `GEMINI_API_KEY` | Yes | Generate at https://aistudio.google.com/apikey |
| `GEMINI_MODEL` | No | `gemini-3.5-flash-lite` (default) |
| `GEMINI_COMMENTARY_EVERY_BALL` | No | `true` (default; set `false` to save quota) |
| `JWT_SECRET` | Yes (prod) | Strong random string (32+ chars) so tokens survive restarts |
| `ADMIN_EMAIL` | Yes (prod) | Admin login email (seeds admin on startup) |
| `ADMIN_PASSWORD` | Yes (prod) | Strong admin password (min 6 chars) |
| `ADMIN_NAME` | No | Display name for admin (default `Match Admin`) |
| `ADMIN_SETUP_TOKEN` | No | Required only if calling `POST /api/auth/claim-admin` in production |
| `CORS_ORIGINS` | Yes | Your Vercel origin, e.g. `https://krikbuzz-live.vercel.app` |
| `SIMULATOR_ENABLED` | No | `true` (default). Set `false` only if running a separate `npm run worker` service |
| `REDIS_URL` | No | `redis://...` or `rediss://...` (Upstash/Railway) to scale WS across 2+ nodes |
| `KRIKBUZZ_DB_PATH` | No | `./data/krikbuzz.sqlite` (mount a persistent disk on Render/Railway so data survives redeploys) |
| `DATABASE_URL` | Optional | PostgreSQL URL (Neon/Supabase/Railway) when switching to `server/db.postgres.ts` |

4. Deploy and copy your backend URL, e.g. `https://krikbuzz-live-api.onrender.com`.

### Optional: External PostgreSQL (Neon / Supabase / Railway)
1. Provision a free PostgreSQL database and run `db/schema.sql` against it:
   ```bash
   psql "$DATABASE_URL" -f db/schema.sql
   ```
2. `server/db.postgres.ts` implements the parameterized `pg` repository (`claimFirstAdmin` uses `pg_advisory_xact_lock`, unique `(match_id, seq)` balls, and unique `(match_id, cycle_id, user_id, innings, over_number)` predictions). *Note: the live server currently boots with `server/db.ts` (`node:sqlite`); wire the async `KrikbuzzPostgresDB` methods into `server.ts` if you want to cut over completely from SQLite to Postgres.*

### Optional: Standalone Simulator Worker
To isolate ball simulation from API/WS scaling:
1. Run a second service with command `npm run worker` and the same `REDIS_URL`, DB config, and `GEMINI_API_KEY`.
2. Set `SIMULATOR_ENABLED=false` on all API/WS web services.

---

## Step 3 — Deploy the Frontend on Vercel

1. Go to **Vercel** (https://vercel.com) → **Add New Project** → import your GitHub repo.
2. Vercel auto-detects `vercel.json`:
   - **Framework Preset:** Vite
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
   - **Node.js Version:** `22.x` (declared via `engines.node` in `package.json`)
3. Set **ONLY these two public Frontend Environment Variables** in Vercel:

| Variable | Required | Example Value |
|---|---|---|
| `VITE_API_URL` | Yes | `https://krikbuzz-live-api.onrender.com` |
| `VITE_WS_URL` | Yes | `wss://krikbuzz-live-api.onrender.com/ws` |

4. Click **Deploy**.
5. After Vercel assigns your final URL (`https://<your-app>.vercel.app`), add that exact origin to `CORS_ORIGINS` on your backend host and redeploy/restart the backend.

*(Optional same-origin API proxy)*: If you prefer calling `/api/...` on your Vercel domain instead of setting `VITE_API_URL`, add this rewrite **above** the SPA fallback in `vercel.json` (replace `<YOUR_BACKEND_HOST>`):
```json
{ "source": "/api/:path*", "destination": "https://<YOUR_BACKEND_HOST>/api/:path*" }
```
Keep `VITE_WS_URL=wss://<YOUR_BACKEND_HOST>/ws` because WebSocket upgrades must connect directly to the persistent backend.

---

## Step 4 — Verify the Deployed Application

Never assume a deploy works until you test it against the **live** URLs:

```bash
# 1. Check backend health + AI capability
curl https://<YOUR_BACKEND_HOST>/api/health

# 2. Check sequenced balls on always-live `demo` match
curl "https://<YOUR_BACKEND_HOST>/api/matches/demo/balls?since=0"

# 3. Run full API contract + RBAC + moderation + rate limit + 50-client WS load test
BASE_URL=https://<YOUR_BACKEND_HOST> npm run test:contract

# 4. Open your Vercel URL in browser (mobile + desktop):
#    - Verify live scoreboard updates every ~2.6s with AI commentary
#    - Disconnect/reconnect network and verify missed balls replay in order
#    - Check DevTools > Application > Manifest & Service Worker (PWA offline scorecard)
#    - Verify Sign in, Predict, Chat (rate limit + moderation), Ask the Match, and Wicket alerts
```
