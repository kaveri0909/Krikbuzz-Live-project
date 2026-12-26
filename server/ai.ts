import { GoogleGenAI } from '@google/genai';
import type { AskResponse, BallEvent, InningsSummaryAI, MatchScorecard } from '../shared/types.ts';
import { buildMatchDossier } from './engine.ts';
import { env } from './env.ts';

const MODEL = env.geminiModel;

// Circuit breaker prevents hanging on repeated 429 quota retries from burning latency
let quotaCooldownUntil = 0;
let lastQuotaMessage = '';

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.toLowerCase().includes('rate limit');
}

function tripQuotaBreaker(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  quotaCooldownUntil = Date.now() + 60_000;
  lastQuotaMessage = msg;
}

function getAiClient(): GoogleGenAI | null {
  if (!env.geminiApiKey) return null;
  return new GoogleGenAI({
    apiKey: env.geminiApiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
      timeout: 8000,
      retryOptions: { attempts: 1 },
    },
  });
}

// Fast explicit abuse terms pre-filter (blocks unambiguous severe slurs/threats immediately alongside Gemini moderation)
const SEVERE_BLOCK_PATTERNS: RegExp[] = [
  /\b(kill yourself|kys|i will kill you|die bitch|go die)\b/i,
  /\b(f+u+c+k+\s*(you|off|u|this\s*guy)|m+o+t+h+e+r+f+u+c+k|b+i+t+c+h|a+s+s+h+o+l+e|c+u+n+t|w+h+o+r+e|s+l+u+t)\b/i,
  /\b(n+i+g+g+e+r|f+a+g+g+o+t|r+e+t+a+r+d|c+h+u+t+i+y+a|b+h+e+n+c+h+o+d|m+a+d+a+r+c+h+o+d)\b/i,
  /\b(idiot fan|moron|piece of shit|stupid asshole|terrorist scum)\b/i,
];

export interface ModerationResult {
  allowed: boolean;
  reason: string;
  source: 'rule' | 'gemini';
}

export async function moderateChatMessage(text: string): Promise<ModerationResult> {
  const cleaned = text.trim();
  for (const re of SEVERE_BLOCK_PATTERNS) {
    if (re.test(cleaned)) {
      return {
        allowed: false,
        reason: 'Message violates fan chat guidelines (abusive or harassing language).',
        source: 'rule',
      };
    }
  }

  const ai = getAiClient();
  if (!ai || Date.now() < quotaCooldownUntil) {
    return { allowed: true, reason: 'Passed baseline check.', source: 'rule' };
  }

  try {
    const interaction = await ai.interactions.create({
      model: MODEL,
      store: false,
      system_instruction:
        'You are a strict live-sports fan chat moderator for a cricket match centre. ' +
        'Allow normal cricket banter, cheering, criticism of shots/fielding/bowling tactics, emojis, and friendly rivalry. ' +
        'Block (allowed: false) abuse, insults aimed at users/players/communities, profanity, hate speech, slurs, harassment, threats, sexual content, doxxing, or spam scams. ' +
        'Return JSON only matching the schema.',
      input: `Moderate this fan chat message:\n"""${cleaned}"""`,
      generation_config: { thinking_level: 'minimal' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            allowed: { type: 'boolean' },
            reason: { type: 'string' },
          },
          required: ['allowed', 'reason'],
        },
      },
    });
    const raw = interaction.output_text?.trim();
    if (raw) {
      const parsed = JSON.parse(raw) as { allowed?: boolean; reason?: string };
      return {
        allowed: parsed.allowed !== false,
        reason:
          typeof parsed.reason === 'string' && parsed.reason.trim().length > 0
            ? parsed.reason.trim()
            : 'Message flagged by moderation.',
        source: 'gemini',
      };
    }
    return { allowed: true, reason: 'Approved.', source: 'gemini' };
  } catch (err) {
    if (isQuotaError(err)) {
      tripQuotaBreaker(err);
    } else {
      console.error('[ai] Moderation error:', err instanceof Error ? err.message : err);
    }
    return { allowed: true, reason: 'Moderation service momentarily unavailable.', source: 'rule' };
  }
}

