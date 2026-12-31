import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  Globe,
  HardDrive,
  Info,
  Link2,
  Laptop,
  MemoryStick,
  Network,
  Plus,
  Radio,
  RefreshCw,
  Server as ServerIcon,
  ShieldCheck,
  TriangleAlert,
  Unlink,
  UserPlus,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  MCTOOLS,
  destinationPort,
  type Host,
  type PlayitState,
  type PlayitStatus,
  type Server,
} from '@lobbyforge/shared';
import { api, errorMessage } from '../api';
import { useLive } from '../state/live';
import { useToast } from '../state/toast';
import { PlayitClaimModal } from '../components/hosts/PlayitClaimModal';
import { PairHostModal } from '../components/hosts/PairHostModal';
import { Badge, ConfirmDialog, EmptyState, Notice, PageLoader, Spinner, StatusBadge, type Tone } from '../components/ui';
import { formatBytes, formatDateTime, platformLabel, relativeTime, useNow } from '../lib/format';

const PLAYIT_STATUS: Record<PlayitStatus, { label: string; tone: Tone }> = {
  not_installed: { label: 'Not installed', tone: 'muted' },
  stopped: { label: 'Stopped', tone: 'muted' },
  starting: { label: 'Starting', tone: 'busy' },
  waiting_for_secret: { label: 'Not linked', tone: 'muted' },
  claiming: { label: 'Linking…', tone: 'busy' },
  running: { label: 'Linked & running', tone: 'ok' },
  stopping: { label: 'Stopping', tone: 'busy' },
  error: { label: 'Error', tone: 'danger' },
};

function playitBadge(playit: PlayitState | null | undefined): { label: string; tone: Tone } {
  if (!playit) return { label: 'Unknown', tone: 'muted' };
  return PLAYIT_STATUS[playit.status] ?? { label: playit.status, tone: 'muted' };
}

function HostFact({ icon, label, value }: { icon: React.ReactNode; label: string; value: React.ReactNode }) {
  return (
    <div className="host-fact">
      <span className="host-fact-icon" aria-hidden="true">
        {icon}
      </span>
      <div>
        <span className="host-fact-label">{label}</span>
        <span className="host-fact-value">{value}</span>
      </div>
    </div>
  );
}

