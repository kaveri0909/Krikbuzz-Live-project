import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BallEvent, MatchConfig } from '../shared/types.ts';
import { hashPassword, signToken, verifyPassword, verifyToken } from '../server/auth.ts';
import { KrikbuzzDB } from '../server/db.ts';
import {
  buildMatchDossier,
  calcRequiredRunRate,
  calcRunRate,
  computeScorecard,
  formatOvers,
  getRunsBucket,
  isOverLocked,
  scorePrediction,
} from '../server/engine.ts';

function makeMatch(overrides: Partial<MatchConfig> = {}): MatchConfig {
  return {
    id: 'test-match',
    title: 'Test Match',
    shortTitle: 'IND vs AUS',
    teamA: 'India',
    teamAShort: 'IND',
    teamB: 'Australia',
    teamBShort: 'AUS',
    venue: 'Wankhede',
    format: 'T20',
    oversLimit: 6,
    toss: 'IND bat',
    status: 'live',
    currentInnings: 1,
    cycleId: 1,
    target: null,
    createdAt: Date.now(),
    ...overrides,
  };
}

function makeBall(overrides: Partial<BallEvent>): BallEvent {
  return {
    matchId: 'test-match',
    cycleId: 1,
    seq: 1,
    innings: 1,
    overNumber: 1,
    ballInOver: 1,
    displayOver: '0.1',
    isLegal: true,
    runsBat: 0,
    extras: 0,
    extraType: null,
    totalRuns: 0,
    isWicket: false,
    wicketType: null,
    batter: 'Rohit Sharma',
    nonStriker: 'Virat Kohli',
    bowler: 'Pat Cummins',
    battingTeam: 'India',
    bowlingTeam: 'Australia',
    commentary: 'test',
    commentarySource: 'template',
    createdAt: Date.now(),
    ...overrides,
  };
}

describe('cricket scoring engine', () => {
  it('formats overs using legal balls only', () => {
    assert.equal(formatOvers(0), '0.0');
    assert.equal(formatOvers(1), '0.1');
    assert.equal(formatOvers(5), '0.5');
    assert.equal(formatOvers(6), '1.0');
    assert.equal(formatOvers(13), '2.1');
    assert.equal(formatOvers(36), '6.0');
  });

  it('computes run rate and required run rate accurately', () => {
    assert.equal(calcRunRate(0, 0), 0);
    assert.equal(calcRunRate(12, 6), 12);
    assert.equal(calcRunRate(15, 10), 9);
    assert.equal(calcRequiredRunRate(null, 10, 12), null);
    assert.equal(calcRequiredRunRate(50, 38, 6), 12);
    assert.equal(calcRequiredRunRate(50, 50, 6), 0);
  });

  it('does not count wides or no-balls as legal deliveries in overs', () => {
    const balls: BallEvent[] = [
      makeBall({ seq: 1, runsBat: 4, totalRuns: 4, displayOver: '0.1', ballInOver: 1 }),
      makeBall({ seq: 2, isLegal: false, extraType: 'wide', extras: 1, totalRuns: 1, displayOver: '0.1', ballInOver: 1 }),
      makeBall({ seq: 3, isLegal: false, extraType: 'noball', runsBat: 1, extras: 1, totalRuns: 2, displayOver: '0.1', ballInOver: 1 }),
      makeBall({ seq: 4, runsBat: 6, totalRuns: 6, isWicket: false, displayOver: '0.2', ballInOver: 2 }),
      makeBall({ seq: 5, isWicket: true, wicketType: 'bowled', displayOver: '0.3', ballInOver: 3 }),
    ];

    const card = computeScorecard(makeMatch(), balls, 5, []);
    assert.equal(card.runs, 13);
    assert.equal(card.wickets, 1);
    assert.equal(card.legalBalls, 3);
    assert.equal(card.overs, '0.3');
    assert.equal(card.extras, 2);
    assert.equal(card.runRate, 26);

    const rohit = card.battingByInnings[1].find((b) => b.name === 'Rohit Sharma')!;
    // Wide should not increment balls faced: 4 + nb(1) + 6 + W = 4 balls faced
    assert.equal(rohit.balls, 4);
    assert.equal(rohit.runs, 11);
    assert.equal(rohit.fours, 1);
    assert.equal(rohit.sixes, 1);
    assert.equal(rohit.out, true);

    const cummins = card.bowlingByInnings[1].find((b) => b.name === 'Pat Cummins')!;
    assert.equal(cummins.overs, '0.3');
    assert.equal(cummins.wickets, 1);
    assert.equal(cummins.wides, 1);
    assert.equal(cummins.noBalls, 1);
  });

  it('builds a strictly grounded AI match dossier', () => {
    const balls = [
      makeBall({ seq: 1, batter: 'Virat Kohli', runsBat: 6, totalRuns: 6 }),
      makeBall({ seq: 2, batter: 'Rohit Sharma', runsBat: 1, totalRuns: 1 }),
    ];
    const card = computeScorecard(makeMatch(), balls, 2, []);
    const dossier = buildMatchDossier(card, balls);
    assert.equal(dossier.highlightsLeaders.topScorer?.name, 'Virat Kohli');
    assert.equal(dossier.highlightsLeaders.topScorer?.runs, 6);
    assert.equal(dossier.liveScore.runs, 7);
  });
});

