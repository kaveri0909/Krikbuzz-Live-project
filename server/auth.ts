import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { UserPublic, UserRole } from '../shared/types.ts';
import { env } from './env.ts';

const JWT_SECRET = env.jwtSecret;

const TOKEN_TTL_SECONDS = 60 * 60 * 24; // 24 hours

interface JwtPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
  iat: number;
  exp: number;
}

export interface AuthedRequest extends Request {
  user?: UserPublic;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const stored = Buffer.from(keyHex, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

export function signToken(user: Pick<UserPublic, 'id' | 'email' | 'name' | 'role'>): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      iat: now,
      exp: now + TOKEN_TTL_SECONDS,
    } satisfies JwtPayload)
  );
  const signingInput = `${header}.${payload}`;
  const sig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(signingInput)
    .digest('base64url');
  return `${signingInput}.${sig}`;
}

export function verifyToken(token: string): JwtPayload | null {
  try {
    const segments = token.split('.');
    if (segments.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = segments;
    if (!headerB64 || !payloadB64 || !sigB64) return null;

    const header = JSON.parse(base64UrlDecode(headerB64)) as { alg?: string };
    if (header.alg !== 'HS256') return null;

    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSig = crypto
      .createHmac('sha256', JWT_SECRET)
      .update(signingInput)
      .digest();
    const providedSig = Buffer.from(sigB64, 'base64url');
    if (expectedSig.length !== providedSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, providedSig)) return null;

    const payload = JSON.parse(base64UrlDecode(payloadB64)) as JwtPayload;
    const now = Math.floor(Date.now() / 1000);
    if (!payload.sub || !payload.role || typeof payload.exp !== 'number' || payload.exp <= now) {
      return null;
    }
    if (payload.role !== 'fan' && payload.role !== 'admin') return null;
    return payload;
  } catch {
    return null;
  }
}

export function extractBearer(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  return token.length > 0 ? token : null;
}

export function createAuthMiddleware(getUserById: (id: string) => UserPublic | null) {
  const requireAuth = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const token = extractBearer(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required. Send Authorization: Bearer <token>.' });
      return;
    }
    const payload = verifyToken(token);
    if (!payload) {
      res.status(401).json({ error: 'Invalid or expired token.' });
      return;
    }
    const user = getUserById(payload.sub);
    if (!user) {
      res.status(401).json({ error: 'User account not found.' });
      return;
    }
    req.user = user;
    next();
  };

  const requireAdmin = (req: AuthedRequest, res: Response, next: NextFunction) => {
    requireAuth(req, res, () => {
      if (req.user?.role !== 'admin') {
        res.status(403).json({ error: 'Admin role required for this action.' });
        return;
      }
      next();
    });
  };

  const optionalAuth = (req: AuthedRequest, _res: Response, next: NextFunction) => {
    const token = extractBearer(req);
    if (token) {
      const payload = verifyToken(token);
      if (payload) {
        const user = getUserById(payload.sub);
        if (user) req.user = user;
      }
    }
    next();
  };

  return { requireAuth, requireAdmin, optionalAuth };
}
