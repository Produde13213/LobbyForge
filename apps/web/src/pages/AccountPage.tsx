import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertCircle,
  Check,
  Clock,
  Eye,
  EyeOff,
  Globe,
  HardDrive,
  Info,
  KeyRound,
  Laptop,
  LogIn,
  LogOut,
  Package,
  Play,
  RefreshCw,
  RotateCw,
  Save,
  Server as ServerIcon,
  Settings,
  ShieldCheck,
  Square,
  Trash2,
  UserPlus,
  UserRound,
} from 'lucide-react';
import type { SessionInfo } from '@lobbyforge/shared';
import { api, errorMessage, type ActivityEntry, type AccountResponse, type SessionsResponse } from '../api';
import { useAuth } from '../state/auth';
import { useToast } from '../state/toast';
import {
  Badge,
  ConfirmDialog,
  EmptyState,
  Field,
  Notice,
  Spinner,
  type Tone,
} from '../components/ui';
import { formatDateTime, relativeTime, useNow } from '../lib/format';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
}

function friendlyDevice(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  const ua = userAgent;
  let browser = 'Browser';
  if (/Edg\//.test(ua)) browser = 'Edge';
  else if (/OPR\//.test(ua)) browser = 'Opera';
  else if (/Firefox\//.test(ua)) browser = 'Firefox';
  else if (/Chrome\//.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua)) browser = 'Safari';
  else if (/node/i.test(ua)) browser = 'Node.js script';
  else if (/curl\//i.test(ua)) browser = 'curl';
  let os = 'Unknown OS';
  if (/Windows NT 10/.test(ua)) os = 'Windows 10/11';
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/.test(ua)) os = 'iOS';
  else if (/Mac OS X|Macintosh/.test(ua)) os = 'macOS';
  else if (/Linux/.test(ua)) os = 'Linux';
  return `${browser} on ${os}`;
}

const PASSWORD_CHECKS = (password: string) => [
  { label: 'At least 10 characters', ok: password.length >= 10 },
  { label: 'Mixes letters with numbers or symbols', ok: password.length > 0 && /[A-Za-z]/.test(password) && /[^A-Za-z]/.test(password) },
];

interface ActivityPresentation {
  label: string;
  icon: ReactNode;
  tone: Tone;
  detail: (entry: ActivityEntry) => string | null;
}

function metaString(entry: ActivityEntry, key: string): string | null {
  const value = entry.metadata?.[key];
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

const ACTIVITY: Record<string, ActivityPresentation> = {
  'auth.register': {
    label: 'Account created',
    icon: <UserPlus size={15} />,
    tone: 'accent',
    detail: () => 'Welcome to LobbyForge.',
  },
  'auth.login': { label: 'Signed in', icon: <LogIn size={15} />, tone: 'info', detail: () => null },
  'auth.session_revoked': { label: 'Session revoked', icon: <KeyRound size={15} />, tone: 'muted', detail: () => null },
  'auth.password_changed': {
    label: 'Password changed',
    icon: <ShieldCheck size={15} />,
    tone: 'ok',
    detail: () => 'Other sessions were signed out and this browser’s session was rotated.',
  },
  'host.pairing_code_created': {
    label: 'Pairing code created',
    icon: <KeyRound size={15} />,
    tone: 'muted',
    detail: (entry) => (metaString(entry, 'expiresAt') ? `Expired ${formatDateTime(metaString(entry, 'expiresAt'))}` : null),
  },
  'host.local_bootstrapped': { label: 'Local host connected', icon: <Laptop size={15} />, tone: 'info', detail: () => null },
  'host.paired': {
    label: 'Host paired',
    icon: <HardDrive size={15} />,
    tone: 'ok',
    detail: (entry) => [metaString(entry, 'platform'), metaString(entry, 'arch')].filter(Boolean).join(' ') || null,
  },
  'host.unpaired': { label: 'Host unpaired', icon: <HardDrive size={15} />, tone: 'muted', detail: () => null },
  'server.created': {
    label: 'Server created',
    icon: <ServerIcon size={15} />,
    tone: 'accent',
    detail: (entry) => [metaString(entry, 'versionLabel'), metaString(entry, 'mcVersion') ? `Minecraft ${metaString(entry, 'mcVersion')}` : null].filter(Boolean).join(' · ') || null,
  },
  'server.configured': {
    label: 'Server settings changed',
    icon: <Settings size={15} />,
    tone: 'info',
    detail: (entry) => {
      const bits = [metaString(entry, 'name')];
      const memory = metaString(entry, 'memoryMb');
      if (memory) bits.push(`${memory} MB RAM`);
      return bits.filter(Boolean).join(' · ') || null;
    },
  },
  'server.deleted': { label: 'Server deleted', icon: <Trash2 size={15} />, tone: 'muted', detail: (entry) => metaString(entry, 'name') },
  'server.start_requested': { label: 'Server start requested', icon: <Play size={15} />, tone: 'ok', detail: () => null },
  'server.stop_requested': { label: 'Server stop requested', icon: <Square size={14} />, tone: 'muted', detail: () => null },
  'server.restart_requested': { label: 'Server restart requested', icon: <RotateCw size={15} />, tone: 'info', detail: () => null },
  'server.command_sent': { label: 'Console command sent', icon: <Play size={15} />, tone: 'info', detail: () => null },
  'plugin.installed': {
    label: 'Plugin installed',
    icon: <Package size={15} />,
    tone: 'accent',
    detail: (entry) => [metaString(entry, 'slug'), metaString(entry, 'version')].filter(Boolean).join(' @ ') || null,
  },
  'plugin.updated': {
    label: 'Plugin updated',
    icon: <RefreshCw size={15} />,
    tone: 'info',
    detail: (entry) => [metaString(entry, 'slug'), metaString(entry, 'version')].filter(Boolean).join(' → ') || null,
  },
  'plugin.removed': { label: 'Plugin removed', icon: <Trash2 size={15} />, tone: 'muted', detail: (entry) => metaString(entry, 'slug') },
  'playit.setup_requested': { label: 'Playit.gg linking started', icon: <Globe size={15} />, tone: 'info', detail: () => null },
  'playit.disconnected': { label: 'Playit.gg disconnected', icon: <Globe size={15} />, tone: 'muted', detail: () => null },
};

function activityPresentation(entry: ActivityEntry): ActivityPresentation {
  return (
    ACTIVITY[entry.action] ?? {
      label: entry.action.replace(/[._]/g, ' ').replace(/^\w/, (char) => char.toUpperCase()),
      icon: <Activity size={15} />,
      tone: 'muted',
      detail: () => null,
    }
  );
}

export function AccountPage() {
  const { user, me, refresh, logout, applyMe } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const now = useNow(30_000);

  // Profile
  const [profileName, setProfileName] = useState(user?.name ?? '');
  const [profileError, setProfileError] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);

  // Password
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [savingPassword, setSavingPassword] = useState(false);

  // Sessions
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<SessionInfo | null>(null);
  const [revoking, setRevoking] = useState(false);

  // Activity
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [activityLoading, setActivityLoading] = useState(true);
  const [activityError, setActivityError] = useState<string | null>(null);

  // Sign out
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    if (user?.name) setProfileName(user.name);
  }, [user?.name]);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const data = await api.get<SessionsResponse>('/api/auth/sessions');
      setSessions(data.sessions);
      setSessionsError(null);
    } catch (error) {
      setSessionsError(errorMessage(error));
    } finally {
      setSessionsLoading(false);
    }
  }, []);

  const loadActivity = useCallback(async () => {
    setActivityLoading(true);
    try {
      const data = await api.get<{ activity: ActivityEntry[] }>('/api/account/activity');
      setActivity(data.activity);
      setActivityError(null);
    } catch (error) {
      setActivityError(errorMessage(error));
    } finally {
      setActivityLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
    void loadActivity();
  }, [loadSessions, loadActivity]);

  const pwChecks = useMemo(() => PASSWORD_CHECKS(newPassword), [newPassword]);

  if (!user) return null;

  const planName = user.plan === 'pro' ? 'Forge Pro' : user.plan === 'team' ? 'Forge Team' : 'Free';

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault();
    if (savingProfile) return;
    const trimmed = profileName.trim();
    if (!trimmed) {
      setProfileError('Display name is required.');
      return;
    }
    if (trimmed.length > 60) {
      setProfileError('Display name must be 60 characters or fewer.');
      return;
    }
    if (trimmed === user.name) {
      setProfileError('That is already your display name.');
      return;
    }
    setProfileError(null);
    setSavingProfile(true);
    try {
      const next = await api.patch<AccountResponse>('/api/account', { name: trimmed });
      applyMe(next);
      setProfileName(next.user?.name ?? trimmed);
      toast.success('Display name updated.');
    } catch (error) {
      setProfileError(errorMessage(error));
    } finally {
      setSavingProfile(false);
    }
  };

  const changePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (savingPassword) return;
    setPasswordError(null);
    if (!currentPassword) {
      setPasswordError('Enter your current password.');
      return;
    }
    if (newPassword.length < 10) {
      setPasswordError('Your new password must be at least 10 characters long.');
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordError('Choose a new password that is different from your current one.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('The two new passwords do not match.');
      return;
    }
    setSavingPassword(true);
    try {
      await api.post('/api/auth/change-password', { currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.success('Password changed. Other sessions were revoked and this browser’s session was rotated.');
      void loadSessions();
      void loadActivity();
    } catch (error) {
      setPasswordError(errorMessage(error));
    } finally {
      setSavingPassword(false);
    }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget || revoking) return;
    const target = revokeTarget;
    setRevoking(true);
    try {
      const result = await api.delete<{ ok: boolean; current: boolean }>(`/api/auth/sessions/${target.id}`);
      if (result.current) {
        toast.info('This session was revoked. Sign in again to continue.');
        setRevokeTarget(null);
        await refresh();
        navigate('/login', { replace: true });
        return;
      }
      setSessions((current) => current.filter((session) => session.id !== target.id));
      toast.success('Session revoked.');
      setRevokeTarget(null);
      void loadActivity();
    } catch (error) {
      toast.error(errorMessage(error));
      setRevokeTarget(null);
    } finally {
      setRevoking(false);
    }
  };

  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logout();
      toast.info('You have been signed out.');
      navigate('/');
    } catch {
      toast.error('Could not sign out. Please try again.');
    } finally {
      setSigningOut(false);
    }
  };

  const otherSessions = sessions.filter((session) => !session.current).length;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="page-eyebrow">Account</p>
          <h1>Your profile &amp; security</h1>
          <p className="page-sub">Manage how you appear, how you sign in and which browsers can reach your dashboard.</p>
        </div>
      </header>

      <section className="account-hero panel">
        <div className="account-avatar" aria-hidden="true">
          {initials(user.name)}
        </div>
        <div className="account-hero-text">
          <div className="account-hero-name-row">
            <h2>{user.name}</h2>
            <Badge tone="accent">{planName} plan</Badge>
            {user.role === 'admin' && <Badge tone="info">Administrator</Badge>}
          </div>
          <p className="account-hero-email">{user.email}</p>
          <p className="account-hero-meta">
            Member since {formatDateTime(user.createdAt)}
            {me?.usage ? ` · ${me.usage.servers} server${me.usage.servers === 1 ? '' : 's'} · ${me.usage.hosts} host${me.usage.hosts === 1 ? '' : 's'}` : ''}
          </p>
        </div>
        <div className="account-hero-actions">
          <Link to="/app/plans" className="btn btn-secondary btn-sm">
            View plans &amp; usage
          </Link>
        </div>
      </section>

      <div className="account-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Profile</h2>
              <p>Your name is shown in the dashboard and activity log.</p>
            </div>
            <UserRound size={19} aria-hidden="true" />
          </div>
          <form className="form-stack" onSubmit={saveProfile} noValidate>
            {profileError && (
              <div className="form-error" role="alert">
                <AlertCircle size={17} aria-hidden="true" />
                <span>{profileError}</span>
              </div>
            )}
            <Field label="Display name" htmlFor="acc-name" hint="1–60 characters.">
              <input
                id="acc-name"
                className="input"
                type="text"
                autoComplete="name"
                maxLength={60}
                value={profileName}
                onChange={(event) => {
                  setProfileName(event.target.value);
                  setProfileError(null);
                }}
                disabled={savingProfile}
              />
            </Field>
            <Field label="Email address" htmlFor="acc-email" hint="Email changes are not available in Phase 1. This is the address you sign in with.">
              <input id="acc-email" className="input" type="email" value={user.email} readOnly disabled />
            </Field>
            <div className="form-actions">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={savingProfile || profileName.trim() === user.name || profileName.trim().length === 0}
              >
                {savingProfile ? <Spinner size={15} /> : <Save size={15} aria-hidden="true" />}
                {savingProfile ? 'Saving…' : 'Save profile'}
              </button>
            </div>
          </form>
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Change password</h2>
              <p>Changing it signs out every other session and rotates this one.</p>
            </div>
            <KeyRound size={19} aria-hidden="true" />
          </div>
          <form className="form-stack" onSubmit={changePassword} noValidate>
            {passwordError && (
              <div className="form-error" role="alert">
                <AlertCircle size={17} aria-hidden="true" />
                <span>{passwordError}</span>
              </div>
            )}
            <Field label="Current password" htmlFor="acc-current">
              <div className="input-affix">
                <input
                  id="acc-current"
                  className="input"
                  type={showPasswords ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  disabled={savingPassword}
                />
                <button
                  type="button"
                  className="affix-btn"
                  onClick={() => setShowPasswords((value) => !value)}
                  aria-label={showPasswords ? 'Hide passwords' : 'Show passwords'}
                  tabIndex={-1}
                >
                  {showPasswords ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            </Field>
            <div className="form-grid-2">
              <Field label="New password" htmlFor="acc-new" hint="At least 10 characters.">
                <input
                  id="acc-new"
                  className="input"
                  type={showPasswords ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  disabled={savingPassword}
                />
              </Field>
              <Field label="Confirm new password" htmlFor="acc-confirm">
                <input
                  id="acc-confirm"
                  className="input"
                  type={showPasswords ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  disabled={savingPassword}
                />
              </Field>
            </div>
            <div className="pw-checks">
              {pwChecks.map((check) => (
                <span key={check.label} className={`pw-check${check.ok ? ' ok' : ''}`}>
                  <Check size={13} aria-hidden="true" /> {check.label}
                </span>
              ))}
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={savingPassword || !currentPassword || !newPassword || !confirmPassword}>
                {savingPassword ? <Spinner size={15} /> : <ShieldCheck size={15} aria-hidden="true" />}
                {savingPassword ? 'Updating…' : 'Update password'}
              </button>
            </div>
          </form>
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Active sessions</h2>
            <p>
              Every browser signed in to your account holds one opaque session. You currently have {sessions.length} active{' '}
              {sessions.length === 1 ? 'session' : 'sessions'}
              {otherSessions > 0 ? `, ${otherSessions} on other devices` : ''}.
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadSessions()} disabled={sessionsLoading}>
            {sessionsLoading ? <Spinner size={14} /> : <RefreshCw size={14} aria-hidden="true" />} Refresh
          </button>
        </div>

        {sessionsError && (
          <Notice
            tone="danger"
            title="Could not load sessions"
            action={
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadSessions()}>
                Try again
              </button>
            }
          >
            {sessionsError}
          </Notice>
        )}

        {sessionsLoading && sessions.length === 0 && !sessionsError ? (
          <div className="inline-loader">
            <Spinner size={20} /> Loading sessions…
          </div>
        ) : sessions.length === 0 && !sessionsError ? (
          <EmptyState icon={<KeyRound size={24} />} title="No active sessions found">
            Reload the page or sign in again.
          </EmptyState>
        ) : (
          <ul className="session-list">
            {sessions.map((session) => (
              <li key={session.id} className={`session-row${session.current ? ' session-current' : ''}`}>
                <span className="session-icon" aria-hidden="true">
                  {session.userAgent && /Mobi|Android|iPhone|iPad/i.test(session.userAgent) ? <Globe size={18} /> : <Laptop size={18} />}
                </span>
                <div className="session-info">
                  <div className="session-title-row">
                    <strong>{friendlyDevice(session.userAgent)}</strong>
                    {session.current && <Badge tone="ok">This device</Badge>}
                  </div>
                  <div className="session-meta">
                    <span>
                      <Clock size={12} aria-hidden="true" /> Last active {relativeTime(session.lastSeenAt, now)}
                    </span>
                    <span>Signed in {formatDateTime(session.createdAt)}</span>
                    <span>IP {session.ip ?? 'unknown'}</span>
                    <span>Expires {formatDateTime(session.expiresAt)}</span>
                  </div>
                  {session.userAgent && <p className="session-ua">{session.userAgent}</p>}
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm btn-danger-text"
                  onClick={() => setRevokeTarget(session)}
                  title={session.current ? 'Revoke this session and sign out of this browser' : 'Revoke this session'}
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Recent activity</h2>
            <p>The last 50 security-relevant actions on your account, newest first.</p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadActivity()} disabled={activityLoading}>
            {activityLoading ? <Spinner size={14} /> : <RefreshCw size={14} aria-hidden="true" />} Refresh
          </button>
        </div>

        {activityError && (
          <Notice
            tone="danger"
            title="Could not load activity"
            action={
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadActivity()}>
                Try again
              </button>
            }
          >
            {activityError}
          </Notice>
        )}

        {activityLoading && activity.length === 0 && !activityError ? (
          <div className="inline-loader">
            <Spinner size={20} /> Loading activity…
          </div>
        ) : activity.length === 0 && !activityError ? (
          <EmptyState icon={<Activity size={24} />} title="Nothing logged yet">
            Sign-ins, server changes, plugin installs and Playit requests will show up here.
          </EmptyState>
        ) : (
          <ol className="activity-list">
            {activity.map((entry) => {
              const presentation = activityPresentation(entry);
              const detail = presentation.detail(entry);
              return (
                <li key={entry.id} className="activity-row">
                  <span className={`activity-icon activity-icon-${presentation.tone}`} aria-hidden="true">
                    {presentation.icon}
                  </span>
                  <div className="activity-text">
                    <div className="activity-title-row">
                      <strong>{presentation.label}</strong>
                      {entry.targetType && <span className="tag tag-soft">{entry.targetType}</span>}
                    </div>
                    {detail && <p className="activity-detail">{detail}</p>}
                  </div>
                  <div className="activity-time">
                    <span title={formatDateTime(entry.createdAt)}>{relativeTime(entry.createdAt, now)}</span>
                    <small>{formatDateTime(entry.createdAt)}</small>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section className="panel panel-quiet account-signout">
        <div className="mini-info-row">
          <Info size={16} aria-hidden="true" />
          <span>
            LobbyForge never stores your plain password. Sessions use a random token kept in an HttpOnly cookie; the database only keeps its
            SHA-256 hash. Revoking a session takes effect immediately.
          </span>
        </div>
        <div className="account-signout-row">
          <div>
            <strong>Sign out on this browser</strong>
            <p>Your servers on your hosts keep running — signing out only ends this dashboard session.</p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => void signOut()} disabled={signingOut}>
            {signingOut ? <Spinner size={15} /> : <LogOut size={15} aria-hidden="true" />}
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </section>

      <ConfirmDialog
        open={revokeTarget !== null}
        title={revokeTarget?.current ? 'Revoke this session?' : 'Revoke this session?'}
        message={
          <>
            <p>
              <strong>{friendlyDevice(revokeTarget?.userAgent ?? null)}</strong> will be signed out immediately and will need to sign in
              again.
            </p>
            {revokeTarget?.current ? (
              <p className="muted">This is the session you are using right now — you will be returned to the sign-in page.</p>
            ) : (
              <p className="muted">Other sessions on this account are not affected.</p>
            )}
          </>
        }
        confirmLabel={revoking ? 'Revoking…' : revokeTarget?.current ? 'Revoke & sign out' : 'Revoke session'}
        tone="danger"
        busy={revoking}
        onConfirm={() => void confirmRevoke()}
        onCancel={() => {
          if (!revoking) setRevokeTarget(null);
        }}
      />
    </div>
  );
}
