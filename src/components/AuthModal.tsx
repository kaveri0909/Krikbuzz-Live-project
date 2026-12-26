import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { UserPublic } from '../../shared/types.ts';
import { api, ApiError } from '../lib/api.ts';

interface Props {
  open: boolean;
  initialMode?: 'login' | 'signup' | 'admin';
  onClose: () => void;
  onAuthenticated: (token: string, user: UserPublic) => void;
}

export function AuthModal({ open, initialMode = 'login', onClose, onAuthenticated }: Props) {
  const [mode, setMode] = useState<'login' | 'signup' | 'admin'>(initialMode);
  const [adminClaimed, setAdminClaimed] = useState<boolean>(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setError(null);
    void api
      .getAdminStatus()
      .then((res) => setAdminClaimed(res.claimed))
      .catch(() => setAdminClaimed(true));
  }, [open, initialMode]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      let res: { token: string; user: UserPublic };
      if (mode === 'login') {
        res = await api.login({ email, password });
      } else if (mode === 'admin') {
        res = await api.claimAdmin({ email, password, name });
      } else {
        res = await api.signup({ email, password, name });
      }
      onAuthenticated(res.token, res.user);
      setPassword('');
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E2E5DF] bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="auth-modal-title" className="text-lg font-semibold text-[#0E1726]">
              {mode === 'login'
                ? 'Sign in to Krikbuzz Live'
                : mode === 'admin'
                  ? 'Claim admin account'
                  : 'Create fan account'}
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              {mode === 'login'
                ? 'Predict upcoming overs and join the live match chat.'
                : mode === 'admin'
                  ? 'One-time setup to enable match simulation controls.'
                  : 'All new accounts start with the fan role.'}
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#0E1726]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode switch */}
        <div className="mt-4 flex items-center gap-1 rounded-lg bg-[#F3F4F1] p-1">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`flex-1 min-h-[36px] rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'login' ? 'bg-white text-[#0E1726] shadow-xs' : 'text-slate-600 hover:text-[#0E1726]'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('signup');
              setError(null);
            }}
            className={`flex-1 min-h-[36px] rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'signup' ? 'bg-white text-[#0E1726] shadow-xs' : 'text-slate-600 hover:text-[#0E1726]'
            }`}
          >
            Sign up
          </button>
          {!adminClaimed && (
            <button
              type="button"
              onClick={() => {
                setMode('admin');
                setError(null);
              }}
              className={`flex-1 min-h-[36px] rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                mode === 'admin' ? 'bg-white text-[#0E1726] shadow-xs' : 'text-slate-600 hover:text-[#0E1726]'
              }`}
            >
              Claim admin
            </button>
          )}
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3.5">
          {mode !== 'login' && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-medium text-slate-700 mb-1">
                Display name
              </label>
              <input
                id="auth-name"
                type="text"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Aarav Sharma"
                className="w-full min-h-[44px] rounded-xl border border-[#D4D8D0] px-3.5 text-sm text-[#0E1726] focus:border-[#0B6B4F] focus:outline-none focus:ring-2 focus:ring-[#0B6B4F]/20"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700 mb-1">
              Email
            </label>
            <input
              id="auth-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="fan@example.com"
              className="w-full min-h-[44px] rounded-xl border border-[#D4D8D0] px-3.5 text-sm text-[#0E1726] focus:border-[#0B6B4F] focus:outline-none focus:ring-2 focus:ring-[#0B6B4F]/20"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700 mb-1">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={mode === 'login' ? 1 : 6}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'login' ? 'Enter password' : 'Minimum 6 characters'}
              className="w-full min-h-[44px] rounded-xl border border-[#D4D8D0] px-3.5 text-sm text-[#0E1726] focus:border-[#0B6B4F] focus:outline-none focus:ring-2 focus:ring-[#0B6B4F]/20"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-[#C83E2B]/30 bg-[#C83E2B]/10 px-3.5 py-2.5 text-xs font-medium text-[#9B2919]"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[46px] rounded-xl bg-[#0B6B4F] text-white text-sm font-semibold hover:bg-[#095940] disabled:opacity-60 transition-colors"
          >
            {submitting
              ? 'Please wait…'
              : mode === 'login'
                ? 'Sign in'
                : mode === 'admin'
                  ? 'Create admin account'
                  : 'Create account'}
          </button>
        </form>
      </div>
    </div>
  );
}
