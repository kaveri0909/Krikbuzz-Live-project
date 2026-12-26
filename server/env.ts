import crypto from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';

const PLACEHOLDER_PATTERNS = [
  /^MY_GEMINI_API_KEY$/i,
  /^MY_APP_URL$/i,
  /^YOUR[_-]/i,
  /^REPLACE[_-]/i,
  /^CHANGE[_-]?ME$/i,
  /^TODO/i,
  /^<.*>$/,
  /^sk-xxx/i,
  /^AIzaSyX+/i,
];

function cleanEnvValue(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (PLACEHOLDER_PATTERNS.some((re) => re.test(trimmed))) {
    return undefined;
  }
  return trimmed;
}

const ALLOWED_GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-helium'] as const;

export interface AppEnv {
  nodeEnv: 'development' | 'production' | 'test';
  port: number;
  appUrl: string | null;
  geminiApiKey: string | null;
  geminiModel: (typeof ALLOWED_GEMINI_MODELS)[number];
  commentaryEveryBall: boolean;
  jwtSecret: string;
  jwtSecretSource: 'env' | 'ephemeral';
  adminEmail: string | null;
  adminPassword: string | null;
  adminName: string;
  adminSetupToken: string | null;
  corsOrigins: string[];
  simulatorEnabled: boolean;
  redisUrl: string | null;
  dbPath: string;
  warnings: string[];
}

