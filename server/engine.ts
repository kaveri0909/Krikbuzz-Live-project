import type {
  BallEvent,
  BatterStat,
  BowlerStat,
  FallOfWicket,
  InningsSummaryAI,
  InningsTotal,
  MatchConfig,
  MatchScorecard,
  OverSummary,
  PredictionBucket,
} from '../shared/types.ts';

export const PREDICTION_BUCKETS: PredictionBucket[] = ['0-5', '6-10', '11+'];

export function formatOvers(legalBalls: number): string {
  const safe = Math.max(0, Math.floor(legalBalls));
  const completed = Math.floor(safe / 6);
  const rem = safe % 6;
  return `${completed}.${rem}`;
}

export function calcRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs / legalBalls) * 6).toFixed(2));
}

export function calcRequiredRunRate(
  target: number | null,
  currentRuns: number,
  ballsRemaining: number
): number | null {
  if (target === null) return null;
  const needed = Math.max(0, target - currentRuns);
  if (needed === 0) return 0;
  if (ballsRemaining <= 0) return null;
  return Number(((needed / ballsRemaining) * 6).toFixed(2));
}

export function getRunsBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(predicted: PredictionBucket, actualRuns: number): number {
  const actualBucket = getRunsBucket(actualRuns);
  const pIdx = PREDICTION_BUCKETS.indexOf(predicted);
  const aIdx = PREDICTION_BUCKETS.indexOf(actualBucket);
  if (pIdx === -1 || aIdx === -1) return 0;
  const diff = Math.abs(pIdx - aIdx);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

export function ballShortLabel(ball: BallEvent): string {
  if (ball.isWicket) return ball.totalRuns > 0 ? `W+${ball.totalRuns}` : 'W';
  if (ball.extraType === 'wide') return ball.extras > 1 ? `${ball.extras}Wd` : 'Wd';
  if (ball.extraType === 'noball') return ball.totalRuns > 1 ? `${ball.totalRuns}Nb` : 'Nb';
  return String(ball.totalRuns);
}

export function buildTemplateCommentary(
  ball: Pick<
    BallEvent,
    'displayOver' | 'batter' | 'bowler' | 'runsBat' | 'extras' | 'extraType' | 'totalRuns' | 'isWicket' | 'wicketType'
  >,
  scoreAfter: string
): string {
  if (ball.isWicket) {
    const how = ball.wicketType ? ` (${ball.wicketType})` : '';
    return `${ball.displayOver} WICKET! ${ball.bowler} removes ${ball.batter}${how}. Score moves to ${scoreAfter}.`;
  }
  if (ball.extraType === 'wide') {
    return `${ball.displayOver} Wide ball from ${ball.bowler}, +${ball.extras} extra. Score ${scoreAfter}.`;
  }
  if (ball.extraType === 'noball') {
    return `${ball.displayOver} No-ball called against ${ball.bowler}, ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'} added. Score ${scoreAfter}.`;
  }
  if (ball.runsBat === 6) {
    return `${ball.displayOver} SIX! ${ball.batter} clears the rope off ${ball.bowler}. Score ${scoreAfter}.`;
  }
  if (ball.runsBat === 4) {
    return `${ball.displayOver} FOUR! ${ball.batter} finds the boundary off ${ball.bowler}. Score ${scoreAfter}.`;
  }
  if (ball.runsBat === 0) {
    return `${ball.displayOver} Dot ball. ${ball.bowler} keeps ${ball.batter} quiet. Score ${scoreAfter}.`;
  }
  return `${ball.displayOver} ${ball.runsBat} run${ball.runsBat === 1 ? '' : 's'}. ${ball.batter} works ${ball.bowler} into the gap. Score ${scoreAfter}.`;
}

export function computeInningsData(
  balls: BallEvent[],
  innings: number,
  defaultBattingTeam: string,
  defaultBowlingTeam: string
): {
  total: InningsTotal;
  batting: BatterStat[];
  bowling: BowlerStat[];
  fallOfWickets: FallOfWicket[];
  overs: OverSummary[];
} {
  const innBalls = balls.filter((b) => b.innings === innings);
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let extras = 0;
  let wides = 0;
  let noBalls = 0;
  let fours = 0;
  let sixes = 0;

  const batterMap = new Map<string, BatterStat>();
  const bowlerMap = new Map<string, BowlerStat>();
  const overMap = new Map<number, { runs: number; wickets: number; legalBalls: number; labels: string[] }>();
  const fallOfWickets: FallOfWicket[] = [];

  const battingTeam = innBalls[0]?.battingTeam ?? defaultBattingTeam;
  const bowlingTeam = innBalls[0]?.bowlingTeam ?? defaultBowlingTeam;

  const ensureBatter = (name: string, team: string): BatterStat => {
    let entry = batterMap.get(name);
    if (!entry) {
      entry = {
        name,
        team,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        out: false,
        dismissal: null,
      };
      batterMap.set(name, entry);
    }
    return entry;
  };

  const ensureBowler = (name: string, team: string): BowlerStat => {
    let entry = bowlerMap.get(name);
    if (!entry) {
      entry = {
        name,
        team,
        legalBalls: 0,
        overs: '0.0',
        runs: 0,
        wickets: 0,
        wides: 0,
        noBalls: 0,
        economy: 0,
      };
      bowlerMap.set(name, entry);
    }
    return entry;
  };

  for (const ball of innBalls) {
    runs += ball.totalRuns;
    extras += ball.extras;
    if (ball.extraType === 'wide') wides += ball.extras;
    if (ball.extraType === 'noball') noBalls += 1;
    if (ball.isLegal) legalBalls += 1;
    if (ball.runsBat === 4) fours += 1;
    if (ball.runsBat === 6) sixes += 1;

    const bat = ensureBatter(ball.batter, ball.battingTeam);
    ensureBatter(ball.nonStriker, ball.battingTeam);
    bat.runs += ball.runsBat;
    // Wides do not count as a ball faced by the batter
    if (ball.extraType !== 'wide') {
      bat.balls += 1;
    }
    if (ball.runsBat === 4) bat.fours += 1;
    if (ball.runsBat === 6) bat.sixes += 1;
    bat.strikeRate = bat.balls > 0 ? Number(((bat.runs / bat.balls) * 100).toFixed(1)) : 0;

    const bowl = ensureBowler(ball.bowler, ball.bowlingTeam);
    bowl.runs += ball.totalRuns;
    if (ball.extraType === 'wide') bowl.wides += ball.extras;
    if (ball.extraType === 'noball') bowl.noBalls += 1;
    if (ball.isLegal) bowl.legalBalls += 1;
    bowl.overs = formatOvers(bowl.legalBalls);
    bowl.economy = calcRunRate(bowl.runs, bowl.legalBalls);

    if (ball.isWicket) {
      wickets += 1;
      bat.out = true;
      const dismissal = ball.wicketType
        ? `${ball.wicketType} b ${ball.bowler}`
        : `out b ${ball.bowler}`;
      bat.dismissal = dismissal;
      if (ball.wicketType !== 'run out') {
        bowl.wickets += 1;
      }
      fallOfWickets.push({
        wicketNumber: wickets,
        score: runs,
        overs: formatOvers(legalBalls),
        batter: ball.batter,
        dismissal,
        bowler: ball.bowler,
      });
    }

    let ov = overMap.get(ball.overNumber);
    if (!ov) {
      ov = { runs: 0, wickets: 0, legalBalls: 0, labels: [] };
      overMap.set(ball.overNumber, ov);
    }
    ov.runs += ball.totalRuns;
    if (ball.isWicket) ov.wickets += 1;
    if (ball.isLegal) ov.legalBalls += 1;
    ov.labels.push(ballShortLabel(ball));
  }

  const overs: OverSummary[] = Array.from(overMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([overNumber, data]) => {
      const complete = data.legalBalls >= 6;
      return {
        innings,
        overNumber,
        runs: data.runs,
        wickets: data.wickets,
        legalBalls: data.legalBalls,
        complete,
        bucket: complete ? getRunsBucket(data.runs) : null,
        ballLabels: data.labels,
      };
    });

  return {
    total: {
      innings,
      battingTeam,
      bowlingTeam,
      runs,
      wickets,
      legalBalls,
      overs: formatOvers(legalBalls),
      runRate: calcRunRate(runs, legalBalls),
      extras,
      wides,
      noBalls,
      fours,
      sixes,
    },
    batting: Array.from(batterMap.values()),
    bowling: Array.from(bowlerMap.values()),
    fallOfWickets,
    overs,
  };
}

export function isOverLocked(
  balls: BallEvent[],
  match: Pick<MatchConfig, 'status' | 'currentInnings' | 'oversLimit'>,
  innings: number,
  overNumber: number
): { locked: boolean; reason?: string } {
  if (match.status === 'completed') {
    return { locked: true, reason: 'Match is already completed.' };
  }
  if (!Number.isInteger(innings) || (innings !== 1 && innings !== 2)) {
    return { locked: true, reason: 'Innings must be 1 or 2.' };
  }
  if (!Number.isInteger(overNumber) || overNumber < 1 || overNumber > match.oversLimit) {
    return { locked: true, reason: `Over must be between 1 and ${match.oversLimit}.` };
  }
  if (innings < match.currentInnings) {
    return { locked: true, reason: 'That innings has already ended.' };
  }
  const hasBall = balls.some((b) => b.innings === innings && b.overNumber === overNumber);
  if (hasBall) {
    return { locked: true, reason: `Over ${overNumber} has already started.` };
  }
  return { locked: false };
}

export function computeScorecard(
  match: MatchConfig,
  cycleBalls: BallEvent[],
  lastSeq: number,
  inningsSummaries: InningsSummaryAI[]
): MatchScorecard {
  const inn1 = computeInningsData(cycleBalls, 1, match.teamA, match.teamB);
  const inn2 = computeInningsData(cycleBalls, 2, match.teamB, match.teamA);

  const inningsTotals: InningsTotal[] = [inn1.total];
  if (cycleBalls.some((b) => b.innings === 2) || match.currentInnings === 2) {
    inningsTotals.push(inn2.total);
  }

  const activeData = match.currentInnings === 2 ? inn2 : inn1;
  const activeTotal = activeData.total;
  const isTeamABatting = activeTotal.battingTeam === match.teamA;

  const target =
    match.currentInnings === 2 ? (match.target ?? inn1.total.runs + 1) : null;
  const ballsLimit = match.oversLimit * 6;
  const ballsRemaining = Math.max(0, ballsLimit - activeTotal.legalBalls);
  const requiredRuns = target !== null ? Math.max(0, target - activeTotal.runs) : null;
  const requiredRunRate =
    match.currentInnings === 2 ? calcRequiredRunRate(target, activeTotal.runs, ballsRemaining) : null;

  const activeInnBalls = cycleBalls.filter((b) => b.innings === match.currentInnings);
  const lastBall = activeInnBalls[activeInnBalls.length - 1] ?? null;

  // Determine current batters at crease (not out) and current bowler
  let currentBatters: BatterStat[] = [];
  let currentBowler: BowlerStat | null = null;
  if (activeData.batting.length > 0) {
    const notOut = activeData.batting.filter((b) => !b.out);
    if (lastBall && !lastBall.isWicket) {
      const striker = notOut.find((b) => b.name === lastBall.batter);
      const nonStriker = notOut.find((b) => b.name === lastBall.nonStriker);
      const ordered = [striker, nonStriker].filter((x): x is BatterStat => Boolean(x));
      if (ordered.length > 0) {
        currentBatters = ordered.slice(0, 2).map((b, idx) => ({
          ...b,
          isAtCrease: true,
          isOnStrike: idx === 0,
        }));
      }
    }
    if (currentBatters.length === 0) {
      currentBatters = notOut.slice(-2).map((b, idx) => ({
        ...b,
        isAtCrease: true,
        isOnStrike: idx === 0,
      }));
    }
  }
  if (lastBall) {
    const foundBowler = activeData.bowling.find((b) => b.name === lastBall.bowler);
    if (foundBowler) {
      currentBowler = { ...foundBowler, isCurrent: true };
    }
  }

  // Current over & next prediction over
  const latestStartedOver = activeInnBalls.reduce((max, b) => Math.max(max, b.overNumber), 0);
  const currentOverNumber = Math.max(1, latestStartedOver);
  const currentOverBalls = activeInnBalls.filter((b) => b.overNumber === latestStartedOver);

  let nextPredictionOver: { innings: number; over: number; locked: boolean } | null = null;
  if (match.status === 'live') {
    const nextOver = latestStartedOver + 1;
    if (nextOver <= match.oversLimit) {
      nextPredictionOver = { innings: match.currentInnings, over: nextOver, locked: false };
    } else {
      nextPredictionOver = { innings: match.currentInnings, over: match.oversLimit, locked: true };
    }
  } else if (match.status === 'innings_break') {
    nextPredictionOver = { innings: 2, over: 1, locked: false };
  }

  // Status & winner text
  let statusText = 'Live';
  let winnerText: string | null = null;
  if (match.status === 'innings_break') {
    statusText = `Innings break · Target ${inn1.total.runs + 1}`;
  } else if (match.status === 'completed') {
    if (inn2.total.runs >= inn1.total.runs + 1) {
      const wicketsLeft = Math.max(1, 10 - inn2.total.wickets);
      winnerText = `${match.teamB} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
    } else if (inn2.total.runs === inn1.total.runs) {
      winnerText = 'Match tied';
    } else {
      const margin = inn1.total.runs - inn2.total.runs;
      winnerText = `${match.teamA} won by ${margin} run${margin === 1 ? '' : 's'}`;
    }
    statusText = winnerText;
  } else if (target !== null && requiredRuns !== null) {
    statusText = `Need ${requiredRuns} off ${ballsRemaining} ball${ballsRemaining === 1 ? '' : 's'}`;
  } else {
    statusText = `${activeTotal.battingTeam} batting · ${match.oversLimit} overs`;
  }

  const recentBalls = [...cycleBalls].sort((a, b) => b.seq - a.seq).slice(0, 30);

  return {
    id: match.id,
    cycleId: match.cycleId,
    title: match.title,
    shortTitle: match.shortTitle,
    teamA: match.teamA,
    teamAShort: match.teamAShort,
    teamB: match.teamB,
    teamBShort: match.teamBShort,
    venue: match.venue,
    format: match.format,
    oversLimit: match.oversLimit,
    toss: match.toss,
    status: match.status,
    statusText,
    currentInnings: match.currentInnings,
    battingTeam: activeTotal.battingTeam,
    battingTeamShort: isTeamABatting ? match.teamAShort : match.teamBShort,
    bowlingTeam: activeTotal.bowlingTeam,
    bowlingTeamShort: isTeamABatting ? match.teamBShort : match.teamAShort,
    runs: activeTotal.runs,
    wickets: activeTotal.wickets,
    legalBalls: activeTotal.legalBalls,
    overs: activeTotal.overs,
    runRate: activeTotal.runRate,
    extras: activeTotal.extras,
    target,
    requiredRuns,
    ballsRemaining,
    requiredRunRate,
    lastSeq,
    currentOverNumber,
    nextPredictionOver,
    currentBatters,
    currentBowler,
    inningsTotals,
    battingByInnings: {
      1: inn1.batting,
      2: inn2.batting,
    },
    bowlingByInnings: {
      1: inn1.bowling,
      2: inn2.bowling,
    },
    fallOfWicketsByInnings: {
      1: inn1.fallOfWickets,
      2: inn2.fallOfWickets,
    },
    overSummaries: [...inn1.overs, ...inn2.overs],
    currentOverBalls,
    recentBalls,
    inningsSummaries,
    winnerText,
    updatedAt: Date.now(),
  };
}

export function buildMatchDossier(scorecard: MatchScorecard, cycleBalls: BallEvent[]) {
  const allBatters = [
    ...(scorecard.battingByInnings[1] ?? []).map((b) => ({ innings: 1, ...b })),
    ...(scorecard.battingByInnings[2] ?? []).map((b) => ({ innings: 2, ...b })),
  ];
  const allBowlers = [
    ...(scorecard.bowlingByInnings[1] ?? []).map((b) => ({ innings: 1, ...b })),
    ...(scorecard.bowlingByInnings[2] ?? []).map((b) => ({ innings: 2, ...b })),
  ];

  const topScorer = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] ?? null;
  const bestBowler =
    [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] ?? null;

  return {
    match: {
      id: scorecard.id,
      title: scorecard.title,
      venue: scorecard.venue,
      format: scorecard.format,
      oversLimit: scorecard.oversLimit,
      toss: scorecard.toss,
      status: scorecard.status,
      statusText: scorecard.statusText,
      currentInnings: scorecard.currentInnings,
      totalDeliveriesRecorded: cycleBalls.length,
    },
    liveScore: {
      battingTeam: scorecard.battingTeam,
      bowlingTeam: scorecard.bowlingTeam,
      runs: scorecard.runs,
      wickets: scorecard.wickets,
      overs: scorecard.overs,
      legalBalls: scorecard.legalBalls,
      runRate: scorecard.runRate,
      extras: scorecard.extras,
      target: scorecard.target,
      requiredRuns: scorecard.requiredRuns,
      ballsRemaining: scorecard.ballsRemaining,
      requiredRunRate: scorecard.requiredRunRate,
    },
    inningsTotals: scorecard.inningsTotals,
    highlightsLeaders: {
      topScorer: topScorer
        ? {
            name: topScorer.name,
            team: topScorer.team,
            innings: topScorer.innings,
            runs: topScorer.runs,
            balls: topScorer.balls,
            fours: topScorer.fours,
            sixes: topScorer.sixes,
            strikeRate: topScorer.strikeRate,
            out: topScorer.out,
          }
        : null,
      bestBowler: bestBowler
        ? {
            name: bestBowler.name,
            team: bestBowler.team,
            innings: bestBowler.innings,
            wickets: bestBowler.wickets,
            runs: bestBowler.runs,
            overs: bestBowler.overs,
            economy: bestBowler.economy,
          }
        : null,
    },
    battingScorecard: allBatters.map((b) => ({
      innings: b.innings,
      name: b.name,
      team: b.team,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      strikeRate: b.strikeRate,
      status: b.out ? (b.dismissal ?? 'out') : 'not out',
    })),
    bowlingScorecard: allBowlers.map((b) => ({
      innings: b.innings,
      name: b.name,
      team: b.team,
      overs: b.overs,
      runs: b.runs,
      wickets: b.wickets,
      wides: b.wides,
      noBalls: b.noBalls,
      economy: b.economy,
    })),
    fallOfWickets: scorecard.fallOfWicketsByInnings,
    overByOver: scorecard.overSummaries.map((o) => ({
      innings: o.innings,
      over: o.overNumber,
      runs: o.runs,
      wickets: o.wickets,
      complete: o.complete,
      bucket: o.bucket,
      balls: o.ballLabels,
    })),
    lastSixBalls: scorecard.recentBalls.slice(0, 6).map((b) => ({
      seq: b.seq,
      innings: b.innings,
      over: b.displayOver,
      batter: b.batter,
      bowler: b.bowler,
      totalRuns: b.totalRuns,
      runsBat: b.runsBat,
      extras: b.extras,
      extraType: b.extraType,
      isWicket: b.isWicket,
      wicketType: b.wicketType,
    })),
  };
}
