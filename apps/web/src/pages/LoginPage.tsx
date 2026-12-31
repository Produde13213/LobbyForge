import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, Eye, EyeOff, LockKeyhole, Radio, ShieldCheck, Terminal } from 'lucide-react';
import { Logo } from '../components/Logo';
import { Spinner } from '../components/ui';
import { errorMessage } from '../api';
import { useAuth } from '../state/auth';
import { useToast } from '../state/toast';

export function AuthAside() {
  return (
    <aside className="auth-aside">
      <Link to="/" className="auth-aside-brand" aria-label="LobbyForge home">
        <Logo size="md" />
      </Link>
      <div className="auth-aside-body">
        <p className="eyebrow">Your lobby, forged locally</p>
        <h2>
          Real servers.
          <br />
          Real hardware.
          <br />
          <span className="text-gradient">One clean dashboard.</span>
        </h2>
        <p className="auth-aside-lead">
          LobbyForge gives you one-click Minecraft Java servers, Modrinth plugins, live console and metrics, and Playit.gg access —
          while the game itself runs on your own PC or paired hosts.
        </p>
        <ul className="auth-points">
          <li>
            <Terminal size={17} aria-hidden="true" />
            <span>Paper &amp; Vanilla installs with verified downloads</span>
          </li>
          <li>
            <ShieldCheck size={17} aria-hidden="true" />
            <span>Host agents keep credentials encrypted on your machine</span>
          </li>
          <li>
            <Radio size={17} aria-hidden="true" />
            <span>Honest status: tunnel and server state are always shown separately</span>
          </li>
        </ul>
      </div>
      <p className="auth-aside-foot">
        <LockKeyhole size={14} aria-hidden="true" /> Sessions are opaque, hashed server-side and stored in secure cookies.
      </p>
    </aside>
  );
}

export function LoginPage() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const from = (location.state as { from?: string } | null)?.from ?? '/app';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (user) return <Navigate to={from.startsWith('/app') ? from : '/app'} replace />;

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }
    setBusy(true);
    try {
      const nextUser = await login(email.trim(), password);
      toast.success(`Welcome back, ${nextUser.name}.`);
      navigate(from.startsWith('/app') ? from : '/app', { replace: true });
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
          <h1>Sign in to LobbyForge</h1>
          <p className="auth-sub">Pick up where you left off and check on your servers.</p>

          {error && (
            <div className="form-error" role="alert">
              <AlertCircle size={17} aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={onSubmit} noValidate>
            <div className="field">
              <label className="field-label" htmlFor="login-email">
                Email
              </label>
              <input
                id="login-email"
                className="input"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={busy}
                autoFocus
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="login-password">
                Password
              </label>
              <div className="input-affix">
                <input
                  id="login-password"
                  className="input"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="Your password"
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
            </div>
            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
              {busy ? <Spinner size={17} /> : null}
              {busy ? 'Signing in…' : 'Sign in'}
              {!busy && <ArrowRight size={17} aria-hidden="true" />}
            </button>
          </form>

          <p className="auth-switch">
            New to LobbyForge? <Link to="/register">Create a free account</Link>
          </p>
          <p className="auth-hint">
            The first account created on a fresh local installation automatically claims the built-in host for this PC.
          </p>
        </div>
      </main>
    </div>
  );
}
