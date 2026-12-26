import 'dotenv/config';
import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { z } from 'zod';
import { answerMatchQuestion, moderateChatMessage } from './server/ai.ts';
import {
  createAuthMiddleware,
  hashPassword,
  signToken,
  verifyPassword,
  type AuthedRequest,
} from './server/auth.ts';
import { KrikbuzzDB } from './server/db.ts';
import { isOverLocked, PREDICTION_BUCKETS } from './server/engine.ts';
import { env, logEnvSummary } from './server/env.ts';
import { createPubSubBus } from './server/pubsub.ts';
import { MatchSimulator } from './server/simulator.ts';
import { MatchWsHub } from './server/wsHub.ts';

const PORT = env.port;

// Validation schemas
const signupSchema = z.object({
  email: z.string().email('Valid email is required.').max(160),
  password: z.string().min(6, 'Password must be at least 6 characters.').max(128),
  name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(64),
});

const loginSchema = z.object({
  email: z.string().email('Valid email is required.').max(160),
  password: z.string().min(1, 'Password is required.').max(128),
});

const predictionSchema = z.object({
  innings: z.coerce.number().int().min(1).max(2),
  over: z.coerce.number().int().min(1).max(50),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

const chatSchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty.').max(280, 'Message max 280 characters.'),
});

const askSchema = z.object({
  question: z.string().trim().min(2, 'Please ask a match question.').max(300),
});

// Per-user sliding window rate limiter: 5 messages per 10 seconds
class SlidingWindowRateLimiter {
  private hits = new Map<string, number[]>();

  check(key: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const windowStart = now - windowMs;
    const timestamps = (this.hits.get(key) ?? []).filter((ts) => ts > windowStart);
    if (timestamps.length >= maxRequests) {
      const oldest = timestamps[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      this.hits.set(key, timestamps);
      return { allowed: false, retryAfterSec };
    }
    timestamps.push(now);
    this.hits.set(key, timestamps);
    return { allowed: true, retryAfterSec: 0 };
  }
}

async function bootstrap() {
  logEnvSummary();
  const db = new KrikbuzzDB();
  const pubsub = await createPubSubBus();
  const chatLimiter = new SlidingWindowRateLimiter();
  const askLimiter = new SlidingWindowRateLimiter();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  // Allowlist CORS for cross-origin Vercel frontend (never wildcard '*' on authenticated APIs)
  app.use((req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.replace(/\/+$/, '') : '';
    const allowed = new Set<string>(env.corsOrigins);
    if (env.appUrl) {
      try {
        allowed.add(new URL(env.appUrl).origin);
      } catch {
        // Ignore invalid appUrl
      }
    }
    if (origin && allowed.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-Admin-Setup-Token');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const httpServer = http.createServer(app);

  // Build simulator & WebSocket hub sharing the same HTTP server
  let simulator!: MatchSimulator;
  const wsHub = new MatchWsHub(httpServer, db, pubsub, (matchId) => simulator.getScorecard(matchId));
  simulator = new MatchSimulator(db, wsHub);
  if (env.simulatorEnabled) {
    simulator.startAll();
  } else {
    console.log('[krikbuzz] SIMULATOR_ENABLED=false — expecting external worker process to generate balls.');
  }

  const { requireAuth, requireAdmin } = createAuthMiddleware((id) => db.getUserById(id));

  // ---------- Health ----------
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      pubsub: pubsub.mode,
      wsClients: wsHub.getViewerCount(),
      uptimeSeconds: Math.floor(process.uptime()),
      capabilities: {
        ai: Boolean(env.geminiApiKey),
        aiModel: env.geminiModel,
        redis: pubsub.mode === 'redis',
        adminConfigured: Boolean(env.adminEmail && env.adminPassword) || db.hasAdminUser(),
      },
    });
  });

  // ---------- Auth (M1) ----------
  app.get('/api/auth/admin-status', (_req: Request, res: Response) => {
    const envConfigured = Boolean(env.adminEmail && env.adminPassword);
    res.json({ claimed: envConfigured || db.hasAdminUser() });
  });

