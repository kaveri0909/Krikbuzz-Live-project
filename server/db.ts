import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

export class KrikbuzzDB {
  private db: DatabaseSync;

  constructor(dbPath?: string) {
    const resolvedPath = dbPath ?? env.dbPath;

    if (resolvedPath !== ':memory:') {
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    }

    let opened: DatabaseSync | null = null;
    try {
      opened = this.openDatabase(resolvedPath);
      this.db = opened;
      this.migrate();
      this.seedDefaults();
    } catch (err: unknown) {
      if (resolvedPath !== ':memory:' && this.isCorruptionError(err)) {
        try {
          opened?.close();
        } catch {}
        this.quarantineDatabase(resolvedPath, err);
        this.db = this.openDatabase(resolvedPath, { skipIntegrityCheck: true });
        this.migrate();
        this.seedDefaults();
      } else {
        throw err;
      }
    }
  }

  private isCorruptionError(err: unknown): boolean {
    const code = (err as { code?: string; errcode?: number })?.code;
    const errcode = (err as { code?: string; errcode?: number })?.errcode;
    const msg = err instanceof Error ? err.message : String(err);
    return (
      errcode === 11 ||
      (code === 'ERR_SQLITE_ERROR' &&
        /malformed|not a database|integrity check failed|btreeInitPage|missing from index/i.test(msg))
    );
  }

