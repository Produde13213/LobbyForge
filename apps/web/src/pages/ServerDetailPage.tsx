import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Activity,
  ArrowLeft,
  Check,
  Globe,
  HardDrive,
  Network,
  Package,
  RefreshCw,
  Settings,
  Terminal,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { getPlan, type Server } from '@lobbyforge/shared';
import { softwareGlyph, softwareLabel } from '../lib/format';
import { api, errorMessage } from '../api';
import { useAuth } from '../state/auth';
import { useLive } from '../state/live';
import { useToast } from '../state/toast';
import { ConsoleTab } from '../components/server/ConsoleTab';
import { PerformanceTab } from '../components/server/PerformanceTab';
import { ModsTab } from '../components/server/ModsTab';
import { AccessTab } from '../components/server/AccessTab';
import { SettingsTab } from '../components/server/SettingsTab';
import { ServerPowerButtons } from '../components/ServerCard';
import { ConfirmDialog, EmptyState, Notice, PageLoader, ProgressBar, StatusBadge } from '../components/ui';

const TABS = [
  { key: 'console', label: 'Console', icon: Terminal },
  { key: 'performance', label: 'Performance', icon: Activity },
  { key: 'mods', label: 'Plugins', icon: Package },
  { key: 'access', label: 'Access', icon: Globe },
  { key: 'settings', label: 'Settings', icon: Settings },
] as const;

type TabKey = (typeof TABS)[number]['key'];

const INSTALL_STEPS: Array<{ stage: string; label: string; detail: string }> = [
  { stage: 'queued', label: 'Queued', detail: 'Preparing the server folder on your host' },
  { stage: 'downloading', label: 'Downloading', detail: 'Fetching the official server JAR from the source' },
  { stage: 'verifying', label: 'Verifying', detail: 'Checking size and checksum before using the file' },
  { stage: 'configuring', label: 'Configuring', detail: 'Writing eula.txt, server.properties and the server manifest' },
  { stage: 'ready', label: 'Ready', detail: 'Installed — start it whenever you are ready' },
];

function installStageIndex(stage: string | null): number {
  const index = INSTALL_STEPS.findIndex((step) => step.stage === stage);
  return index === -1 ? 0 : index;
}

