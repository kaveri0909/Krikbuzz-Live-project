import type { BallEvent, MatchConfig, MatchScorecard } from '../shared/types.ts';
import { generateBallCommentary, generateInningsSummary } from './ai.ts';
import type { KrikbuzzDB } from './db.ts';
import {
  buildTemplateCommentary,
  computeScorecard,
  formatOvers,
} from './engine.ts';
import { env } from './env.ts';
import type { MatchWsHub } from './wsHub.ts';

interface TeamRoster {
  name: string;
  short: string;
  batters: string[];
  bowlers: string[];
}

const ROSTERS: Record<string, { teamA: TeamRoster; teamB: TeamRoster }> = {
  demo: {
    teamA: {
      name: 'India',
      short: 'IND',
      batters: [
        'Rohit Sharma',
        'Yashasvi Jaiswal',
        'Virat Kohli',
        'Suryakumar Yadav',
        'Hardik Pandya',
        'Rishabh Pant',
        'Ravindra Jadeja',
        'Axar Patel',
        'Arshdeep Singh',
        'Jasprit Bumrah',
        'Kuldeep Yadav',
      ],
      bowlers: ['Jasprit Bumrah', 'Arshdeep Singh', 'Hardik Pandya', 'Kuldeep Yadav', 'Axar Patel'],
    },
    teamB: {
      name: 'Australia',
      short: 'AUS',
      batters: [
        'Travis Head',
        'Mitchell Marsh',
        'David Warner',
        'Glenn Maxwell',
        'Marcus Stoinis',
        'Tim David',
        'Matthew Wade',
        'Pat Cummins',
        'Mitchell Starc',
        'Adam Zampa',
        'Josh Hazlewood',
      ],
      bowlers: ['Mitchell Starc', 'Pat Cummins', 'Josh Hazlewood', 'Adam Zampa', 'Glenn Maxwell'],
    },
  },
  'mi-vs-csk': {
    teamA: {
      name: 'Mumbai Indians',
      short: 'MI',
      batters: [
        'Ishan Kishan',
        'Rohit Sharma',
        'Suryakumar Yadav',
        'Tilak Varma',
        'Hardik Pandya',
        'Tim David',
        'Mohammad Nabi',
        'Piyush Chawla',
        'Jasprit Bumrah',
        'Gerald Coetzee',
        'Akash Madhwal',
      ],
      bowlers: ['Jasprit Bumrah', 'Gerald Coetzee', 'Hardik Pandya', 'Piyush Chawla', 'Akash Madhwal'],
    },
    teamB: {
      name: 'Chennai Super Kings',
      short: 'CSK',
      batters: [
        'Ruturaj Gaikwad',
        'Rachin Ravindra',
        'Ajinkya Rahane',
        'Shivam Dube',
        'Daryl Mitchell',
        'Ravindra Jadeja',
        'MS Dhoni',
        'Shardul Thakur',
        'Deepak Chahar',
        'Matheesha Pathirana',
        'Tushar Deshpande',
      ],
      bowlers: ['Deepak Chahar', 'Matheesha Pathirana', 'Tushar Deshpande', 'Ravindra Jadeja', 'Shardul Thakur'],
    },
  },
};

const WICKET_TYPES = ['caught', 'bowled', 'lbw', 'caught behind', 'run out'];

interface LiveCreaseState {
  strikerIdx: number;
  nonStrikerIdx: number;
  nextBatterIdx: number;
  currentBowlerIdx: number;
  legalBallsInOver: number;
  legalBallsInInnings: number;
  runsInInnings: number;
  wicketsInInnings: number;
  overNumber: number; // 1-indexed
}

export class MatchSimulator {
  private db: KrikbuzzDB;
  private wsHub: MatchWsHub;
  private timers = new Map<string, NodeJS.Timeout>();
  private pausedMatches = new Set<string>();
  private creaseState = new Map<string, LiveCreaseState>();
  private cycleCooldown = new Map<string, number>();

  constructor(db: KrikbuzzDB, wsHub: MatchWsHub) {
    this.db = db;
    this.wsHub = wsHub;
  }

