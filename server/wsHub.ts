import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { URL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import type { MatchScorecard, WsServerMessage } from '../shared/types.ts';
import type { KrikbuzzDB } from './db.ts';
import type { PubSubBus } from './pubsub.ts';

interface ClientMeta {
  ws: WebSocket;
  matchId: string;
  replaying: boolean;
  lastSentSeq: number;
  pendingLive: WsServerMessage[];
  isAlive: boolean;
}

export class MatchWsHub {
  private db: KrikbuzzDB;
  private pubsub: PubSubBus;
  private getScorecard: (matchId: string) => MatchScorecard | null;
  private wss: WebSocketServer;
  private rooms = new Map<string, Set<ClientMeta>>();
  private unsubscribePubSub: () => void;
  private heartbeatTimer: NodeJS.Timeout;

  constructor(
    httpServer: HttpServer,
    db: KrikbuzzDB,
    pubsub: PubSubBus,
    getScorecard: (matchId: string) => MatchScorecard | null
  ) {
    this.db = db;
    this.pubsub = pubsub;
    this.getScorecard = getScorecard;
    this.wss = new WebSocketServer({ noServer: true });

    httpServer.on('upgrade', (req, socket, head) => {
      try {
        const parsed = new URL(req.url ?? '/', 'http://localhost');
        if (parsed.pathname !== '/ws') {
          // Leave any non-/ws upgrade untouched (e.g., dev tooling)
          return;
        }
        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.handleConnection(ws, req);
        });
      } catch {
        socket.destroy();
      }
    });

    this.unsubscribePubSub = this.pubsub.subscribe((event) => {
      if (event.type === 'pong') return;
      this.fanOutLocal(event);
    });

    // Heartbeat every 30s to reap stale connections
    this.heartbeatTimer = setInterval(() => {
      for (const room of this.rooms.values()) {
        for (const client of room) {
          if (!client.isAlive) {
            client.ws.terminate();
            continue;
          }
          client.isAlive = false;
          try {
            client.ws.ping();
          } catch {
            client.ws.terminate();
          }
        }
      }
    }, 30_000);
    this.heartbeatTimer.unref();
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage) {
    const parsed = new URL(req.url ?? '/ws', 'http://localhost');
    const rawMatchId = (parsed.searchParams.get('matchId') ?? 'demo').trim() || 'demo';
    const match = this.db.getMatch(rawMatchId);
    if (!match) {
      ws.close(1008, `Unknown matchId: ${rawMatchId}`);
      return;
    }

    const sinceParam = parsed.searchParams.get('since');
    const parsedSince =
      sinceParam !== null && sinceParam.trim() !== '' ? Number(sinceParam) : null;
    const hasExplicitSince =
      parsedSince !== null && Number.isFinite(parsedSince) && parsedSince >= 0;

    const lastSeqNow = this.db.getLastSeq(match.id);
    // If client explicitly sends `since=<seq>`, replay every missed ball after seq.
    // Otherwise start from the latest snapshot (no flood on cold browser open, instant live balls).
    const replayingFrom = hasExplicitSince ? Math.floor(parsedSince!) : lastSeqNow;

    const client: ClientMeta = {
      ws,
      matchId: match.id,
      replaying: true,
      lastSentSeq: replayingFrom,
      pendingLive: [],
      isAlive: true,
    };

    let room = this.rooms.get(match.id);
    if (!room) {
      room = new Set();
      this.rooms.set(match.id, room);
    }
    room.add(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data)) as { type?: string };
        if (msg.type === 'ping' && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    ws.on('close', () => {
      const r = this.rooms.get(match.id);
      if (r) {
        r.delete(client);
        if (r.size === 0) this.rooms.delete(match.id);
      }
      this.broadcastPresence(match.id);
    });

    ws.on('error', () => {
      // Close handler will clean up room state
    });

    // 1. Send authoritative snapshot first
    const scorecard = this.getScorecard(match.id);
    if (scorecard && ws.readyState === WebSocket.OPEN) {
      const snap: WsServerMessage = {
        type: 'snapshot',
        matchId: match.id,
        scorecard,
        replayingFrom,
        viewers: room.size,
      };
      ws.send(JSON.stringify(snap));
    }

    // 2. Deterministic replay: send every stored ball with seq > replayingFrom in ascending order
    if (hasExplicitSince) {
      const missed = this.db.getBallsSince(match.id, replayingFrom, 2000);
      for (const ball of missed) {
        if (ws.readyState !== WebSocket.OPEN) break;
        const frame: WsServerMessage = {
          type: 'ball',
          matchId: match.id,
          seq: ball.seq,
          ball,
          scorecard: scorecard!,
        };
        ws.send(JSON.stringify(frame));
        client.lastSentSeq = Math.max(client.lastSentSeq, ball.seq);
      }
    }

    // 3. Flush any live frames buffered during replay (deduplicated strictly by seq > lastSentSeq)
    while (client.pendingLive.length > 0 && ws.readyState === WebSocket.OPEN) {
      const queued = client.pendingLive.shift()!;
      if (queued.type === 'ball') {
        if (queued.seq <= client.lastSentSeq) continue;
        client.lastSentSeq = queued.seq;
      }
      ws.send(JSON.stringify(queued));
    }
    client.replaying = false;

    this.broadcastPresence(match.id);
  }

  private fanOutLocal(event: WsServerMessage) {
    if (event.type === 'pong') return;
    const room = this.rooms.get(event.matchId);
    if (!room || room.size === 0) return;

    // Serialize ONCE per broadcast so 50+ concurrent clients fan out in ~1-3ms
    const payload = JSON.stringify(event);
    for (const client of room) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.replaying) {
        client.pendingLive.push(event);
        continue;
      }
      if (event.type === 'ball') {
        if (event.seq <= client.lastSentSeq) continue;
        client.lastSentSeq = event.seq;
      }
      try {
        client.ws.send(payload);
      } catch {
        // Ignore broken pipe; close event cleans up
      }
    }
  }

  async broadcast(event: WsServerMessage) {
    await this.pubsub.publish(event);
  }

  private broadcastPresence(matchId: string) {
    const viewers = this.getViewerCount(matchId);
    void this.pubsub.publish({
      type: 'presence',
      matchId,
      viewers,
    });
  }

  getViewerCount(matchId?: string): number {
    if (matchId) {
      return this.rooms.get(matchId)?.size ?? 0;
    }
    let total = 0;
    for (const room of this.rooms.values()) total += room.size;
    return total;
  }

  close() {
    clearInterval(this.heartbeatTimer);
    this.unsubscribePubSub();
    this.wss.close();
  }
}
