import type { MatchScorecard } from '../../shared/types.ts';

const PREFIX = 'krikbuzz_scorecard_v1_';

export function saveScorecardCache(matchId: string, scorecard: MatchScorecard): void {
  try {
    // Public match state only (never store auth tokens in localStorage)
    localStorage.setItem(`${PREFIX}${matchId}`, JSON.stringify(scorecard));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadScorecardCache(matchId: string): MatchScorecard | null {
  try {
    const raw = localStorage.getItem(`${PREFIX}${matchId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MatchScorecard;
    if (!parsed || parsed.id !== matchId) return null;
    return parsed;
  } catch {
    return null;
  }
}
