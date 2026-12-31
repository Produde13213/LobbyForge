import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Circle,
  ExternalLink,
  Globe,
  Info,
  Laptop,
  Radio,
  Server as ServerIcon,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { MCTOOLS, matchPlayitTunnel, type Host, type PlayitState, type PlayitStatus, type Server } from '@lobbyforge/shared';
import { formatBytes, platformLabel, relativeTime, useNow } from '../../lib/format';
import { Badge, CopyButton, Notice, StatusBadge, type Tone } from '../ui';

const PLAYIT_STATUS: Record<PlayitStatus, { label: string; tone: Tone }> = {
  not_installed: { label: 'Not installed', tone: 'muted' },
  stopped: { label: 'Stopped', tone: 'muted' },
  starting: { label: 'Starting', tone: 'busy' },
  waiting_for_secret: { label: 'Not linked', tone: 'muted' },
  claiming: { label: 'Linking…', tone: 'busy' },
  running: { label: 'Running', tone: 'ok' },
  stopping: { label: 'Stopping', tone: 'busy' },
  error: { label: 'Error', tone: 'danger' },
};

function playitMeta(playit: PlayitState | null) {
  if (!playit) return { label: 'Unknown', tone: 'muted' as Tone };
  return PLAYIT_STATUS[playit.status] ?? { label: playit.status, tone: 'muted' as Tone };
}

function CheckRow({
  done,
  warn,
  label,
  children,
}: {
  done: boolean;
  warn?: boolean;
  label: string;
  children?: React.ReactNode;
}) {
  return (
    <li className={`access-step${done ? ' done' : warn ? ' warn' : ''}`}>
      <span className="access-step-icon" aria-hidden="true">
        {done ? <CheckCircle2 size={19} /> : warn ? <AlertTriangle size={18} /> : <Circle size={18} />}
      </span>
      <div>
        <strong>{label}</strong>
        {children && <p>{children}</p>}
      </div>
    </li>
  );
}