export async function generateBallCommentary(
  ball: BallEvent,
  scorecard: MatchScorecard
): Promise<string | null> {
  const ai = getAiClient();
  if (!ai || Date.now() < quotaCooldownUntil) return null;

  const ballData = {
    over: ball.displayOver,
    innings: ball.innings,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    runsOffBat: ball.runsBat,
    extras: ball.extras,
    extraType: ball.extraType,
    totalRunsOnBall: ball.totalRuns,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    scoreAfter: `${scorecard.runs}/${scorecard.wickets}`,
    oversAfter: scorecard.overs,
    runRate: scorecard.runRate,
    target: scorecard.target,
    requiredRuns: scorecard.requiredRuns,
    ballsRemaining: scorecard.ballsRemaining,
  };

  try {
    const interaction = await ai.interactions.create({
      model: MODEL,
      store: false,
      system_instruction:
        'You are a crisp T20 cricket ball-by-ball commentator. ' +
        'Write EXACTLY ONE energetic sentence (max 22 words) describing ONLY this single ball from the provided JSON data. ' +
        'STRICT GROUNDING: Never invent shot types not implied by runs, pitch conditions, crowd size, player career stats, speeds, distances in meters, or future predictions. Use only facts present in the JSON.',
      input: `Generate one commentary line for this ball JSON:\n${JSON.stringify(ballData)}`,
      generation_config: { thinking_level: 'minimal' },
    });
    const text = interaction.output_text?.trim().replace(/^["']|["']$/g, '');
    if (!text) return null;
    return text.split('\n')[0].trim().slice(0, 220);
  } catch (err) {
    if (isQuotaError(err)) {
      tripQuotaBreaker(err);
    } else {
      console.error('[ai] Commentary error:', err instanceof Error ? err.message : err);
    }
    return null;
  }
}

export async function answerMatchQuestion(
  question: string,
  scorecard: MatchScorecard,
  cycleBalls: BallEvent[]
): Promise<{ status: 200; body: AskResponse } | { status: 503; error: string }> {
  const ai = getAiClient();
  if (!ai) {
    return {
      status: 503,
      error:
        'AI Q&A requires GEMINI_API_KEY configured on the server. Check Settings > Secrets.',
    };
  }
  if (Date.now() < quotaCooldownUntil) {
    return {
      status: 503,
      error: `Gemini API rate limit reached: ${lastQuotaMessage || 'Please retry shortly or upgrade the billing tier in Settings > Secrets.'}`,
    };
  }

  const dossier = buildMatchDossier(scorecard, cycleBalls);

  try {
    const interaction = await ai.interactions.create({
      model: MODEL,
      store: false,
      system_instruction:
        'You are "Ask the Match", a strictly grounded cricket statistics assistant. ' +
        'Answer ONLY using facts and numbers directly present in the MATCH_DOSSIER JSON below. ' +
        'ABSOLUTE RULES:\n' +
        '1. Never invent, estimate, or extrapolate any number, player, weather, stadium capacity, career record, head-to-head history, injury, win probability, or outside cricket knowledge not in MATCH_DOSSIER.\n' +
        '2. If the question asks about anything not directly answerable from MATCH_DOSSIER (including weather, future outcomes, who will win, career stats, pitch report, umpires, crowd attendance, or other matches), set refused: true and clearly state that the stored match data does not contain that information, briefly listing what live stats you can answer.\n' +
        '3. Always cite exact figures from MATCH_DOSSIER (runs, balls, wickets, overs, strike rate, economy) when answering.\n' +
        '4. Keep answers concise (1 to 3 short sentences).\n' +
        '5. Return valid JSON matching the schema.',
      input: `MATCH_DOSSIER:\n${JSON.stringify(dossier)}\n\nUSER_QUESTION:\n${question.trim()}`,
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            answer: { type: 'string' },
            refused: { type: 'boolean' },
            citedFacts: {
              type: 'array',
              items: { type: 'string' },
            },
          },
          required: ['answer', 'refused', 'citedFacts'],
        },
      },
    });

    const raw = interaction.output_text?.trim();
    if (!raw) {
      return {
        status: 503,
        error: 'The AI returned an empty response. Please try again.',
      };
    }
    const parsed = JSON.parse(raw) as {
      answer: string;
      refused: boolean;
      citedFacts?: string[];
    };
    return {
      status: 200,
      body: {
        answer: parsed.answer,
        refused: Boolean(parsed.refused),
        citedFacts: Array.isArray(parsed.citedFacts) ? parsed.citedFacts.slice(0, 6) : [],
        model: MODEL,
      },
    };
  } catch (err) {
    if (isQuotaError(err)) {
      tripQuotaBreaker(err);
    }
    const msg = err instanceof Error ? err.message : 'Upstream AI error';
    console.error('[ai] Ask-the-match error:', msg);
    return {
      status: 503,
      error: `Unable to query AI right now: ${msg}`,
    };
  }
}

export async function generateInningsSummary(
  scorecard: MatchScorecard,
  innings: number
): Promise<InningsSummaryAI | null> {
  const ai = getAiClient();
  if (!ai || Date.now() < quotaCooldownUntil) return null;

  const total = scorecard.inningsTotals.find((t) => t.innings === innings);
  if (!total) return null;
  const batters = (scorecard.battingByInnings[innings] ?? []).map((b) => ({
    name: b.name,
    runs: b.runs,
    balls: b.balls,
    fours: b.fours,
    sixes: b.sixes,
    sr: b.strikeRate,
    out: b.out,
  }));
  const bowlers = (scorecard.bowlingByInnings[innings] ?? []).map((b) => ({
    name: b.name,
    overs: b.overs,
    runs: b.runs,
    wickets: b.wickets,
    econ: b.economy,
  }));
  const overs = scorecard.overSummaries
    .filter((o) => o.innings === innings)
    .map((o) => ({ over: o.overNumber, runs: o.runs, wickets: o.wickets }));

  const data = { innings, total, batters, bowlers, overs };

  try {
    const interaction = await ai.interactions.create({
      model: MODEL,
      store: false,
      system_instruction:
        'Summarize this completed cricket innings with one crisp headline and EXACTLY 3 short grounded highlight bullets using ONLY the numbers in the provided JSON. Do not invent any facts or stats.',
      input: JSON.stringify(data),
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            headline: { type: 'string' },
            highlights: {
              type: 'array',
              items: { type: 'string' },
            },
          },
          required: ['headline', 'highlights'],
        },
      },
    });
    const raw = interaction.output_text?.trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { headline: string; highlights: string[] };
    if (!parsed.headline || !Array.isArray(parsed.highlights)) return null;
    return {
      matchId: scorecard.id,
      cycleId: scorecard.cycleId,
      innings,
      headline: parsed.headline,
      highlights: parsed.highlights.slice(0, 3),
      createdAt: Date.now(),
    };
  } catch (err) {
    if (isQuotaError(err)) {
      tripQuotaBreaker(err);
    } else {
      console.error('[ai] Innings summary error:', err instanceof Error ? err.message : err);
    }
    return null;
  }
}
