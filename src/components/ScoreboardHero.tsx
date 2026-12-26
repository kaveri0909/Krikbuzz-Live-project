import { useState } from 'react';
import type { BallEvent, MatchScorecard } from '../../shared/types.ts';

interface Props {
  scorecard: MatchScorecard;
  wsStatus: 'connecting' | 'connected' | 'reconnecting';
  viewers: number;
  lastBallFlash: 'four' | 'six' | 'wicket' | null;
}

function ballChipLabel(ball: BallEvent): string {
  if (ball.isWicket) return ball.totalRuns > 0 ? `W+${ball.totalRuns}` : 'W';
  if (ball.extraType === 'wide') return ball.extras > 1 ? `${ball.extras}Wd` : 'Wd';
  if (ball.extraType === 'noball') return ball.totalRuns > 1 ? `${ball.totalRuns}Nb` : 'Nb';
  return String(ball.totalRuns);
}

function ballChipTone(ball: BallEvent): string {
  if (ball.isWicket) return 'bg-[#C83E2B] text-white border-[#C83E2B]';
  if (ball.runsBat === 6) return 'bg-[#0B6B4F] text-white border-[#0B6B4F]';
  if (ball.runsBat === 4) return 'bg-[#12946D] text-white border-[#12946D]';
  if (ball.extraType) return 'bg-amber-500/20 text-amber-200 border-amber-400/50';
  if (ball.totalRuns === 0) return 'bg-white/10 text-slate-300 border-white/15';
  return 'bg-white/20 text-white border-white/25';
}

