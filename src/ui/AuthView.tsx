import { FormEvent, useEffect, useState } from 'react';
import type { AuthUser } from '../domain/types';
import { api } from './api';
import { BrandMark } from './BrandMark';

type AuthStep = 'email' | 'code';

interface AuthViewProps {
  onAuthenticated: (user: AuthUser) => void;
  accessLoginEnabled?: boolean;
}

export function AuthView({ onAuthenticated, accessLoginEnabled = false }: AuthViewProps) {
  const [step, setStep] = useState<AuthStep>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [cooldownRemaining, setCooldownRemaining] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (cooldownRemaining <= 0) return;
    const timer = window.setTimeout(() => {
      setCooldownRemaining((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [cooldownRemaining]);

  const handleRequestCode = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    const trimmedEmail = email.trim();
    try {
      const res = await api.requestEmailOtp({ email: trimmedEmail });
      setEmail(res.email);
      setCode('');
      setStep('code');
      setCooldownRemaining(res.cooldownSeconds);
      setNotice(`We sent a 6-digit code to ${res.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send sign-in code');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendCode = async () => {
    if (cooldownRemaining > 0 || resending) return;
    setError(null);
    setNotice(null);
    setResending(true);
    try {
      const res = await api.requestEmailOtp({ email: email.trim() });
      setCooldownRemaining(res.cooldownSeconds);
      setNotice(`Sent a new code to ${res.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend sign-in code');
    } finally {
      setResending(false);
    }
  };

  const handleVerifyCode = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.verifyEmailOtp({
        email: email.trim(),
        code: code.trim(),
      });
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleChangeEmail = () => {
    setStep('email');
    setCode('');
    setError(null);
    setNotice(null);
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
                {step === 'email' ? 'Sign in to CurtainCall' : 'Check your email'}
              </h2>
              <p className="card-meta auth-subtitle">
                {step === 'email'
                  ? 'Enter your email to receive a one-time sign-in code. No password required — new accounts are created automatically.'
                  : `Enter the 6-digit code sent to ${email} to continue.`}
              </p>
            </div>

            {error && (
              <div className="status-banner error" role="alert">
                {error}
              </div>
            )}

            {notice && !error && (
              <div className="status-banner success" role="status">
                {notice}
              </div>
            )}

            {step === 'email' ? (
              <form
                key="otp-email-form"
                className="auth-form"
                onSubmit={(e) => void handleRequestCode(e)}
              >
                <div className="auth-field">
                  <label htmlFor="auth-email">Email address</label>
                  <input
                    id="auth-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    spellCheck={false}
                    enterKeyHint="done"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                  />
                  <span className="auth-field-error" aria-hidden="true">
                    Enter an email address in the format you@example.com.
                  </span>
                </div>

                <button
                  type="submit"
                  className="btn btn-primary auth-submit-btn"
                  disabled={submitting}
                >
                  {submitting ? 'Sending code…' : 'Send sign-in code'}
                </button>
              </form>
            ) : (
              <form
                key="otp-code-form"
                className="auth-form"
                onSubmit={(e) => void handleVerifyCode(e)}
              >
                <div className="auth-field">
                  <label htmlFor="auth-otp-code">6-digit verification code</label>
                  <input
                    id="auth-otp-code"
                    name="one-time-code"
                    type="text"
                    className="auth-otp-input"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    enterKeyHint="done"
                    required
                    autoFocus
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                  />
                  <span className="auth-field-hint">
                    The code expires in 10 minutes.
                  </span>
                </div>

                <button
                  type="submit"
                  className="btn btn-primary auth-submit-btn"
                  disabled={submitting || code.length !== 6}
                >
                  {submitting ? 'Verifying…' : 'Verify & sign in'}
                </button>

                <div className="auth-otp-actions">
                  <button
                    type="button"
                    className="auth-toggle-pw"
                    onClick={() => void handleResendCode()}
                    disabled={cooldownRemaining > 0 || resending}
                  >
                    {resending
                      ? 'Sending…'
                      : cooldownRemaining > 0
                        ? `Resend code (${cooldownRemaining}s)`
                        : 'Resend code'}
                  </button>
                  <button
                    type="button"
                    className="auth-toggle-pw"
                    onClick={handleChangeEmail}
                  >
                    Use a different email
                  </button>
                </div>
              </form>
            )}

            {accessLoginEnabled && step === 'email' && (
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