  private quarantineDatabase(resolvedPath: string, err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err);
    const stamp = Date.now();
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const candidate = `${resolvedPath}${suffix}`;
      if (fs.existsSync(candidate)) {
        try {
          fs.renameSync(candidate, `${candidate}.corrupt-${stamp}`);
        } catch {
          try {
            fs.unlinkSync(candidate);
          } catch {}
        }
      }
    }
    // Keep at most the most recent corrupt backup to avoid filling disk
    try {
      const dir = path.dirname(resolvedPath);
      const base = path.basename(resolvedPath);
      const backups = fs
        .readdirSync(dir)
        .filter((f) => f.startsWith(`${base}.corrupt-`))
        .sort();
      for (const old of backups.slice(0, Math.max(0, backups.length - 1))) {
        try {
          fs.unlinkSync(path.join(dir, old));
        } catch {}
      }
    } catch {}
    console.warn(
      `[krikbuzz] Recovered from corrupted SQLite database (${msg.split('\n')[0]}); backed up old file with .corrupt-${stamp}.`
    );
  }

  private openDatabase(
    resolvedPath: string,
    opts: { skipIntegrityCheck?: boolean } = {}
  ): DatabaseSync {
    let conn: DatabaseSync | null = null;
    const init = (filePath: string): DatabaseSync => {
      conn = new DatabaseSync(filePath);
      conn.exec('PRAGMA busy_timeout = 5000;');
      conn.exec('PRAGMA journal_mode = DELETE;');
      conn.exec('PRAGMA synchronous = FULL;');
      conn.exec('PRAGMA temp_store = MEMORY;');
      conn.exec('PRAGMA foreign_keys = ON;');
      if (!opts.skipIntegrityCheck && resolvedPath !== ':memory:') {
        const rows = conn.prepare('PRAGMA integrity_check;').all() as Array<{
          integrity_check?: string;
        }>;
        const firstBad = rows.find((r) => r.integrity_check && r.integrity_check !== 'ok');
        if (firstBad) {
          throw Object.assign(
            new Error(`SQLite integrity check failed: ${firstBad.integrity_check}`),
            {
              code: 'ERR_SQLITE_ERROR',
              errcode: 11,
            }
          );
        }
      }
      return conn;
    };

    try {
      return init(resolvedPath);
    } catch (err: unknown) {
      const openConn = conn as DatabaseSync | null;
      try {
        openConn?.close();
      } catch {}
      conn = null;
      if (resolvedPath !== ':memory:' && !opts.skipIntegrityCheck && this.isCorruptionError(err)) {
        this.quarantineDatabase(resolvedPath, err);
        return init(resolvedPath);
      }
      throw err;
    }
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('fan', 'admin')),
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        short_title TEXT NOT NULL,
        team_a TEXT NOT NULL,
        team_a_short TEXT NOT NULL,
        team_b TEXT NOT NULL,
        team_b_short TEXT NOT NULL,
        venue TEXT NOT NULL,
        format TEXT NOT NULL,
        overs_limit INTEGER NOT NULL,
        toss TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'live' CHECK(status IN ('live', 'innings_break', 'completed')),
        current_innings INTEGER NOT NULL DEFAULT 1,
        cycle_id INTEGER NOT NULL DEFAULT 1,
        target INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS balls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id TEXT NOT NULL,
        cycle_id INTEGER NOT NULL,
        seq INTEGER NOT NULL,
        innings INTEGER NOT NULL,
        over_number INTEGER NOT NULL,
        ball_in_over INTEGER NOT NULL,
        display_over TEXT NOT NULL,
        is_legal INTEGER NOT NULL,
        runs_bat INTEGER NOT NULL,
        extras INTEGER NOT NULL,
        extra_type TEXT,
        total_runs INTEGER NOT NULL,
        is_wicket INTEGER NOT NULL,
        wicket_type TEXT,
        batter TEXT NOT NULL,
        non_striker TEXT NOT NULL,
        bowler TEXT NOT NULL,
        batting_team TEXT NOT NULL,
        bowling_team TEXT NOT NULL,
        commentary TEXT NOT NULL,
        commentary_source TEXT NOT NULL DEFAULT 'template',
        created_at INTEGER NOT NULL,
        UNIQUE(match_id, seq),
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
      CREATE INDEX IF NOT EXISTS idx_balls_match_cycle ON balls(match_id, cycle_id, seq);

      CREATE TABLE IF NOT EXISTS predictions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id TEXT NOT NULL,
        cycle_id INTEGER NOT NULL,
        user_id TEXT NOT NULL,
        innings INTEGER NOT NULL,
        over_number INTEGER NOT NULL,
        bucket TEXT NOT NULL CHECK(bucket IN ('0-5', '6-10', '11+')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'scored')),
        points INTEGER NOT NULL DEFAULT 0,
        actual_runs INTEGER,
        created_at INTEGER NOT NULL,
        UNIQUE(match_id, cycle_id, user_id, innings, over_number),
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_predictions_lookup ON predictions(match_id, cycle_id, innings, over_number);

      CREATE TABLE IF NOT EXISTS chat_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_name TEXT NOT NULL,
        user_role TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_chat_match_id ON chat_messages(match_id, id DESC);

      CREATE TABLE IF NOT EXISTS innings_summaries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id TEXT NOT NULL,
        cycle_id INTEGER NOT NULL,
        innings INTEGER NOT NULL,
        headline TEXT NOT NULL,
        highlights_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(match_id, cycle_id, innings),
        FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
      );
    `);
  }

  private seedDefaults() {
    const now = Date.now();
    const upsertMatch = this.db.prepare(`
      INSERT OR IGNORE INTO matches (
        id, title, short_title, team_a, team_a_short, team_b, team_b_short,
        venue, format, overs_limit, toss, status, current_innings, cycle_id, target, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'live', 1, 1, NULL, ?)
    `);

    upsertMatch.run(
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
      now
    );

    upsertMatch.run(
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
      now
    );

    // Optional environment-configured admin seeding (never hardcoded literal passwords)
    if (env.adminEmail && env.adminPassword) {
      const existing = this.getUserByEmail(env.adminEmail);
      if (!existing) {
        this.createUser({
          email: env.adminEmail,
          name: env.adminName,
          passwordHash: hashPassword(env.adminPassword),
          role: 'admin',
        });
      } else if (existing.role !== 'admin') {
        this.db.prepare('UPDATE users SET role = ? WHERE id = ?').run('admin', existing.id);
      }
    }
  }

  // ---- Users & Auth ----

  hasAdminUser(): boolean {
    const row = this.db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'").get() as {
      cnt: number;
    };
    return row.cnt > 0;
  }

  claimFirstAdmin(params: {
    email: string;
    name: string;
    passwordHash: string;
  }): { ok: true; user: UserPublic } | { ok: false; reason: 'already_claimed' | 'email_exists' } {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const cntRow = this.db
        .prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'")
        .get() as { cnt: number };
      if (cntRow.cnt > 0) {
        this.db.exec('ROLLBACK;');
        return { ok: false, reason: 'already_claimed' };
      }
      const existing = this.getUserByEmail(params.email);
      if (existing) {
        this.db.exec('ROLLBACK;');
        return { ok: false, reason: 'email_exists' };
      }
      const user = this.createUser({
        email: params.email,
        name: params.name,
        passwordHash: params.passwordHash,
        role: 'admin',
      });
      this.db.exec('COMMIT;');
      return { ok: true, user };
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    }
  }

  createUser(params: {
    email: string;
    name: string;
    passwordHash: string;
    role: UserRole;
  }): UserPublic {
    const id = crypto.randomUUID();
    const email = params.email.trim().toLowerCase();
    const name = params.name.trim();
    const createdAt = Date.now();
    this.db
      .prepare(
        'INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(id, email, name, params.passwordHash, params.role, createdAt);

    return { id, email, name, role: params.role, createdAt };
  }

  getUserByEmail(email: string): (UserPublic & { passwordHash: string }) | null {
    const row = this.db
      .prepare(
        'SELECT id, email, name, password_hash, role, created_at FROM users WHERE email = ?'
      )
      .get(email.trim().toLowerCase()) as
      | {
          id: string;
          email: string;
          name: string;
          password_hash: string;
          role: UserRole;
          created_at: number;
        }
      | undefined;

    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      passwordHash: row.password_hash,
      role: row.role,
      createdAt: row.created_at,
    };
  }

  getUserById(id: string): UserPublic | null {
    const row = this.db
      .prepare('SELECT id, email, name, role, created_at FROM users WHERE id = ?')
      .get(id) as
      | {
          id: string;
          email: string;
          name: string;
          role: UserRole;
          created_at: number;
        }
      | undefined;

    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      createdAt: row.created_at,
    };
  }

  // ---- Matches ----

  listMatches(): MatchConfig[] {
    const rows = this.db
      .prepare('SELECT * FROM matches ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, created_at ASC')
      .all('demo') as Record<string, unknown>[];
    return rows.map((r) => this.mapMatch(r));
  }

  getMatch(id: string): MatchConfig | null {
    const row = this.db.prepare('SELECT * FROM matches WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapMatch(row) : null;
  }

  updateMatchState(
    matchId: string,
    updates: Partial<Pick<MatchConfig, 'status' | 'currentInnings' | 'cycleId' | 'target' | 'toss'>>
  ): MatchConfig | null {
    const current = this.getMatch(matchId);
    if (!current) return null;
    const status = updates.status ?? current.status;
    const currentInnings = updates.currentInnings ?? current.currentInnings;
    const cycleId = updates.cycleId ?? current.cycleId;
    const target = updates.target === undefined ? current.target : updates.target;
    const toss = updates.toss ?? current.toss;
    this.db
      .prepare(
        'UPDATE matches SET status = ?, current_innings = ?, cycle_id = ?, target = ?, toss = ? WHERE id = ?'
      )
      .run(status, currentInnings, cycleId, target, toss, matchId);
    return this.getMatch(matchId);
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

  // ---- Balls ----

  getLastSeq(matchId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) as max_seq FROM balls WHERE match_id = ?')
      .get(matchId) as { max_seq: number };
    return Number(row?.max_seq ?? 0);
  }

  insertBall(ball: Omit<BallEvent, 'id'>): BallEvent {
    const stmt = this.db.prepare(`
      INSERT INTO balls (
        match_id, cycle_id, seq, innings, over_number, ball_in_over, display_over,
        is_legal, runs_bat, extras, extra_type, total_runs, is_wicket, wicket_type,
        batter, non_striker, bowler, batting_team, bowling_team, commentary, commentary_source, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const result = stmt.run(
      ball.matchId,
      ball.cycleId,
      ball.seq,
      ball.innings,
      ball.overNumber,
      ball.ballInOver,
      ball.displayOver,
      ball.isLegal ? 1 : 0,
      ball.runsBat,
      ball.extras,
      ball.extraType,
      ball.totalRuns,
      ball.isWicket ? 1 : 0,
      ball.wicketType,
      ball.batter,
      ball.nonStriker,
      ball.bowler,
      ball.battingTeam,
      ball.bowlingTeam,
      ball.commentary,
      ball.commentarySource,
      ball.createdAt
    );
    return { ...ball, id: Number(result.lastInsertRowid) };
  }

  updateBallCommentary(
    matchId: string,
    seq: number,
    commentary: string,
    source: 'ai' | 'template'
  ): void {
    this.db
      .prepare(
        'UPDATE balls SET commentary = ?, commentary_source = ? WHERE match_id = ? AND seq = ?'
      )
      .run(commentary, source, matchId, seq);
  }

  getBallsSince(matchId: string, sinceSeq: number, limit = 500): BallEvent[] {
    const safeLimit = Math.max(1, Math.min(2000, Math.floor(limit)));
    const rows = this.db
      .prepare(
        'SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?'
      )
      .all(matchId, sinceSeq, safeLimit) as Record<string, unknown>[];
    return rows.map((r) => this.mapBall(r));
  }

  getCycleBalls(matchId: string, cycleId: number): BallEvent[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM balls WHERE match_id = ? AND cycle_id = ? ORDER BY seq ASC'
      )
      .all(matchId, cycleId) as Record<string, unknown>[];
    return rows.map((r) => this.mapBall(r));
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
      isLegal: Number(r.is_legal) === 1,
      runsBat: Number(r.runs_bat),
      extras: Number(r.extras),
      extraType: (r.extra_type ? String(r.extra_type) : null) as BallEvent['extraType'],
      totalRuns: Number(r.total_runs),
      isWicket: Number(r.is_wicket) === 1,
      wicketType: r.wicket_type ? String(r.wicket_type) : null,
      batter: String(r.batter),
      nonStriker: String(r.non_striker),
      bowler: String(r.bowler),
      battingTeam: String(r.batting_team),
      bowlingTeam: String(r.bowling_team),
      commentary: String(r.commentary),
      commentarySource: (String(r.commentary_source) === 'ai' ? 'ai' : 'template'),
      createdAt: Number(r.created_at),
    };
  }

  // ---- Predictions & Leaderboard ----

  createPrediction(params: {
    matchId: string;
    cycleId: number;
    userId: string;
    innings: number;
    over: number;
    bucket: PredictionBucket;
  }): PredictionRecord {
    const createdAt = Date.now();
    const result = this.db
      .prepare(`
        INSERT INTO predictions (
          match_id, cycle_id, user_id, innings, over_number, bucket, status, points, actual_runs, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, NULL, ?)
      `)
      .run(
        params.matchId,
        params.cycleId,
        params.userId,
        params.innings,
        params.over,
        params.bucket,
        createdAt
      );

    return {
      id: Number(result.lastInsertRowid),
      matchId: params.matchId,
      cycleId: params.cycleId,
      userId: params.userId,
      innings: params.innings,
      over: params.over,
      bucket: params.bucket,
      status: 'pending',
      points: 0,
      actualRuns: null,
      createdAt,
    };
  }

  getUserPredictions(matchId: string, cycleId: number, userId: string): PredictionRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM predictions WHERE match_id = ? AND cycle_id = ? AND user_id = ? ORDER BY innings DESC, over_number DESC'
      )
      .all(matchId, cycleId, userId) as Record<string, unknown>[];
    return rows.map((r) => this.mapPrediction(r));
  }

  scoreOverPredictions(
    matchId: string,
    cycleId: number,
    innings: number,
    overNumber: number,
    actualRuns: number
  ): { scoredCount: number; actualBucket: PredictionBucket } {
    const pending = this.db
      .prepare(`
        SELECT id, bucket FROM predictions
        WHERE match_id = ? AND cycle_id = ? AND innings = ? AND over_number = ? AND status = 'pending'
      `)
      .all(matchId, cycleId, innings, overNumber) as { id: number; bucket: PredictionBucket }[];

    const updateStmt = this.db.prepare(
      "UPDATE predictions SET status = 'scored', points = ?, actual_runs = ? WHERE id = ?"
    );

    for (const row of pending) {
      const pts = scorePrediction(row.bucket, actualRuns);
      updateStmt.run(pts, actualRuns, row.id);
    }

    return {
      scoredCount: pending.length,
      actualBucket: getRunsBucket(actualRuns),
    };
  }

  getLeaderboard(matchId: string): LeaderboardEntry[] {
    const rows = this.db
      .prepare(`
        SELECT
          u.id as user_id,
          u.name as name,
          COALESCE(SUM(p.points), 0) as points,
          COALESCE(SUM(CASE WHEN p.status = 'scored' AND p.points = 10 THEN 1 ELSE 0 END), 0) as exact_hits,
          COALESCE(SUM(CASE WHEN p.status = 'scored' AND p.points = 3 THEN 1 ELSE 0 END), 0) as close_hits,
          COUNT(p.id) as total_predictions
        FROM predictions p
        JOIN users u ON u.id = p.user_id
        WHERE p.match_id = ?
        GROUP BY u.id, u.name
        ORDER BY points DESC, exact_hits DESC, close_hits DESC, u.name ASC
        LIMIT 50
      `)
      .all(matchId) as {
      user_id: string;
      name: string;
      points: number;
      exact_hits: number;
      close_hits: number;
      total_predictions: number;
    }[];

    return rows.map((r, idx) => ({
      rank: idx + 1,
      userId: r.user_id,
      name: r.name,
      points: Number(r.points),
      exactHits: Number(r.exact_hits),
      closeHits: Number(r.close_hits),
      totalPredictions: Number(r.total_predictions),
    }));
  }

  private mapPrediction(r: Record<string, unknown>): PredictionRecord {
    return {
      id: Number(r.id),
      matchId: String(r.match_id),
      cycleId: Number(r.cycle_id),
      userId: String(r.user_id),
      innings: Number(r.innings),
      over: Number(r.over_number),
      bucket: String(r.bucket) as PredictionBucket,
      status: String(r.status) as PredictionRecord['status'],
      points: Number(r.points),
      actualRuns: r.actual_runs === null || r.actual_runs === undefined ? null : Number(r.actual_runs),
      createdAt: Number(r.created_at),
    };
  }

  // ---- Chat ----

  insertChatMessage(params: {
    matchId: string;
    userId: string;
    userName: string;
    userRole: UserRole;
    text: string;
  }): ChatMessage {
    const createdAt = Date.now();
    const res = this.db
      .prepare(
        'INSERT INTO chat_messages (match_id, user_id, user_name, user_role, text, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        params.matchId,
        params.userId,
        params.userName,
        params.userRole,
        params.text,
        createdAt
      );
    return {
      id: Number(res.lastInsertRowid),
      matchId: params.matchId,
      userId: params.userId,
      userName: params.userName,
      userRole: params.userRole,
      text: params.text,
      createdAt,
    };
  }

  getChatMessages(matchId: string, limit = 60): ChatMessage[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare(
        'SELECT id, match_id, user_id, user_name, user_role, text, created_at FROM chat_messages WHERE match_id = ? ORDER BY id DESC LIMIT ?'
      )
      .all(matchId, safeLimit) as Record<string, unknown>[];
    return rows.reverse().map((r) => ({
      id: Number(r.id),
      matchId: String(r.match_id),
      userId: String(r.user_id),
      userName: String(r.user_name),
      userRole: String(r.user_role) as UserRole,
      text: String(r.text),
      createdAt: Number(r.created_at),
    }));
  }

  // ---- Innings Summaries (G2) ----

  saveInningsSummary(summary: InningsSummaryAI): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO innings_summaries (match_id, cycle_id, innings, headline, highlights_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        summary.matchId,
        summary.cycleId,
        summary.innings,
        summary.headline,
        JSON.stringify(summary.highlights),
        summary.createdAt
      );
  }

  getInningsSummaries(matchId: string, cycleId: number): InningsSummaryAI[] {
    const rows = this.db
      .prepare(
        'SELECT match_id, cycle_id, innings, headline, highlights_json, created_at FROM innings_summaries WHERE match_id = ? AND cycle_id = ? ORDER BY innings ASC'
      )
      .all(matchId, cycleId) as Record<string, unknown>[];
    return rows.map((r) => ({
      matchId: String(r.match_id),
      cycleId: Number(r.cycle_id),
      innings: Number(r.innings),
      headline: String(r.headline),
      highlights: JSON.parse(String(r.highlights_json)) as string[],
      createdAt: Number(r.created_at),
    }));
  }

  close() {
    this.db.close();
  }
}
