import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Cpu,
  ExternalLink,
  Globe,
  HardDrive,
  Info,
  MemoryStick,
  Server as ServerIcon,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import {
  MCTOOLS,
  GAMES,
  GAME_LIST,
  getPlan,
  type CatalogResponse,
  type CatalogVersion,
  type GameId,
  type Host,
  type PaperBuildsResponse,
  type Server,
  type ServerSoftware,
} from '@lobbyforge/shared';
import { api, errorMessage, type ServerResponse } from '../api';
import { useAuth } from '../state/auth';
import { useLive } from '../state/live';
import { useToast } from '../state/toast';
import { Field, Modal, Notice, Spinner } from './ui';

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.-]*$/;
const PRINTABLE_ASCII = /^[\x20-\x7E]+$/;

function defaultVersionFor(software: ServerSoftware, catalog: CatalogResponse): string {
  if (software === 'paper') {
    if (catalog.latestPaperStable) return catalog.latestPaperStable;
    return catalog.versions.find((version) => version.paper.available)?.id ?? '';
  }
  if (catalog.latestVanilla) {
    const match = catalog.versions.find((version) => version.id === catalog.latestVanilla && version.vanilla.available);
    if (match) return match.id;
  }
  return catalog.versions.find((version) => version.vanilla.available)?.id ?? '';
}

function versionAvailable(version: CatalogVersion, software: ServerSoftware): boolean {
  return software === 'paper' ? version.paper.available : version.vanilla.available;
}

