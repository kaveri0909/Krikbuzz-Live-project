import { Bell, BellOff, ListOrdered, MessageSquare, Mic, Radio, ShieldCheck, Target, WifiOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BallEvent,
  ChatMessage,
  LeaderboardEntry,
  MatchScorecard,
  PredictionRecord,
  UserPublic,
  WsServerMessage,
} from '../shared/types.ts';
import { AuthModal } from './components/AuthModal.tsx';
import { BallFeedAndScorecard } from './components/BallFeedAndScorecard.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import {
  AdminPanel,
  AskPanel,
  ChatPanel,
  LeaderboardPanel,
  PredictPanel,
} from './components/RightRailPanels.tsx';
import { ScoreboardHero } from './components/ScoreboardHero.tsx';
import { useOnlineStatus } from './hooks/useOnlineStatus.ts';
import { api, type MatchSummaryWithMeta } from './lib/api.ts';
import { buildWsUrl } from './lib/runtimeConfig.ts';
import { loadScorecardCache, saveScorecardCache } from './lib/scorecardCache.ts';

type PrimaryView = 'feed' | 'scorecard' | 'overs';
type SideTab = 'predict' | 'leaders' | 'chat' | 'ask' | 'admin';
type MobileTab = 'feed' | 'scorecard' | 'predict' | 'chat' | 'ask';