  app.post('/api/auth/claim-admin', (req: Request, res: Response) => {
    const envConfigured = Boolean(env.adminEmail && env.adminPassword);
    if (envConfigured || db.hasAdminUser()) {
      res.status(409).json({ error: 'An admin account has already been configured.' });
      return;
    }

    // In production, refuse unauthenticated admin claiming unless ADMIN_SETUP_TOKEN matches.
    if (env.nodeEnv === 'production' || env.adminSetupToken) {
      const provided =
        typeof req.headers['x-admin-setup-token'] === 'string'
          ? req.headers['x-admin-setup-token'].trim()
          : typeof req.body?.setupToken === 'string'
            ? req.body.setupToken.trim()
            : '';
      if (!env.adminSetupToken || !provided) {
        res.status(403).json({
          error:
            'Admin setup is protected. Configure ADMIN_EMAIL/ADMIN_PASSWORD or provide a valid ADMIN_SETUP_TOKEN.',
        });
        return;
      }
      const expectedBuf = Buffer.from(env.adminSetupToken);
      const providedBuf = Buffer.from(provided);
      if (
        expectedBuf.length !== providedBuf.length ||
        !crypto.timingSafeEqual(expectedBuf, providedBuf)
      ) {
        res.status(403).json({ error: 'Invalid admin setup token.' });
        return;
      }
    }

    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input.' });
      return;
    }
    const { email, password, name } = parsed.data;
    const claimed = db.claimFirstAdmin({
      email,
      name,
      passwordHash: hashPassword(password),
    });
    if (!claimed.ok) {
      res.status(409).json({
        error:
          claimed.reason === 'already_claimed'
            ? 'An admin account has already been configured.'
            : 'An account with this email already exists.',
      });
      return;
    }
    const token = signToken(claimed.user);
    res.status(201).json({ token, user: claimed.user });
  });

  app.post('/api/auth/signup', (req: Request, res: Response) => {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid signup data.' });
      return;
    }
    const { email, password, name } = parsed.data;
    if (db.getUserByEmail(email)) {
      res.status(409).json({ error: 'Email is already registered.' });
      return;
    }
    const user = db.createUser({
      email,
      name,
      passwordHash: hashPassword(password),
      role: 'fan', // Strictly enforced server-side: public signup always creates 'fan'
    });
    const token = signToken(user);
    res.status(201).json({ token, user });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid login data.' });
      return;
    }
    const { email, password } = parsed.data;
    const record = db.getUserByEmail(email);
    if (!record || !verifyPassword(password, record.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    const user = {
      id: record.id,
      email: record.email,
      name: record.name,
      role: record.role,
      createdAt: record.createdAt,
    };
    const token = signToken(user);
    res.json({ token, user });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
    res.json({ user: req.user });
  });

  // ---------- Matches & Live Feed (M2, M3) ----------
  app.get('/api/matches', (_req: Request, res: Response) => {
    const matches = db.listMatches().map((m) => {
      const card = simulator.getScorecard(m.id)!;
      return {
        ...card,
        viewers: wsHub.getViewerCount(m.id),
        paused: simulator.isPaused(m.id),
      };
    });
    res.json({ matches });
  });

  app.get('/api/matches/:id', (req: Request, res: Response) => {
    const id = String(req.params.id);
    const card = simulator.getScorecard(id);
    if (!card) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    res.json({
      match: {
        ...card,
        viewers: wsHub.getViewerCount(id),
        paused: simulator.isPaused(id),
      },
    });
  });

  app.get('/api/matches/:id/balls', (req: Request, res: Response) => {
    const id = String(req.params.id);
    const match = db.getMatch(id);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const sinceRaw = req.query.since;
    const since = sinceRaw !== undefined ? Number(sinceRaw) : 0;
    if (!Number.isFinite(since) || since < 0) {
      res.status(400).json({ error: 'Query param `since` must be a non-negative integer.' });
      return;
    }
    const limitRaw = req.query.limit;
    const limit = limitRaw !== undefined ? Number(limitRaw) : 500;
    const balls = db.getBallsSince(id, Math.floor(since), Number.isFinite(limit) ? limit : 500);
    res.json({ balls, lastSeq: db.getLastSeq(id) });
  });

  // ---------- Predictions & Leaderboard (M4) ----------
  app.get('/api/matches/:id/predictions', requireAuth, (req: AuthedRequest, res: Response) => {
    const id = String(req.params.id);
    const match = db.getMatch(id);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const card = simulator.getScorecard(id)!;
    const predictions = db.getUserPredictions(id, match.cycleId, req.user!.id);
    res.json({
      predictions,
      buckets: PREDICTION_BUCKETS,
      nextOver: card.nextPredictionOver,
    });
  });

  app.post('/api/matches/:id/predictions', requireAuth, (req: AuthedRequest, res: Response) => {
    const id = String(req.params.id);
    const match = db.getMatch(id);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const parsed = predictionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Send { innings, over, bucket } where bucket is 0-5, 6-10, or 11+.',
      });
      return;
    }
    const { innings, over, bucket } = parsed.data;
    const cycleBalls = db.getCycleBalls(id, match.cycleId);
    const lock = isOverLocked(cycleBalls, match, innings, over);
    if (lock.locked) {
      res.status(409).json({ error: lock.reason ?? 'Predictions are locked for this over.' });
      return;
    }

    try {
      const prediction = db.createPrediction({
        matchId: id,
        cycleId: match.cycleId,
        userId: req.user!.id,
        innings,
        over,
        bucket,
      });
      res.status(201).json({ prediction });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE constraint')) {
        res.status(409).json({
          error: `You already submitted a prediction for Innings ${innings}, Over ${over}.`,
        });
        return;
      }
      throw err;
    }
  });

  app.get('/api/matches/:id/leaderboard', (req: Request, res: Response) => {
    const id = String(req.params.id);
    const match = db.getMatch(id);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    res.json({ leaderboard: db.getLeaderboard(id) });
  });

  // ---------- Fan Chat with Rate Limit + AI Moderation (M5) ----------
  app.get('/api/matches/:id/chat', (req: Request, res: Response) => {
    const id = String(req.params.id);
    const match = db.getMatch(id);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const limit = Number(req.query.limit ?? 60);
    res.json({ messages: db.getChatMessages(id, Number.isFinite(limit) ? limit : 60) });
  });

  app.post('/api/matches/:id/chat', requireAuth, async (req: AuthedRequest, res: Response) => {
    const id = String(req.params.id);
    const match = db.getMatch(id);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    // Strict rate limit: 5 messages per 10 seconds per user
    const rate = chatLimiter.check(`chat:${req.user!.id}`, 5, 10_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Rate limit reached: max 5 messages per 10 seconds. Try again in ${rate.retryAfterSec}s.`,
      });
      return;
    }

    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid message.' });
      return;
    }

    const moderation = await moderateChatMessage(parsed.data.text);
    if (!moderation.allowed) {
      res.status(422).json({
        error: moderation.reason || 'Message blocked by chat moderation.',
        flagged: true,
        source: moderation.source,
      });
      return;
    }

    const message = db.insertChatMessage({
      matchId: id,
      userId: req.user!.id,
      userName: req.user!.name,
      userRole: req.user!.role,
      text: parsed.data.text,
    });

    void wsHub.broadcast({
      type: 'chat',
      matchId: id,
      message,
    });

    res.status(201).json({ message });
  });

  // ---------- Ask the Match (M6b) ----------
  app.post('/api/matches/:id/ask', async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const match = db.getMatch(id);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    const ipKey = req.ip ?? 'anon';
    const rate = askLimiter.check(`ask:${ipKey}`, 12, 30_000);
    if (!rate.allowed) {
      res.status(429).json({ error: 'Too many questions. Please wait a few seconds.' });
      return;
    }

    const parsed = askSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Provide a question.' });
      return;
    }

    const scorecard = simulator.getScorecard(id)!;
    const cycleBalls = db.getCycleBalls(id, match.cycleId);
    const result = await answerMatchQuestion(parsed.data.question, scorecard, cycleBalls);
    if (result.status !== 200) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json(result.body);
  });

  // ---------- Admin Simulate Endpoint (M1 + Contract) ----------
  app.post('/api/matches/:id/simulate', requireAdmin, (req: AuthedRequest, res: Response) => {
    const id = String(req.params.id);
    const match = db.getMatch(id);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const action = typeof req.body?.action === 'string' ? req.body.action : 'step';

    if (action === 'pause') {
      simulator.pause(id);
      res.json({ ok: true, action: 'pause', paused: true });
      return;
    }
    if (action === 'resume') {
      simulator.resume(id);
      res.json({ ok: true, action: 'resume', paused: false });
      return;
    }
    if (action === 'reset') {
      const scorecard = simulator.startNewCycle(id);
      res.json({ ok: true, action: 'reset', scorecard });
      return;
    }

    const rawCount = Number(req.body?.count ?? 1);
    const count = Number.isFinite(rawCount) ? Math.max(1, Math.min(12, Math.floor(rawCount))) : 1;
    const generated = [];
    for (let i = 0; i < count; i++) {
      const step = simulator.stepMatch(id);
      if (step) generated.push(step.ball);
    }
    res.json({
      ok: true,
      action: 'step',
      generatedCount: generated.length,
      balls: generated,
      scorecard: simulator.getScorecard(id),
    });
  });

  // Unknown API routes return clean JSON 404
  app.all('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  // ---------- Frontend Serving ----------
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd || !fs.existsSync(distDir)) {
    const { createServer: createViteServer } = await import('vite');
    const enableViteHmr = process.env.ENABLE_VITE_HMR === 'true';
    const vite = await createViteServer({
      plugins: enableViteHmr
        ? []
        : [
            {
              name: 'disable-vite-hmr-client-connect',
              enforce: 'post',
              transform(code, id) {
                const cleanId = id.split('?')[0].replace(/\\/g, '/');
                if (cleanId.endsWith('/vite/dist/client/client.mjs')) {
                  return code.replace(
                    'const createWebSocketModuleRunnerTransport = (options) => {',
                    'const createWebSocketModuleRunnerTransport = () => ({ async connect() {}, disconnect() {}, send() {} }); const __unusedCreateWebSocketModuleRunnerTransport = (options) => {'
                  );
                }
                return null;
              },
            },
          ],
      server: {
        middlewareMode: true,
        ws: enableViteHmr ? { server: httpServer, path: '/__vite_hmr' } : false,
        hmr: enableViteHmr,
        watch: enableViteHmr ? {} : null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Graceful shutdown
  const shutdown = async () => {
    simulator.stopAll();
    wsHub.close();
    await pubsub.close();
    db.close();
    httpServer.close(() => process.exit(0));
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[krikbuzz] Live Match Centre listening on http://localhost:${PORT} (pubsub=${pubsub.mode})`);
  });
}

bootstrap().catch((err) => {
  console.error('[krikbuzz] Fatal startup error:', err);
  process.exit(1);
});
