import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import type {
  BallEvent,
  ChatMessage,
  InningsSummaryAI,
  LeaderboardEntry,
  MatchConfig,
  PredictionBucket,
  PredictionRecord,
  UserPublic,
  UserRole,
} from '../shared/types.ts';
import { hashPassword } from './auth.ts';
import { getRunsBucket, scorePrediction } from './engine.ts';
import { env } from './env.ts';

/**
 * Production PostgreSQL repository (`DATABASE_URL`).
 * Uses parameterized queries exclusively and runs db/schema.sql idempotently on init.
 */
export class KrikbuzzPostgresDB {
  private pool: Pool;

  constructor(connectionString?: string) {
    const url = connectionString ?? process.env.DATABASE_URL?.trim();
    if (!url) {
      throw new Error('DATABASE_URL is required to initialize KrikbuzzPostgresDB.');
    }
    this.pool = new Pool({
      connectionString: url,
      max: 15,
      idleTimeoutMillis: 30_000,
      ssl: url.includes('localhost') || url.includes('127.0.0.1') ? false : { rejectUnauthorized: false },
    });
  }

  async init(): Promise<void> {
    const schemaPath = path.resolve(process.cwd(), 'db', 'schema.sql');
    const sql = fs.readFileSync(schemaPath, 'utf8');
    await this.pool.query(sql);
    await this.seedDefaults();
  }

  private async seedDefaults(): Promise<void> {
    const now = Date.now();
    await this.pool.query(
      `INSERT INTO matches (
         id, title, short_title, team_a, team_a_short, team_b, team_b_short,
         venue, format, overs_limit, toss, status, current_innings, cycle_id, target, created_at
       ) VALUES
         ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'live', 1, 1, NULL, $12),
         ($13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, 'live', 1, 1, NULL, $24)
       ON CONFLICT (id) DO NOTHING`,
      [
        'demo',
        'India vs Australia · T20 Live Classic',
        'IND vs AUS',
        'India',
        'IND',
        'Australia',
        'AUS',
        'Wankhede Stadium, Mumbai',
        'T20 Blitz (6 Overs)',
        6,
        'India won the toss and chose to bat',
        now,
        'mi-vs-csk',
        'Mumbai Indians vs Chennai Super Kings',
        'MI vs CSK',
        'Mumbai Indians',
        'MI',
        'Chennai Super Kings',
        'CSK',
        'M. A. Chidambaram Stadium, Chennai',
        'T20 Blitz (6 Overs)',
        6,
        'Mumbai Indians won the toss and chose to bat',
        now,
      ]
    );

    if (env.adminEmail && env.adminPassword) {
      const existing = await this.getUserByEmail(env.adminEmail);
      if (!existing) {
        await this.createUser({
          email: env.adminEmail,
          name: env.adminName,
          passwordHash: hashPassword(env.adminPassword),
          role: 'admin',
        });
      }
    }
  }

  async hasAdminUser(): Promise<boolean> {
    const { rows } = await this.pool.query("SELECT COUNT(*)::int AS cnt FROM users WHERE role = 'admin'");
    return (rows[0]?.cnt ?? 0) > 0;
  }