export default function App() {
  const isOnline = useOnlineStatus();

  // Auth held strictly in memory (never written to localStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserPublic | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  // Matches & active match
  const [matches, setMatches] = useState<MatchSummaryWithMeta[]>([]);
  const [matchId, setMatchId] = useState<string>('demo');
  const [scorecard, setScorecard] = useState<MatchScorecard | null>(() => loadScorecardCache('demo'));
  const [loading, setLoading] = useState<boolean>(!loadScorecardCache('demo'));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);

  // Real-time WebSocket state
  const [wsStatus, setWsStatus] = useState<'connecting' | 'connected' | 'reconnecting'>('connecting');
  const [viewers, setViewers] = useState(0);
  const [lastBallFlash, setLastBallFlash] = useState<'four' | 'six' | 'wicket' | null>(null);
  const lastSeqRef = useRef<number>(0);

  // Views
  const [primaryView, setPrimaryView] = useState<PrimaryView>('feed');
  const [sideTab, setSideTab] = useState<SideTab>('predict');
  const [mobileTab, setMobileTab] = useState<MobileTab>('feed');

  // Side panel data
  const [predictions, setPredictions] = useState<PredictionRecord[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [scoredBanner, setScoredBanner] = useState<string | null>(null);

  // Bonus: Push notifications for wickets
  const [wicketAlertsEnabled, setWicketAlertsEnabled] = useState(false);
  const [wicketBanner, setWicketBanner] = useState<string | null>(null);
  const wicketAlertsRef = useRef(false);
  wicketAlertsRef.current = wicketAlertsEnabled;

  // Trigger brief visual flash on 4 / 6 / Wicket
  const triggerBallEffect = useCallback((ball: BallEvent) => {
    if (ball.isWicket) {
      setLastBallFlash('wicket');
      setWicketBanner(`Wicket! ${ball.bowler} removes ${ball.batter} (${ball.displayOver})`);
      window.setTimeout(() => setWicketBanner(null), 5000);
      if (
        wicketAlertsRef.current &&
        typeof window !== 'undefined' &&
        'Notification' in window &&
        Notification.permission === 'granted'
      ) {
        try {
          new Notification(`WICKET — ${ball.battingTeam}`, {
            body: `${ball.batter} out (${ball.wicketType ?? 'wicket'}) bowled by ${ball.bowler} at ${ball.displayOver}`,
            icon: '/pwa-192x192.png',
            tag: `wkt-${ball.matchId}-${ball.seq}`,
          });
        } catch {
          // Ignore notification restrictions in embedded iframes
        }
      }
    } else if (ball.runsBat === 6) {
      setLastBallFlash('six');
    } else if (ball.runsBat === 4) {
      setLastBallFlash('four');
    }
    if (ball.isWicket || ball.runsBat === 4 || ball.runsBat === 6) {
      window.setTimeout(() => setLastBallFlash(null), 1600);
    }
  }, []);

  // Load match list & initial selected match state
  useEffect(() => {
    let active = true;
    const loadAll = async () => {
      try {
        setLoadError(null);
        const [matchesRes, lbRes, chatRes] = await Promise.all([
          api.getMatches(),
          api.getLeaderboard(matchId),
          api.getChat(matchId),
        ]);
        if (!active) return;
        setMatches(matchesRes.matches);
        const selected =
          matchesRes.matches.find((m) => m.id === matchId) ?? matchesRes.matches[0];
        if (selected) {
          setScorecard(selected);
          setViewers(selected.viewers);
          setPaused(selected.paused);
          lastSeqRef.current = selected.lastSeq;
          saveScorecardCache(selected.id, selected);
        }
        setLeaderboard(lbRes.leaderboard);
        setChatMessages(chatRes.messages);
        setLoading(false);
      } catch (err) {
        if (!active) return;
        const cached = loadScorecardCache(matchId);
        if (cached) {
          setScorecard(cached);
          lastSeqRef.current = cached.lastSeq;
          setLoading(false);
        } else {
          setLoadError(err instanceof Error ? err.message : 'Unable to load match data.');
          setLoading(false);
        }
      }
    };
    void loadAll();
    return () => {
      active = false;
    };
  }, [matchId]);

  // Load user's predictions whenever user/match changes
  useEffect(() => {
    if (!token || !user) {
      setPredictions([]);
      return;
    }
    let active = true;
    void api
      .getPredictions(matchId, token)
      .then((res) => {
        if (active) setPredictions(res.predictions);
      })
      .catch(() => {
        // Ignore transient prediction fetch error
      });
    return () => {
      active = false;
    };
  }, [matchId, token, user]);

  // Live WebSocket with automatic sequence-aware reconnect replay (/ws?matchId=<id>&since=<seq>)
  useEffect(() => {
    let closedByUser = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let retryMs = 800;

    const connect = () => {
      if (closedByUser) return;
      const since = lastSeqRef.current;
      const url = buildWsUrl(matchId, since);
      setWsStatus(since > 0 ? 'reconnecting' : 'connecting');

      ws = new WebSocket(url);

      ws.onopen = () => {
        retryMs = 800;
        setWsStatus('connected');
      };

      ws.onmessage = (ev) => {
        let msg: WsServerMessage;
        try {
          msg = JSON.parse(String(ev.data)) as WsServerMessage;
        } catch {
          return;
        }

        if (msg.type === 'snapshot') {
          setScorecard(msg.scorecard);
          setViewers(msg.viewers);
          lastSeqRef.current = Math.max(lastSeqRef.current, msg.scorecard.lastSeq);
          saveScorecardCache(msg.matchId, msg.scorecard);
          setLoading(false);
          return;
        }

        if (msg.type === 'ball') {
          // Idempotent dedupe by sequence number
          const isNew = msg.seq > lastSeqRef.current;
          if (isNew) {
            lastSeqRef.current = msg.seq;
          }
          setScorecard((prev) => {
            // Merge ball idempotently into recentBalls and adopt authoritative server scorecard
            const baseCard = msg.scorecard;
            if (!baseCard) return prev;
            const merged = new Map<number, BallEvent>();
            for (const b of baseCard.recentBalls) merged.set(b.seq, b);
            merged.set(msg.ball.seq, msg.ball);
            const updated: MatchScorecard = {
              ...baseCard,
              lastSeq: Math.max(baseCard.lastSeq, msg.seq),
              recentBalls: Array.from(merged.values())
                .sort((a, b) => b.seq - a.seq)
                .slice(0, 30),
            };
            saveScorecardCache(msg.matchId, updated);
            return updated;
          });
          setMatches((prev) =>
            prev.map((m) =>
              m.id === msg.matchId
                ? {
                    ...m,
                    runs: msg.scorecard.runs,
                    wickets: msg.scorecard.wickets,
                    overs: msg.scorecard.overs,
                    lastSeq: Math.max(m.lastSeq, msg.seq),
                  }
                : m
            )
          );
          if (isNew) {
            triggerBallEffect(msg.ball);
          }
          return;
        }

        if (msg.type === 'commentary') {
          setScorecard((prev) => {
            if (!prev || prev.id !== msg.matchId) return prev;
            const updated: MatchScorecard = {
              ...prev,
              recentBalls: prev.recentBalls.map((b) =>
                b.seq === msg.seq
                  ? { ...b, commentary: msg.commentary, commentarySource: msg.commentarySource }
                  : b
              ),
              currentOverBalls: prev.currentOverBalls.map((b) =>
                b.seq === msg.seq
                  ? { ...b, commentary: msg.commentary, commentarySource: msg.commentarySource }
                  : b
              ),
            };
            saveScorecardCache(msg.matchId, updated);
            return updated;
          });
          return;
        }

        if (msg.type === 'chat') {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev.slice(-99), msg.message];
          });
          return;
        }

        if (msg.type === 'leaderboard') {
          setLeaderboard(msg.leaderboard);
          if (msg.scoredOver) {
            setScoredBanner(
              `Over ${msg.scoredOver.over} scored: ${msg.scoredOver.actualRuns} runs (bucket ${msg.scoredOver.actualBucket}).`
            );
            window.setTimeout(() => setScoredBanner(null), 6000);
          }
          if (token) {
            void api
              .getPredictions(matchId, token)
              .then((r) => setPredictions(r.predictions))
              .catch(() => {});
          }
          return;
        }

        if (msg.type === 'innings_summary') {
          setScorecard((prev) => {
            if (!prev || prev.id !== msg.matchId) return prev;
            const rest = prev.inningsSummaries.filter((s) => s.innings !== msg.innings);
            return {
              ...prev,
              inningsSummaries: [...rest, msg.summary].sort((a, b) => a.innings - b.innings),
            };
          });
          return;
        }

        if (msg.type === 'cycle_reset') {
          setScorecard(msg.scorecard);
          saveScorecardCache(msg.matchId, msg.scorecard);
          return;
        }

        if (msg.type === 'presence') {
          setViewers(msg.viewers);
        }
      };

      ws.onclose = () => {
        if (closedByUser) return;
        setWsStatus('reconnecting');
        reconnectTimer = window.setTimeout(() => {
          retryMs = Math.min(8000, Math.round(retryMs * 1.6));
          connect();
        }, retryMs);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();

    return () => {
      closedByUser = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [matchId, token, triggerBallEffect]);

  const toggleWicketAlerts = async () => {
    if (wicketAlertsEnabled) {
      setWicketAlertsEnabled(false);
      return;
    }
    if (typeof window !== 'undefined' && 'Notification' in window) {
      try {
        const perm = await Notification.requestPermission();
        if (perm === 'granted') {
          setWicketAlertsEnabled(true);
          return;
        }
      } catch {
        // Fallback to in-app wicket alert banner
      }
    }
    setWicketAlertsEnabled(true);
  };

  const navigateSection = (dest: 'feed' | 'scorecard' | 'predict' | 'chat' | 'ask') => {
    if (dest === 'feed' || dest === 'scorecard') {
      setPrimaryView(dest);
      setMobileTab(dest);
    } else {
      setSideTab(dest);
      setMobileTab(dest);
    }
  };

  const handleLogout = () => {
    setToken(null);
    setUser(null);
    setPredictions([]);
    if (sideTab === 'admin') setSideTab('predict');
  };

  return (
    <div className="min-h-screen bg-[#F6F7F4] text-[#0E1726] flex flex-col pb-20 lg:pb-8">
      {/* Top Bar Contract: 3 zones, single row, whitespace-nowrap */}
      <header className="sticky top-0 z-30 border-b border-[#E2E5DF] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-8 px-4 sm:px-6">
          {/* Zone 1: Brand wordmark only */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              navigateSection('feed');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="font-display text-2xl font-extrabold tracking-tight text-[#0E1726] whitespace-nowrap shrink-0"
          >
            Krikbuzz Live
          </a>

          {/* Zone 2: Concise single-line nav links (desktop) */}
          <nav aria-label="Primary" className="hidden lg:flex items-center gap-6 text-sm font-medium text-slate-600">
            {(
              [
                { id: 'feed', label: 'Feed', active: primaryView === 'feed' },
                { id: 'scorecard', label: 'Scorecard', active: primaryView === 'scorecard' },
                { id: 'predict', label: 'Predict', active: sideTab === 'predict' },
                { id: 'chat', label: 'Chat', active: sideTab === 'chat' },
                { id: 'ask', label: 'Ask', active: sideTab === 'ask' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateSection(item.id)}
                className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#0E1726] ${
                  item.active ? 'text-[#0B6B4F] font-semibold' : ''
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: Single primary action */}
          <div className="flex items-center gap-3 shrink-0">
            {user ? (
              <button
                type="button"
                onClick={handleLogout}
                className="min-h-[38px] rounded-lg border border-[#E2E5DF] bg-white px-3.5 py-1.5 text-xs font-medium text-[#0E1726] hover:bg-slate-50 whitespace-nowrap shrink-0 transition-colors"
                title={`Signed in as ${user.email} (${user.role})`}
              >
                {user.name} · Sign out
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="min-h-[38px] rounded-lg bg-[#0E1726] px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0 transition-colors"
              >
                Sign in
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main id="top" className="mx-auto w-full max-w-7xl flex-1 px-4 sm:px-6 pt-4 sm:pt-5 space-y-4">
        {/* Offline status notice */}
        {!isOnline && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-900"
          >
            <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
            Offline mode — showing last cached scorecard. Live updates resume automatically when back online.
          </div>
        )}

        {/* Wicket live alert banner */}
        {wicketBanner && (
          <div
            role="alert"
            aria-live="assertive"
            className="rounded-xl bg-[#C83E2B] px-4 py-2.5 text-sm font-semibold text-white shadow-sm"
          >
            {wicketBanner}
          </div>
        )}

        {/* Match selector toolbar + PWA / Wicket alert controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
            {matches.map((m) => {
              const selected = m.id === matchId;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    if (m.id === matchId) return;
                    const cached = loadScorecardCache(m.id);
                    setScorecard(cached);
                    lastSeqRef.current = cached?.lastSeq ?? 0;
                    setLoading(!cached);
                    setMatchId(m.id);
                  }}
                  className={`min-h-[40px] px-3.5 py-1.5 rounded-xl border text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                    selected
                      ? 'bg-white border-[#0B6B4F] text-[#0E1726] shadow-xs'
                      : 'bg-transparent border-[#E2E5DF] text-slate-600 hover:bg-white'
                  }`}
                >
                  <span>{m.shortTitle}</span>
                  <span className="ml-2 font-mono tabular-nums text-slate-500">
                    {m.runs}/{m.wickets} ({m.overs})
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void toggleWicketAlerts()}
              aria-pressed={wicketAlertsEnabled}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                wicketAlertsEnabled
                  ? 'border-[#C83E2B]/40 bg-[#C83E2B]/10 text-[#9B2919]'
                  : 'border-[#E2E5DF] bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {wicketAlertsEnabled ? (
                <Bell className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <BellOff className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {wicketAlertsEnabled ? 'Wicket alerts on' : 'Wicket alerts'}
            </button>
            <PWAInstallButton />
          </div>
        </div>

        {/* Loading / Error states */}
        {loading && !scorecard ? (
          <div className="rounded-2xl border border-[#E2E5DF] bg-white p-10 text-center text-sm text-slate-500">
            Loading live match centre…
          </div>
        ) : loadError && !scorecard ? (
          <div
            role="alert"
            className="rounded-2xl border border-[#C83E2B]/30 bg-[#C83E2B]/5 p-8 text-center space-y-3"
          >
            <p className="text-sm font-medium text-[#9B2919]">{loadError}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[40px] rounded-lg bg-[#0E1726] px-4 py-2 text-xs font-semibold text-white"
            >
              Retry
            </button>
          </div>
        ) : scorecard ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left 8 cols: Scoreboard + Feed/Scorecard/Overs */}
            <div className="lg:col-span-8 space-y-4">
              <ScoreboardHero
                scorecard={scorecard}
                wsStatus={wsStatus}
                viewers={viewers}
                lastBallFlash={lastBallFlash}
              />

              {/* On mobile, show whichever section matches bottom tab bar */}
              <div className={mobileTab === 'feed' || mobileTab === 'scorecard' ? 'block' : 'hidden lg:block'}>
                <BallFeedAndScorecard
                  scorecard={scorecard}
                  activeView={primaryView}
                  onViewChange={(v) => {
                    setPrimaryView(v);
                    if (v === 'feed' || v === 'scorecard') setMobileTab(v);
                  }}
                />
              </div>
            </div>

            {/* Right 4 cols: Interactive side rail (sticky on desktop, active tab on mobile) */}
            <aside
              aria-label="Match interactions"
              className={`lg:col-span-4 lg:sticky lg:top-18 rounded-2xl border border-[#E2E5DF] bg-white overflow-hidden ${
                mobileTab === 'predict' || mobileTab === 'chat' || mobileTab === 'ask'
                  ? 'block'
                  : 'hidden lg:block'
              }`}
            >
              <div
                role="tablist"
                aria-label="Side panel tabs"
                className="flex items-center gap-0.5 border-b border-[#E2E5DF] bg-[#F9FAF8] p-1.5 overflow-x-auto"
              >
                {(
                  [
                    { id: 'predict', label: 'Predict' },
                    { id: 'leaders', label: 'Leaders' },
                    { id: 'chat', label: 'Chat' },
                    { id: 'ask', label: 'Ask' },
                    ...(user?.role === 'admin' ? [{ id: 'admin' as const, label: 'Admin' }] : []),
                  ] as const
                ).map((tab) => {
                  const active = sideTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      role="tab"
                      aria-selected={active}
                      onClick={() => {
                        setSideTab(tab.id);
                        if (tab.id === 'predict' || tab.id === 'chat' || tab.id === 'ask') {
                          setMobileTab(tab.id);
                        }
                      }}
                      className={`flex-1 min-h-[38px] px-2.5 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                        active
                          ? 'bg-white text-[#0E1726] shadow-xs border border-[#E2E5DF]'
                          : 'text-slate-600 hover:text-[#0E1726]'
                      }`}
                    >
                      {tab.id === 'admin' && <ShieldCheck className="inline h-3 w-3 mr-1" aria-hidden="true" />}
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {sideTab === 'predict' && (
                <PredictPanel
                  matchId={matchId}
                  scorecard={scorecard}
                  user={user}
                  token={token}
                  predictions={predictions}
                  onPredictionCreated={(p) => setPredictions((prev) => [p, ...prev])}
                  onRequestAuth={() => setAuthModalOpen(true)}
                />
              )}

              {sideTab === 'leaders' && (
                <LeaderboardPanel
                  leaderboard={leaderboard}
                  currentUserId={user?.id}
                  scoredBanner={scoredBanner}
                />
              )}

              {sideTab === 'chat' && (
                <ChatPanel
                  matchId={matchId}
                  messages={chatMessages}
                  user={user}
                  token={token}
                  onRequestAuth={() => setAuthModalOpen(true)}
                  onMessageSent={(msg) =>
                    setChatMessages((prev) =>
                      prev.some((m) => m.id === msg.id) ? prev : [...prev.slice(-99), msg]
                    )
                  }
                />
              )}

              {sideTab === 'ask' && <AskPanel matchId={matchId} />}

              {sideTab === 'admin' && user?.role === 'admin' && token && (
                <AdminPanel
                  matchId={matchId}
                  paused={paused}
                  token={token}
                  onPausedChange={setPaused}
                />
              )}
            </aside>
          </div>
        ) : null}
      </main>

      {/* Mobile Bottom Thumb-Zone Navigation (<= 64px height) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-[#E2E5DF] bg-white/95 backdrop-blur-md"
      >
        <div className="grid grid-cols-5 h-16 items-center">
          {(
            [
              { id: 'feed', label: 'Feed', Icon: Radio },
              { id: 'scorecard', label: 'Card', Icon: ListOrdered },
              { id: 'predict', label: 'Predict', Icon: Target },
              { id: 'chat', label: 'Chat', Icon: MessageSquare },
              { id: 'ask', label: 'Ask', Icon: Mic },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = mobileTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => navigateSection(id)}
                className={`flex flex-col items-center justify-center min-h-[44px] gap-0.5 text-[11px] font-medium transition-colors ${
                  active ? 'text-[#0B6B4F]' : 'text-slate-500'
                }`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={(newToken, newUser) => {
          setToken(newToken);
          setUser(newUser);
        }}
      />
    </div>
  );
}