  getScorecard(matchId: string): MatchScorecard | null {
    const match = this.db.getMatch(matchId);
    if (!match) return null;
    const cycleBalls = this.db.getCycleBalls(match.id, match.cycleId);
    const lastSeq = this.db.getLastSeq(match.id);
    const summaries = this.db.getInningsSummaries(match.id, match.cycleId);
    return computeScorecard(match, cycleBalls, lastSeq, summaries);
  }

  startAll() {
    // Seed a crisp opening sequence if `demo` has zero balls so first load is immediately rich
    for (const match of this.db.listMatches()) {
      const lastSeq = this.db.getLastSeq(match.id);
      if (lastSeq === 0) {
        const seedCount = match.id === 'demo' ? 8 : 5;
        for (let i = 0; i < seedCount; i++) {
          this.stepMatchInternal(match.id, false);
        }
      } else {
        this.rebuildCreaseFromDb(match);
      }

      // Guaranteed <= 3s per ball for `demo` (2.6s interval)
      const intervalMs = match.id === 'demo' ? 2600 : 4200;
      this.startLoop(match.id, intervalMs);
    }
  }

  private startLoop(matchId: string, intervalMs: number) {
    if (this.timers.has(matchId)) return;
    const timer = setInterval(() => {
      if (this.pausedMatches.has(matchId)) return;
      const cooldown = this.cycleCooldown.get(matchId) ?? 0;
      if (cooldown > 0) {
        this.cycleCooldown.set(matchId, cooldown - 1);
        return;
      }
      const match = this.db.getMatch(matchId);
      if (!match) return;

      if (match.status === 'completed') {
        // Loop forever: start a brand new cycle while preserving monotonically increasing `seq`
        this.startNewCycle(matchId);
        return;
      }
      if (match.status === 'innings_break') {
        this.beginSecondInnings(matchId);
        return;
      }
      this.stepMatch(matchId);
    }, intervalMs);
    timer.unref();
    this.timers.set(matchId, timer);
  }

  pause(matchId: string) {
    this.pausedMatches.add(matchId);
  }

  resume(matchId: string) {
    this.pausedMatches.delete(matchId);
  }

  isPaused(matchId: string): boolean {
    return this.pausedMatches.has(matchId);
  }

  startNewCycle(matchId: string): MatchScorecard | null {
    const match = this.db.getMatch(matchId);
    if (!match) return null;
    const nextCycle = match.cycleId + 1;
    const toss =
      nextCycle % 2 === 1
        ? `${match.teamA} won the toss and chose to bat`
        : `${match.teamA} were put in to bat first`;
    this.db.updateMatchState(matchId, {
      status: 'live',
      currentInnings: 1,
      cycleId: nextCycle,
      target: null,
      toss,
    });
    this.creaseState.delete(matchId);
    const updatedCard = this.getScorecard(matchId);
    if (updatedCard) {
      void this.wsHub.broadcast({
        type: 'cycle_reset',
        matchId,
        scorecard: updatedCard,
      });
    }
    return updatedCard;
  }

  private beginSecondInnings(matchId: string) {
    const match = this.db.getMatch(matchId);
    if (!match) return;
    const currentCard = this.getScorecard(matchId);
    const firstInnRuns = currentCard?.inningsTotals.find((t) => t.innings === 1)?.runs ?? 0;
    this.db.updateMatchState(matchId, {
      status: 'live',
      currentInnings: 2,
      target: firstInnRuns + 1,
    });
    this.creaseState.set(matchId, {
      strikerIdx: 0,
      nonStrikerIdx: 1,
      nextBatterIdx: 2,
      currentBowlerIdx: 0,
      legalBallsInOver: 0,
      legalBallsInInnings: 0,
      runsInInnings: 0,
      wicketsInInnings: 0,
      overNumber: 1,
    });
    this.stepMatch(matchId);
  }

  private getOrInitCrease(match: MatchConfig): LiveCreaseState {
    const existing = this.creaseState.get(match.id);
    if (existing) return existing;
    this.rebuildCreaseFromDb(match);
    return (
      this.creaseState.get(match.id) ?? {
        strikerIdx: 0,
        nonStrikerIdx: 1,
        nextBatterIdx: 2,
        currentBowlerIdx: 0,
        legalBallsInOver: 0,
        legalBallsInInnings: 0,
        runsInInnings: 0,
        wicketsInInnings: 0,
        overNumber: 1,
      }
    );
  }