function parseEnv(): AppEnv {
  const warnings: string[] = [];

  const rawGemini = process.env.GEMINI_API_KEY;
  const geminiApiKey = cleanEnvValue(rawGemini) ?? null;
  if (rawGemini && rawGemini.trim().length > 0 && !geminiApiKey) {
    warnings.push(
      'GEMINI_API_KEY contains a placeholder value and was ignored. Set a real key via Settings > Secrets.'
    );
  }
  if (!geminiApiKey) {
    warnings.push(
      'GEMINI_API_KEY is not set. Live scoreboard, auth, predictions, and chat still run, while AI commentary, Ask the Match, and AI moderation require GEMINI_API_KEY.'
    );
  }

  const portParsed = z.coerce.number().int().min(1).max(65535).safeParse(process.env.PORT ?? '3000');
  const port = portParsed.success ? portParsed.data : 3000;
  if (!portParsed.success) {
    warnings.push(`Invalid PORT "${process.env.PORT}". Falling back to 3000.`);
  }

  const nodeEnvRaw = process.env.NODE_ENV;
  const nodeEnv: AppEnv['nodeEnv'] =
    nodeEnvRaw === 'production' ? 'production' : nodeEnvRaw === 'test' ? 'test' : 'development';

  const appUrlRaw = cleanEnvValue(process.env.APP_URL);
  let appUrl: string | null = null;
  if (appUrlRaw) {
    const urlCheck = z.string().url().safeParse(appUrlRaw);
    if (urlCheck.success) {
      appUrl = urlCheck.data;
    } else {
      warnings.push('APP_URL is not a valid URL and was ignored.');
    }
  }

  const modelRaw = cleanEnvValue(process.env.GEMINI_MODEL);
  let geminiModel: AppEnv['geminiModel'] = 'gemini-3.5-flash-lite';
  if (modelRaw) {
    if ((ALLOWED_GEMINI_MODELS as readonly string[]).includes(modelRaw)) {
      geminiModel = modelRaw as AppEnv['geminiModel'];
    } else {
      warnings.push(
        `GEMINI_MODEL "${modelRaw}" is not in [${ALLOWED_GEMINI_MODELS.join(', ')}]. Using ${geminiModel}.`
      );
    }
  }

  const commentaryEveryBallRaw = cleanEnvValue(process.env.GEMINI_COMMENTARY_EVERY_BALL)?.toLowerCase();
  const commentaryEveryBall = commentaryEveryBallRaw !== 'false';

  const adminSetupToken = cleanEnvValue(process.env.ADMIN_SETUP_TOKEN) ?? null;

  const rawJwt = cleanEnvValue(process.env.JWT_SECRET);
  let jwtSecret: string;
  let jwtSecretSource: AppEnv['jwtSecretSource'];
  if (rawJwt && rawJwt.length >= 16) {
    jwtSecret = rawJwt;
    jwtSecretSource = 'env';
  } else {
    if (rawJwt && rawJwt.length < 16) {
      warnings.push('JWT_SECRET must be at least 16 characters; using an ephemeral in-memory key instead.');
    }
    jwtSecret = crypto.randomBytes(32).toString('hex');
    jwtSecretSource = 'ephemeral';
  }

  const adminEmailRaw = cleanEnvValue(process.env.ADMIN_EMAIL);
  const adminPasswordRaw = cleanEnvValue(process.env.ADMIN_PASSWORD);
  const adminName = cleanEnvValue(process.env.ADMIN_NAME) ?? 'Match Admin';
  let adminEmail: string | null = null;
  let adminPassword: string | null = null;
  if (adminEmailRaw || adminPasswordRaw) {
    if (!adminEmailRaw || !adminPasswordRaw) {
      warnings.push(
        'Both ADMIN_EMAIL and ADMIN_PASSWORD must be provided together to seed an admin account.'
      );
    } else {
      const emailCheck = z.string().email().safeParse(adminEmailRaw);
      if (!emailCheck.success) {
        warnings.push('ADMIN_EMAIL is not a valid email address; admin seeding skipped.');
      } else if (adminPasswordRaw.length < 6) {
        warnings.push('ADMIN_PASSWORD must be at least 6 characters; admin seeding skipped.');
      } else {
        adminEmail = emailCheck.data.toLowerCase();
        adminPassword = adminPasswordRaw;
      }
    }
  }

  const redisRaw = cleanEnvValue(process.env.REDIS_URL);
  let redisUrl: string | null = null;
  if (redisRaw) {
    if (/^rediss?:\/\//i.test(redisRaw)) {
      redisUrl = redisRaw;
    } else {
      warnings.push('REDIS_URL must start with redis:// or rediss://; falling back to in-memory pub/sub.');
    }
  }

  const dbPathRaw = cleanEnvValue(process.env.KRIKBUZZ_DB_PATH);
  const dbPath =
    dbPathRaw === ':memory:'
      ? ':memory:'
      : path.resolve(process.cwd(), dbPathRaw ?? path.join('data', 'krikbuzz.sqlite'));

  const corsOrigins = (cleanEnvValue(process.env.CORS_ORIGINS) ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => /^https?:\/\//i.test(o));

  const simulatorEnabled =
    cleanEnvValue(process.env.SIMULATOR_ENABLED)?.toLowerCase() !== 'false';

  return {
    nodeEnv,
    port,
    appUrl,
    geminiApiKey,
    geminiModel,
    commentaryEveryBall,
    jwtSecret,
    jwtSecretSource,
    adminEmail,
    adminPassword,
    adminName,
    adminSetupToken,
    corsOrigins,
    simulatorEnabled,
    redisUrl,
    dbPath,
    warnings,
  };
}

export const env: AppEnv = parseEnv();

export function logEnvSummary(): void {
  console.log('[env] Configuration loaded:');
  console.log(`  - NODE_ENV: ${env.nodeEnv}`);
  console.log(`  - PORT: ${env.port}`);
  console.log(`  - DB: ${env.dbPath}`);
  console.log(`  - JWT_SECRET: ${env.jwtSecretSource === 'env' ? 'configured via env' : 'ephemeral in-memory 256-bit key'}`);
  console.log(`  - GEMINI_API_KEY: ${env.geminiApiKey ? `configured (model=${env.geminiModel})` : 'NOT SET'}`);
  console.log(`  - REDIS_URL: ${env.redisUrl ? 'configured (multi-instance pub/sub)' : 'not set (in-memory pub/sub)'}`);
  console.log(
    `  - ADMIN seed: ${
      env.adminEmail && env.adminPassword
        ? 'configured via env'
        : 'not set (claim once via UI POST /api/auth/claim-admin)'
    }`
  );
  for (const w of env.warnings) {
    console.warn(`[env] WARNING: ${w}`);
  }
}
