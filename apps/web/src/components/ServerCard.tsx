import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ChevronRight,
  Cpu,
  Globe,
  HardDrive,
  MemoryStick,
  Play,
  RotateCw,
  Square,
  Users,
} from 'lucide-react';
import { matchPlayitTunnel, type Host, type Server } from '@lobbyforge/shared';
import { api, errorMessage, type ServerResponse } from '../api';
import { useLive } from '../state/live';
import { useToast } from '../state/toast';
import { formatMegabytes, formatPercent, softwareGlyph } from '../lib/format';
import { Badge, CopyButton, ProgressBar, Spinner, StatusBadge } from './ui';

export function useServerPower() {
  const { upsertServer } = useLive();
  const toast = useToast();
  const [busy, setBusy] = useState<null | 'start' | 'stop' | 'restart'>(null);

  const run = async (server: Server, action: 'start' | 'stop' | 'restart') => {
    if (busy) return;
    setBusy(action);
    try {
      const data = await api.post<ServerResponse>(`/api/servers/${server.id}/${action}`, {});
      if (data?.server) upsertServer(data.server);
      const past =
        action === 'start' ? 'Starting' : action === 'stop' ? 'Stopping' : 'Restarting';
      toast.info(`${past} “${server.name}”…`);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  return { busy, run };
}

export function ServerPowerButtons({
  server,
  size = 'sm',
}: {
  server: Server;
  size?: 'sm' | 'md';
}) {
  const { busy, run } = useServerPower();
  const online = server.hostOnline;
  const installing = server.status === 'installing';
  const transitional = server.status === 'starting' || server.status === 'stopping';
  const canStart = online && !installing && (server.status === 'stopped' || server.status === 'error');
  const canStop = online && !installing && (server.status === 'running' || server.status === 'starting');
  const canRestart = online && server.status === 'running';
  const cls = size === 'md' ? 'btn btn-sm' : 'btn btn-xs';

  return (
    <>
      {canStart && (
        <button
          type="button"
          className={`${cls} btn-primary`}
          disabled={busy !== null || transitional}
          onClick={() => void run(server, 'start')}
          title={online ? 'Start server' : 'The host agent is offline'}
        >
          {busy === 'start' ? <Spinner size={14} /> : <Play size={14} aria-hidden="true" />}
          Start
        </button>
      )}
      {canStop && (
        <button
          type="button"
          className={`${cls} btn-secondary`}
          disabled={busy !== null}
          onClick={() => void run(server, 'stop')}
          title="Stop server"
        >
          {busy === 'stop' ? <Spinner size={14} /> : <Square size={13} aria-hidden="true" />}
          Stop
        </button>
      )}
      {canRestart && (
        <button
          type="button"
          className={`${cls} btn-secondary`}
          disabled={busy !== null}
          onClick={() => void run(server, 'restart')}
          title="Restart server"
        >
          {busy === 'restart' ? <Spinner size={14} /> : <RotateCw size={14} aria-hidden="true" />}
          Restart
        </button>
      )}
      {transitional && (
        <span className="power-wait">
          <Spinner size={13} /> {server.status === 'starting' ? 'Starting…' : 'Stopping…'}
        </span>
      )}
    </>
  );
}

export function ServerCard({ server, host }: { server: Server; host: Host | null }) {
  const navigate = useNavigate();
  const installing = server.status === 'installing';
  const match = matchPlayitTunnel(server, host);
  const memoryQuotaMb = server.memoryMb;
  const usedMemoryMb = server.memoryBytes / 1_048_576;
  const memPct = memoryQuotaMb > 0 ? (usedMemoryMb / memoryQuotaMb) * 100 : 0;

  return (
    <article className={`server-card server-card-${server.status}`}>
      <Link to={`/app/servers/${server.id}`} className="server-card-main">
        <div className="server-card-top">
          <div className={`server-glyph server-glyph-${server.software}`} aria-hidden="true">
            {softwareGlyph(server.software)}
          </div>
          <div className="server-card-title">
            <h3>{server.name}</h3>
            <div className="server-card-tags">
              <span className="tag">{server.versionLabel}</span>
              <span className="server-host-tag">
                <HardDrive size={12} aria-hidden="true" /> {server.hostName}
              </span>
            </div>
          </div>
          <StatusBadge status={server.status} />
        </div>

        {installing ? (
          <div className="server-install">
            <div className="server-install-row">
              <span>{server.installMessage ?? 'Preparing installation…'}</span>
              <strong>{Math.round(server.installProgress)}%</strong>
            </div>
            <ProgressBar value={server.installProgress} />
            <p className="server-install-hint">Downloading, verifying and configuring on your host. This panel updates live.</p>
          </div>
        ) : (
          <>
            {server.status === 'error' && server.error && <p className="server-error-line">{server.error}</p>}
            <div className="server-metrics">
              <div className="metric">
                <span className="metric-label">
                  <Cpu size={13} aria-hidden="true" /> CPU
                </span>
                <span className="metric-value">{server.status === 'running' ? formatPercent(server.cpuPercent) : '—'}</span>
              </div>
              <div className="metric">
                <span className="metric-label">
                  <MemoryStick size={13} aria-hidden="true" /> Memory
                </span>
                <span className="metric-value">
                  {server.status === 'running' ? `${formatMegabytes(server.memoryBytes)} / ${server.memoryMb} MB` : `— / ${server.memoryMb} MB`}
                </span>
              </div>
              <div className="metric">
                <span className="metric-label">
                  <Users size={13} aria-hidden="true" /> Players
                </span>
                <span className="metric-value">
                  {server.playersOnline} / {server.playersMax || server.maxPlayers}
                </span>
              </div>
            </div>
            {server.status === 'running' && (
              <div className="server-meter" aria-hidden="true">
                <span style={{ width: `${Math.min(100, Math.max(0, memPct))}%` }} />
              </div>
            )}
            <div className="server-address-line">
              <Globe size={14} aria-hidden="true" />
              {match.active && match.publicAddress ? (
                <>
                  <code className="server-address">{match.publicAddress}</code>
                  <Badge tone="ok">Public tunnel</Badge>
                </>
              ) : (
                <span className="server-address-muted">
                  {server.software === 'vanilla' ? `Port ${server.port}` : `Port ${server.port}`} · No active public tunnel
                </span>
              )}
            </div>
          </>
        )}
      </Link>

      <div className="server-card-foot">
        <div className="server-card-actions">
          <ServerPowerButtons server={server} />
        </div>
        <div className="server-card-foot-right">
          {match.active && match.publicAddress && <CopyButton value={match.publicAddress} compact label="Copy public address" />}
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => navigate(`/app/servers/${server.id}`)}
          >
            Manage <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    </article>
  );
}
