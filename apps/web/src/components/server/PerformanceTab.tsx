import { Activity, Clock, Cpu, Gauge, HardDrive, Info, MemoryStick, Users } from 'lucide-react';
import type { Host, Server } from '@lobbyforge/shared';
import { formatDateTime, formatMegabytes, formatPercent, formatUptime, platformLabel, useNow } from '../../lib/format';
import { Badge, StatusBadge } from '../ui';

export function PerformanceTab({ server, host }: { server: Server; host: Host | null }) {
  const now = useNow(1000);
  const running = server.status === 'running';
  const cpu = Math.max(0, Math.min(100, server.cpuPercent || 0));
  const usedMb = server.memoryBytes / 1_048_576;
  const quota = server.memoryMb || 0;
  const memPct = quota > 0 ? Math.min(100, (usedMb / quota) * 100) : 0;
  const memTone = memPct >= 92 ? 'danger' : memPct >= 75 ? 'warn' : 'ok';
  const CPU_DISPLAY_MAX = 400;

  return (
    <div className="tab-stack">
      <div className="perf-grid">
        <div className="perf-card">
          <div className="perf-head">
            <span className="perf-label">
              <Cpu size={15} aria-hidden="true" /> CPU usage
            </span>
            <span className="perf-live">{running ? 'live' : 'idle'}</span>
          </div>
          <div className="perf-value">{running ? formatPercent(server.cpuPercent) : '—'}</div>
          <div className="perf-bar" aria-hidden="true">
            <span style={{ width: `${running ? Math.min(100, (cpu / CPU_DISPLAY_MAX) * 100) : 0}%` }} />
          </div>
          <p className="perf-hint">
            Share of all CPU cores used by the server process. The bar spans 0–{CPU_DISPLAY_MAX}% because Java servers can use more than
            one core.
          </p>
        </div>

        <div className="perf-card">
          <div className="perf-head">
            <span className="perf-label">
              <MemoryStick size={15} aria-hidden="true" /> Memory
            </span>
            <span className="perf-live">{running ? 'live' : 'idle'}</span>
          </div>
          <div className="perf-value">
            {running ? formatMegabytes(server.memoryBytes) : '—'}
            <small> / {quota} MB allocated</small>
          </div>
          <div className={`perf-bar perf-bar-${memTone}`} aria-hidden="true">
            <span style={{ width: `${running ? memPct : 0}%` }} />
          </div>
          <p className="perf-hint">
            Resident memory of the server process ({running ? formatPercent(memPct) : '0%'} of the {quota} MB you allocated; Java
            reserves more than it actively uses).
          </p>
        </div>

        <div className="perf-card">
          <div className="perf-head">
            <span className="perf-label">
              <Users size={15} aria-hidden="true" /> Players
            </span>
            {running && <Badge tone={server.playersOnline > 0 ? 'ok' : 'muted'}>{running ? 'watching log' : 'offline'}</Badge>}
          </div>
          <div className="perf-value">
            {server.playersOnline}
            <small> / {server.playersMax || server.maxPlayers}</small>
          </div>
          {running && server.playerNames.length > 0 ? (
            <div className="player-chips">
              {server.playerNames.map((name) => (
                <span key={name} className="player-chip">
                  {name}
                </span>
              ))}
            </div>
          ) : (
            <p className="perf-hint">
              {running
                ? 'No players are connected right now. Names appear as the server log reports joins and leaves.'
                : 'Start the server to track who is playing. Player counts are read from the server’s own log output.'}
            </p>
          )}
        </div>

        <div className="perf-card">
          <div className="perf-head">
            <span className="perf-label">
              <Clock size={15} aria-hidden="true" /> Uptime
            </span>
            <span className="perf-live">{running ? 'since start' : 'idle'}</span>
          </div>
          <div className="perf-value">{running ? formatUptime(server.startedAt, now) : '—'}</div>
          <p className="perf-hint">
            {running && server.startedAt ? `Process started ${formatDateTime(server.startedAt)}.` : 'The uptime clock starts when the server reaches running.'}
          </p>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <div>
            <h2>Process details</h2>
            <p>Reported by the API and the host agent — nothing here is estimated.</p>
          </div>
          <StatusBadge status={server.status} />
        </div>
        <dl className="detail-grid">
          <div>
            <dt>Software</dt>
            <dd>
              {server.software === 'paper' ? 'Paper' : 'Vanilla'} · {server.versionLabel}
            </dd>
          </div>
          <div>
            <dt>Minecraft version</dt>
            <dd>{server.mcVersion}</dd>
          </div>
          <div>
            <dt>Host</dt>
            <dd>
              {server.hostName}{' '}
              <Badge tone={server.hostOnline ? 'ok' : 'muted'}>{server.hostOnline ? 'agent online' : 'agent offline'}</Badge>
            </dd>
          </div>
          <div>
            <dt>Server port</dt>
            <dd>{server.port} / TCP</dd>
          </div>
          <div>
            <dt>Java required</dt>
            <dd>Java {server.javaMajor}+</dd>
          </div>
          <div>
            <dt>Java on host</dt>
            <dd>
              {host?.info?.java?.available ? `Java ${host.info.java.version ?? host.info.java.major}` : host ? 'Not detected' : 'Unknown'}
            </dd>
          </div>
          <div>
            <dt>Started at</dt>
            <dd>{server.startedAt ? formatDateTime(server.startedAt) : '—'}</dd>
          </div>
          <div>
            <dt>Last exit code</dt>
            <dd>{server.exitCode === null || server.exitCode === undefined ? '—' : server.exitCode}</dd>
          </div>
          <div>
            <dt>Game mode</dt>
            <dd>{server.onlineMode ? 'Online mode (Mojang authentication)' : 'Offline mode (no authentication)'}</dd>
          </div>
          <div>
            <dt>Host platform</dt>
            <dd>
              {host ? `${platformLabel(host.platform)} ${host.arch ?? ''}` : '—'}
              {host?.info?.totalMemoryBytes ? ` · ${Math.round(host.info.totalMemoryBytes / 1_073_741_824)} GB RAM` : ''}
            </dd>
          </div>
        </dl>
        {server.status === 'error' && server.error && (
          <div className="detail-error">
            <Info size={15} aria-hidden="true" /> <span>{server.error}</span>
          </div>
        )}
      </div>

      <div className="panel panel-quiet">
        <div className="mini-info-row">
          <Activity size={16} aria-hidden="true" />
          <span>
            Telemetry is sampled every 2 seconds by the host agent from the Java process itself{host ? ` on ${host.name}` : ''}.
          </span>
        </div>
        <div className="mini-info-row">
          <Gauge size={16} aria-hidden="true" />
          <span>CPU and memory history is not stored over time in Phase 1 — you are looking at the latest live sample.</span>
        </div>
        <div className="mini-info-row">
          <HardDrive size={16} aria-hidden="true" />
          <span>Disk usage, TPS and network throughput are not collected yet. They will arrive with later agent releases.</span>
        </div>
      </div>
    </div>
  );
}