export function AccessTab({ server, host }: { server: Server; host: Host | null }) {
  const now = useNow(5000);
  const match = matchPlayitTunnel(server, host);
  const playit = host?.playit ?? null;
  const tunnelMeta = playitMeta(playit);
  const hostOnline = Boolean(host && host.status === 'online');
  const playitLinked = playit?.status === 'running';
  const localHostname = host?.info?.hostname ?? null;
  const localAddress = localHostname ? `${localHostname}:${server.port}` : null;

  return (
    <div className="tab-stack">
      <section className={`address-hero${match.active ? ' address-live' : ''}`}>
        <div className="address-hero-main">
          <span className="address-label">
            <Globe size={15} aria-hidden="true" /> Public address
          </span>
          {match.active && match.publicAddress ? (
            <>
              <div className="address-value-row">
                <code className="address-value">{match.publicAddress}</code>
                <CopyButton value={match.publicAddress} label="Copy address" />
              </div>
              <p className="address-sub">
                Reported live by the Playit daemon on <strong>{host?.name}</strong> from an enabled tunnel targeting{' '}
                <code>{match.tunnel?.destination}</code>.
              </p>
            </>
          ) : (
            <>
              <div className="address-value-row">
                <span className="address-empty">No public address right now</span>
              </div>
              <p className="address-sub">{match.reason ?? 'There is no active Playit tunnel for this server yet.'}</p>
            </>
          )}
        </div>
        <div className="address-hero-badges">
          <div className="address-badge-block">
            <span className="address-badge-label">Server</span>
            <StatusBadge status={server.status} />
          </div>
          <div className="address-badge-block">
            <span className="address-badge-label">Host</span>
            <Badge tone={hostOnline ? 'ok' : 'muted'} pulse={hostOnline}>
              {host ? (hostOnline ? 'Online' : 'Offline') : 'Missing'}
            </Badge>
          </div>
          <div className="address-badge-block">
            <span className="address-badge-label">Playit tunnel</span>
            <Badge tone={match.active ? 'ok' : tunnelMeta.tone} pulse={tunnelMeta.tone === 'busy'}>
              {match.active ? 'Active' : tunnelMeta.label}
            </Badge>
          </div>
        </div>
      </section>

      <div className="access-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>What a public address needs</h2>
              <p>All three must be true at the same time. LobbyForge only shows an address when they are.</p>
            </div>
          </div>
          <ol className="access-steps">
            <CheckRow done={hostOnline} label="The host agent is online">
              {host
                ? hostOnline
                  ? `${host.name} is connected and last checked in ${relativeTime(host.lastSeenAt, now)}.`
                  : `${host.name} is offline. Turn the PC on and start the LobbyForge agent (and keep the PC awake).`
                : 'This server has no host assigned.'}
            </CheckRow>
            <CheckRow done={playitLinked} label="Playit.gg is linked on this host">
              {playitLinked
                ? `The Playit daemon on ${host?.name} is running${playit?.accountStatus && playit.accountStatus !== 'unknown' ? ` (account ${playit.accountStatus.replaceAll('_', ' ')})` : ''}.`
                : playit
                  ? `${playit.message ?? 'This host is not linked to a Playit.gg account yet.'} Linking happens on the Hosts page and never asks for your Playit password.`
                  : 'Playit state is unavailable until the host connects.'}
            </CheckRow>
            <CheckRow
              done={match.active}
              warn={Boolean(match.tunnel && !match.active)}
              label={`An enabled Playit tunnel targets 127.0.0.1:${server.port}`}
            >
              {match.active ? (
                <>
                  Tunnel <code>{match.tunnel?.id}</code> forwards <code>{match.tunnel?.destination}</code> → <code>{match.publicAddress}</code>.
                </>
              ) : match.tunnel ? (
                <>{match.reason ?? 'The matching tunnel is disabled.'} Re-enable it in your Playit.gg dashboard.</>
              ) : (
                <>
                  Create a Minecraft Java tunnel in Playit.gg that points at local port <strong>{server.port}</strong> (127.0.0.1:{server.port}
                  ). Tunnels are created in your own Playit dashboard — LobbyForge reads your live tunnel list and matches it by port
                  automatically.
                </>
              )}
            </CheckRow>
          </ol>

          <div className="access-actions">
            <Link to="/app/hosts" className="btn btn-secondary btn-sm">
              <Radio size={15} aria-hidden="true" /> Playit &amp; host settings
            </Link>
            <a href={MCTOOLS.playitTunnelsUrl} target="_blank" rel="noreferrer noopener" className="btn btn-secondary btn-sm">
              Open Playit.gg tunnels <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </div>

          {thePlayitNotices(playit)}
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Server vs. tunnel — kept separate</h2>
              <p>Your Minecraft server and your Playit tunnel are different things with different states.</p>
            </div>
          </div>
          <div className="split-status">
            <div className="split-card">
              <div className="split-head">
                <span className="split-icon split-icon-server" aria-hidden="true">
                  <ServerIcon size={17} />
                </span>
                <div>
                  <strong>Minecraft server</strong>
                  <small>Runs as a Java process on {host?.name ?? 'the host'}</small>
                </div>
                <StatusBadge status={server.status} />
              </div>
              <dl className="split-list">
                <div>
                  <dt>Version</dt>
                  <dd>{server.versionLabel}</dd>
                </div>
                <div>
                  <dt>Local port</dt>
                  <dd>{server.port} / TCP</dd>
                </div>
                <div>
                  <dt>Players</dt>
                  <dd>
                    {server.playersOnline} / {server.playersMax || server.maxPlayers}
                  </dd>
                </div>
              </dl>
              {server.status === 'running' && !match.active && (
                <p className="split-note">
                  <Info size={14} aria-hidden="true" /> The server is running, but players can only join on your local network or through
                  another port forward until a tunnel is active.
                </p>
              )}
              {server.status !== 'running' && match.active && (
                <p className="split-note">
                  <Info size={14} aria-hidden="true" /> The tunnel is forwarding port {server.port}, but the Minecraft server is not
                  running, so connections will be refused.
                </p>
              )}
            </div>

            <div className="split-card">
              <div className="split-head">
                <span className="split-icon split-icon-tunnel" aria-hidden="true">
                  <Radio size={17} />
                </span>
                <div>
                  <strong>Playit tunnel (host level)</strong>
                  <small>One Playit daemon serves every server on {host?.name ?? 'this host'}</small>
                </div>
                <Badge tone={tunnelMeta.tone} pulse={tunnelMeta.tone === 'busy'}>
                  {tunnelMeta.label}
                </Badge>
              </div>
              {playit ? (
                <>
                  <dl className="split-list">
                    <div>
                      <dt>Daemon version</dt>
                      <dd>{playit.installed ? (playit.binaryVersion ?? playit.version ?? 'installed') : 'not installed'}</dd>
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
                      <dt>Active connections</dt>
                      <dd>
                        {playit.activeTcp} TCP · {playit.activeUdp} UDP
                      </dd>
                    </div>
                  </dl>
                  {playit.installed ? (
                    playit.tunnels.length > 0 ? (
                      <ul className="tunnel-list">
                        {playit.tunnels.map((tunnel) => {
                          const targetsThis = tunnel.destination.endsWith(`:${server.port}`);
                          return (
                            <li key={tunnel.id} className={`tunnel-row${targetsThis ? ' tunnel-row-match' : ''}`}>
                              <div className="tunnel-address">
                                <code>{tunnel.displayAddress || 'No public address assigned'}</code>
                                {targetsThis && <Badge tone="accent">Port {server.port}</Badge>}
                              </div>
                              <div className="tunnel-meta">
                                <span>
                                  forwards <code>{tunnel.destination}</code>
                                </span>
                                <Badge tone={tunnel.isDisabled ? 'muted' : 'ok'}>
                                  {tunnel.isDisabled ? (tunnel.disabledReason ?? 'Disabled') : 'Enabled'}
                                </Badge>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="split-note">
                        <Info size={14} aria-hidden="true" />{' '}
                        {playitLinked
                          ? 'The Playit daemon is not reporting any tunnels for this account yet. Create one in your Playit dashboard.'
                          : 'Tunnels will appear here once this host is linked to your Playit account.'}
                      </p>
                    )
                  ) : (
                    <p className="split-note">
                      <Info size={14} aria-hidden="true" /> {playit.message ?? 'Playit is not installed on this host.'}
                    </p>
                  )}
                  {playit.pendingTunnels.length > 0 && (
                    <ul className="tunnel-list">
                      {playit.pendingTunnels.map((tunnel) => (
                        <li key={tunnel.id} className="tunnel-row">
                          <div className="tunnel-address">
                            <code>{tunnel.id}</code>
                            <Badge tone="busy">Pending</Badge>
                          </div>
                          <div className="tunnel-meta">
                            <span>{tunnel.statusMsg}</span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <p className="split-note">
                  <Info size={14} aria-hidden="true" /> Playit state is not available while the host is offline.
                </p>
              )}
            </div>
          </div>
        </section>
      </div>

      <div className="access-grid access-grid-bottom">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>On your local network</h2>
              <p>Works without Playit whenever the server and host are running.</p>
            </div>
            <span className={`lan-pill${server.status === 'running' && hostOnline ? ' on' : ''}`}>
              {server.status === 'running' && hostOnline ? <Wifi size={14} aria-hidden="true" /> : <WifiOff size={14} aria-hidden="true" />}
              {server.status === 'running' && hostOnline ? 'Reachable locally' : 'Not reachable now'}
            </span>
          </div>
          {localAddress ? (
            <div className="local-address-row">
              <code className="address-value address-value-sm">{localAddress}</code>
              <CopyButton value={localAddress} label="Copy" />
            </div>
          ) : (
            <p className="muted">The host has not reported its hostname yet.</p>
          )}
          <p className="panel-text">
            Devices on the same network as <strong>{host?.name ?? 'the host'}</strong> ({host ? `${platformLabel(host.platform)} ${host.arch ?? ''}` : 'unknown platform'}) can
            add this address in Minecraft. For players outside your home, use the Playit.gg tunnel above or forward TCP port {server.port} on
            your router.
          </p>
        </section>

        <section className="panel panel-keep">
          <div className="keep-head">
            <span className="keep-icon" aria-hidden="true">
              <ShieldCheck size={20} />
            </span>
            <h2>Keep it running</h2>
          </div>
          <ul className="keep-list">
            <li>
              <Laptop size={16} aria-hidden="true" /> The host PC (<strong>{host?.name ?? 'host'}</strong>) stays powered on, awake and online.
            </li>
            <li>
              <ServerIcon size={16} aria-hidden="true" /> The Minecraft server stays started.
            </li>
            <li>
              <Radio size={16} aria-hidden="true" /> The LobbyForge host agent keeps running in the background.
            </li>
          </ul>
          <p className="panel-text">
            If any of the three stops, players are disconnected. LobbyForge will show the server as stopped and/or the tunnel as inactive —
            it never claims you are online when you are not. Closing this browser tab does not stop your server.
          </p>
        </section>
      </div>
    </div>
  );
}

function thePlayitNotices(playit: PlayitState | null) {
  if (!playit || playit.notices.length === 0) return null;
  return (
    <div className="playit-notices">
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
  );
}
