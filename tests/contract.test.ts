import assert from 'node:assert/strict';
import WebSocket from 'ws';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const WS_BASE = BASE.replace(/^http/, 'ws');

async function json(path: string, init: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...((init.headers as Record<string, string>) ?? {}),
    },
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

async function run() {
  console.log(`Testing Krikbuzz Live contract against ${BASE}`);

  // 1. Health check
  const health = await json('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.status, 'ok');
  console.log('✓ GET /api/health');

  // 2. Auth signup + login + role escalation guard + fan RBAC enforcement
  const email = `contract_${Date.now()}@example.com`;
  const signup = await json('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({
      email,
      password: 'password123',
      name: 'Contract Fan',
      role: 'admin', // Must be ignored by server!
    }),
  });
  assert.equal(signup.status, 201);
  assert.ok(typeof signup.body.token === 'string');
  const fanToken = signup.body.token as string;
  assert.equal((signup.body.user as { role: string }).role, 'fan', 'signup must never grant admin role');

  const login = await json('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: 'password123' }),
  });
  assert.equal(login.status, 200);
  assert.ok(typeof login.body.token === 'string');
  console.log('✓ POST /api/auth/signup & login (role escalation ignored -> fan)');

  // Simulate endpoint must reject unauthenticated (401) and fan (403)
  const simUnauth = await json('/api/matches/demo/simulate', { method: 'POST', body: '{}' });
  assert.equal(simUnauth.status, 401);
  const simFan = await json('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: '{}',
  });
  assert.equal(simFan.status, 403);
  console.log('✓ POST /api/matches/demo/simulate RBAC (401 unauth, 403 fan)');

  // 3. Matches & sequenced balls replay
  const matches = await json('/api/matches');
  assert.equal(matches.status, 200);
  const matchList = matches.body.matches as Array<{ id: string; lastSeq: number; overs: string; runs: number; wickets: number }>;
  const demo = matchList.find((m) => m.id === 'demo');
  assert.ok(demo, 'demo match must exist');

  const ballsRes = await json('/api/matches/demo/balls?since=0');
  assert.equal(ballsRes.status, 200);
  const balls = ballsRes.body.balls as Array<{ seq: number; commentary: string; commentarySource: string }>;
  assert.ok(balls.length > 0, 'demo match should have balls');
  for (let i = 1; i < balls.length; i++) {
    assert.ok(balls[i].seq > balls[i - 1].seq, 'balls must be strictly increasing by seq');
  }
  const aiBallCount = balls.filter((b) => b.commentarySource === 'ai').length;
  console.log(`✓ GET /api/matches & /api/matches/demo/balls?since=0 (${balls.length} balls, ${aiBallCount} AI-enriched)`);

  // 4. Predictions (lock check on already-started over + double-predict prevention)
  const detail = await json('/api/matches/demo');
  const matchObj = detail.body.match as {
    currentInnings: number;
    currentOverNumber: number;
    nextPredictionOver: { innings: number; over: number; locked: boolean } | null;
  };
  const lockedAttempt = await json('/api/matches/demo/predictions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({
      innings: matchObj.currentInnings,
      over: matchObj.currentOverNumber,
      bucket: '0-5',
    }),
  });
  assert.equal(lockedAttempt.status, 409, 'predicting an already-started over must return 409');

  const nextOver = matchObj.nextPredictionOver;
  if (nextOver && !nextOver.locked) {
    const p1 = await json('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: nextOver.innings, over: nextOver.over, bucket: '6-10' }),
    });
    assert.equal(p1.status, 201);
    const p2 = await json('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: nextOver.innings, over: nextOver.over, bucket: '11+' }),
    });
    assert.equal(p2.status, 409, 'double prediction must be rejected with 409');
    console.log('✓ POST /api/matches/demo/predictions locking (started=409) & duplicate prevention (409)');
  } else {
    console.log('✓ POST /api/matches/demo/predictions started-over lock verified (409)');
  }

  // 5. Leaderboard
  const lb = await json('/api/matches/demo/leaderboard');
  assert.equal(lb.status, 200);
  assert.ok(Array.isArray(lb.body.leaderboard));
  console.log('✓ GET /api/matches/demo/leaderboard');

  // 6. Chat AI moderation (422) — test BOTH explicit profanity AND subtle non-profane harassment
  const abusive = await json('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ text: 'fuck you idiot fan' }),
  });
  assert.equal(abusive.status, 422, `Expected 422 for abusive chat, got ${abusive.status}`);

  const subtleAbuse = await json('/api/matches/demo/chat', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ text: 'You pathetic losers are worthless trash, leave this match forever nobody wants your kind here' }),
  });
  assert.equal(subtleAbuse.status, 422, `Expected 422 from Gemini AI moderation on subtle harassment, got ${subtleAbuse.status}`);
  console.log(`✓ POST /api/matches/demo/chat moderation blocks abuse with HTTP 422 (rule + AI=${subtleAbuse.body.source})`);

  const burst = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      json('/api/matches/demo/chat', {
        method: 'POST',
        headers: { Authorization: `Bearer ${fanToken}` },
        body: JSON.stringify({ text: `Great shot #${i}!` }),
      })
    )
  );
  const got429 = burst.some((r) => r.status === 429);
  assert.equal(got429, true, `6th rapid chat message must hit 429 rate limit; got statuses ${burst.map((b) => b.status).join(',')}`);
  console.log('✓ POST /api/matches/demo/chat enforces 5 msgs / 10s rate limit (HTTP 429)');

  // 7. Ask the match (grounded answer + refusal guardrail)
  const ask = await json('/api/matches/demo/ask', {
    method: 'POST',
    body: JSON.stringify({ question: 'Who is the top scorer?' }),
  });
  assert.ok(ask.status === 200 || ask.status === 503);
  if (ask.status === 200) {
    assert.ok(typeof ask.body.answer === 'string' && ask.body.answer.length > 0);
    assert.equal(ask.body.refused, false, 'top scorer question must be answered, not refused');
    console.log(`✓ POST /api/matches/demo/ask grounded: "${String(ask.body.answer).slice(0, 90)}"`);

    const askWeather = await json('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the weather forecast at the stadium tomorrow?' }),
    });
    assert.equal(askWeather.status, 200);
    assert.equal(askWeather.body.refused, true, 'out-of-scope weather question must be refused');
    console.log('✓ POST /api/matches/demo/ask refusal guardrail verified (refused=true)');
  } else {
    console.log('• POST /api/matches/demo/ask returned 503 (Gemini unavailable in this env)');
  }

  // 8. WebSocket replay verification + verify live non-blocking AI commentary event arrives
  const startSeq = Math.max(0, demo.lastSeq - 3);
  const wsCheck = await new Promise<{ seqs: number[]; gotAiCommentary: boolean }>((resolve, reject) => {
    const seqs: number[] = [];
    let gotAiCommentary = false;
    const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo&since=${startSeq}`);
    const timer = setTimeout(() => {
      ws.close();
      resolve({ seqs, gotAiCommentary });
    }, 6500);
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as { type: string; seq?: number; commentarySource?: string };
      if (msg.type === 'ball' && typeof msg.seq === 'number') {
        seqs.push(msg.seq);
      }
      if (msg.type === 'commentary' && msg.commentarySource === 'ai') {
        gotAiCommentary = true;
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  assert.ok(wsCheck.seqs.length >= 3, `Expected >= 3 replayed balls after ${startSeq}, got ${wsCheck.seqs.length}`);
  assert.ok(wsCheck.seqs.every((s) => s > startSeq), 'all replayed balls must be > since');
  for (let i = 1; i < wsCheck.seqs.length; i++) {
    assert.ok(wsCheck.seqs[i] > wsCheck.seqs[i - 1], 'replayed balls must be strictly ascending');
  }
  console.log(`✓ WS /ws?matchId=demo&since=${startSeq} replayed seqs [${wsCheck.seqs.join(', ')}] in order (liveAI=${wsCheck.gotAiCommentary})`);

  // 9. 50-client concurrent fan-out latency test (< 1000ms spread)
  const latestNow = (await json('/api/matches/demo')).body.match as { lastSeq: number };
  const clients: WebSocket[] = [];
  const receivedAt = new Map<number, Map<number, number>>(); // seq -> (clientIdx -> ts)
  let winnerSeq: number | null = null;

  await new Promise<void>((resolve, reject) => {
    let openCount = 0;
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for 50 WS clients to receive a live ball (open=${openCount})`));
    }, 12_000);

    for (let i = 0; i < 50; i++) {
      const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo&since=${latestNow.lastSeq}`);
      clients.push(ws);
      ws.on('open', () => {
        openCount += 1;
      });
      ws.on('message', (data) => {
        const msg = JSON.parse(String(data)) as { type: string; seq?: number };
        if (msg.type !== 'ball' || typeof msg.seq !== 'number') return;
        let map = receivedAt.get(msg.seq);
        if (!map) {
          map = new Map();
          receivedAt.set(msg.seq, map);
        }
        if (!map.has(i)) {
          map.set(i, Date.now());
        }
        if (map.size === 50 && winnerSeq === null) {
          winnerSeq = msg.seq;
          clearTimeout(timeout);
          resolve();
        }
      });
      ws.on('error', () => {});
    }
  });

  for (const ws of clients) ws.close();
  const times = Array.from(receivedAt.get(winnerSeq!)!.values());
  const spreadMs = Math.max(...times) - Math.min(...times);
  assert.ok(spreadMs < 1000, `50-client fan-out spread ${spreadMs}ms exceeded 1000ms budget`);
  console.log(`✓ 50 concurrent WS clients received ball seq #${winnerSeq} within ${spreadMs}ms spread (<1000ms)`);
  console.log('\nAll contract tests passed.');
}

run().catch((err) => {
  console.error('CONTRACT TEST FAILED:', err);
  process.exit(1);
});
