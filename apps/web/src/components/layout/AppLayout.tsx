import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowUpCircle,
  CreditCard,
  HardDrive,
  LayoutDashboard,
  LogOut,
  Menu,
  Radio,
  RefreshCw,
  Server,
  UserRound,
  X,
} from 'lucide-react';
import { Logo } from '../Logo';
import { api, errorMessage } from '../../api';
import { useAuth } from '../../state/auth';
import { useLive } from '../../state/live';
import { useToast } from '../../state/toast';
import { getPlan, type UpdateStatus } from '@lobbyforge/shared';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
}

export function AppLayout() {
  const { user, logout } = useAuth();
  const { servers, hosts, ws } = useLive();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [applyingUpdate, setApplyingUpdate] = useState(false);

  // Close the mobile drawer whenever the route changes.
  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  // Poll update status so the sidebar can show and trigger app updates.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const load = () => {
      api
        .get<{ update: UpdateStatus }>('/api/update/status')
        .then((result) => {
          if (!cancelled) setUpdate(result.update);
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [user]);

  if (!user) return null;

  const applyUpdate = async () => {
    setApplyingUpdate(true);
    try {
      const result = await api.post<{ update: UpdateStatus }>('/api/update/apply');
      setUpdate(result.update);
      toast.info('LobbyForge is updating. The page reconnects automatically when it is ready.');
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setApplyingUpdate(false);
    }
  };
  const plan = getPlan(user.plan);
  const onlineHosts = hosts.filter((host) => host.status === 'online').length;
  const runningServers = servers.filter((server) => server.status === 'running').length;

  const onLogout = async () => {
    try {
      await logout();
      toast.info('You have been signed out.');
      navigate('/');
    } catch {
      toast.error('Could not sign out. Please try again.');
    }
  };

  const navClass = ({ isActive }: { isActive: boolean }) => `side-link${isActive ? ' active' : ''}`;

  return (
    <div className="app-shell">
      {drawerOpen && <div className="side-scrim" onClick={() => setDrawerOpen(false)} aria-hidden="true" />}
      <aside className={`sidebar${drawerOpen ? ' open' : ''}`}>
        <div className="side-head">
          <NavLink to="/app" className="side-brand" aria-label="LobbyForge dashboard">
            <Logo size="sm" />
          </NavLink>
          <button
            type="button"
            className="btn btn-ghost btn-icon side-close"
            onClick={() => setDrawerOpen(false)}
            aria-label="Close navigation"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="side-nav" aria-label="Dashboard navigation">
          <div className="side-label">Workspace</div>
          <NavLink to="/app" end className={navClass}>
            <LayoutDashboard size={18} aria-hidden="true" />
            <span>Overview</span>
          </NavLink>
          <NavLink to="/app/servers" className={navClass}>
            <Server size={18} aria-hidden="true" />
            <span>Servers</span>
            {servers.length > 0 && <span className="side-count">{runningServers > 0 ? `${runningServers}/${servers.length}` : servers.length}</span>}
          </NavLink>
          <NavLink to="/app/hosts" className={navClass}>
            <HardDrive size={18} aria-hidden="true" />
            <span>Hosts</span>
            <span className={`side-dot ${onlineHosts > 0 ? 'on' : ''}`} title={`${onlineHosts} of ${hosts.length} hosts online`} />
          </NavLink>

          <div className="side-label">Account</div>
          <NavLink to="/app/plans" className={navClass}>
            <CreditCard size={18} aria-hidden="true" />
            <span>Plans</span>
            <span className="side-plan">{plan.name}</span>
          </NavLink>
          <NavLink to="/app/account" className={navClass}>
            <UserRound size={18} aria-hidden="true" />
            <span>Account</span>
          </NavLink>
        </nav>

        <div className="side-foot">
          {update && (update.phase === 'updating' || update.updateAvailable) && (
            <div className={`update-pill${update.phase === 'updating' ? ' busy' : ''}`}>
              {update.phase === 'updating' ? <RefreshCw size={14} aria-hidden="true" /> : <ArrowUpCircle size={14} aria-hidden="true" />}
              {update.phase === 'updating' ? (
                <span>Updating LobbyForge…</span>
              ) : (
                <>
                  <span>Update {update.latestVersion ?? ''} ready</span>
                  {update.autoUpdate ? (
                    <span className="update-note">auto</span>
                  ) : (
                    <button type="button" className="update-btn" disabled={applyingUpdate} onClick={() => void applyUpdate()}>
                      {applyingUpdate ? '…' : 'Install'}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          <div className={`live-pill live-${ws}`} title="Dashboard live updates from the API">
            <Radio size={14} aria-hidden="true" />
            <span>{ws === 'live' ? 'Live updates' : ws === 'connecting' ? 'Connecting…' : 'Reconnecting…'}</span>
          </div>
          <div className="side-user">
            <div className="avatar" aria-hidden="true">
              {initials(user.name)}
            </div>
            <div className="side-user-text">
              <div className="side-user-name" title={user.name}>
                {user.name}
              </div>
              <div className="side-user-meta">{plan.name} plan</div>
            </div>
            <button type="button" className="btn btn-ghost btn-icon" onClick={() => void onLogout()} title="Sign out" aria-label="Sign out">
              <LogOut size={17} />
            </button>
          </div>
        </div>
      </aside>

      <div className="app-body">
        <header className="mobile-bar">
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open navigation"
          >
            <Menu size={20} />
          </button>
          <Logo size="sm" />
          <span className={`mobile-live live-${ws}`} title={`Live updates: ${ws}`}>
            <Radio size={15} aria-hidden="true" />
          </span>
        </header>
        <main className="app-main">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
