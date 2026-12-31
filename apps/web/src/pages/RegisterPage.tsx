import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, Check, Eye, EyeOff } from 'lucide-react';
import { Logo } from '../components/Logo';
import { Spinner } from '../components/ui';
import { errorMessage } from '../api';
import { useAuth } from '../state/auth';
import { useToast } from '../state/toast';
import { AuthAside } from './LoginPage';

function passwordChecks(password: string) {
  return [
    { label: 'At least 10 characters', ok: password.length >= 10 },
    { label: 'Not only letters or only numbers', ok: password.length > 0 && /[A-Za-z]/.test(password) && /[^A-Za-z]/.test(password) },
  ];
}

export function RegisterPage() {
  const { user, register } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (user) return <Navigate to="/app" replace />;
  const checks = passwordChecks(password);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    if (!name.trim()) {
      setError('Tell us what to call you.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError('Enter a valid email address.');
      return;
    }
    if (password.length < 10) {
      setError('Password must be at least 10 characters long.');
      return;
    }
    if (password !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const nextUser = await register(name.trim(), email.trim(), password);
      toast.success(`Welcome to LobbyForge, ${nextUser.name}! Your Free plan is ready.`);
      navigate('/app', { replace: true });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell">
      <AuthAside />
      <main className="auth-main">
        <div className="auth-card">
          <div className="auth-mobile-brand">
            <Link to="/" aria-label="LobbyForge home">
              <Logo />
            </Link>
          </div>
          <h1>Create your account</h1>
          <p className="auth-sub">Free plan, no card required. Billing isn’t switched on yet.</p>

          {error && (
            <div className="form-error" role="alert">
              <AlertCircle size={17} aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={onSubmit} noValidate>
            <div className="field">
              <label className="field-label" htmlFor="register-name">
                Display name
              </label>
              <input
                id="register-name"
                className="input"
                type="text"
                autoComplete="name"
                placeholder="Alex"
                maxLength={60}
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={busy}
                autoFocus
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="register-email">
                Email
              </label>
              <input
                id="register-email"
                className="input"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={busy}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="register-password">
                Password
              </label>
              <div className="input-affix">
                <input
                  id="register-password"
                  className="input"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder="At least 10 characters"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={busy}
                />
                <button
                  type="button"
                  className="affix-btn"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
              <div className="pw-checks">
                {checks.map((check) => (
                  <span key={check.label} className={`pw-check${check.ok ? ' ok' : ''}`}>
                    <Check size={13} aria-hidden="true" /> {check.label}
                  </span>
                ))}
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="register-confirm">
                Confirm password
              </label>
              <input
                id="register-confirm"
                className="input"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                placeholder="Type it again"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                disabled={busy}
              />
              {confirm.length > 0 && confirm !== password && <p className="field-error">Passwords don’t match yet.</p>}
            </div>
            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
              {busy ? <Spinner size={17} /> : null}
              {busy ? 'Creating account…' : 'Create free account'}
              {!busy && <ArrowRight size={17} aria-hidden="true" />}
            </button>
          </form>

          <p className="auth-switch">
            Already have an account? <Link to="/login">Sign in</Link>
          </p>
          <p className="auth-hint">
            By creating an account you agree to the <Link to="/terms">Terms of Service</Link> and{' '}
            <Link to="/privacy">Privacy Policy</Link>.
          </p>
        </div>
      </main>
    </div>
  );
}
