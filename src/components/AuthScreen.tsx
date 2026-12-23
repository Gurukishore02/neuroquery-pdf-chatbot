import React, { useState } from 'react';
import { AlertCircle, Eye, EyeOff, Loader2 } from 'lucide-react';
import type { User } from '../types.ts';
import { api } from '../utils/api.ts';

type Mode = 'login' | 'signup';

export const AuthScreen: React.FC<{ onAuthenticated: (user: User) => void }> = ({ onAuthenticated }) => {
  const [mode, setMode] = useState<Mode>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const switchMode = (m: Mode) => {
    setMode(m);
    setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'signup' && password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    setBusy(true);
    try {
      const { user } = mode === 'signup' ? await api.signup(name, email, password) : await api.login(email, password);
      onAuthenticated(user);
    } catch (err: any) {
      setError(err?.message || 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-full flex-col items-center justify-center overflow-hidden bg-gradient-to-br from-[#eef4ff] via-[#f5f9ff] to-[#e4f3ff] px-5 py-10 dark:from-[#060b1b] dark:via-[#0a132c] dark:to-[#081b34]">
      {/* Ambient sapphire & cyan glow accents */}
      <div aria-hidden className="pointer-events-none absolute -top-28 left-1/4 h-72 w-72 rounded-full bg-blue-500/20 blur-3xl dark:bg-blue-500/25" />
      <div aria-hidden className="pointer-events-none absolute -bottom-24 right-1/4 h-72 w-72 rounded-full bg-cyan-400/20 blur-3xl dark:bg-cyan-500/20" />
      <div className="relative w-full max-w-sm animate-fade-in">
        <div className="mb-8 flex flex-col items-center text-center">
          <Logo className="brand-mark h-11 w-11 rounded-xl" />
          <h1 className="mt-4 bg-gradient-to-r from-blue-700 via-indigo-700 to-cyan-600 bg-clip-text text-2xl font-semibold tracking-tight text-transparent dark:from-sky-300 dark:via-blue-300 dark:to-cyan-200">
            {mode === 'login' ? 'Sign in to NeuroQuery' : 'Create your account'}
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-blue-200/75">
            {mode === 'login' ? 'Ask questions about your documents and get cited answers.' : 'Your documents and conversations are saved to your account.'}
          </p>
        </div>

        <div className="rounded-xl border border-blue-200/80 bg-white/90 p-6 shadow-lg shadow-blue-900/10 backdrop-blur-sm dark:border-blue-800/60 dark:bg-[#0f1a36]/90 dark:shadow-black/30">
          <form onSubmit={submit} className="space-y-4" noValidate>
            {error && (
              <div role="alert" className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
                <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                {error}
              </div>
            )}

            {mode === 'signup' && (
              <label className="block">
                <span className="mb-1.5 block text-sm font-medium text-zinc-700 dark:text-zinc-300">Full name</span>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required autoFocus />
              </label>
            )}

            <label className="block">
              <span className="mb-1.5 block text-sm font-medium text-zinc-700 dark:text-zinc-300">Email</span>
              <input
                className="input"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                placeholder="you@company.com"
                required
                autoFocus={mode === 'login'}
              />
            </label>

            <label className="block">
              <span className="mb-1.5 flex items-center justify-between text-sm font-medium text-zinc-700 dark:text-zinc-300">
                Password
                {mode === 'signup' && <span className="text-xs font-normal text-zinc-400">At least 8 characters</span>}
              </span>
              <div className="relative">
                <input
                  className="input pr-10"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </label>

            <button type="submit" disabled={busy || !email || !password || (mode === 'signup' && !name)} className="btn-primary w-full">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
          </form>
        </div>

        <p className="mt-6 text-center text-sm text-zinc-500 dark:text-zinc-400">
          {mode === 'login' ? "Don't have an account? " : 'Already have an account? '}
          <button onClick={() => switchMode(mode === 'login' ? 'signup' : 'login')} className="font-medium text-blue-600 underline-offset-2 hover:text-blue-700 hover:underline dark:text-sky-400 dark:hover:text-sky-300">
            {mode === 'login' ? 'Sign up' : 'Sign in'}
          </button>
        </p>
      </div>
    </div>
  );
};

/** NeuroQuery mark. Size, radius and colours come from className. */
export function Logo({ className = '' }: { className?: string }) {
  return (
    <div className={`flex flex-shrink-0 items-center justify-center ${className}`}>
      <svg viewBox="0 0 24 24" className="h-1/2 w-1/2" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M5 19V5l14 14V5" />
      </svg>
    </div>
  );
}
