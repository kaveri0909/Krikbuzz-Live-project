import { Mic, MicOff, Pause, Play, RotateCcw, Send, StepForward, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type {
  AskResponse,
  ChatMessage,
  LeaderboardEntry,
  MatchScorecard,
  PredictionBucket,
  PredictionRecord,
  UserPublic,
} from '../../shared/types.ts';
import { api, ApiError } from '../lib/api.ts';

const BUCKETS: { id: PredictionBucket; label: string; hint: string }[] = [
  { id: '0-5', label: '0–5', hint: 'Tight over' },
  { id: '6-10', label: '6–10', hint: 'Steady over' },
  { id: '11+', label: '11+', hint: 'Big over' },
];

/* ----------------- Predict Panel (M4) ----------------- */
export function PredictPanel({
  matchId,
  scorecard,
  user,
  token,
  predictions,
  onPredictionCreated,
  onRequestAuth,
}: {
  matchId: string;
  scorecard: MatchScorecard;
  user: UserPublic | null;
  token: string | null;
  predictions: PredictionRecord[];
  onPredictionCreated: (pred: PredictionRecord) => void;
  onRequestAuth: () => void;
}) {
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const nextOver = scorecard.nextPredictionOver;
  const alreadyPicked =
    nextOver &&
    predictions.find(
      (p) =>
        p.cycleId === scorecard.cycleId &&
        p.innings === nextOver.innings &&
        p.over === nextOver.over
    );

  const handlePredict = async () => {
    if (!user || !token) {
      onRequestAuth();
      return;
    }
    if (!nextOver || nextOver.locked) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.submitPrediction(
        matchId,
        { innings: nextOver.innings, over: nextOver.over, bucket: selectedBucket },
        token
      );
      onPredictionCreated(res.prediction);
      setFeedback({
        kind: 'ok',
        text: `Locked ${selectedBucket} runs for Innings ${nextOver.innings}, Over ${nextOver.over}.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to save prediction.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-4 sm:p-5 space-y-5">
      <div>
        <h3 className="text-base font-semibold text-[#0E1726]">Predict the next over</h3>
        <p className="mt-1 text-xs text-slate-600">
          Score 10 points for the exact bucket, 3 points for the adjacent bucket. Locks as soon as the over starts.
        </p>
      </div>

      {!nextOver || nextOver.locked ? (
        <div className="rounded-xl border border-[#E2E5DF] bg-[#F9FAF8] p-4 text-sm text-slate-600">
          {scorecard.status === 'completed'
            ? 'Match finished — new prediction window opens when the next cycle starts.'
            : 'Predictions are locked for the final over of this innings.'}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs text-slate-600">
            <span className="font-semibold text-[#0E1726]">
              Innings {nextOver.innings} · Over {nextOver.over}
            </span>
            <span className="font-mono tabular-nums">
              {alreadyPicked ? `Picked ${alreadyPicked.bucket}` : 'Open'}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {BUCKETS.map((b) => {
              const active = (alreadyPicked?.bucket ?? selectedBucket) === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  disabled={Boolean(alreadyPicked)}
                  onClick={() => setSelectedBucket(b.id)}
                  className={`min-h-[60px] rounded-xl border p-2 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0B6B4F] ${
                    active
                      ? 'border-[#0B6B4F] bg-[#0B6B4F] text-white'
                      : 'border-[#E2E5DF] bg-white text-[#0E1726] hover:bg-slate-50'
                  } disabled:opacity-80`}
                >
                  <div className="font-mono text-base font-bold tabular-nums">{b.label}</div>
                  <div className={`text-[11px] ${active ? 'text-emerald-100' : 'text-slate-500'}`}>
                    {b.hint}
                  </div>
                </button>
              );
            })}
          </div>

          {!alreadyPicked ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePredict()}
              className="w-full min-h-[46px] rounded-xl bg-[#0E1726] text-white text-sm font-semibold hover:bg-slate-800 disabled:opacity-60 transition-colors"
            >
              {!user ? 'Sign in to lock prediction' : busy ? 'Locking…' : `Lock ${selectedBucket} prediction`}
            </button>
          ) : (
            <div className="rounded-xl bg-[#0B6B4F]/10 px-3.5 py-2.5 text-xs font-medium text-[#0B6B4F]">
              Prediction locked for Over {nextOver.over}. Scores update automatically when the over ends.
            </div>
          )}

          {feedback && (
            <div
              role="status"
              className={`rounded-xl px-3.5 py-2.5 text-xs font-medium ${
                feedback.kind === 'ok'
                  ? 'bg-[#0B6B4F]/10 text-[#0B6B4F]'
                  : 'bg-[#C83E2B]/10 text-[#9B2919]'
              }`}
            >
              {feedback.text}
            </div>
          )}
        </div>
      )}

      {/* User's prediction history */}
      {user && (
        <div className="border-t border-[#ECEEE9] pt-4">
          <h4 className="text-xs font-semibold text-slate-500 mb-2">Your picks this match</h4>
          {predictions.length === 0 ? (
            <p className="text-xs text-slate-500">No predictions placed yet.</p>
          ) : (
            <div className="divide-y divide-[#ECEEE9] text-sm">
              {predictions.slice(0, 8).map((p) => (
                <div key={p.id} className="flex items-center justify-between py-2">
                  <div>
                    <span className="font-mono text-xs font-medium text-[#0E1726] tabular-nums">
                      Inn {p.innings} · Ov {p.over}
                    </span>
                    <span className="ml-2 text-xs text-slate-500">Picked {p.bucket}</span>
                  </div>
                  <div className="font-mono text-xs font-semibold tabular-nums">
                    {p.status === 'scored' ? (
                      <span className={p.points >= 10 ? 'text-[#0B6B4F]' : p.points > 0 ? 'text-amber-700' : 'text-slate-500'}>
                        {p.actualRuns} runs · +{p.points}
                      </span>
                    ) : (
                      <span className="text-slate-400">Pending</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ----------------- Leaderboard Panel (M4) ----------------- */
export function LeaderboardPanel({
  leaderboard,
  currentUserId,
  scoredBanner,
}: {
  leaderboard: LeaderboardEntry[];
  currentUserId?: string;
  scoredBanner: string | null;
}) {
  return (
    <div className="p-4 sm:p-5 space-y-4">
      <div>
        <h3 className="text-base font-semibold text-[#0E1726]">Prediction leaderboard</h3>
        <p className="mt-1 text-xs text-slate-600">Updated live at the end of every over.</p>
      </div>

      {scoredBanner && (
        <div
          role="status"
          className="rounded-xl bg-[#0B6B4F]/10 px-3.5 py-2.5 text-xs font-medium text-[#0B6B4F]"
        >
          {scoredBanner}
        </div>
      )}

      {leaderboard.length === 0 ? (
        <div className="rounded-xl border border-[#E2E5DF] bg-[#F9FAF8] p-6 text-center text-sm text-slate-500">
          No scored predictions yet. Be the first on the board!
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="border-b border-[#E2E5DF] text-xs font-medium text-slate-500">
                <th className="py-2 pr-2 text-left font-medium">#</th>
                <th className="py-2 px-2 text-left font-medium">Fan</th>
                <th className="py-2 px-2 text-right font-medium">10s</th>
                <th className="py-2 px-2 text-right font-medium">3s</th>
                <th className="py-2 pl-2 text-right font-medium">Pts</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ECEEE9]">
              {leaderboard.map((row) => {
                const isMe = row.userId === currentUserId;
                return (
                  <tr key={row.userId} className={isMe ? 'bg-[#0B6B4F]/[0.06]' : ''}>
                    <td className="py-2.5 pr-2 font-mono text-xs text-slate-500 tabular-nums">
                      {row.rank}
                    </td>
                    <td className="py-2.5 px-2 font-medium text-[#0E1726] truncate max-w-[140px]">
                      {row.name}
                      {isMe && <span className="ml-1 text-xs text-[#0B6B4F]">(you)</span>}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono text-xs text-slate-600 tabular-nums">
                      {row.exactHits}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono text-xs text-slate-600 tabular-nums">
                      {row.closeHits}
                    </td>
                    <td className="py-2.5 pl-2 text-right font-mono font-bold text-[#0E1726] tabular-nums">
                      {row.points}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ----------------- Fan Chat Panel (M5) ----------------- */
export function ChatPanel({
  matchId,
  messages,
  user,
  token,
  onRequestAuth,
  onMessageSent,
}: {
  matchId: string;
  messages: ChatMessage[];
  user: UserPublic | null;
  token: string | null;
  onRequestAuth: () => void;
  onMessageSent: (msg: ChatMessage) => void;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ status: number; text: string } | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !token) {
      onRequestAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;
    setSending(true);
    setError(null);
    try {
      const res = await api.sendChat(matchId, trimmed, token);
      onMessageSent(res.message);
      setText('');
    } catch (err) {
      if (err instanceof ApiError) {
        setError({ status: err.status, text: err.message });
      } else {
        setError({ status: 0, text: 'Could not send message.' });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col h-[460px] lg:h-[520px]">
      <div className="px-4 py-3 border-b border-[#ECEEE9] flex items-center justify-between">
        <div>
          <h3 className="text-base font-semibold text-[#0E1726]">Fan chat</h3>
          <p className="text-xs text-slate-500">AI-moderated · 5 msgs / 10s limit</p>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3" aria-live="polite">
        {messages.length === 0 ? (
          <div className="py-10 text-center text-sm text-slate-500">
            No messages yet. Say hello to fellow fans!
          </div>
        ) : (
          messages.map((msg) => {
            const isMine = msg.userId === user?.id;
            return (
              <div key={msg.id} className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}>
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mb-0.5">
                  <span className="font-medium text-slate-700">{msg.userName}</span>
                  {msg.userRole === 'admin' && (
                    <span className="font-semibold text-[#0B6B4F]">Admin</span>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <div
                  className={`max-w-[88%] rounded-xl px-3 py-2 text-sm leading-snug break-words ${
                    isMine
                      ? 'bg-[#0E1726] text-white'
                      : 'bg-[#F3F4F1] text-[#0E1726]'
                  }`}
                >
                  {msg.text}
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      <div className="border-t border-[#ECEEE9] p-3 space-y-2 bg-white">
        {error && (
          <div
            role="alert"
            className={`rounded-lg px-3 py-2 text-xs font-medium ${
              error.status === 422
                ? 'bg-[#C83E2B]/10 text-[#9B2919]'
                : error.status === 429
                  ? 'bg-amber-100 text-amber-900'
                  : 'bg-slate-100 text-slate-700'
            }`}
          >
            {error.status === 422 ? 'Blocked by moderation: ' : error.status === 429 ? 'Slow down: ' : ''}
            {error.text}
          </div>
        )}

        <form onSubmit={(e) => void handleSend(e)} className="flex items-center gap-2">
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={280}
            aria-label="Chat message"
            placeholder={user ? 'React to the match…' : 'Sign in to chat'}
            onFocus={() => {
              if (!user) onRequestAuth();
            }}
            className="flex-1 min-h-[44px] rounded-xl border border-[#D4D8D0] px-3 text-sm text-[#0E1726] focus:border-[#0B6B4F] focus:outline-none focus:ring-2 focus:ring-[#0B6B4F]/20"
          />
          <button
            type="submit"
            disabled={sending || (Boolean(user) && text.trim().length === 0)}
            aria-label="Send message"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-[#0B6B4F] text-white hover:bg-[#095940] disabled:opacity-50 transition-colors"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
      </div>
    </div>
  );
}

/* ----------------- Ask the Match + Voice Bonus (M6b) ----------------- */
const SUGGESTED_QUESTIONS = [
  'Who is the top scorer?',
  'Who is the best bowler so far?',
  'What is the current run rate?',
  'What is the weather at the ground?',
];

interface AskHistoryItem {
  id: number;
  question: string;
  response?: AskResponse;
  error?: string;
}

type SpeechRecognitionCtor = new () => {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
};

export function AskPanel({ matchId }: { matchId: string }) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<AskHistoryItem[]>([]);
  const [listening, setListening] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const recRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);

  const runAsk = async (rawQuestion: string) => {
    const q = rawQuestion.trim();
    if (!q || loading) return;
    const itemId = Date.now();
    setLoading(true);
    setQuestion('');
    setVoiceNote(null);
    setHistory((prev) => [{ id: itemId, question: q }, ...prev.slice(0, 9)]);

    try {
      const response = await api.askMatch(matchId, q);
      setHistory((prev) =>
        prev.map((item) => (item.id === itemId ? { ...item, response } : item))
      );
      if (speakReplies && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(response.answer);
        utter.rate = 1.02;
        window.speechSynthesis.speak(utter);
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Unable to answer right now.';
      setHistory((prev) =>
        prev.map((item) => (item.id === itemId ? { ...item, error: msg } : item))
      );
    } finally {
      setLoading(false);
    }
  };

  const toggleVoice = () => {
    if (listening && recRef.current) {
      recRef.current.stop();
      setListening(false);
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) {
      setVoiceNote('Voice input is not supported in this browser. Please type your question.');
      return;
    }
    setVoiceNote(null);
    const rec = new Ctor();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim();
      if (transcript) {
        setQuestion(transcript);
        void runAsk(transcript);
      }
    };
    rec.onerror = () => {
      setListening(false);
      setVoiceNote('Could not capture audio. Check microphone permission.');
    };
    rec.onend = () => {
      setListening(false);
    };
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  return (
    <div className="p-4 sm:p-5 space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-[#0E1726]">Ask the match</h3>
          <p className="mt-0.5 text-xs text-slate-600">
            Answered strictly from live stored ball data — refuses anything unknown.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setSpeakReplies((v) => !v)}
          aria-pressed={speakReplies}
          title={speakReplies ? 'Mute spoken answers' : 'Read answers aloud'}
          className={`min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border transition-colors ${
            speakReplies
              ? 'border-[#0B6B4F] bg-[#0B6B4F]/10 text-[#0B6B4F]'
              : 'border-[#E2E5DF] bg-white text-slate-500 hover:text-[#0E1726]'
          }`}
        >
          {speakReplies ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
        </button>
      </div>

      {/* Input + Voice button */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runAsk(question);
        }}
        className="flex items-center gap-2"
      >
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          aria-label="Ask a question about the match"
          placeholder="Who is the top scorer?"
          className="flex-1 min-h-[44px] rounded-xl border border-[#D4D8D0] px-3 text-sm text-[#0E1726] focus:border-[#0B6B4F] focus:outline-none focus:ring-2 focus:ring-[#0B6B4F]/20"
        />
        <button
          type="button"
          onClick={toggleVoice}
          aria-label={listening ? 'Stop voice input' : 'Ask by voice'}
          className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border transition-colors ${
            listening
              ? 'border-[#C83E2B] bg-[#C83E2B] text-white'
              : 'border-[#E2E5DF] bg-white text-[#0E1726] hover:bg-slate-50'
          }`}
        >
          {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
        </button>
        <button
          type="submit"
          disabled={loading || question.trim().length < 2}
          className="min-h-[44px] px-4 rounded-xl bg-[#0B6B4F] text-white text-sm font-medium hover:bg-[#095940] disabled:opacity-50 whitespace-nowrap"
        >
          Ask
        </button>
      </form>

      {voiceNote && (
        <p role="status" className="text-xs text-amber-800 bg-amber-50 rounded-lg px-3 py-2">
          {voiceNote}
        </p>
      )}

      {/* Quick prompts */}
      <div className="flex flex-wrap gap-1.5">
        {SUGGESTED_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={loading}
            onClick={() => void runAsk(q)}
            className="min-h-[34px] rounded-lg border border-[#E2E5DF] bg-[#F9FAF8] px-2.5 py-1 text-xs text-slate-700 hover:bg-white hover:border-[#0B6B4F] transition-colors"
          >
            {q}
          </button>
        ))}
      </div>

      {/* Answers */}
      <div className="space-y-3 max-h-[320px] overflow-y-auto">
        {history.length === 0 ? (
          <p className="text-xs text-slate-500 pt-2">
            Try tapping a question above or using the microphone to ask live.
          </p>
        ) : (
          history.map((item) => (
            <div key={item.id} className="rounded-xl border border-[#ECEEE9] bg-[#F9FAF8] p-3.5 space-y-1.5">
              <div className="text-xs font-semibold text-[#0E1726]">{item.question}</div>
              {!item.response && !item.error && (
                <div className="text-xs text-slate-500">Checking live match stats…</div>
              )}
              {item.error && (
                <div role="alert" className="text-xs font-medium text-[#9B2919]">
                  {item.error}
                </div>
              )}
              {item.response && (
                <>
                  <div className="text-sm text-slate-800 leading-relaxed">
                    {item.response.refused && (
                      <span className="font-semibold text-amber-800 mr-1.5">Out of scope:</span>
                    )}
                    {item.response.answer}
                  </div>
                  {item.response.citedFacts.length > 0 && (
                    <div className="text-[11px] font-mono text-slate-500 pt-1 border-t border-[#E2E5DF]">
                      Facts: {item.response.citedFacts.join(' · ')}
                    </div>
                  )}
                </>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/* ----------------- Admin Control Panel ----------------- */
export function AdminPanel({
  matchId,
  paused,
  token,
  onPausedChange,
}: {
  matchId: string;
  paused: boolean;
  token: string;
  onPausedChange: (paused: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const run = async (action: 'step' | 'pause' | 'resume' | 'reset', count?: number) => {
    setBusy(true);
    setStatus(null);
    try {
      const res = await api.simulate(matchId, { action, count }, token);
      if (action === 'pause') onPausedChange(true);
      if (action === 'resume') onPausedChange(false);
      setStatus(
        action === 'step'
          ? `Bowled ${res.generatedCount ?? 1} ball(s).`
          : action === 'reset'
            ? 'Started a fresh match cycle (sequence preserved).'
            : action === 'pause'
              ? 'Simulator paused.'
              : 'Simulator resumed.'
      );
    } catch (err) {
      setStatus(err instanceof ApiError ? err.message : 'Admin action failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-4 sm:p-5 space-y-4">
      <div>
        <h3 className="text-base font-semibold text-[#0E1726]">Simulator controls</h3>
        <p className="mt-1 text-xs text-slate-600">
          Admin-only endpoint (<span className="font-mono">POST /api/matches/{matchId}/simulate</span>).
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void run('step', 1)}
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0B6B4F] text-white text-sm font-medium hover:bg-[#095940] disabled:opacity-60"
        >
          <StepForward className="h-4 w-4" />
          +1 ball
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void run('step', 6)}
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0E1726] text-white text-sm font-medium hover:bg-slate-800 disabled:opacity-60"
        >
          <StepForward className="h-4 w-4" />
          +1 over
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(paused ? 'resume' : 'pause')}
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#E2E5DF] bg-white text-[#0E1726] text-sm font-medium hover:bg-slate-50 disabled:opacity-60"
        >
          {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
          {paused ? 'Resume' : 'Pause'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void run('reset')}
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#C83E2B]/40 bg-white text-[#9B2919] text-sm font-medium hover:bg-[#C83E2B]/5 disabled:opacity-60"
        >
          <RotateCcw className="h-4 w-4" />
          New cycle
        </button>
      </div>

      {status && (
        <div role="status" className="rounded-xl bg-[#F3F4F1] px-3.5 py-2.5 text-xs text-slate-700">
          {status}
        </div>
      )}
    </div>
  );
}