function PlayitTunnelList({ host, servers }: { host: Host; servers: Server[] }) {
  const playit = host.playit;
  if (playit.tunnels.length === 0 && playit.pendingTunnels.length === 0) {
    return (
      <div className="host-tunnels-empty">
        <Info size={15} aria-hidden="true" />
        <div>
          <strong>No tunnels reported yet</strong>
          <p>
            {playit.status === 'running'
              ? 'Create a Minecraft Java tunnel in your Playit.gg dashboard and set its local port to the port of the server you want to share. It appears here and on that server’s Access tab automatically.'
              : 'Tunnels for your Playit account appear here once this host is linked.'}
          </p>
          <a href={MCTOOLS.playitTunnelsUrl} target="_blank" rel="noreferrer noopener" className="btn btn-secondary btn-sm">
            Open Playit.gg tunnels <ExternalLink size={13} aria-hidden="true" />
          </a>
        </div>
      </div>
    );
  }
  return (
    <ul className="host-tunnel-list">
      {playit.tunnels.map((tunnel) => {
        const port = destinationPort(tunnel.destination);
        const served = port !== null ? servers.filter((server) => server.port === port) : [];
        return (
          <li key={tunnel.id} className={`host-tunnel-row${tunnel.isDisabled ? ' disabled' : ''}`}>
            <div className="host-tunnel-main">
              <code>{tunnel.displayAddress || 'No public address assigned'}</code>
              <Badge tone={tunnel.isDisabled ? 'muted' : 'ok'}>{tunnel.isDisabled ? (tunnel.disabledReason ?? 'Disabled') : 'Enabled'}</Badge>
            </div>
            <div className="host-tunnel-meta">
              <span>
                forwards to <code>{tunnel.destination}</code>
              </span>
              {served.length > 0 ? (
                served.map((server) => (
                  <Link key={server.id} to={`/app/servers/${server.id}?tab=access`} className="host-tunnel-link">
                    {server.name} <ArrowUpRight size={12} aria-hidden="true" />
                  </Link>
                ))
              ) : (
                <span className="host-tunnel-unmatched">No server on this host uses port {port ?? '—'}</span>
              )}
            </div>
          </li>
        );
      })}
      {playit.pendingTunnels.map((tunnel) => (
        <li key={tunnel.id} className="host-tunnel-row pending">
          <div className="host-tunnel-main">
            <code>{tunnel.id}</code>
            <Badge tone="busy">Pending</Badge>
          </div>
          <div className="host-tunnel-meta">
            <span>{tunnel.statusMsg}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function HostsPage() {
  const { hosts, servers, ready, refreshAll } = useLive();
  const toast = useToast();
  const now = useNow(5000);
  const [pairOpen, setPairOpen] = useState(false);
  const [claimHostId, setClaimHostId] = useState<string | null>(null);
  const [unlinkTarget, setUnlinkTarget] = useState<Host | null>(null);
  const [unlinking, setUnlinking] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<Host | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const claimHost = useMemo(
    () => (claimHostId ? hosts.find((host) => host.id === claimHostId) ?? null : null),
    [claimHostId, hosts],
  );
  const onlineCount = hosts.filter((host) => host.status === 'online').length;

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refreshAll();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setRefreshing(false);
    }
  };

  const confirmUnlink = async () => {
    if (!unlinkTarget || unlinking) return;
    const target = unlinkTarget;
    setUnlinking(true);
    try {
      await api.delete(`/api/hosts/${target.id}`);
      await refreshAll();
      toast.success(`Unpaired “${target.name}”. Its agent was told to stop and its credential is no longer accepted.`);
      setUnlinkTarget(null);
    } catch (error) {
      toast.error(errorMessage(error));
      setUnlinkTarget(null);
    } finally {
      setUnlinking(false);
    }
  };

  const confirmDisconnect = async () => {
    if (!disconnectTarget || disconnecting) return;
    const target = disconnectTarget;
    setDisconnecting(true);
    try {
      await api.post(`/api/hosts/${target.id}/playit/disconnect`, {});
      await refreshAll();
      toast.success(`Disconnected Playit.gg from “${target.name}”. The saved Playit secret was removed from that host.`);
      setDisconnectTarget(null);
    } catch (error) {
      toast.error(errorMessage(error));
      setDisconnectTarget(null);
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="page-eyebrow">Hosts</p>
          <h1>The machines behind your servers</h1>
          <p className="page-sub">
            Every Minecraft server runs on one of these hosts through the LobbyForge agent. Game traffic never passes through the LobbyForge
            cloud.
          </p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={() => void refresh()} disabled={refreshing}>
            {refreshing ? <Spinner size={15} /> : <RefreshCw size={15} aria-hidden="true" />}
            Refresh
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setPairOpen(true)}>
            <Plus size={17} aria-hidden="true" /> Pair a host
          </button>
        </div>
      </header>

      <div className="host-summary-row">
        <div className="host-summary-pill">
          <span className="summary-dot on" aria-hidden="true" />
          <strong>{onlineCount}</strong> of {hosts.length} {hosts.length === 1 ? 'host' : 'hosts'} online
        </div>
        <div className="host-summary-pill">
          <Laptop size={15} aria-hidden="true" />
          The built-in host is this PC and runs the bundled local agent.
        </div>
        <div className="host-summary-pill">
          <Radio size={15} aria-hidden="true" />
          Playit.gg links per host and serves every server on it.
        </div>
      </div>

      {!ready && hosts.length === 0 ? (
        <PageLoader label="Loading hosts…" />
      ) : hosts.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={<HardDrive size={26} />}
            title="No hosts connected yet"
            action={
              <button type="button" className="btn btn-primary" onClick={() => setPairOpen(true)}>
                <UserPlus size={16} aria-hidden="true" /> Pair a host
              </button>
            }
          >
            The bundled local agent connects automatically on this PC. If it hasn’t appeared yet, check the API/agent process. You can also
            pair another Windows, Linux or macOS machine with a one-time code.
          </EmptyState>
        </div>
      ) : (
        <div className="host-list">
          {hosts.map((host) => {
            const playit = host.playit;
            const badge = playitBadge(playit);
            const online = host.status === 'online';
            const linked = playit.status === 'running';
            const waiting = playit.claimStatus === 'waiting' && Boolean(playit.claimUrl);
            const hostServers = servers.filter((server) => server.hostId === host.id);
            const info = host.info;
            const java = info?.java;
            const platform = host.platform ?? info?.platform ?? null;
            const arch = host.arch ?? info?.arch ?? null;
            const agentVersion = host.agentVersion ?? info?.agentVersion ?? null;

            const primaryPlayitLabel = waiting
              ? 'Continue linking'
              : !playit.installed
                ? 'Install & connect Playit.gg'
                : 'Connect Playit.gg';

            return (
              <article key={host.id} className={`host-card${online ? '' : ' host-card-offline'}`}>
                <header className="host-card-head">
                  <div className="host-identity">
                    <span className={`host-icon${online ? ' on' : ''}`} aria-hidden="true">
                      {host.isLocal ? <Laptop size={22} /> : <HardDrive size={22} />}
                    </span>
                    <div className="host-identity-text">
                      <div className="host-name-row">
                        <h2>{host.name}</h2>
                        {host.isLocal && (
                          <span className="tag tag-accent">
                            <ShieldCheck size={12} aria-hidden="true" /> Built-in local host
                          </span>
                        )}
                        {!host.isLocal && <span className="tag">Remote host</span>}
                        {host.isLocal && host.userId === null && <span className="tag">Waiting for first account</span>}
                      </div>
                      <div className="host-sub">
                        <span>
                          {platformLabel(platform)} {arch ?? ''}
                        </span>
                        <span className="dot-sep">·</span>
                        <span>{info?.hostname ?? 'hostname not reported yet'}</span>
                        <span className="dot-sep">·</span>
                        <span>
                          {online ? `last seen ${relativeTime(host.lastSeenAt, now)}` : `offline since ${relativeTime(host.lastSeenAt, now)}`}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="host-head-right">
                    <Badge tone={online ? 'ok' : 'muted'} pulse={online}>
                      {online ? 'Agent online' : 'Agent offline'}
                    </Badge>
                    {!host.isLocal && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm btn-danger-text"
                        disabled={host.serverCount > 0}
                        title={
                          host.serverCount > 0
                            ? `Delete the ${host.serverCount} server${host.serverCount === 1 ? '' : 's'} on this host before unpairing it`
                            : 'Unpair this host and stop its agent'
                        }
                        onClick={() => setUnlinkTarget(host)}
                      >
                        <Unlink size={15} aria-hidden="true" /> Unpair
                      </button>
                    )}
                  </div>
                </header>

                {!online && (
                  <div className="host-offline-note">
                    <WifiOff size={15} aria-hidden="true" />
                    <span>
                      {host.isLocal
                        ? 'The local agent is not connected. Start LobbyForge (or the bundled agent) on this PC so it can reconnect.'
                        : `The agent on “${host.name}” is not connected. Start it on that machine. Servers and tunnels on this host stay offline until it returns.`}
                    </span>
                  </div>
                )}

                <div className="host-facts">
                  <HostFact
                    icon={<Cpu size={16} />}
                    label="Java runtime"
                    value={
                      java?.available ? (
                        `Java ${java.version ?? java.major}`
                      ) : (
                        <span className="text-warn">Not detected{java?.error ? ' — install Java 21+ (Temurin)' : ''}</span>
                      )
                    }
                  />
                  <HostFact
                    icon={<MemoryStick size={16} />}
                    label="Hardware"
                    value={
                      info
                        ? `${info.cpuCount ?? '?'} CPU threads · ${info.totalMemoryBytes ? `${(info.totalMemoryBytes / 1_073_741_824).toFixed(1)} GB RAM` : 'RAM unknown'}`
                        : 'Waiting for host info'
                    }
                  />
                  <HostFact icon={<ServerIcon size={16} />} label="Servers on this host" value={`${hostServers.length}`} />
                  <HostFact icon={<ShieldCheck size={16} />} label="Agent version" value={agentVersion ? `v${agentVersion}` : '—'} />
                  <HostFact
                    icon={<Clock size={16} />}
                    label={host.pairedAt ? 'Paired' : 'Registered'}
                    value={formatDateTime(host.pairedAt ?? host.createdAt)}
                  />
                  <HostFact
                    icon={<HardDrive size={16} />}
                    label="Host data folder"
                    value={<span className="mono-wrap">{info?.agentDataDir ?? 'reported when online'}</span>}
                  />
                </div>

                {hostServers.length > 0 && (
                  <div className="host-servers">
                    <span className="host-servers-label">Servers</span>
                    <div className="host-server-chips">
                      {hostServers.map((server) => (
                        <Link key={server.id} to={`/app/servers/${server.id}`} className={`host-server-chip chip-${server.status}`}>
                          <strong>{server.name}</strong>
                          <span>{server.versionLabel}</span>
                          <StatusBadge status={server.status} />
                        </Link>
                      ))}
                    </div>
                  </div>
                )}

                <section className={`host-playit${linked ? ' host-playit-linked' : ''}`}>
                  <div className="host-playit-head">
                    <div className="host-playit-title">
                      <span className={`host-playit-icon${linked ? ' on' : ''}`} aria-hidden="true">
                        <Globe size={18} />
                      </span>
                      <div>
                        <div className="host-playit-name-row">
                          <h3>Playit.gg tunnel agent</h3>
                          <Badge tone={badge.tone} pulse={badge.tone === 'busy'}>
                            {badge.label}
                          </Badge>
                          {playit.claimStatus === 'waiting' && playit.status !== 'running' && <Badge tone="busy">Waiting for approval</Badge>}
                        </div>
                        <p className="host-playit-sub">
                          {linked
                            ? 'The official Playit daemon is connected to your Playit account on this host.'
                            : 'Links the Playit daemon on this host to your own Playit.gg account. LobbyForge never asks for your Playit password.'}
                        </p>
                      </div>
                    </div>
                    <div className="host-playit-actions">
                      {linked || waiting ? (
                        <>
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setClaimHostId(host.id)}>
                            {waiting ? <Clock size={15} aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />}
                            {waiting ? 'Continue linking' : 'Playit details'}
                          </button>
                          {linked && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm btn-danger-text"
                              disabled={!online}
                              onClick={() => setDisconnectTarget(host)}
                              title={!online ? 'The host agent must be online to disconnect Playit' : 'Remove the stored Playit secret and stop the daemon'}
                            >
                              <Unlink size={15} aria-hidden="true" /> Disconnect
                            </button>
                          )}
                          {waiting && online && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm btn-danger-text"
                              onClick={() => setClaimHostId(host.id)}
                              title="Cancel or regenerate the claim link in the linking dialog"
                            >
                              <TriangleAlert size={15} aria-hidden="true" /> Manage link
                            </button>
                          )}
                        </>
                      ) : null}
                      {!linked && !waiting && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={!online || playit.status === 'starting' || playit.status === 'claiming' || playit.status === 'stopping'}
                          onClick={() => setClaimHostId(host.id)}
                          title={!online ? 'The host agent must be online to link Playit.gg' : undefined}
                        >
                          {playit.status === 'starting' || playit.status === 'claiming' || playit.status === 'stopping' ? (
                            <Spinner size={15} />
                          ) : (
                            <Link2 size={15} aria-hidden="true" />
                          )}
                          {playit.status === 'starting' || playit.status === 'claiming' ? 'Playit is starting…' : primaryPlayitLabel}
                        </button>
                      )}
                    </div>
                  </div>

                  {!online && (
                    <p className="host-playit-offline-note">
                      <WifiOff size={14} aria-hidden="true" /> Playit state shown here is the last value reported before the agent went offline.
                    </p>
                  )}

                  {playit.claimStatus === 'waiting' && playit.claimUrl && (
                    <Notice
                      tone="info"
                      title="Playit.gg linking is waiting for you"
                      action={
                        online ? (
                          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setClaimHostId(host.id)}>
                            Open dialog
                          </button>
                        ) : undefined
                      }
                    >
                      Approve the host in your Playit.gg account before <strong>{playit.claimExpiresAt ? formatDateTime(playit.claimExpiresAt) : 'the link expires'}</strong>.
                    </Notice>
                  )}

                  {playit.claimStatus === 'error' && (
                    <Notice tone="danger" title="Playit linking failed">
                      {playit.claimError ?? playit.message ?? 'The host agent could not create a claim link. Try again.'}
                    </Notice>
                  )}

                  {playit.status !== 'running' && playit.claimStatus !== 'waiting' && playit.claimStatus !== 'error' && playit.message && (
                    <Notice tone={playit.status === 'stopped' || playit.status === 'waiting_for_secret' ? 'info' : 'warn'}>{playit.message}</Notice>
                  )}

                  {playit.notices.length > 0 && (
                    <div className="host-playit-notices">
                      {playit.notices.map((notice, index) => (
                        <Notice
                          key={`${notice.priority}-${index}`}
                          tone={/error|critical|warning|warn/i.test(notice.priority) ? 'warn' : 'info'}
                          title={notice.priority ? `Playit notice · ${notice.priority}` : 'Playit notice'}
                          action={
                            notice.resolveLink ? (
                              <a href={notice.resolveLink} target="_blank" rel="noreferrer noopener" className="btn btn-secondary btn-sm">
                                Resolve <ExternalLink size={13} aria-hidden="true" />
                              </a>
                            ) : undefined
                          }
                        >
                          {notice.message}
                        </Notice>
                      ))}
                    </div>
                  )}

                  {playit.installed && (linked || playit.tunnels.length > 0 || playit.pendingTunnels.length > 0) && (
                    <>
                      <dl className="host-playit-stats">
                        <div>
                          <dt>Daemon</dt>
                          <dd>{playit.binaryVersion ?? playit.version ?? 'installed'}</dd>
                        </div>
                        <div>
                          <dt>Account</dt>
                          <dd>{playit.accountStatus ? playit.accountStatus.replaceAll('_', ' ') : '—'}</dd>
                        </div>
                        <div>
                          <dt>Traffic</dt>
                          <dd>
                            {formatBytes(playit.bytesIn)} in · {formatBytes(playit.bytesOut)} out
                          </dd>
                        </div>
                        <div>
                          <dt>Connections</dt>
                          <dd>
                            {playit.activeTcp} TCP · {playit.activeUdp} UDP
                          </dd>
                        </div>
                      </dl>
                      <PlayitTunnelList host={host} servers={servers} />
                      <div className="host-playit-foot">
                        <span>
                          <CheckCircle2 size={14} aria-hidden="true" /> Tunnel and server states are kept separate. A tunnel only gives a server a public
                          address when the server is running too.
                        </span>
                        <a href={MCTOOLS.playitTunnelsUrl} target="_blank" rel="noreferrer noopener">
                          Manage tunnels on Playit.gg <ExternalLink size={12} aria-hidden="true" />
                        </a>
                      </div>
                    </>
                  )}

                  {playit.installed && !linked && playit.tunnels.length === 0 && playit.pendingTunnels.length === 0 && (
                    <div className="host-playit-strip">
                      <div>
                        <span className="strip-label">Daemon</span>
                        <span>{playit.installed ? (playit.binaryVersion ?? playit.version ?? 'installed') : 'not installed'}</span>
                      </div>
                      <div>
                        <span className="strip-label">Account</span>
                        <span>{playit.accountStatus ? playit.accountStatus.replaceAll('_', ' ') : 'not linked'}</span>
                      </div>
                      <div>
                        <span className="strip-label">Tunnels</span>
                        <span>Shown after linking</span>
                      </div>
                      <p>
                        <Info size={14} aria-hidden="true" /> Binary version {playit.binaryVersion ?? playit.version ?? 'unknown'}
                        {playit.installed ? ' is installed in the agent data folder on this host.' : ''} No account password is ever requested or stored.
                      </p>
                    </div>
                  )}

                  {!playit.installed && (
                    <div className="host-playit-strip">
                      <p>
                        <Info size={14} aria-hidden="true" /> On Windows the agent downloads the official signed Playit binaries (v2.1.1) from
                        GitHub releases and verifies their SHA-256 hashes before running them. Pairing happens through a one-time claim link on
                        playit.gg.
                      </p>
                    </div>
                  )}
                </section>

                <footer className="host-card-foot">
                  <span>
                    <ShieldCheck size={14} aria-hidden="true" />{' '}
                    {host.isLocal
                      ? 'This host is managed by the LobbyForge installation on this PC and cannot be unpaired.'
                      : 'Host credentials are stored encrypted on the host (Windows DPAPI) and only a hash is kept by the API.'}
                  </span>
                  {host.isLocal && (
                    <span className="host-foot-right">
                      <AlertTriangle size={13} aria-hidden="true" /> Keep this PC awake and the agent running while players connect.
                    </span>
                  )}
                </footer>
              </article>
            );
          })}
        </div>
      )}

      <div className="host-help-grid">
        <div className="info-tile">
          <span className="info-tile-icon" aria-hidden="true">
            <Network size={18} />
          </span>
          <h3>One agent per machine</h3>
          <p>
            The host agent owns server files, Java processes and the Playit daemon on its machine. The API only sends typed operations like
            start, stop and configure — there is no remote shell.
          </p>
        </div>
        <div className="info-tile">
          <span className="info-tile-icon" aria-hidden="true">
            <Wifi size={18} />
          </span>
          <h3>Offline means offline</h3>
          <p>
            When an agent disconnects, its servers show as offline/host offline and tunnels stop being advertised. LobbyForge never keeps
            claiming a server is online after the host is gone.
          </p>
        </div>
        <div className="info-tile">
          <span className="info-tile-icon" aria-hidden="true">
            <UserPlus size={18} />
          </span>
          <h3>Pairing is single-use</h3>
          <p>
            Pairing codes are hashed at rest, expire after 10 minutes and work once. The agent generates its own credential, which is never
            shown in the dashboard.
          </p>
        </div>
      </div>

      <PairHostModal open={pairOpen} onClose={() => setPairOpen(false)} />
      <PlayitClaimModal host={claimHost} open={claimHost !== null} onClose={() => setClaimHostId(null)} />

      <ConfirmDialog
        open={unlinkTarget !== null}
        title={`Unpair “${unlinkTarget?.name ?? 'host'}”?`}
        message={
          <>
            <p>
              The API forgets this host and its agent credential stops working immediately. The agent on that machine is told to stop along with
              any servers and Playit daemon it is running.
            </p>
            <p className="muted">Server files remain on that machine’s disk. Pair it again with a new code to manage them from LobbyForge.</p>
          </>
        }
        confirmLabel={unlinking ? 'Unpairing…' : 'Unpair host'}
        tone="danger"
        busy={unlinking}
        onConfirm={() => void confirmUnlink()}
        onCancel={() => {
          if (!unlinking) setUnlinkTarget(null);
        }}
      />

      <ConfirmDialog
        open={disconnectTarget !== null}
        title={`Disconnect Playit.gg from “${disconnectTarget?.name ?? 'host'}”?`}
        message={
          <>
            <p>
              This stops the Playit daemon on the host, forgets the saved Playit secret and disables any public addresses that depended on it.
              Servers on this host keep running.
            </p>
            <p className="muted">Your tunnels stay in your Playit.gg account and return the next time you connect this host.</p>
          </>
        }
        confirmLabel={disconnecting ? 'Disconnecting…' : 'Disconnect Playit.gg'}
        tone="danger"
        busy={disconnecting}
        onConfirm={() => void confirmDisconnect()}
        onCancel={() => {
          if (!disconnecting) setDisconnectTarget(null);
        }}
      />
    </div>
  );
}