export function NewServerModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { me, user } = useAuth();
  const { hosts, servers, refreshHosts, upsertServer } = useLive();
  const toast = useToast();
  const navigate = useNavigate();
  const plan = getPlan(user?.plan);
  const limits = me?.limits ?? plan.limits;

  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [game, setGame] = useState<GameId>('minecraft-java');
  const [software, setSoftware] = useState<ServerSoftware>('paper');
  const [mcVersion, setMcVersion] = useState('');
  const [builds, setBuilds] = useState<PaperBuildsResponse | null>(null);
  const [buildsLoading, setBuildsLoading] = useState(false);
  const [buildsError, setBuildsError] = useState<string | null>(null);
  const [paperBuild, setPaperBuild] = useState('');

  const [hostId, setHostId] = useState('');
  const [name, setName] = useState('');
  const [port, setPort] = useState('25565');
  const [portTouched, setPortTouched] = useState(false);
  const [memoryMb, setMemoryMb] = useState(2048);
  const [motd, setMotd] = useState('A LobbyForge server');
  const [maxPlayers, setMaxPlayers] = useState(20);
  const [onlineMode, setOnlineMode] = useState(true);
  const [eula, setEula] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameInput = useRef<HTMLInputElement | null>(null);

  const serversUsed = servers.length;
  const serverLimitReached = serversUsed >= limits.servers;

  // Reset everything each time the dialog opens, then load the live catalog.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setCatalog(null);
    setCatalogError(null);
    setCatalogLoading(true);
    setGame('minecraft-java');
    setSoftware('paper');
    setMcVersion('');
    setBuilds(null);
    setBuildsError(null);
    setPaperBuild('');
    setHostId('');
    setName('');
    setPort('25565');
    setPortTouched(false);
    setMemoryMb(Math.min(Math.max(2048, limits.minMemoryMb), limits.maxMemoryMb));
    setMotd('A LobbyForge server');
    setMaxPlayers(20);
    setOnlineMode(true);
    setEula(false);
    setSubmitting(false);
    setError(null);
    void refreshHosts().catch(() => undefined);
    api
      .get<CatalogResponse>('/api/catalog/minecraft')
      .then((data) => {
        if (cancelled) return;
        setCatalog(data);
        setMcVersion(defaultVersionFor('paper', data));
      })
      .catch((caught) => {
        if (!cancelled) setCatalogError(errorMessage(caught));
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });
    window.setTimeout(() => nameInput.current?.focus(), 60);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Pre-select the first online host (the local host is usually listed first).
  useEffect(() => {
    if (!open || hostId) return;
    const preferred = hosts.find((host) => host.isLocal && host.status === 'online') ?? hosts.find((host) => host.status === 'online');
    if (preferred) setHostId(preferred.id);
  }, [open, hosts, hostId]);

  // Suggest the first free port on the selected host until the user types their own.
  useEffect(() => {
    if (!open || portTouched || !hostId) return;
    const used = new Set(servers.filter((server) => server.hostId === hostId).map((server) => server.port));
    let candidate = GAMES[game].defaultPort;
    while (used.has(candidate) && candidate < 65535) candidate += 1;
    setPort(String(candidate));
  }, [open, hostId, servers, portTouched, game]);

  // Load Paper builds whenever the Paper version changes.
  useEffect(() => {
    if (!open || software !== 'paper' || !mcVersion || !catalog) {
      setBuilds(null);
      setBuildsError(null);
      setBuildsLoading(false);
      return;
    }
    let cancelled = false;
    setBuilds(null);
    setBuildsError(null);
    setBuildsLoading(true);
    setPaperBuild('');
    api
      .get<PaperBuildsResponse>(`/api/catalog/minecraft/paper/${encodeURIComponent(mcVersion)}/builds`)
      .then((data) => {
        if (!cancelled) setBuilds(data);
      })
      .catch((caught) => {
        if (!cancelled) setBuildsError(errorMessage(caught));
      })
      .finally(() => {
        if (!cancelled) setBuildsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, software, mcVersion, catalog]);

  const versionOptions = useMemo(() => {
    if (!catalog) return [];
    return catalog.versions.filter((version) => versionAvailable(version, software));
  }, [catalog, software]);

  const selectedVersion = catalog?.versions.find((version) => version.id === mcVersion) ?? null;
  const selectedHost: Host | null = hosts.find((host) => host.id === hostId) ?? null;
  const requiredJava = selectedVersion?.vanilla.javaMajor ?? null;
  const hostJava = selectedHost?.info?.java ?? null;
  const javaProblem =
    selectedHost?.status === 'online' && hostJava
      ? !hostJava.available
        ? (hostJava.error ?? 'Java was not found on this host. Install Java 21 or newer (Temurin recommended) and restart the agent.')
        : requiredJava && hostJava.major && hostJava.major < requiredJava
          ? `Minecraft ${mcVersion} needs Java ${requiredJava}, but this host reports Java ${hostJava.version ?? hostJava.major}.`
          : null
      : null;

  const changeGame = (next: GameId) => {
    const def = GAMES[next];
    setGame(next);
    setSoftware(def.defaultSoftware);
    setPaperBuild('');
    setPortTouched(false);
    setPort(String(def.defaultPort));
    setMaxPlayers(def.defaultMaxPlayers);
    setMemoryMb(Math.min(Math.max(def.usesJava ? 2048 : 1024, limits.minMemoryMb), limits.maxMemoryMb));
    if (def.minecraftJava && catalog) {
      setMcVersion(defaultVersionFor(def.defaultSoftware, catalog));
    } else {
      setMcVersion('latest');
    }
    setError(null);
  };

  const changeSoftware = (next: ServerSoftware) => {
    setSoftware(next);
    setPaperBuild('');
    if (catalog) setMcVersion(defaultVersionFor(next, catalog));
    setError(null);
  };

  const validate = (): string | null => {
    if (serverLimitReached) {
      return `Your ${plan.name} plan includes up to ${limits.servers} servers. Delete a server first.`;
    }
    if (!hostId || !selectedHost) return 'Choose a host for this server.';
    if (selectedHost.status !== 'online') return 'The selected host is offline. Start its agent first.';
    const trimmedName = name.trim();
    if (!trimmedName) return 'Give your server a name.';
    if (trimmedName.length > 40 || !NAME_PATTERN.test(trimmedName)) {
      return 'Server names need 1–40 characters: letters, numbers, spaces, dots, dashes and underscores, starting with a letter or number.';
    }
    if (GAMES[game].minecraftJava && !mcVersion) return 'Choose a Minecraft version.';
    if (software === 'paper' && GAMES[game].minecraftJava && !builds && !buildsLoading) return 'Paper builds for this version are not available yet.';
    const portNumber = Number(port);
    if (!Number.isInteger(portNumber) || portNumber < 1024 || portNumber > 65535) {
      return 'Port must be a whole number between 1024 and 65535.';
    }
    if (!Number.isInteger(memoryMb) || memoryMb < limits.minMemoryMb || memoryMb > limits.maxMemoryMb) {
      return `Memory must be between ${limits.minMemoryMb} and ${limits.maxMemoryMb} MB on the ${plan.name} plan.`;
    }
    const trimmedMotd = motd.trim();
    if (!trimmedMotd) return 'Enter a message of the day.';
    if (trimmedMotd.length > 60) return 'The message of the day can be at most 60 characters.';
    if (!PRINTABLE_ASCII.test(trimmedMotd)) return 'The message of the day must use plain ASCII characters.';
    if (!Number.isInteger(maxPlayers) || maxPlayers < 1 || maxPlayers > 200) return 'Max players must be between 1 and 200.';
    if (GAMES[game].minecraft && !eula) return 'You must accept the Minecraft EULA to create a server.';
    return null;
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const payload = {
        hostId,
        name: name.trim(),
        software,
        mcVersion: GAMES[game].minecraftJava ? mcVersion : 'latest',
        paperBuild: software === 'paper' && GAMES[game].minecraftJava && paperBuild ? Number(paperBuild) : null,
        port: Number(port),
        memoryMb,
        motd: motd.trim(),
        maxPlayers,
        onlineMode: GAMES[game].supportsOnlineMode ? onlineMode : true,
        eulaAccepted: GAMES[game].minecraft ? eula : true,
      };
      const data = await api.post<ServerResponse>('/api/servers', payload);
      upsertServer(data.server);
      void refreshHosts().catch(() => undefined);
      toast.success(`“${data.server.name}” is being installed on ${data.server.hostName}.`);
      onClose();
      navigate(`/app/servers/${data.server.id}`);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSubmitting(false);
    }
  };

  const startAutoLabel = (() => {
    if (buildsLoading) return 'Loading builds…';
    if (!builds) return 'Automatic (recommended)';
    if (builds.stable) return `Latest stable — build ${builds.stable.build}`;
    if (builds.latest) return `Latest build — ${builds.latest.build} (${builds.latest.channel})`;
    return 'Automatic (recommended)';
  })();

  const buildOptions = useMemo(() => {
    if (!builds) return [];
    const list = builds.builds.slice(0, 60);
    return list.map((build) => ({
      value: String(build.build),
      label: `Build ${build.build} · ${build.channel}${build.time ? ` · ${new Date(build.time).toLocaleDateString()}` : ''}`,
    }));
  }, [builds]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      dismissable={!submitting}
      title={
        <span className="modal-title-row">
          <Sparkles size={20} aria-hidden="true" /> Forge a new server
        </span>
      }
      subtitle="Your host agent downloads the official server files, verifies them and configures everything on your machine."
      footer={
        <>
          <span className="modal-foot-note">
            Server {serversUsed} of {limits.servers} on {plan.name}
          </span>
          <div className="modal-foot-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
              Cancel
            </button>
            <button type="submit" form="new-server-form" className="btn btn-primary" disabled={submitting || serverLimitReached || (GAMES[game].minecraftJava && (catalogLoading || !!catalogError))}>
              {submitting && <Spinner size={15} />}
              {submitting ? 'Creating…' : 'Create server'}
            </button>
          </div>
        </>
      }
    >
      <form id="new-server-form" className="form-stack" onSubmit={onSubmit} noValidate>
        {error && (
          <div className="form-error" role="alert">
            <AlertCircle size={17} aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
        {serverLimitReached && (
          <Notice tone="warn" title="Server limit reached">
            Your {plan.name} plan includes {limits.servers} servers. Delete an existing server before creating another one.
          </Notice>
        )}
        {catalogError && (
          <Notice tone="danger" title="Could not load Minecraft versions">
            {catalogError}
          </Notice>
        )}

        <div className="form-section">
          <div className="form-section-title">Game</div>
          <div className="choice-grid" role="radiogroup" aria-label="Game">
            {GAME_LIST.map((g) => (
              <button
                key={g.id}
                type="button"
                role="radio"
                aria-checked={game === g.id}
                className={`choice-card${game === g.id ? ' selected' : ''}`}
                onClick={() => changeGame(g.id)}
                disabled={submitting}
              >
                <span className={`choice-glyph choice-glyph-${g.defaultSoftware}`}>{g.glyph}</span>
                <span className="choice-text">
                  <strong>{g.name}</strong>
                  <small>{g.tagline}</small>
                </span>
              </button>
            ))}
          </div>
        </div>

        {GAMES[game].minecraftJava && (
          <div className="form-section">
            <div className="form-section-title">Server software</div>
            <div className="choice-grid" role="radiogroup" aria-label="Server software">
              <button
                type="button"
                role="radio"
                aria-checked={software === 'paper'}
                className={`choice-card${software === 'paper' ? ' selected' : ''}`}
                onClick={() => changeSoftware('paper')}
                disabled={submitting}
              >
                <span className="choice-glyph choice-glyph-paper">P</span>
                <span className="choice-text">
                  <strong>Paper</strong>
                  <small>Faster, optimised and the only option that supports plugins from Modrinth.</small>
                </span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={software === 'vanilla'}
                className={`choice-card${software === 'vanilla' ? ' selected' : ''}`}
                onClick={() => changeSoftware('vanilla')}
                disabled={submitting}
              >
                <span className="choice-glyph choice-glyph-vanilla">V</span>
                <span className="choice-text">
                  <strong>Vanilla</strong>
                  <small>Mojang’s official server JAR exactly as published. No plugins.</small>
                </span>
              </button>
            </div>
          </div>
        )}

        {GAMES[game].minecraftJava && (
          <div className="form-grid-2">
            <Field
            label="Minecraft version"
            htmlFor="ns-version"
            hint={
              selectedVersion ? (
                <>
                  Released {new Date(selectedVersion.releasedAt).toLocaleDateString()} · requires Java {selectedVersion.vanilla.javaMajor ?? '?'}+ ·{' '}
                  {software === 'paper' ? (selectedVersion.paper.stable ? 'stable Paper build available' : 'only newer beta/alpha Paper builds so far') : 'official Mojang release'}
                </>
              ) : catalogLoading ? (
                'Loading versions from Mojang and PaperMC…'
              ) : undefined
            }
          >
            <select
              id="ns-version"
              className="input"
              value={mcVersion}
              onChange={(event) => setMcVersion(event.target.value)}
              disabled={submitting || catalogLoading || versionOptions.length === 0}
            >
              {catalogLoading && <option value="">Loading versions…</option>}
              {versionOptions.map((version) => (
                <option key={version.id} value={version.id}>
                  {version.id}
                  {software === 'paper'
                    ? version.paper.stable
                      ? ' · stable'
                      : ' · beta/alpha only'
                    : version.id === catalog?.latestVanilla
                      ? ' · latest'
                      : ' · release'}
                </option>
              ))}
            </select>
          </Field>

          {software === 'paper' ? (
            <Field
              label="Paper build"
              htmlFor="ns-build"
              hint={buildsError ? undefined : 'Automatic picks the newest stable build, or the newest build if this version has no stable release yet.'}
              error={buildsError}
            >
              <select
                id="ns-build"
                className="input"
                value={paperBuild}
                onChange={(event) => setPaperBuild(event.target.value)}
                disabled={submitting || buildsLoading || !builds}
              >
                <option value="">{startAutoLabel}</option>
                {builds?.stable && builds?.latest && builds.latest.build !== builds.stable.build && (
                  <option value={String(builds.latest.build)}>
                    Latest build — {builds.latest.build} ({builds.latest.channel})
                  </option>
                )}
                {buildOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <Field label="Server JAR" htmlFor="ns-jar" hint="Downloaded straight from Mojang’s official server repository and checked against its SHA-1.">
              <input id="ns-jar" className="input" value="Mojang server.jar" readOnly disabled />
            </Field>
          )}
        </div>
        )}

        <div className="form-section">
          <div className="form-section-title">Identity &amp; network</div>
          <div className="form-grid-2">
            <Field label="Server name" htmlFor="ns-name" hint="1–40 characters shown in your dashboard.">
              <input
                id="ns-name"
                ref={nameInput}
                className="input"
                value={name}
                maxLength={40}
                placeholder="e.g. Survival SMP"
                onChange={(event) => setName(event.target.value)}
                disabled={submitting}
              />
            </Field>
            <Field label="Host" htmlFor="ns-host" hint="Servers run on this machine and its agent — not in the cloud.">
              <select
                id="ns-host"
                className="input"
                value={hostId}
                onChange={(event) => {
                  setHostId(event.target.value);
                  setPortTouched(false);
                }}
                disabled={submitting || hosts.length === 0}
              >
                {hosts.length === 0 && <option value="">No hosts available</option>}
                {hosts.map((host) => (
                  <option key={host.id} value={host.id} disabled={host.status !== 'online'}>
                    {host.name} · {host.status === 'online' ? `${host.platform ?? 'unknown OS'} ${host.arch ?? ''}` : 'offline'}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Port" htmlFor="ns-port" hint="TCP port players connect to. Pick a free port above 1023.">
              <input
                id="ns-port"
                className="input"
                type="number"
                inputMode="numeric"
                min={1024}
                max={65535}
                value={port}
                onChange={(event) => {
                  setPort(event.target.value);
                  setPortTouched(true);
                }}
                disabled={submitting}
              />
            </Field>
            <Field label="Message of the day" htmlFor="ns-motd" hint="Up to 60 plain ASCII characters shown in the multiplayer list.">
              <input
                id="ns-motd"
                className="input"
                value={motd}
                maxLength={60}
                onChange={(event) => setMotd(event.target.value)}
                disabled={submitting}
              />
            </Field>
          </div>
        </div>

        <div className="form-section">
          <div className="form-section-title">Performance &amp; access</div>
          <div className="form-grid-2">
            <Field
              label="Memory"
              htmlFor="ns-memory"
              hint={
                <>
                  <MemoryStick size={13} aria-hidden="true" /> {limits.minMemoryMb}–{limits.maxMemoryMb} MB on {plan.name}
                  {selectedHost?.info?.totalMemoryBytes ? ` · host has ${Math.round(selectedHost.info.totalMemoryBytes / 1_073_741_824)} GB RAM` : ''}
                </>
              }
            >
              <div className="memory-control">
                <input
                  className="range"
                  type="range"
                  min={limits.minMemoryMb}
                  max={limits.maxMemoryMb}
                  step={128}
                  value={Math.min(limits.maxMemoryMb, Math.max(limits.minMemoryMb, memoryMb))}
                  onChange={(event) => setMemoryMb(Number(event.target.value))}
                  disabled={submitting}
                  aria-label="Server memory in megabytes"
                />
                <div className="input-suffix">
                  <input
                    id="ns-memory"
                    className="input"
                    type="number"
                    min={limits.minMemoryMb}
                    max={limits.maxMemoryMb}
                    step={128}
                    value={memoryMb}
                    onChange={(event) => setMemoryMb(Number(event.target.value))}
                    disabled={submitting}
                  />
                  <span>MB</span>
                </div>
              </div>
            </Field>
            <Field label="Max players" htmlFor="ns-players" hint="1–200. The server enforces this limit in-game.">
              <input
                id="ns-players"
                className="input"
                type="number"
                min={1}
                max={200}
                value={maxPlayers}
                onChange={(event) => setMaxPlayers(Number(event.target.value))}
                disabled={submitting}
              />
            </Field>
          </div>

          {GAMES[game].supportsOnlineMode && (
            <label className={`check-row${onlineMode ? ' checked' : ''}`}>
              <input type="checkbox" checked={onlineMode} onChange={(event) => setOnlineMode(event.target.checked)} disabled={submitting} />
              <span>
                <strong>Online mode</strong>
                <small>Only players who own Minecraft (authenticated by Mojang) can join. Turn off only for testing or proxy setups.</small>
              </span>
            </label>
          )}
        </div>

        {selectedHost && selectedHost.status !== 'online' && (
          <Notice tone="warn" title="This host is offline">
            Start the host agent before creating a server on {selectedHost.name}.
          </Notice>
        )}
        {GAMES[game].minecraftJava && javaProblem && (
          <Notice tone="warn" title="Java check">
            {javaProblem}{' '}
            <a href={MCTOOLS.javaDownloadUrl} target="_blank" rel="noreferrer noopener">
              Get Temurin <ExternalLink size={12} aria-hidden="true" />
            </a>
          </Notice>
        )}
        {selectedHost?.status === 'online' && hostJava?.available && !javaProblem && requiredJava && (
          <p className="inline-ok">
            <Cpu size={14} aria-hidden="true" /> Java {hostJava.version ?? hostJava.major} detected on {selectedHost.name} — ready for Java {requiredJava}.
          </p>
        )}

        {GAMES[game].minecraft && (
          <label className={`check-row check-row-eula${eula ? ' checked' : ''}`}>
            <input type="checkbox" checked={eula} onChange={(event) => setEula(event.target.checked)} disabled={submitting} />
            <span>
              <strong>
                I accept the{' '}
                <a href={MCTOOLS.eulaUrl} target="_blank" rel="noreferrer noopener">
                  Minecraft End User License Agreement <ExternalLink size={12} aria-hidden="true" />
                </a>
              </strong>
              <small>{MCTOOLS.mojangEulaNotice}</small>
            </span>
          </label>
        )}

        <div className="form-footnote">
          <Info size={14} aria-hidden="true" />
          <span>
            <ServerIcon size={13} aria-hidden="true" /> The server files live in your host agent’s data folder. The host PC, the server and the
            agent must stay running for players to connect.
          </span>
        </div>
        <div className="form-footnote">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>
            <Globe size={13} aria-hidden="true" /> A fresh server is reachable on your network at this PC’s address and port. Link Playit.gg from
            the Hosts page for a public address.
          </span>
        </div>
        <div className="form-footnote">
          <HardDrive size={14} aria-hidden="true" />
          <span>First start can take a minute while the JAR is downloaded and the world is generated.</span>
        </div>
      </form>
    </Modal>
  );
}
