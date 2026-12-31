import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  Cpu,
  Globe,
  HardDrive,
  Plus,
  RefreshCw,
  Server as ServerIcon,
  Users,
} from 'lucide-react';
import { matchPlayitTunnel } from '@lobbyforge/shared';
import { useAuth } from '../state/auth';
import { useLive } from '../state/live';
import { NewServerModal } from '../components/NewServerModal';
import { ServerCard } from '../components/ServerCard';
import { Badge, EmptyState, Notice, PageLoader, ProgressBar } from '../components/ui';
import { greeting, platformLabel, relativeTime, useNow } from '../lib/format';

export function OverviewPage() {
  const { user, me } = useAuth();
  const { servers, hosts, ready, ws, refreshAll, refreshHosts } = useLive();
  const [newOpen, setNewOpen] = useState(false);
  const now = useNow(5000);

  const hostMap = useMemo(() => new Map(hosts.map((host) => [host.id, host])), [hosts]);
  const stats = useMemo(() => {
    const running = servers.filter((server) => server.status === 'running');
    const onlineHosts = hosts.filter((host) => host.status === 'online');
    const publicServers = servers.filter((server) => matchPlayitTunnel(server, hostMap.get(server.hostId)).active);
    return {
      running: running.length,
      total: servers.length,
      players: running.reduce((sum, server) => sum + server.playersOnline, 0),
      onlineHosts: onlineHosts.length,
      publicServers: publicServers.length,
    };
  }, [servers, hosts, hostMap]);

  const limits = me?.limits;
  const serversUsed = servers.length;
  const hostsUsed = hosts.length;
  const sortedServers = useMemo(
    () =>
      [...servers].sort((a, b) => {
        const rank = (status: string) => (status === 'running' ? 0 : status === 'installing' || status === 'starting' ? 1 : status === 'error' ? 2 : 3);
        return rank(a.status) - rank(b.status) || a.name.localeCompare(b.name);
      }),
    [servers],
  );

  if (!user) return null;
  const firstName = user.name.split(/\s+/)[0] ?? user.name;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="page-eyebrow">{greeting(new Date(now))}, {firstName}</p>
          <h1>Your control room</h1>
          <p className="page-sub">Everything here is reported live by your hosts and the LobbyForge API.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-primary" onClick={() => setNewOpen(true)}>
            <Plus size={17} aria-hidden="true" /> New server
          </button>
        </div>
      </header>

      {ws === 'offline' && (
        <Notice
          tone="warn"
          title="Live connection to the API was lost"
          action={
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                void refreshAll().catch(() => undefined);
                void refreshHosts().catch(() => undefined);
              }}
            >
              <RefreshCw size={14} aria-hidden="true" /> Refresh
            </button>
          }
        >
          The dashboard is reconnecting automatically. Anything shown below may be a little stale until it does.
        </Notice>
      )}

      {!ready && servers.length === 0 && hosts.length === 0 ? (
        <PageLoader label="Loading your workspace…" />
      ) : (
        <>
          <section className="stat-grid" aria-label="Workspace summary">
            <div className="stat-card">
              <div className="stat-icon stat-icon-accent" aria-hidden="true">
                <Activity size={19} />
              </div>
              <div className="stat-body">
                <span className="stat-label">Servers running</span>
                <span className="stat-value">
                  {stats.running}
                  <small> / {stats.total}</small>
                </span>
                <span className="stat-hint">{stats.total === 0 ? 'No servers yet' : `${stats.total - stats.running} not running`}</span>
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-icon stat-icon-ok" aria-hidden="true">
                <Users size={19} />
              </div>
              <div className="stat-body">
                <span className="stat-label">Players online</span>
                <span className="stat-value">{stats.players}</span>
                <span className="stat-hint">Across running servers</span>
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-icon stat-icon-info" aria-hidden="true">
                <HardDrive size={19} />
              </div>
              <div className="stat-body">
                <span className="stat-label">Hosts online</span>
                <span className="stat-value">
                  {stats.onlineHosts}
                  <small> / {hosts.length}</small>
                </span>
                <span className="stat-hint">Agents connected to the API</span>
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-icon stat-icon-violet" aria-hidden="true">
                <Globe size={19} />
              </div>
              <div className="stat-body">
                <span className="stat-label">Public tunnels active</span>
                <span className="stat-value">{stats.publicServers}</span>
                <span className="stat-hint">
                  {servers.length === 0 ? 'No servers to publish' : 'Servers with a live Playit tunnel'}
                </span>
              </div>
            </div>
          </section>

          <section className="overview-grid">
            <div className="panel">
              <div className="panel-head">
                <div>
                  <h2>Your servers</h2>
                  <p>Start, stop and watch every server from here.</p>
                </div>
                {servers.length > 0 && (
                  <Link to="/app/servers" className="btn btn-ghost btn-sm">
                    View all <ArrowRight size={15} aria-hidden="true" />
                  </Link>
                )}
              </div>
              {servers.length === 0 ? (
                <EmptyState
                  icon={<ServerIcon size={26} />}
                  title="No servers yet"
                  action={
                    <button type="button" className="btn btn-primary" onClick={() => setNewOpen(true)}>
                      <Plus size={16} aria-hidden="true" /> Forge your first server
                    </button>
                  }
                >
                  Pick Paper or Vanilla, choose a version, and LobbyForge will install it on your host. It takes a couple of minutes and
                  everything is real.
                </EmptyState>
              ) : (
                <div className="server-grid">
                  {sortedServers.map((server) => (
                    <ServerCard key={server.id} server={server} host={hostMap.get(server.hostId) ?? null} />
                  ))}
                </div>
              )}
            </div>

            <aside className="overview-side">
              <div className="panel">
                <div className="panel-head">
                  <div>
                    <h2>Plan usage</h2>
                    <p>Limits are enforced by the API right now.</p>
                  </div>
                  <Badge tone="accent">{me?.user?.plan === 'pro' ? 'Forge Pro' : me?.user?.plan === 'team' ? 'Forge Team' : 'Free'}</Badge>
                </div>
                {limits ? (
                  <div className="usage-list">
                    <div className="usage-row">
                      <div className="usage-row-head">
                        <span>Servers</span>
                        <strong>
                          {serversUsed} / {limits.servers}
                        </strong>
                      </div>
                      <ProgressBar value={(serversUsed / limits.servers) * 100} tone={serversUsed >= limits.servers ? 'danger' : 'accent'} />
                    </div>
                    <div className="usage-row">
                      <div className="usage-row-head">
                        <span>Hosts</span>
                        <strong>
                          {hostsUsed} / {limits.hosts}
                        </strong>
                      </div>
                      <ProgressBar value={(hostsUsed / limits.hosts) * 100} tone={hostsUsed >= limits.hosts ? 'danger' : 'accent'} />
                    </div>
                    <div className="usage-facts">
                      <span>Up to {limits.maxMemoryMb} MB RAM per server</span>
                      <span>Up to {limits.pluginsPerServer} plugins per server</span>
                    </div>
                  </div>
                ) : (
                  <p className="muted">Plan limits will appear once your account finishes loading.</p>
                )}
                <Link to="/app/plans" className="btn btn-secondary btn-sm btn-block">
                  Compare plans
                </Link>
              </div>

              <div className="panel">
                <div className="panel-head">
                  <div>
                    <h2>Hosts</h2>
                    <p>The machines that actually run your servers.</p>
                  </div>
                  <Link to="/app/hosts" className="btn btn-ghost btn-sm">
                    Manage <ArrowRight size={15} aria-hidden="true" />
                  </Link>
                </div>
                {hosts.length === 0 ? (
                  <p className="muted">No hosts have registered yet. The local agent connects automatically when the API starts it.</p>
                ) : (
                  <ul className="host-mini-list">
                    {hosts.map((host) => (
                      <li key={host.id} className="host-mini">
                        <div className="host-mini-icon" aria-hidden="true">
                          {host.isLocal ? <Cpu size={17} /> : <HardDrive size={17} />}
                        </div>
                        <div className="host-mini-text">
                          <strong>
                            {host.name} {host.isLocal && <span className="tag">This PC</span>}
                          </strong>
                          <small>
                            {platformLabel(host.platform)} {host.arch ?? ''} ·{' '}
                            {host.status === 'online'
                              ? `seen ${relativeTime(host.lastSeenAt, now)}`
                              : `offline since ${relativeTime(host.lastSeenAt, now)}`}
                          </small>
                        </div>
                        <Badge tone={host.status === 'online' ? 'ok' : 'muted'} pulse={host.status === 'online'}>
                          {host.status === 'online' ? 'Online' : 'Offline'}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </aside>
          </section>
        </>
      )}

      <NewServerModal open={newOpen} onClose={() => setNewOpen(false)} />
    </div>
  );
}
