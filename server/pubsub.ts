import { EventEmitter } from 'node:events';
import type { WsServerMessage } from '../shared/types.ts';
import { env } from './env.ts';

export type PubSubHandler = (message: WsServerMessage) => void;

/**
 * Pub/Sub abstraction for horizontal WebSocket hub scaling (G1).
 *
 * Single-instance mode uses an in-process EventEmitter with zero latency.
 * Multi-instance mode activates automatically when REDIS_URL is set, publishing
 * serialized events on channel `krikbuzz:events` so 2+ Node instances behind a
 * load balancer fan out every ball, chat, commentary, and leaderboard update
 * identically to every connected fan.
 */
export interface PubSubBus {
  readonly mode: 'memory' | 'redis';
  publish(event: WsServerMessage): Promise<void>;
  subscribe(handler: PubSubHandler): () => void;
  close(): Promise<void>;
}

const CHANNEL = 'krikbuzz:events';

export async function createPubSubBus(): Promise<PubSubBus> {
  const redisUrl = env.redisUrl;
  const emitter = new EventEmitter();
  emitter.setMaxListeners(100);

  if (redisUrl) {
    try {
      // Optional dynamic import so single-instance preview has zero hard Redis dependency
      const redisModule = await import('redis' as string).catch(() => null);
      if (redisModule?.createClient) {
        const pub = redisModule.createClient({ url: redisUrl });
        const sub = redisModule.createClient({ url: redisUrl });
        pub.on('error', (err: unknown) => console.error('[pubsub] Redis pub error:', err));
        sub.on('error', (err: unknown) => console.error('[pubsub] Redis sub error:', err));
        await Promise.all([pub.connect(), sub.connect()]);
        await sub.subscribe(CHANNEL, (raw: string) => {
          try {
            const parsed = JSON.parse(raw) as WsServerMessage;
            emitter.emit('event', parsed);
          } catch (err) {
            console.error('[pubsub] Failed to parse Redis event:', err);
          }
        });
        console.log('[pubsub] Redis pub/sub hub active');
        return {
          mode: 'redis',
          async publish(event: WsServerMessage) {
            await pub.publish(CHANNEL, JSON.stringify(event));
          },
          subscribe(handler: PubSubHandler) {
            emitter.on('event', handler);
            return () => emitter.off('event', handler);
          },
          async close() {
            await Promise.allSettled([sub.quit(), pub.quit()]);
          },
        };
      }
      console.warn('[pubsub] REDIS_URL set but `redis` package not installed; falling back to in-memory hub.');
    } catch (err) {
      console.warn('[pubsub] Redis connection failed; falling back to in-memory hub:', err);
    }
  }

  return {
    mode: 'memory',
    async publish(event: WsServerMessage) {
      emitter.emit('event', event);
    },
    subscribe(handler: PubSubHandler) {
      emitter.on('event', handler);
      return () => emitter.off('event', handler);
    },
    async close() {
      emitter.removeAllListeners();
    },
  };
}