  private rebuildCreaseFromDb(match: MatchConfig) {
    const cycleBalls = this.db.getCycleBalls(match.id, match.cycleId);
    const innBalls = cycleBalls.filter((b) => b.innings === match.currentInnings);
    const rosters = this.getInningsRosters(match);

    let legalBallsInInnings = 0;
    let runsInInnings = 0;
    let wicketsInInnings = 0;
    let strikerIdx = 0;
    let nonStrikerIdx = 1;
    let nextBatterIdx = 2;
    let currentBowlerIdx = 0;

    for (const b of innBalls) {
      runsInInnings += b.totalRuns;
      if (b.isLegal) legalBallsInInnings += 1;

      const batIdx = rosters.batting.batters.indexOf(b.batter);
      const nsIdx = rosters.batting.batters.indexOf(b.nonStriker);
      if (batIdx >= 0) strikerIdx = batIdx;
      if (nsIdx >= 0) nonStrikerIdx = nsIdx;
      nextBatterIdx = Math.max(nextBatterIdx, strikerIdx + 1, nonStrikerIdx + 1);

      if (b.isWicket) {
        wicketsInInnings += 1;
        strikerIdx = Math.min(nextBatterIdx, rosters.batting.batters.length - 1);
        nextBatterIdx = Math.min(rosters.batting.batters.length - 1, nextBatterIdx + 1);
      } else if (b.runsBat % 2 === 1) {
        [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
      }

      if (b.isLegal && legalBallsInInnings % 6 === 0) {
        [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
        currentBowlerIdx = (Math.floor(legalBallsInInnings / 6)) % rosters.bowling.bowlers.length;
      }
    }

    const legalBallsInOver = legalBallsInInnings % 6;
    const overNumber = Math.floor(legalBallsInInnings / 6) + 1;

    this.creaseState.set(match.id, {
      strikerIdx,
      nonStrikerIdx,
      nextBatterIdx,
      currentBowlerIdx,
      legalBallsInOver,
      legalBallsInInnings,
      runsInInnings,
      wicketsInInnings,
      overNumber,
    });
  }

  private getInningsRosters(match: MatchConfig): { batting: TeamRoster; bowling: TeamRoster } {
    const config = ROSTERS[match.id] ?? {
      teamA: {
        name: match.teamA,
        short: match.teamAShort,
        batters: Array.from({ length: 11 }, (_, i) => `${match.teamAShort} Batter ${i + 1}`),
        bowlers: Array.from({ length: 5 }, (_, i) => `${match.teamAShort} Bowler ${i + 1}`),
      },
      teamB: {
        name: match.teamB,
        short: match.teamBShort,
        batters: Array.from({ length: 11 }, (_, i) => `${match.teamBShort} Batter ${i + 1}`),
        bowlers: Array.from({ length: 5 }, (_, i) => `${match.teamBShort} Bowler ${i + 1}`),
      },
    };
    return match.currentInnings === 1
      ? { batting: config.teamA, bowling: config.teamB }
      : { batting: config.teamB, bowling: config.teamA };
  }

  private pickOutcome(overNumber: number, oversLimit: number) {
    const isDeath = overNumber >= oversLimit - 1;
    const r = Math.random();
    if (r < (isDeath ? 0.10 : 0.06)) {
      return {
        isLegal: true,
        runsBat: 0,
        extras: 0,
        extraType: null as null,
        isWicket: true,
        wicketType: WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)],
      };
    }
    if (r < (isDeath ? 0.15 : 0.11)) {
      return { isLegal: false, runsBat: 0, extras: 1, extraType: 'wide' as const, isWicket: false, wicketType: null };
    }
    if (r < (isDeath ? 0.18 : 0.13)) {
      const nbRuns = Math.random() < 0.35 ? 4 : Math.random() < 0.65 ? 1 : 0;
      return { isLegal: false, runsBat: nbRuns, extras: 1, extraType: 'noball' as const, isWicket: false, wicketType: null };
    }
    if (r < (isDeath ? 0.36 : 0.44)) {
      return { isLegal: true, runsBat: 0, extras: 0, extraType: null as null, isWicket: false, wicketType: null };
    }
    if (r < (isDeath ? 0.60 : 0.72)) {
      return { isLegal: true, runsBat: 1, extras: 0, extraType: null as null, isWicket: false, wicketType: null };
    }
    if (r < (isDeath ? 0.71 : 0.82)) {
      return { isLegal: true, runsBat: 2, extras: 0, extraType: null as null, isWicket: false, wicketType: null };
    }
    if (r < (isDeath ? 0.86 : 0.93)) {
      return { isLegal: true, runsBat: 4, extras: 0, extraType: null as null, isWicket: false, wicketType: null };
    }
    return { isLegal: true, runsBat: 6, extras: 0, extraType: null as null, isWicket: false, wicketType: null };
  }

