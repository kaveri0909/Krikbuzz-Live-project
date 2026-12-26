import { useState } from 'react';
import type { BallEvent, MatchScorecard } from '../../shared/types.ts';

interface Props {
  scorecard: MatchScorecard;
  activeView: 'feed' | 'scorecard' | 'overs';
  onViewChange: (view: 'feed' | 'scorecard' | 'overs') => void;
}

function outcomeBadge(ball: BallEvent): { label: string; className: string } {
  if (ball.isWicket) return { label: 'W', className: 'bg-[#C83E2B] text-white' };
  if (ball.runsBat === 6) return { label: '6', className: 'bg-[#0B6B4F] text-white' };
  if (ball.runsBat === 4) return { label: '4', className: 'bg-[#12946D] text-white' };
  if (ball.extraType === 'wide') return { label: 'Wd', className: 'bg-amber-100 text-amber-900' };
  if (ball.extraType === 'noball') return { label: 'Nb', className: 'bg-amber-100 text-amber-900' };
  if (ball.totalRuns === 0) return { label: '·', className: 'bg-slate-200 text-slate-700' };
  return { label: String(ball.totalRuns), className: 'bg-slate-100 text-[#0E1726]' };
}

export function BallFeedAndScorecard({ scorecard, activeView, onViewChange }: Props) {
  const [selectedInnings, setSelectedInnings] = useState<number>(scorecard.currentInnings);

  // Keep selected innings valid when match switches cycles
  const innToShow =
    scorecard.inningsTotals.some((t) => t.innings === selectedInnings)
      ? selectedInnings
      : scorecard.currentInnings;

  const batters = scorecard.battingByInnings[innToShow] ?? [];
  const bowlers = scorecard.bowlingByInnings[innToShow] ?? [];
  const fow = scorecard.fallOfWicketsByInnings[innToShow] ?? [];
  const innTotal = scorecard.inningsTotals.find((t) => t.innings === innToShow);

  return (
    <div className="space-y-4">
      {/* AI Innings Summary Highlights (G2) */}
      {scorecard.inningsSummaries.length > 0 && (
        <section
          aria-label="Innings highlights"
          className="rounded-2xl border border-[#E2E5DF] bg-white p-5 space-y-3"
        >
          {scorecard.inningsSummaries.map((sum) => (
            <div key={`${sum.cycleId}-${sum.innings}`} className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span className="font-semibold text-[#0B6B4F]">Innings {sum.innings} Summary</span>
                <span aria-hidden="true">·</span>
                <span>AI highlights from match data</span>
              </div>
              <h2 className="text-base font-semibold text-[#0E1726]">{sum.headline}</h2>
              <ul className="space-y-1.5 text-sm text-slate-700 list-disc pl-5">
                {sum.highlights.map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      {/* Primary View Segmented Control */}
      <div className="rounded-2xl border border-[#E2E5DF] bg-white overflow-hidden">
        <div
          role="tablist"
          aria-label="Match centre view"
          className="flex items-center gap-1 border-b border-[#E2E5DF] bg-[#F9FAF8] p-1.5"
        >
          {(
            [
              { id: 'feed', label: 'Ball-by-ball' },
              { id: 'scorecard', label: 'Scorecard' },
              { id: 'overs', label: 'Overs' },
            ] as const
          ).map((tab) => {
            const active = activeView === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={active}
                onClick={() => onViewChange(tab.id)}
                className={`min-h-[40px] px-4 py-2 text-sm font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B6B4F] ${
                  active
                    ? 'bg-white text-[#0E1726] shadow-xs border border-[#E2E5DF]'
                    : 'text-slate-600 hover:text-[#0E1726]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Ball-by-ball Feed */}
        {activeView === 'feed' && (
          <div role="tabpanel" className="divide-y divide-[#ECEEE9]">
            {scorecard.recentBalls.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Waiting for the opening delivery…
              </div>
            ) : (
              scorecard.recentBalls.map((ball) => {
                const badge = outcomeBadge(ball);
                return (
                  <article
                    key={`${ball.matchId}-${ball.seq}`}
                    className={`flex items-start gap-3.5 px-5 py-4 transition-colors ${
                      ball.isWicket ? 'bg-[#C83E2B]/[0.04]' : ''
                    }`}
                  >
                    <div className="flex flex-col items-center gap-1 shrink-0 w-11">
                      <span
                        className={`inline-flex h-8 min-w-8 px-1.5 items-center justify-center rounded-md font-mono text-xs font-bold tabular-nums ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {ball.displayOver}
                      </span>
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                        <span className="font-semibold text-[#0E1726]">
                          {ball.bowler} to {ball.batter}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">Seq #{ball.seq}</span>
                        {ball.commentarySource === 'ai' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-[#0B6B4F]">AI commentary</span>
                          </>
                        )}
                      </div>
                      <p className="mt-1 text-sm leading-relaxed text-slate-800">
                        {ball.commentary}
                      </p>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        )}

        {/* Full Scorecard */}
        {activeView === 'scorecard' && (
          <div role="tabpanel" className="p-5 space-y-6">
            {scorecard.inningsTotals.length > 1 && (
              <div className="flex items-center gap-2">
                {scorecard.inningsTotals.map((t) => (
                  <button
                    key={t.innings}
                    onClick={() => setSelectedInnings(t.innings)}
                    className={`min-h-[40px] px-3.5 py-1.5 text-sm font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      innToShow === t.innings
                        ? 'bg-[#0E1726] text-white border-[#0E1726]'
                        : 'bg-white text-slate-700 border-[#E2E5DF] hover:bg-slate-50'
                    }`}
                  >
                    {t.battingTeam} · {t.runs}/{t.wickets} ({t.overs})
                  </button>
                ))}
              </div>
            )}

            {/* Batting table */}
            <div className="overflow-x-auto">
              <div className="flex items-baseline justify-between mb-2">
                <h3 className="text-sm font-semibold text-[#0E1726]">
                  {innTotal?.battingTeam ?? scorecard.battingTeam} Batting
                </h3>
                {innTotal && (
                  <span className="font-mono text-xs text-slate-500 tabular-nums">
                    Extras: {innTotal.extras} ({innTotal.wides} wd, {innTotal.noBalls} nb)
                  </span>
                )}
              </div>
              <table className="w-full text-sm text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E2E5DF] text-xs font-medium text-slate-500">
                    <th className="py-2 pr-3 font-medium">Batter</th>
                    <th className="py-2 px-2 text-right font-medium">R</th>
                    <th className="py-2 px-2 text-right font-medium">B</th>
                    <th className="py-2 px-2 text-right font-medium">4s</th>
                    <th className="py-2 px-2 text-right font-medium">6s</th>
                    <th className="py-2 pl-2 text-right font-medium">SR</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECEEE9]">
                  {batters.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-500">
                        No batting entries recorded yet.
                      </td>
                    </tr>
                  ) : (
                    batters.map((b) => (
                      <tr key={b.name}>
                        <td className="py-2.5 pr-3">
                          <div className="font-medium text-[#0E1726]">{b.name}</div>
                          <div className="text-xs text-slate-500">
                            {b.out ? b.dismissal : 'not out'}
                          </div>
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono font-semibold tabular-nums">
                          {b.runs}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono text-slate-600 tabular-nums">
                          {b.balls}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono text-slate-600 tabular-nums">
                          {b.fours}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono text-slate-600 tabular-nums">
                          {b.sixes}
                        </td>
                        <td className="py-2.5 pl-2 text-right font-mono text-slate-600 tabular-nums">
                          {b.strikeRate.toFixed(1)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Bowling table */}
            <div className="overflow-x-auto">
              <h3 className="text-sm font-semibold text-[#0E1726] mb-2">
                {innTotal?.bowlingTeam ?? scorecard.bowlingTeam} Bowling
              </h3>
              <table className="w-full text-sm text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E2E5DF] text-xs font-medium text-slate-500">
                    <th className="py-2 pr-3 font-medium">Bowler</th>
                    <th className="py-2 px-2 text-right font-medium">O</th>
                    <th className="py-2 px-2 text-right font-medium">R</th>
                    <th className="py-2 px-2 text-right font-medium">W</th>
                    <th className="py-2 px-2 text-right font-medium">Wd</th>
                    <th className="py-2 pl-2 text-right font-medium">Econ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECEEE9]">
                  {bowlers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-500">
                        No bowling figures recorded yet.
                      </td>
                    </tr>
                  ) : (
                    bowlers.map((b) => (
                      <tr key={b.name}>
                        <td className="py-2.5 pr-3 font-medium text-[#0E1726]">{b.name}</td>
                        <td className="py-2.5 px-2 text-right font-mono text-slate-600 tabular-nums">
                          {b.overs}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono text-slate-600 tabular-nums">
                          {b.runs}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono font-semibold text-[#C83E2B] tabular-nums">
                          {b.wickets}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono text-slate-600 tabular-nums">
                          {b.wides}
                        </td>
                        <td className="py-2.5 pl-2 text-right font-mono text-slate-600 tabular-nums">
                          {b.economy.toFixed(2)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Fall of wickets */}
            {fow.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold text-[#0E1726] mb-2">Fall of wickets</h3>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-slate-600 font-mono tabular-nums">
                  {fow.map((f) => (
                    <span key={f.wicketNumber}>
                      <strong className="text-[#0E1726]">
                        {f.score}-{f.wicketNumber}
                      </strong>{' '}
                      ({f.batter}, {f.overs})
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Over-by-over summary */}
        {activeView === 'overs' && (
          <div role="tabpanel" className="divide-y divide-[#ECEEE9]">
            {scorecard.overSummaries.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Over summaries appear as deliveries are bowled.
              </div>
            ) : (
              [...scorecard.overSummaries].reverse().map((ov) => {
                const barWidth = Math.min(100, Math.round((ov.runs / 24) * 100));
                return (
                  <div key={`${ov.innings}-${ov.overNumber}`} className="px-5 py-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-[#0E1726] tabular-nums">
                          Inn {ov.innings} · Over {ov.overNumber}
                        </span>
                        <span className="text-xs text-slate-500">
                          {ov.complete ? `Bucket ${ov.bucket}` : 'In progress'}
                        </span>
                      </div>
                      <span className="font-mono font-semibold tabular-nums text-[#0E1726]">
                        {ov.runs} runs{ov.wickets > 0 ? ` · ${ov.wickets} wkt` : ''}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          ov.wickets > 0 ? 'bg-[#C83E2B]' : ov.runs >= 11 ? 'bg-[#0B6B4F]' : 'bg-[#0E1726]'
                        }`}
                        style={{ width: `${Math.max(4, barWidth)}%` }}
                      />
                    </div>
                    <div className="flex flex-wrap gap-1.5 font-mono text-xs tabular-nums text-slate-600">
                      {ov.ballLabels.map((lbl, idx) => (
                        <span key={idx} className="px-1.5 py-0.5 rounded bg-slate-100">
                          {lbl}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}
