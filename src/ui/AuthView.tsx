import { FormEvent, useState } from 'react';
import type { AuthUser } from '../domain/types';
import { api } from './api';
import { BrandMark } from './BrandMark';

type AuthMode = 'signin' | 'signup';

interface AuthViewProps {
  onAuthenticated: (user: AuthUser) => void;
  accessLoginEnabled?: boolean;
}

export function AuthView({ onAuthenticated, accessLoginEnabled = false }: AuthViewProps) {
  const [mode, setMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setError(null);
    setShowPassword(false);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res =
        mode === 'signup'
          ? await api.signup({
              email: email.trim(),
              password,
              display_name: displayName.trim() || undefined,
            })
          : await api.login({
              email: email.trim(),
              password,
            });
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="app-frame">
      <header className="site-header shared-header">
        <div className="site-header-inner">
          <div className="brand shared-brand">
            <BrandMark />
            <h1 className="brand-name">CurtainCall</h1>
          </div>
        </div>
      </header>

      <div className="app-shell">
        <main className="main-content auth-main">
          <section className="panel auth-card" aria-labelledby="auth-heading">
            <div className="auth-card-header">
              <h2 id="auth-heading" className="auth-heading">
                {mode === 'signin' ? 'Sign in to CurtainCall' : 'Create your account'}
              </h2>
              <p className="card-meta auth-subtitle">
                {mode === 'signin'
                  ? 'Track season finales, streaming availability, and critic picks in one place.'
                  : 'Start your personal TV & movie watchlist with automatic finale and service tracking.'}
              </p>
            </div>

            <div className="auth-mode-switch" role="tablist" aria-label="Authentication mode">
              <button
                type="button"
                role="tab"
                className={`auth-mode-btn${mode === 'signin' ? ' is-active' : ''}`}
                aria-selected={mode === 'signin'}
                onClick={() => switchMode('signin')}
              >
                Sign in
              </button>
              <button
                type="button"
                role="tab"
                className={`auth-mode-btn${mode === 'signup' ? ' is-active' : ''}`}
                aria-selected={mode === 'signup'}
                onClick={() => switchMode('signup')}
              >
                Create account
              </button>
            </div>

            {error && (
              <div className="status-banner error" role="alert">
                {error}
              </div>
            )}

            {mode === 'signin' ? (
              <form
                key="signin-form"
                className="auth-form"
                onSubmit={(e) => void handleSubmit(e)}
              >
                <div className="auth-field">
                  <label htmlFor="signin-email">Email address</label>
                  <input
                    id="signin-email"
                    name="email"
                    type="email"
                    autoComplete="username"
                    spellCheck={false}
                    enterKeyHint="next"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                  />
                  <span className="auth-field-error" aria-hidden="true">
                    Enter an email address in the format you@example.com.
                  </span>
                </div>

                <div className="auth-field">
                  <div className="auth-label-row">
                    <label htmlFor="signin-password">Password</label>
                    <button
                      type="button"
                      className="auth-toggle-pw"
                      aria-pressed={showPassword}
                      aria-controls="signin-password"
                      onClick={() => setShowPassword((v) => !v)}
                    >
                      {showPassword ? 'Hide password' : 'Show password'}
                    </button>
                  </div>
                  <input
                    id="signin-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    enterKeyHint="done"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>

                <button
                  type="submit"
                  className="btn btn-primary auth-submit-btn"
                  disabled={submitting}
                >
                  {submitting ? 'Signing in…' : 'Sign in'}
                </button>
              </form>
            ) : (
              <form
                key="signup-form"
                className="auth-form"
                onSubmit={(e) => void handleSubmit(e)}
              >
                <div className="auth-field">
                  <label htmlFor="signup-email">Email address</label>
                  <span id="signup-email-hint" className="auth-field-hint">
                    Format: you@example.com
                  </span>
                  <input
                    id="signup-email"
                    name="email"
                    type="email"
                    autoComplete="username"
                    spellCheck={false}
                    enterKeyHint="next"
                    required
                    aria-describedby="signup-email-hint"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                  />
                  <span className="auth-field-error" aria-hidden="true">
                    Enter an email address in the format you@example.com.
                  </span>
                </div>

                <div className="auth-field">
                  <div className="auth-label-row">
                    <label htmlFor="signup-password">Password</label>
                    <button
                      type="button"
                      className="auth-toggle-pw"
                      aria-pressed={showPassword}
                      aria-controls="signup-password"
                      onClick={() => setShowPassword((v) => !v)}
                    >
                      {showPassword ? 'Hide password' : 'Show password'}
                    </button>
                  </div>
                  <span id="signup-password-hint" className="auth-field-hint">
                    At least 8 characters
                  </span>
                  <input
                    id="signup-password"
                    name="new-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    enterKeyHint="next"
                    minLength={8}
                    maxLength={128}
                    required
                    aria-describedby="signup-password-hint"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <span className="auth-field-error" aria-hidden="true">
                    Password must be at least 8 characters long.
                  </span>
                </div>

                <div className="auth-field">
                  <label htmlFor="signup-name">Display name (optional)</label>
                  <span id="signup-name-hint" className="auth-field-hint">
                    Shown on your shared watchlist link
                  </span>
                  <input
                    id="signup-name"
                    name="name"
                    type="text"
                    autoComplete="name"
                    enterKeyHint="done"
                    maxLength={60}
                    aria-describedby="signup-name-hint"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Your name"
                  />
                </div>

                <button
                  type="submit"
                  className="btn btn-primary auth-submit-btn"
                  disabled={submitting}
                >
                  {submitting ? 'Creating account…' : 'Create account'}
                </button>
              </form>
            )}

            {accessLoginEnabled && mode === 'signin' && (
              <div className="auth-owner-footer">
                <a className="auth-owner-link" href="/api/auth/access-login">
                  Site owner? Sign in with Cloudflare Access
                </a>
              </div>
            )}
          </section>
        </main>

        <footer className="app-footer">
          <span>
            This product uses the TMDB API but is not endorsed or certified by TMDB.
          </span>
          <span>US streaming watch provider data powered by JustWatch via TMDB.</span>
        </footer>
      </div>
    </div>
  );
}