  stepMatch(matchId: string): { ball: BallEvent; scorecard: MatchScorecard } | null {
    return this.stepMatchInternal(matchId, true);
  }

  private stepMatchInternal(
    matchId: string,
    broadcast: boolean
  ): { ball: BallEvent; scorecard: MatchScorecard } | null {
    const match = this.db.getMatch(matchId);
    if (!match) return null;

    if (match.status === 'completed') {
      this.startNewCycle(matchId);
      return this.stepMatchInternal(matchId, broadcast);
    }
    if (match.status === 'innings_break') {
      this.beginSecondInnings(matchId);
      return null;
    }

    const rosters = this.getInningsRosters(match);
    const state = this.getOrInitCrease(match);
    const seq = this.db.getLastSeq(matchId) + 1;
    const outcome = this.pickOutcome(state.overNumber, match.oversLimit);
    const totalRuns = outcome.runsBat + outcome.extras;

    const batter = rosters.batting.batters[state.strikerIdx] ?? rosters.batting.batters[0];
    const nonStriker = rosters.batting.batters[state.nonStrikerIdx] ?? rosters.batting.batters[1];
    const bowler = rosters.bowling.bowlers[state.currentBowlerIdx] ?? rosters.bowling.bowlers[0];

    const newLegalInInnings = state.legalBallsInInnings + (outcome.isLegal ? 1 : 0);
    const newRunsInInnings = state.runsInInnings + totalRuns;
    const newWicketsInInnings = state.wicketsInInnings + (outcome.isWicket ? 1 : 0);
    const displayOver = formatOvers(newLegalInInnings);
    const ballInOver = outcome.isLegal
      ? state.legalBallsInOver + 1
      : state.legalBallsInOver;

    const overNumber = state.overNumber;
    const scoreAfter = `${newRunsInInnings}/${newWicketsInInnings}`;

    const templateCommentary = buildTemplateCommentary(
      {
        displayOver,
        batter,
        bowler,
        runsBat: outcome.runsBat,
        extras: outcome.extras,
        extraType: outcome.extraType,
        totalRuns,
        isWicket: outcome.isWicket,
        wicketType: outcome.wicketType,
      },
      scoreAfter
    );

    const insertedBall = this.db.insertBall({
      matchId,
      cycleId: match.cycleId,
      seq,
      innings: match.currentInnings,
      overNumber,
      ballInOver,
      displayOver,
      isLegal: outcome.isLegal,
      runsBat: outcome.runsBat,
      extras: outcome.extras,
      extraType: outcome.extraType,
      totalRuns,
      isWicket: outcome.isWicket,
      wicketType: outcome.wicketType,
      batter,
      nonStriker,
      bowler,
      battingTeam: rosters.batting.name,
      bowlingTeam: rosters.bowling.name,
      commentary: templateCommentary,
      commentarySource: 'template',
      createdAt: Date.now(),
    });

    // Advance crease state
    state.runsInInnings = newRunsInInnings;
    state.wicketsInInnings = newWicketsInInnings;
    state.legalBallsInInnings = newLegalInInnings;

    if (outcome.isWicket) {
      if (state.wicketsInInnings < 10) {
        state.strikerIdx = Math.min(state.nextBatterIdx, rosters.batting.batters.length - 1);
        state.nextBatterIdx = Math.min(rosters.batting.batters.length - 1, state.nextBatterIdx + 1);
      }
    } else if (outcome.runsBat % 2 === 1) {
      [state.strikerIdx, state.nonStrikerIdx] = [state.nonStrikerIdx, state.strikerIdx];
    }

    const overCompleted = outcome.isLegal && newLegalInInnings % 6 === 0;
    if (outcome.isLegal) {
      state.legalBallsInOver += 1;
    }

    let inningsEnded = false;
    let matchCompleted = false;

    if (overCompleted) {
      state.legalBallsInOver = 0;
      state.overNumber += 1;
      [state.strikerIdx, state.nonStrikerIdx] = [state.nonStrikerIdx, state.strikerIdx];
      state.currentBowlerIdx = (state.currentBowlerIdx + 1) % rosters.bowling.bowlers.length;

      // Score all predictions for the just-completed over!
      const cycleBalls = this.db.getCycleBalls(matchId, match.cycleId);
      const actualOverRuns = cycleBalls
        .filter((b) => b.innings === match.currentInnings && b.overNumber === overNumber)
        .reduce((sum, b) => sum + b.totalRuns, 0);

      const { scoredCount, actualBucket } = this.db.scoreOverPredictions(
        matchId,
        match.cycleId,
        match.currentInnings,
        overNumber,
        actualOverRuns
      );
      if (broadcast && scoredCount > 0) {
        void this.wsHub.broadcast({
          type: 'leaderboard',
          matchId,
          leaderboard: this.db.getLeaderboard(matchId),
          scoredOver: {
            innings: match.currentInnings,
            over: overNumber,
            actualRuns: actualOverRuns,
            actualBucket,
          },
        });
      }
    }

    const totalLegalLimit = match.oversLimit * 6;
    const chasedDown =
      match.currentInnings === 2 &&
      match.target !== null &&
      newRunsInInnings >= match.target;

    if (chasedDown || newWicketsInInnings >= 10 || newLegalInInnings >= totalLegalLimit) {
      if (match.currentInnings === 1) {
        inningsEnded = true;
        this.db.updateMatchState(matchId, {
          status: 'innings_break',
          target: newRunsInInnings + 1,
        });
        this.cycleCooldown.set(matchId, 2); // ~5s pause for fans to read innings break & AI summary
      } else {
        inningsEnded = true;
        matchCompleted = true;
        this.db.updateMatchState(matchId, {
          status: 'completed',
        });
        this.cycleCooldown.set(matchId, 3); // ~8s pause before auto-looping next match cycle
      }
    }

    const scorecard = this.getScorecard(matchId)!;

    // 1. Immediately fan out live ball frame over WebSocket (<5ms) — AI NEVER blocks the feed!
    if (broadcast) {
      void this.wsHub.broadcast({
        type: 'ball',
        matchId,
        seq: insertedBall.seq,
        ball: insertedBall,
        scorecard,
      });

      // 2. Non-blocking async Gemini commentary enrichment (M6a)
      // On free-tier keys, enrich key moments (wickets/4s/6s) so Q&A and chat moderation retain quota.
      // Set GEMINI_COMMENTARY_EVERY_BALL=true to call Gemini on every single delivery.
      const shouldEnrichCommentary =
        env.commentaryEveryBall ||
        insertedBall.isWicket ||
        insertedBall.runsBat === 4 ||
        insertedBall.runsBat === 6;
      if (shouldEnrichCommentary) {
        void generateBallCommentary(insertedBall, scorecard).then((aiLine) => {
          if (!aiLine) return;
          this.db.updateBallCommentary(matchId, insertedBall.seq, aiLine, 'ai');
          void this.wsHub.broadcast({
            type: 'commentary',
            matchId,
            seq: insertedBall.seq,
            commentary: aiLine,
            commentarySource: 'ai',
          });
        });
      }

      // 3. Non-blocking async Gemini 3-highlight innings summary (G2)
      if (inningsEnded) {
        const finishedInnings = matchCompleted ? 2 : 1;
        void generateInningsSummary(scorecard, finishedInnings).then((summary) => {
          if (!summary) return;
          this.db.saveInningsSummary(summary);
          void this.wsHub.broadcast({
            type: 'innings_summary',
            matchId,
            innings: finishedInnings,
            summary,
          });
        });
      }
    }

    return { ball: insertedBall, scorecard };
  }

  stopAll() {
    for (const timer of this.timers.values()) {
      clearInterval(timer);
    }
    this.timers.clear();
  }
}
