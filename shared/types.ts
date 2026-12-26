export type UserRole = 'fan' | 'admin';

export interface UserPublic {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: number;
}

export type PredictionBucket = '0-5' | '6-10' | '11+';

export interface MatchConfig {
  id: string;
  title: string;
  shortTitle: string;
  teamA: string;
  teamAShort: string;
  teamB: string;
  teamBShort: string;
  venue: string;
  format: string;
  oversLimit: number;
  toss: string;
  status: 'live' | 'innings_break' | 'completed';
  currentInnings: number;
  cycleId: number;
  target: number | null;
  createdAt: number;
}

export interface BallEvent {
  id?: number;
  matchId: string;
  cycleId: number;
  seq: number;
  innings: number;
  overNumber: number; // 1-indexed (1..oversLimit)
  ballInOver: number; // 1..6 for legal balls; 0 for extras before legal count or same index
  displayOver: string; // e.g. "0.1", "0.2", "1.0"
  isLegal: boolean;
  runsBat: number;
  extras: number;
  extraType: 'wide' | 'noball' | null;
  totalRuns: number;
  isWicket: boolean;
  wicketType: string | null;
  batter: string;
  nonStriker: string;
  bowler: string;
  battingTeam: string;
  bowlingTeam: string;
  commentary: string;
  commentarySource: 'ai' | 'template';
  createdAt: number;
}

export interface BatterStat {
  name: string;
  team: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  dismissal: string | null;
  isOnStrike?: boolean;
  isAtCrease?: boolean;
}

export interface BowlerStat {
  name: string;
  team: string;
  legalBalls: number;
  overs: string;
  runs: number;
  wickets: number;
  wides: number;
  noBalls: number;
  economy: number;
  isCurrent?: boolean;
}

export interface FallOfWicket {
  wicketNumber: number;
  score: number;
  overs: string;
  batter: string;
  dismissal: string;
  bowler: string;
}

export interface OverSummary {
  innings: number;
  overNumber: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  complete: boolean;
  bucket: PredictionBucket | null;
  ballLabels: string[];
}

export interface InningsTotal {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: number;
  wides: number;
  noBalls: number;
  fours: number;
  sixes: number;
}

export interface InningsSummaryAI {
  matchId: string;
  cycleId: number;
  innings: number;
  headline: string;
  highlights: string[];
  createdAt: number;
}

export interface MatchScorecard {
  id: string;
  cycleId: number;
  title: string;
  shortTitle: string;
  teamA: string;
  teamAShort: string;
  teamB: string;
  teamBShort: string;
  venue: string;
  format: string;
  oversLimit: number;
  toss: string;
  status: 'live' | 'innings_break' | 'completed';
  statusText: string;
  currentInnings: number;
  battingTeam: string;
  battingTeamShort: string;
  bowlingTeam: string;
  bowlingTeamShort: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: number;
  target: number | null;
  requiredRuns: number | null;
  ballsRemaining: number | null;
  requiredRunRate: number | null;
  lastSeq: number;
  currentOverNumber: number; // 1-indexed over currently in progress or just completed
  nextPredictionOver: {
    innings: number;
    over: number;
    locked: boolean;
  } | null;
  currentBatters: BatterStat[];
  currentBowler: BowlerStat | null;
  inningsTotals: InningsTotal[];
  battingByInnings: Record<number, BatterStat[]>;
  bowlingByInnings: Record<number, BowlerStat[]>;
  fallOfWicketsByInnings: Record<number, FallOfWicket[]>;
  overSummaries: OverSummary[];
  currentOverBalls: BallEvent[];
  recentBalls: BallEvent[];
  inningsSummaries: InningsSummaryAI[];
  winnerText: string | null;
  updatedAt: number;
}

export interface PredictionRecord {
  id: number;
  matchId: string;
  cycleId: number;
  userId: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  status: 'pending' | 'scored';
  points: number;
  actualRuns: number | null;
  createdAt: number;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exactHits: number;
  closeHits: number;
  totalPredictions: number;
}

export interface ChatMessage {
  id: number;
  matchId: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt: number;
}

export interface AskResponse {
  answer: string;
  refused: boolean;
  citedFacts: string[];
  model: string;
}

export type WsServerMessage =
  | {
      type: 'snapshot';
      matchId: string;
      scorecard: MatchScorecard;
      replayingFrom: number;
      viewers: number;
    }
  | {
      type: 'ball';
      matchId: string;
      seq: number;
      ball: BallEvent;
      scorecard: MatchScorecard;
    }
  | {
      type: 'commentary';
      matchId: string;
      seq: number;
      commentary: string;
      commentarySource: 'ai' | 'template';
    }
  | {
      type: 'chat';
      matchId: string;
      message: ChatMessage;
    }
  | {
      type: 'leaderboard';
      matchId: string;
      leaderboard: LeaderboardEntry[];
      scoredOver?: { innings: number; over: number; actualRuns: number; actualBucket: PredictionBucket };
    }
  | {
      type: 'innings_summary';
      matchId: string;
      innings: number;
      summary: InningsSummaryAI;
    }
  | {
      type: 'cycle_reset';
      matchId: string;
      scorecard: MatchScorecard;
    }
  | {
      type: 'presence';
      matchId: string;
      viewers: number;
    }
  | {
      type: 'pong';
      ts: number;
    };
