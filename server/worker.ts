import 'dotenv/config';
import { KrikbuzzDB } from './db.ts';
import { logEnvSummary } from './env.ts';
import { createPubSubBus } from './pubsub.ts';
import { MatchSimulator } from './simulator.ts';
import type { MatchWsHub } from './wsHub.ts';

/**
 * Standalone persistent cricket ball simulator worker (`npm run worker`).
 *
 * Run this as a dedicated worker service when scaling API/WebSocket nodes horizontally:
 * - Set `SIMULATOR_ENABLED=false` on API/WS instances so only this worker generates balls.
 * - Set `REDIS_URL` on both the worker and API/WS nodes so every ball, commentary update,
 *   leaderboard score, and innings summary fans out across all connected fans.
 */
async function startWorker() {
  logEnvSummary();
  const db = new KrikbuzzDB();
  const pubsub = await createPubSubBus();

  // Minimal broadcast-only shim matching MatchWsHub.broadcast()
  const pubsubBroadcaster = {
    broadcast: (event: Parameters<MatchWsHub['broadcast']>[0]) => pubsub.publish(event),
  } as MatchWsHub;

  const simulator = new MatchSimulator(db, pubsubBroadcaster);
  simulator.startAll();

  console.log(`[worker] Krikbuzz Live simulator worker active (pubsub=${pubsub.mode})`);

  const shutdown = async () => {
    simulator.stopAll();
    await pubsub.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

startWorker().catch((err) => {
  console.error('[worker] Fatal startup error:', err);
  process.exit(1);
});