export function ScoreboardHero({ scorecard, wsStatus, viewers, lastBallFlash }: Props) {
  const [imgFailed, setImgFailed] = useState(false);
  const inn1 = scorecard.inningsTotals.find((t) => t.innings === 1);

  return (
    <section
      aria-label="Live scoreboard"
      className="relative overflow-hidden rounded-2xl bg-[#0E1726] text-white shadow-sm"
    >
      {!imgFailed && (
        <img
          src="/src/assets/images/stadium_night_hero_1798229039632.jpg"
          alt="International cricket stadium at twilight under floodlights"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-50"
        />
      )}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0E1726] via-[#0E1726]/85 to-[#0E1726]/60"
      />

      {/* Event highlight ring strictly on major events */}
      {lastBallFlash && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 border-2 rounded-2xl transition-opacity duration-200 ${
            lastBallFlash === 'wicket'
              ? 'border-[#C83E2B]'
              : 'border-[#12946D]'
          }`}
        />
      )}

      <div className="relative z-10 p-5 sm:p-6">
        {/* Top meta line: clean unboxed typography */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1.5 font-semibold text-white">
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full ${
                  wsStatus === 'connected'
                    ? 'bg-[#C83E2B]'
                    : wsStatus === 'reconnecting'
                      ? 'bg-amber-400'
                      : 'bg-slate-400'
                }`}
              />
              {wsStatus === 'connected'
                ? 'Live'
                : wsStatus === 'reconnecting'
                  ? 'Reconnecting'
                  : 'Connecting'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="truncate">{scorecard.format}</span>
            <span aria-hidden="true" className="hidden sm:inline">·</span>
            <span className="hidden sm:inline truncate">{scorecard.venue}</span>
          </div>
          <div className="font-mono tabular-nums text-slate-300 shrink-0">
            {viewers > 0 ? `${viewers} watching · ` : ''}Seq #{scorecard.lastSeq}
          </div>
        </div>

        {/* Main score row */}
        <div className="mt-4 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-slate-300 tracking-wide">
              {scorecard.battingTeam}
              {scorecard.currentInnings === 2 && inn1 && (
                <span className="ml-2 font-mono tabular-nums text-slate-400">
                  vs {inn1.battingTeam} {inn1.runs}/{inn1.wickets} ({inn1.overs})
                </span>
              )}
            </p>
            <div className="mt-1 flex items-baseline gap-3">
              <h1
                className="font-display text-5xl sm:text-6xl font-extrabold leading-none tracking-tight tabular-nums text-white"
                aria-live="polite"
                aria-atomic="true"
              >
                {scorecard.runs}/{scorecard.wickets}
              </h1>
              <span className="font-mono text-lg sm:text-xl font-semibold text-slate-300 tabular-nums">
                ({scorecard.overs}/{scorecard.oversLimit})
              </span>
            </div>
            <p className="mt-2 text-sm font-medium text-emerald-300">
              {lastBallFlash === 'wicket'
                ? 'WICKET! '
                : lastBallFlash === 'six'
                  ? 'SIX! '
                  : lastBallFlash === 'four'
                    ? 'FOUR! '
                    : ''}
              {scorecard.statusText}
            </p>
          </div>

          {/* Right compact tabular rates */}
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-5 border-t sm:border-t-0 border-white/15 pt-3 sm:pt-0">
            <div>
              <div className="text-xs text-slate-400">CRR</div>
              <div className="font-mono text-xl font-bold tabular-nums text-white">
                {scorecard.runRate.toFixed(2)}
              </div>
            </div>
            {scorecard.target !== null && (
              <div>
                <div className="text-xs text-slate-400">Target</div>
                <div className="font-mono text-xl font-bold tabular-nums text-white">
                  {scorecard.target}
                </div>
              </div>
            )}
            {scorecard.requiredRunRate !== null && (
              <div>
                <div className="text-xs text-slate-400">RRR</div>
                <div className="font-mono text-xl font-bold tabular-nums text-amber-300">
                  {scorecard.requiredRunRate.toFixed(2)}
                </div>
              </div>
            )}
            <div>
              <div className="text-xs text-slate-400">Extras</div>
              <div className="font-mono text-xl font-bold tabular-nums text-slate-200">
                {scorecard.extras}
              </div>
            </div>
          </div>
        </div>

        {/* Crease batters + bowler + this over strip */}
        <div className="mt-5 grid grid-cols-1 md:grid-cols-12 gap-4 border-t border-white/15 pt-4 text-sm">
          <div className="md:col-span-5 space-y-1.5">
            {scorecard.currentBatters.length > 0 ? (
              scorecard.currentBatters.map((b) => (
                <div key={b.name} className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-white">
                    {b.name}
                    {b.isOnStrike ? <span className="text-emerald-300 ml-0.5">*</span> : ''}
                  </span>
                  <span className="font-mono text-xs sm:text-sm tabular-nums text-slate-200 shrink-0">
                    <strong className="text-white">{b.runs}</strong>
                    <span className="text-slate-400"> ({b.balls})</span>
                  </span>
                </div>
              ))
            ) : (
              <div className="text-xs text-slate-400">Waiting for batters at crease…</div>
            )}
          </div>

          <div className="md:col-span-3 md:border-l md:border-white/15 md:pl-4 flex flex-col justify-center">
            {scorecard.currentBowler ? (
              <>
                <span className="text-xs text-slate-400">Bowler</span>
                <div className="flex items-center justify-between md:block gap-2">
                  <span className="font-medium text-white truncate block">
                    {scorecard.currentBowler.name}
                  </span>
                  <span className="font-mono text-xs tabular-nums text-slate-300">
                    {scorecard.currentBowler.wickets}-{scorecard.currentBowler.runs} ({scorecard.currentBowler.overs})
                  </span>
                </div>
              </>
            ) : (
              <span className="text-xs text-slate-400">Bowler ready</span>
            )}
          </div>

          <div className="md:col-span-4 md:border-l md:border-white/15 md:pl-4 flex flex-col justify-center">
            <span className="text-xs text-slate-400 mb-1.5">
              This over ({scorecard.currentOverNumber})
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {scorecard.currentOverBalls.length > 0 ? (
                scorecard.currentOverBalls.map((ball) => (
                  <span
                    key={ball.seq}
                    title={ball.commentary}
                    className={`inline-flex h-7 min-w-7 px-1.5 items-center justify-center rounded-md border font-mono text-xs font-semibold tabular-nums ${ballChipTone(
                      ball
                    )}`}
                  >
                    {ballChipLabel(ball)}
                  </span>
                ))
              ) : (
                <span className="text-xs text-slate-400">First ball coming up</span>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
