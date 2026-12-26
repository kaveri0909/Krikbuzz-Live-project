import type {
  AskResponse,
  BallEvent,
  ChatMessage,
  LeaderboardEntry,
  MatchScorecard,
  PredictionBucket,
  PredictionRecord,
  UserPublic,
} from '../../shared/types.ts';
import { apiUrl } from './runtimeConfig.ts';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public data?: Record<string, unknown>
  ) {
    super(message);
  }
}

export type MatchSummaryWithMeta = MatchScorecard & {
  viewers: number;
  paused: boolean;
};

async function request<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) ?? {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const method = (options.method ?? 'GET').toUpperCase();
  const targetUrl = apiUrl(path);
  const res = await fetch(targetUrl, { ...options, headers });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const fallback = `${method} ${path} failed (${res.status})`;
    throw new ApiError(
      typeof body.error === 'string' ? body.error : fallback,
      res.status,
      body
    );
  }
  return body as T;
}

export const api = {
  getAdminStatus() {
    return request<{ claimed: boolean }>('/api/auth/admin-status');
  },
  claimAdmin(payload: { email: string; password: string; name: string }) {
    return request<{ token: string; user: UserPublic }>('/api/auth/claim-admin', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  signup(payload: { email: string; password: string; name: string }) {
    return request<{ token: string; user: UserPublic }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  login(payload: { email: string; password: string }) {
    return request<{ token: string; user: UserPublic }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  getMatches() {
    return request<{ matches: MatchSummaryWithMeta[] }>('/api/matches');
  },
  getMatch(id: string) {
    return request<{ match: MatchSummaryWithMeta }>(`/api/matches/${encodeURIComponent(id)}`);
  },
  getBallsSince(id: string, since: number) {
    return request<{ balls: BallEvent[]; lastSeq: number }>(
      `/api/matches/${encodeURIComponent(id)}/balls?since=${encodeURIComponent(String(since))}`
    );
  },
  getPredictions(id: string, token: string) {
    return request<{
      predictions: PredictionRecord[];
      nextOver: { innings: number; over: number; locked: boolean } | null;
    }>(`/api/matches/${encodeURIComponent(id)}/predictions`, {}, token);
  },
  submitPrediction(
    id: string,
    payload: { innings: number; over: number; bucket: PredictionBucket },
    token: string
  ) {
    return request<{ prediction: PredictionRecord }>(
      `/api/matches/${encodeURIComponent(id)}/predictions`,
      { method: 'POST', body: JSON.stringify(payload) },
      token
    );
  },
  getLeaderboard(id: string) {
    return request<{ leaderboard: LeaderboardEntry[] }>(
      `/api/matches/${encodeURIComponent(id)}/leaderboard`
    );
  },
  getChat(id: string) {
    return request<{ messages: ChatMessage[] }>(`/api/matches/${encodeURIComponent(id)}/chat`);
  },
  sendChat(id: string, text: string, token: string) {
    return request<{ message: ChatMessage }>(
      `/api/matches/${encodeURIComponent(id)}/chat`,
      { method: 'POST', body: JSON.stringify({ text }) },
      token
    );
  },
  askMatch(id: string, question: string) {
    return request<AskResponse>(`/api/matches/${encodeURIComponent(id)}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question }),
    });
  },
  simulate(
    id: string,
    payload: { action?: 'step' | 'pause' | 'resume' | 'reset'; count?: number },
    token: string
  ) {
    return request<{
      ok: boolean;
      action: string;
      paused?: boolean;
      generatedCount?: number;
      scorecard?: MatchScorecard;
    }>(
      `/api/matches/${encodeURIComponent(id)}/simulate`,
      { method: 'POST', body: JSON.stringify(payload) },
      token
    );
  },
};