describe('predictions and locking', () => {
  it('scores 10 for exact bucket, 3 for adjacent, and 0 otherwise', () => {
    assert.equal(getRunsBucket(0), '0-5');
    assert.equal(getRunsBucket(5), '0-5');
    assert.equal(getRunsBucket(6), '6-10');
    assert.equal(getRunsBucket(10), '6-10');
    assert.equal(getRunsBucket(11), '11+');

    assert.equal(scorePrediction('0-5', 4), 10);
    assert.equal(scorePrediction('0-5', 8), 3);
    assert.equal(scorePrediction('0-5', 14), 0);
    assert.equal(scorePrediction('6-10', 3), 3);
    assert.equal(scorePrediction('6-10', 9), 10);
    assert.equal(scorePrediction('6-10', 12), 3);
    assert.equal(scorePrediction('11+', 2), 0);
    assert.equal(scorePrediction('11+', 7), 3);
    assert.equal(scorePrediction('11+', 15), 10);
  });

  it('locks predictions as soon as an over starts', () => {
    const balls = [makeBall({ innings: 1, overNumber: 1, seq: 1 })];
    const match = makeMatch({ status: 'live', currentInnings: 1, oversLimit: 6 });
    assert.equal(isOverLocked(balls, match, 1, 1).locked, true);
    assert.equal(isOverLocked(balls, match, 1, 2).locked, false);
    assert.equal(isOverLocked(balls, match, 1, 7).locked, true);
  });

  it('enforces single prediction per user per over and updates leaderboard in SQLite', () => {
    const db = new KrikbuzzDB(':memory:');
    const user = db.createUser({
      email: 'fan@test.dev',
      name: 'Test Fan',
      passwordHash: hashPassword('secret123'),
      role: 'fan',
    });

    db.createPrediction({
      matchId: 'demo',
      cycleId: 1,
      userId: user.id,
      innings: 1,
      over: 2,
      bucket: '6-10',
    });

    assert.throws(() => {
      db.createPrediction({
        matchId: 'demo',
        cycleId: 1,
        userId: user.id,
        innings: 1,
        over: 2,
        bucket: '11+',
      });
    }, /UNIQUE constraint/);

    const scored = db.scoreOverPredictions('demo', 1, 1, 2, 8);
    assert.equal(scored.scoredCount, 1);
    assert.equal(scored.actualBucket, '6-10');

    const lb = db.getLeaderboard('demo');
    assert.equal(lb[0].name, 'Test Fan');
    assert.equal(lb[0].points, 10);
    assert.equal(lb[0].exactHits, 1);
    db.close();
  });
});

describe('auth security', () => {
  it('hashes passwords securely and verifies HS256 JWT tokens', () => {
    const hash = hashPassword('cricket-2026');
    assert.equal(verifyPassword('cricket-2026', hash), true);
    assert.equal(verifyPassword('wrong-password', hash), false);

    const token = signToken({
      id: 'u1',
      email: 'a@b.com',
      name: 'Asha',
      role: 'fan',
    });
    const payload = verifyToken(token);
    assert.equal(payload?.sub, 'u1');
    assert.equal(payload?.role, 'fan');
    assert.equal(verifyToken(`${token}x`), null);
  });

  it('allows atomic first-admin claim exactly once and rejects repeat claims', () => {
    const db = new KrikbuzzDB(':memory:');
    const first = db.claimFirstAdmin({
      email: 'admin1@test.dev',
      name: 'Admin One',
      passwordHash: hashPassword('strongpass1'),
    });
    assert.equal(first.ok, true);
    if (first.ok) assert.equal(first.user.role, 'admin');

    const second = db.claimFirstAdmin({
      email: 'admin2@test.dev',
      name: 'Admin Two',
      passwordHash: hashPassword('strongpass2'),
    });
    assert.equal(second.ok, false);
    if (!second.ok) assert.equal(second.reason, 'already_claimed');
    db.close();
  });
});