  async claimFirstAdmin(params: {
    email: string;
    name: string;
    passwordHash: string;
  }): Promise<{ ok: true; user: UserPublic } | { ok: false; reason: 'already_claimed' | 'email_exists' }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(772019)');
      const { rows: cntRows } = await client.query("SELECT COUNT(*)::int AS cnt FROM users WHERE role = 'admin'");
      if ((cntRows[0]?.cnt ?? 0) > 0) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'already_claimed' };
      }
      const email = params.email.trim().toLowerCase();
      const { rows: existing } = await client.query('SELECT id FROM users WHERE email = $1', [email]);
      if (existing.length > 0) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'email_exists' };
      }
      const id = crypto.randomUUID();
      const name = params.name.trim();
      const createdAt = Date.now();
      await client.query(
        'INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [id, email, name, params.passwordHash, 'admin', createdAt]
      );
      await client.query('COMMIT');
      return { ok: true, user: { id, email, name, role: 'admin', createdAt } };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async createUser(params: {
    email: string;
    name: string;
    passwordHash: string;
    role: UserRole;
  }): Promise<UserPublic> {
    const id = crypto.randomUUID();
    const email = params.email.trim().toLowerCase();
    const name = params.name.trim();
    const createdAt = Date.now();
    await this.pool.query(
      'INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [id, email, name, params.passwordHash, params.role, createdAt]
    );
    return { id, email, name, role: params.role, createdAt };
  }

  async getUserByEmail(email: string): Promise<(UserPublic & { passwordHash: string }) | null> {
    const { rows } = await this.pool.query(
      'SELECT id, email, name, password_hash, role, created_at FROM users WHERE email = $1',
      [email.trim().toLowerCase()]
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      passwordHash: String(row.password_hash),
      role: row.role as UserRole,
      createdAt: Number(row.created_at),
    };
  }

  async getUserById(id: string): Promise<UserPublic | null> {
    const { rows } = await this.pool.query(
      'SELECT id, email, name, role, created_at FROM users WHERE id = $1',
      [id]
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      role: row.role as UserRole,
      createdAt: Number(row.created_at),
    };
  }

  async listMatches(): Promise<MatchConfig[]> {
    const { rows } = await this.pool.query(
      "SELECT * FROM matches ORDER BY CASE WHEN id = 'demo' THEN 0 ELSE 1 END, created_at ASC"
    );
    return rows.map((r) => this.mapMatch(r));
  }

  async getMatch(id: string): Promise<MatchConfig | null> {
    const { rows } = await this.pool.query('SELECT * FROM matches WHERE id = $1', [id]);
    return rows[0] ? this.mapMatch(rows[0]) : null;
  }

  async getLastSeq(matchId: string): Promise<number> {
    const { rows } = await this.pool.query(
      'SELECT COALESCE(MAX(seq), 0)::int AS max_seq FROM balls WHERE match_id = $1',
      [matchId]
    );
    return Number(rows[0]?.max_seq ?? 0);
  }

  async insertBall(ball: Omit<BallEvent, 'id'>): Promise<BallEvent> {
    const { rows } = await this.pool.query(
      `INSERT INTO balls (
         match_id, cycle_id, seq, innings, over_number, ball_in_over, display_over,
         is_legal, runs_bat, extras, extra_type, total_runs, is_wicket, wicket_type,
         batter, non_striker, bowler, batting_team, bowling_team, commentary, commentary_source, created_at
       ) VALUES (
         $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22
       ) RETURNING id`,
      [
        ball.matchId,
        ball.cycleId,
        ball.seq,
        ball.innings,
        ball.overNumber,
        ball.ballInOver,
        ball.displayOver,
        ball.isLegal,
        ball.runsBat,
        ball.extras,
        ball.extraType,
        ball.totalRuns,
        ball.isWicket,
        ball.wicketType,
        ball.batter,
        ball.nonStriker,
        ball.bowler,
        ball.battingTeam,
        ball.bowlingTeam,
        ball.commentary,
        ball.commentarySource,
        ball.createdAt,
      ]
    );
    return { ...ball, id: Number(rows[0].id) };
  }

  async getBallsSince(matchId: string, sinceSeq: number, limit = 500): Promise<BallEvent[]> {
    const safeLimit = Math.max(1, Math.min(2000, Math.floor(limit)));
    const { rows } = await this.pool.query(
      'SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3',
      [matchId, sinceSeq, safeLimit]
    );
    return rows.map((r) => this.mapBall(r));
  }

  async createPrediction(params: {
    matchId: string;
    cycleId: number;
    userId: string;
    innings: number;
    over: number;
    bucket: PredictionBucket;
  }): Promise<PredictionRecord> {
    const createdAt = Date.now();
    const { rows } = await this.pool.query(
      `INSERT INTO predictions (
         match_id, cycle_id, user_id, innings, over_number, bucket, status, points, actual_runs, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,'pending',0,NULL,$7) RETURNING id`,
      [params.matchId, params.cycleId, params.userId, params.innings, params.over, params.bucket, createdAt]
    );
    return {
      id: Number(rows[0].id),
      ...params,
      status: 'pending',
      points: 0,
      actualRuns: null,
      createdAt,
    };
  }

  async scoreOverPredictions(
    matchId: string,
    cycleId: number,
    innings: number,
    overNumber: number,
    actualRuns: number
  ): Promise<{ scoredCount: number; actualBucket: PredictionBucket }> {
    const { rows } = await this.pool.query(
      `SELECT id, bucket FROM predictions
       WHERE match_id = $1 AND cycle_id = $2 AND innings = $3 AND over_number = $4 AND status = 'pending'`,
      [matchId, cycleId, innings, overNumber]
    );
    for (const row of rows) {
      const pts = scorePrediction(row.bucket as PredictionBucket, actualRuns);
      await this.pool.query(
        "UPDATE predictions SET status = 'scored', points = $1, actual_runs = $2 WHERE id = $3",
        [pts, actualRuns, row.id]
      );
    }
    return { scoredCount: rows.length, actualBucket: getRunsBucket(actualRuns) };
  }

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    const { rows } = await this.pool.query(
      `SELECT
         u.id AS user_id,
         u.name AS name,
         COALESCE(SUM(p.points), 0)::int AS points,
         COALESCE(SUM(CASE WHEN p.status = 'scored' AND p.points = 10 THEN 1 ELSE 0 END), 0)::int AS exact_hits,
         COALESCE(SUM(CASE WHEN p.status = 'scored' AND p.points = 3 THEN 1 ELSE 0 END), 0)::int AS close_hits,
         COUNT(p.id)::int AS total_predictions
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1
       GROUP BY u.id, u.name
       ORDER BY points DESC, exact_hits DESC, close_hits DESC, u.name ASC
       LIMIT 50`,
      [matchId]
    );
    return rows.map((r, idx) => ({
      rank: idx + 1,
      userId: String(r.user_id),
      name: String(r.name),
      points: Number(r.points),
      exactHits: Number(r.exact_hits),
      closeHits: Number(r.close_hits),
      totalPredictions: Number(r.total_predictions),
    }));
  }

  async insertChatMessage(params: {
    matchId: string;
    userId: string;
    userName: string;
    userRole: UserRole;
    text: string;
  }): Promise<ChatMessage> {
    const createdAt = Date.now();
    const { rows } = await this.pool.query(
      `INSERT INTO chat_messages (match_id, user_id, user_name, user_role, text, created_at)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [params.matchId, params.userId, params.userName, params.userRole, params.text, createdAt]
    );
    return { id: Number(rows[0].id), ...params, createdAt };
  }

  async saveInningsSummary(summary: InningsSummaryAI): Promise<void> {
    await this.pool.query(
      `INSERT INTO innings_summaries (match_id, cycle_id, innings, headline, highlights_json, created_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (match_id, cycle_id, innings)
       DO UPDATE SET headline = EXCLUDED.headline, highlights_json = EXCLUDED.highlights_json, created_at = EXCLUDED.created_at`,
      [
        summary.matchId,
        summary.cycleId,
        summary.innings,
        summary.headline,
        JSON.stringify(summary.highlights),
        summary.createdAt,
      ]
    );
  }

  private mapMatch(r: Record<string, unknown>): MatchConfig {
    return {
      id: String(r.id),
      title: String(r.title),
      shortTitle: String(r.short_title),
      teamA: String(r.team_a),
      teamAShort: String(r.team_a_short),
      teamB: String(r.team_b),
      teamBShort: String(r.team_b_short),
      venue: String(r.venue),
      format: String(r.format),
      oversLimit: Number(r.overs_limit),
      toss: String(r.toss),
      status: String(r.status) as MatchConfig['status'],
      currentInnings: Number(r.current_innings),
      cycleId: Number(r.cycle_id),
      target: r.target === null || r.target === undefined ? null : Number(r.target),
      createdAt: Number(r.created_at),
    };
  }

  private mapBall(r: Record<string, unknown>): BallEvent {
    return {
      id: Number(r.id),
      matchId: String(r.match_id),
      cycleId: Number(r.cycle_id),
      seq: Number(r.seq),
      innings: Number(r.innings),
      overNumber: Number(r.over_number),
      ballInOver: Number(r.ball_in_over),
      displayOver: String(r.display_over),
      isLegal: Boolean(r.is_legal),
      runsBat: Number(r.runs_bat),
      extras: Number(r.extras),
      extraType: (r.extra_type ? String(r.extra_type) : null) as BallEvent['extraType'],
      totalRuns: Number(r.total_runs),
      isWicket: Boolean(r.is_wicket),
      wicketType: r.wicket_type ? String(r.wicket_type) : null,
      batter: String(r.batter),
      nonStriker: String(r.non_striker),
      bowler: String(r.bowler),
      battingTeam: String(r.batting_team),
      bowlingTeam: String(r.bowling_team),
      commentary: String(r.commentary),
      commentarySource: r.commentary_source === 'ai' ? 'ai' : 'template',
      createdAt: Number(r.created_at),
    };
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