function InstallPanel({ server }: { server: Server }) {
  const activeIndex = installStageIndex(server.installStage);
  const failed = server.installStage === 'error';
  return (
    <section className="panel install-panel">
      <div className="install-head">
        <div>
          <p className="eyebrow">One-click install</p>
          <h2>{failed ? 'Installation failed' : `Installing ${softwareLabel(server.software)} ${server.versionLabel}`}</h2>
          <p className="install-message">{failed ? server.error ?? 'The host agent reported an error.' : server.installMessage ?? 'Working…'}</p>
        </div>
        <div className="install-percent">{failed ? <TriangleAlert size={30} aria-hidden="true" /> : `${Math.round(server.installProgress)}%`}</div>
      </div>
      <ProgressBar value={failed ? 100 : server.installProgress} tone={failed ? 'danger' : 'accent'} />
      {!failed && (
        <ol className="install-steps">
          {INSTALL_STEPS.map((step, index) => {
            const done = index < activeIndex || server.installStage === 'ready';
            const current = index === activeIndex && server.installStage !== 'ready';
            return (
              <li
                key={step.stage}
                className={`install-step${done ? ' done' : ''}${current ? ' current' : ''}`}
              >
                <span className="install-step-dot" aria-hidden="true">
                  {done ? <Check size={14} /> : index + 1}
                </span>
                <div>
                  <strong>{step.label}</strong>
                  <small>{step.detail}</small>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <div className="install-foot">
        {failed ? (
          <>
            <TriangleAlert size={16} aria-hidden="true" />
            <span>
              Check that the host has a working internet connection and enough disk space, then delete this server and create it again.
              No partial server JAR is kept when verification fails.
            </span>
          </>
        ) : (
          <>
            <HardDrive size={16} aria-hidden="true" />
            <span>
              The download happens on <strong>{server.hostName}</strong>, not in the cloud. You can leave this page — installation continues
              in the host agent and this panel catches up when you return.
            </span>
          </>
        )}
      </div>
    </section>
  );
}

export function ServerDetailPage() {
  const { serverId } = useParams<{ serverId: string }>();
  const navigate = useNavigate();
  const { user, me } = useAuth();
  const { servers, hosts, ws, ready, loadLogs, clearLogs, refreshAll } = useLive();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const server = useMemo(() => servers.find((item) => item.id === serverId) ?? null, [servers, serverId]);
  const host = useMemo(() => (server ? hosts.find((item) => item.id === server.hostId) ?? null : null), [hosts, server]);
  const plan = getPlan(user?.plan);
  const limits = me?.limits ?? plan.limits;

  const rawTab = searchParams.get('tab');
  const tab: TabKey = TABS.some((item) => item.key === rawTab) ? (rawTab as TabKey) : 'console';
  const setTab = (key: TabKey) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', key);
    setSearchParams(next, { replace: true });
  };

  const hostOnline = server?.hostOnline ?? false;
  const isRunning = server?.status === 'running';

  // Pull console history when the page opens, when the host comes online and after the server starts.
  useEffect(() => {
    if (!serverId || !hostOnline) return;
    void loadLogs(serverId);
  }, [serverId, hostOnline, isRunning, loadLogs]);

  useEffect(() => {
    setDeleteOpen(false);
  }, [serverId]);

  if (!server) {
    if (!ready) {
      return (
        <div className="page">
          <PageLoader label="Loading server…" />
        </div>
      );
    }
    return (
      <div className="page">
        <div className="panel">
          <EmptyState
            icon={<TriangleAlert size={26} />}
            title="Server not found"
            action={
              <Link to="/app/servers" className="btn btn-primary">
                Back to servers
              </Link>
            }
          >
            This server doesn’t exist, or it was deleted from this account.
          </EmptyState>
        </div>
      </div>
    );
  }

  const installing = server.status === 'installing';
  const installFailed = server.installStage === 'error' || (installing && server.error);

  const confirmDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await api.delete(`/api/servers/${server.id}`);
      clearLogs(server.id);
      toast.success(`Deleted “${server.name}” and its files from ${server.hostName}.`);
      setDeleteOpen(false);
      navigate('/app/servers');
    } catch (error) {
      toast.error(errorMessage(error));
      setDeleteOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="page detail-page">
      <Link to="/app/servers" className="back-link">
        <ArrowLeft size={15} aria-hidden="true" /> All servers
      </Link>

      <header className="detail-head">
        <div className="detail-title">
          <div className={`server-glyph server-glyph-${server.software} server-glyph-lg`} aria-hidden="true">
            {softwareGlyph(server.software)}
          </div>
          <div className="detail-title-text">
            <div className="detail-name-row">
              <h1>{server.name}</h1>
              <StatusBadge status={server.status} />
            </div>
            <div className="detail-tags">
              <span className="tag">{softwareLabel(server.software)}</span>
              <span className="tag">{server.versionLabel}</span>
              <span className="tag">
                <HardDrive size={12} aria-hidden="true" /> {server.hostName}
                <i className={`inline-dot ${server.hostOnline ? 'on' : ''}`} title={server.hostOnline ? 'Host agent online' : 'Host agent offline'} />
              </span>
              <span className="tag">
                <Network size={12} aria-hidden="true" /> Port {server.port}
              </span>
              <span className="tag">{server.memoryMb} MB RAM</span>
            </div>
          </div>
        </div>
        <div className="detail-actions">
          <ServerPowerButtons server={server} size="md" />
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-danger-hover"
            title={!server.hostOnline ? 'The host agent must be online to delete server files' : 'Delete server'}
            aria-label="Delete server"
            disabled={!server.hostOnline || installing}
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2 size={17} />
          </button>
        </div>
      </header>

      {ws === 'offline' && (
        <Notice
          tone="warn"
          title="Live connection lost"
          action={
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void refreshAll().catch(() => undefined)}>
              <RefreshCw size={14} aria-hidden="true" /> Refresh
            </button>
          }
        >
          Reconnecting to the API. Server state, console output and statistics may be stale until the connection returns.
        </Notice>
      )}

      {!server.hostOnline && !installing && (
        <Notice tone="warn" title={`${server.hostName} is offline`}>
          The host agent is not connected. Start the agent on that machine (and keep the PC awake) to control this server. If the agent was
          stopped while the server was running, the server stopped with it.
        </Notice>
      )}

      {installing ? (
        <InstallPanel server={server} />
      ) : (
        <>
          {installFailed && (
            <Notice tone="danger" title="The installation did not complete">
              {server.error ?? 'The host agent reported an install error.'} Delete this server (trash icon above) and create it again — no
              partially downloaded JAR is left behind.
            </Notice>
          )}

          <nav className="detail-tabs" aria-label="Server sections">
            {TABS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.key}
                  type="button"
                  className={`detail-tab${tab === item.key ? ' active' : ''}`}
                  aria-current={tab === item.key ? 'page' : undefined}
                  onClick={() => setTab(item.key)}
                >
                  <Icon size={16} aria-hidden="true" />
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="detail-tab-body">
            {tab === 'console' && <ConsoleTab key={`console-${server.id}`} server={server} />}
            {tab === 'performance' && <PerformanceTab key={`perf-${server.id}`} server={server} host={host} />}
            {tab === 'mods' && <ModsTab key={`mods-${server.id}`} server={server} />}
            {tab === 'access' && <AccessTab key={`access-${server.id}`} server={server} host={host} />}
            {tab === 'settings' && (
              <SettingsTab
                key={`settings-${server.id}`}
                server={server}
                host={host}
                limits={limits}
                planName={plan.name}
                onRequestDelete={() => setDeleteOpen(true)}
              />
            )}
          </div>
        </>
      )}

      <ConfirmDialog
        open={deleteOpen}
        title={`Delete “${server.name}”?`}
        message={
          <>
            <p>
              This stops the server if needed and permanently deletes its folder on <strong>{server.hostName}</strong> — world saves,
              configuration, the server JAR and installed plugins.
            </p>
            <p className="muted">This cannot be undone.</p>
          </>
        }
        confirmLabel={deleting ? 'Deleting…' : 'Delete server and files'}
        tone="danger"
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (!deleting) setDeleteOpen(false);
        }}
      />
    </div>
  );
}
