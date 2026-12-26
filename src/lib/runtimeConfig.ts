/**
 * Public frontend runtime configuration.
 * Only non-secret VITE_* URLs are ever read here — never put API keys,
 * JWT secrets, database URLs, or admin credentials in frontend env vars.
 *
 * When deployed on Vercel:
 * - Set VITE_API_URL to "" (if using vercel.json /api/* rewrites) or "https://your-backend.example.com"
 * - Set VITE_WS_URL to "wss://your-backend.example.com/ws"
 */

function normalizeHttpBase(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function normalizeWsBase(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') return null;
    const basePath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : '/ws';
    return `${parsed.protocol}//${parsed.host}${basePath}`;
  } catch {
    return null;
  }
}

const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};

export const API_BASE = normalizeHttpBase(metaEnv.VITE_API_URL);
const CONFIGURED_WS_BASE = normalizeWsBase(metaEnv.VITE_WS_URL);

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return API_BASE ? `${API_BASE}${normalizedPath}` : normalizedPath;
}

export function buildWsUrl(matchId: string, since: number): string {
  const query = `?matchId=${encodeURIComponent(matchId)}&since=${encodeURIComponent(String(since))}`;
  if (CONFIGURED_WS_BASE) {
    return `${CONFIGURED_WS_BASE}${query}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws${query}`;
}
