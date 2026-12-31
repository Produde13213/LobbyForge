import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  Download,
  ExternalLink,
  Info,
  Package,
  Search,
  Trash2,
} from 'lucide-react';
import {
  MCTOOLS,
  isCrossplayProject,
  type InstalledMod,
  type InstalledModsResponse,
  type ModSearchHit,
  type ModSearchResponse,
  type Server,
} from '@lobbyforge/shared';
import { ApiError, api, errorMessage } from '../../api';
import { useLive } from '../../state/live';
import { useToast } from '../../state/toast';
import { formatBytes, formatCount, relativeTime, useNow } from '../../lib/format';
import { Badge, ConfirmDialog, CopyButton, EmptyState, Notice, Spinner } from '../ui';
import { useServerPower } from '../ServerCard';

const PAGE_SIZE = 8;

// Modrinth reports loader names in `categories` alongside real content tags.
// LobbyForge only lists plugin-compatible projects, so hide the loader tags that
// would otherwise make a plugin look like a Fabric/Forge mod.
const LOADER_TAGS = new Set([
  'bukkit',
  'bungeecord',
  'datapack',
  'fabric',
  'folia',
  'forge',
  'geyser',
  'neoforge',
  'paper',
  'purpur',
  'quilt',
  'spigot',
  'sponge',
  'velocity',
  'waterfall',
]);

function ModIcon({ iconUrl, title }: { iconUrl: string | null; title: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="mod-icon" aria-hidden="true">
      <span className="mod-icon-fallback">{title.slice(0, 1).toUpperCase()}</span>
      {iconUrl && !failed && (
        <img src={iconUrl} alt="" loading="lazy" onError={() => setFailed(true)} referrerPolicy="no-referrer" />
      )}
    </span>
  );
}

export function ModsTab({ server }: { server: Server }) {
  const toast = useToast();
  const { upsertServer } = useLive();
  const { busy: powerBusy, run: runPower } = useServerPower();
  const now = useNow(30_000);

  const [data, setData] = useState<InstalledModsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionId, setActionId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<InstalledMod | null>(null);

  const [queryInput, setQueryInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOffset, setSearchOffset] = useState(0);
  const [searchNonce, setSearchNonce] = useState(0);
  const [searchResult, setSearchResult] = useState<ModSearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const eligible = server.software === 'paper';
  const locked = !server.hostOnline || (server.status !== 'stopped' && server.status !== 'error');
  const mods = data?.mods ?? [];
  const limit = data?.limit ?? 0;
  const limitReached = limit > 0 && mods.length >= limit;

  const reload = useCallback(async () => {
    try {
      const next = await api.get<InstalledModsResponse>(`/api/servers/${server.id}/mods`);
      setData(next);
      setLoadError(null);
      upsertServer({ ...server, modCount: next.mods.length });
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [server, upsertServer]);

  // Load when the server changes, and refresh when it finishes starting or stopping.
  useEffect(() => {
    setLoading(true);
    setData(null);
    setLoadError(null);
    setActionError(null);
    setRemoving(null);
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id, eligible]);

  useEffect(() => {
    if (server.status === 'stopped' || server.status === 'error' || server.status === 'running') {
      void reload();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.status]);

  // Search Modrinth through the API, filtered to this server's Minecraft version.
  useEffect(() => {
    if (!eligible) return;
    let cancelled = false;
    setSearching(true);
    setSearchError(null);
    const params = new URLSearchParams({
      q: searchQuery,
      limit: String(PAGE_SIZE),
      offset: String(searchOffset),
    });
    api
      .get<ModSearchResponse>(`/api/servers/${server.id}/mods/search?${params.toString()}`)
      .then((result) => {
        if (!cancelled) setSearchResult(result);
      })
      .catch((error) => {
        if (!cancelled) {
          setSearchError(errorMessage(error));
          setSearchResult(null);
        }
      })
      .finally(() => {
        if (!cancelled) setSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [server.id, eligible, searchQuery, searchOffset, searchNonce]);

  const installedProjectIds = useMemo(() => new Set(mods.map((mod) => mod.projectId)), [mods]);

  const onSearchSubmit = (event: FormEvent) => {
    event.preventDefault();
    setSearchOffset(0);
    setSearchQuery(queryInput.trim());
  };

  const install = async (hit: Pick<ModSearchHit, 'projectId' | 'title'>) => {
    if (actionId) return;
    setActionError(null);
    setActionId(`install:${hit.projectId}`);
    try {
      const result = await api.post<{ mod: InstalledMod }>(`/api/servers/${server.id}/mods`, { projectId: hit.projectId });
      toast.success(`Installed ${result.mod.title} ${result.mod.versionNumber}.`);
      await reload();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'ALREADY_INSTALLED') {
        toast.info(error.message);
        await reload();
      } else {
        setActionError(errorMessage(error));
        toast.error(errorMessage(error));
      }
    } finally {
      setActionId(null);
    }
  };

  const update = async (mod: InstalledMod) => {
    if (actionId) return;
    setActionError(null);
    setActionId(`update:${mod.id}`);
    try {
      const result = await api.post<{ mod: InstalledMod }>(`/api/servers/${server.id}/mods/${mod.id}/update`, {});
      toast.success(`Updated ${result.mod.title} to ${result.mod.versionNumber}.`);
      await reload();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'ALREADY_UP_TO_DATE') {
        toast.info(error.message);
        await reload();
      } else {
        setActionError(errorMessage(error));
        toast.error(errorMessage(error));
      }
    } finally {
      setActionId(null);
    }
  };

  const confirmRemove = async () => {
    if (!removing) return;
    const target = removing;
    setActionError(null);
    setActionId(`remove:${target.id}`);
    try {
      await api.delete(`/api/servers/${server.id}/mods/${target.id}`);
      toast.success(`Removed ${target.title} from the server.`);
      setRemoving(null);
      await reload();
    } catch (error) {
      setActionError(errorMessage(error));
      toast.error(errorMessage(error));
    } finally {
      setActionId(null);
      setRemoving(null);
    }
  };

  if (!eligible) {
    return (
      <div className="panel">
        <EmptyState icon={<Package size={26} />} title="Plugins aren’t available for this server">
          {data?.reason ??
            'Vanilla servers run Mojang’s unmodified server JAR, which cannot load plugins. Create a Paper server to install plugins from Modrinth.'}
          <div className="vanilla-note">
            <Info size={15} aria-hidden="true" />
            <span>
              Nothing is wrong with your server — it can still be started, played on and shared through Playit.gg. Plugins simply aren’t a
              Vanilla feature.
            </span>
          </div>
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="tab-stack">
      {locked && (
        <Notice
          tone={server.status === 'running' || server.status === 'starting' || server.status === 'stopping' ? 'warn' : 'warn'}
          title={
            !server.hostOnline
              ? 'Host agent offline'
              : server.status === 'stopped' || server.status === 'error'
                ? 'Plugins are unlocked'
                : 'Stop the server to change plugins'
          }
          action={
            (server.status === 'running' || server.status === 'starting') && server.hostOnline ? (
              <button type="button" className="btn btn-secondary btn-sm" disabled={powerBusy !== null} onClick={() => void runPower(server, 'stop')}>
                {powerBusy === 'stop' && <Spinner size={14} />} Stop server
              </button>
            ) : undefined
          }
        >
          {!server.hostOnline
            ? 'Start the host agent on this machine before installing, updating or removing plugins.'
            : server.status === 'stopped' || server.status === 'error'
              ? 'The server is stopped, so Modrinth plugins can be installed, updated or removed. They load the next time it starts.'
              : 'Minecraft keeps plugin JARs locked while the server is running. Stop it first — players will be disconnected while you manage plugins.'}
        </Notice>
      )}

      {actionError && (
        <div className="form-error" role="alert">
          <AlertCircle size={17} aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Installed plugins</h2>
            <p>
              Paper loader · Minecraft {data?.gameVersion ?? server.mcVersion} · read from this server’s <code>plugins/</code> folder
            </p>
          </div>
          <Badge tone={limitReached ? 'danger' : 'accent'}>
            {mods.length} / {limit || '—'} plugins
          </Badge>
        </div>

        {loading && !data ? (
          <div className="inline-loader">
            <Spinner size={20} /> Loading installed plugins…
          </div>
        ) : loadError && !data ? (
          <Notice
            tone="danger"
            title="Could not load plugins"
            action={
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void reload()}>
                Try again
              </button>
            }
          >
            {loadError}
          </Notice>
        ) : mods.length === 0 ? (
          <EmptyState icon={<Package size={26} />} title="No plugins installed yet">
            Search Modrinth below to add your first plugin. Only plugins compatible with Paper and Minecraft {server.mcVersion} are shown.
          </EmptyState>
        ) : (
          <ul className="mod-list">
            {mods.map((mod) => {
              const updating = actionId === `update:${mod.id}`;
              const deleting = actionId === `remove:${mod.id}`;
              return (
                <li key={mod.id} className="mod-row">
                  <ModIcon iconUrl={mod.iconUrl} title={mod.title} />
                  <div className="mod-info">
                    <div className="mod-title-row">
                      <strong>{mod.title}</strong>
                      <span className="tag">v{mod.versionNumber}</span>
                      {mod.updateAvailable && (
                        <Badge tone="accent">
                          <ArrowUpCircle size={12} aria-hidden="true" /> Update {mod.latestVersionNumber}
                        </Badge>
                      )}
                    </div>
                    {mod.description && <p className="mod-desc">{mod.description}</p>}
                    <div className="mod-meta">
                      <span>{mod.fileName}</span>
                      {mod.author && <span>by {mod.author}</span>}
                      {mod.fileSize ? <span>{formatBytes(mod.fileSize)}</span> : null}
                      <span>installed {relativeTime(mod.installedAt, now)}</span>
                      <a href={`${MCTOOLS.modrinthUrl}/plugin/${mod.slug}`} target="_blank" rel="noreferrer noopener">
                        Modrinth <ExternalLink size={11} aria-hidden="true" />
                      </a>
                    </div>
                  </div>
                  <div className="mod-actions">
                    {mod.updateAvailable && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={locked || actionId !== null}
                        onClick={() => void update(mod)}
                        title={locked ? 'Stop the server to update plugins' : `Update to ${mod.latestVersionNumber}`}
                      >
                        {updating ? <Spinner size={14} /> : <ArrowUpCircle size={15} aria-hidden="true" />}
                        Update
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm btn-danger-text"
                      disabled={locked || actionId !== null}
                      onClick={() => setRemoving(mod)}
                      title={locked ? 'Stop the server to remove plugins' : 'Remove plugin'}
                    >
                      {deleting ? <Spinner size={14} /> : <Trash2 size={15} aria-hidden="true" />}
                      Remove
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {limitReached && (
          <p className="panel-foot-note">
            You’ve reached the plugin limit for your plan ({limit} per server). Remove a plugin to install another, or wait for paid plans
            to become available.
          </p>
        )}
        <p className="panel-foot-note">
          <Info size={13} aria-hidden="true" /> Geyser, Floodgate and the ViaVersion compatibility jar for Bedrock cross-play are installed
          and removed from <strong>Settings → Bedrock cross-play (Geyser)</strong>, not from this list.
        </p>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Find plugins on Modrinth</h2>
            <p>
              Official Modrinth API results, filtered to Paper, Spigot, Bukkit and Purpur plugins for Minecraft {server.mcVersion}.
            </p>
          </div>
        </div>

        <form className="mod-search" onSubmit={onSearchSubmit} role="search">
          <div className="search-box search-box-lg">
            <Search size={17} aria-hidden="true" />
            <input
              type="search"
              placeholder="Search plugins — e.g. EssentialsX, LuckPerms, Chunky"
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              aria-label="Search Modrinth plugins"
              maxLength={100}
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={searching}>
            {searching ? <Spinner size={15} /> : <Search size={15} aria-hidden="true" />}
            Search
          </button>
        </form>

        {searchError && (
          <Notice
            tone="danger"
            title="Modrinth search failed"
            action={
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSearchNonce((value) => value + 1)}>
                Retry
              </button>
            }
          >
            {searchError}
          </Notice>
        )}

        {searching && !searchResult ? (
          <div className="inline-loader">
            <Spinner size={20} /> Asking Modrinth…
          </div>
        ) : searchResult && searchResult.hits.length === 0 ? (
          <EmptyState icon={<Search size={24} />} title="No compatible plugins found">
            {searchQuery
              ? `Nothing on Modrinth matches “${searchQuery}” for Paper on Minecraft ${server.mcVersion}. Try a different name or check that the plugin supports this version.`
              : `Modrinth has no Paper plugins listed for Minecraft ${server.mcVersion} yet.`}
          </EmptyState>
        ) : searchResult ? (
          <>
            <ul className={`search-results${searching ? ' is-refreshing' : ''}`}>
              {searchResult.hits.map((hit) => {
                const installed = installedProjectIds.has(hit.projectId);
                const crossplayManaged = isCrossplayProject(hit.projectId);
                const installing = actionId === `install:${hit.projectId}`;
                const blocked = locked || limitReached || actionId !== null;
                return (
                  <li key={hit.projectId} className="search-row">
                    <ModIcon iconUrl={hit.iconUrl} title={hit.title} />
                    <div className="search-info">
                      <div className="mod-title-row">
                        <strong>{hit.title}</strong>
                        <span className="search-author">by {hit.author}</span>
                      </div>
                      <p className="mod-desc">{hit.description}</p>
                      <div className="mod-meta">
                        <span>
                          <Download size={12} aria-hidden="true" /> {formatCount(hit.downloads)} downloads
                        </span>
                        {hit.categories
                          .filter((category) => !LOADER_TAGS.has(category))
                          .slice(0, 4)
                          .map((category) => (
                            <span key={category} className="tag tag-soft">
                              {category}
                            </span>
                          ))}
                      </div>
                    </div>
                    <div className="search-action">
                      {installed ? (
                        <Badge tone="ok">Installed</Badge>
                      ) : crossplayManaged ? (
                        <Badge tone="muted">Settings → Cross-play</Badge>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={blocked}
                          onClick={() => void install(hit)}
                          title={
                            locked
                              ? 'Stop the server to install plugins'
                              : limitReached
                                ? 'Plugin limit reached for your plan'
                                : `Install ${hit.title} for Minecraft ${server.mcVersion}`
                          }
                        >
                          {installing ? <Spinner size={14} /> : <Download size={14} aria-hidden="true" />}
                          {installing ? 'Installing…' : 'Install'}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="pager">
              <span className="pager-info">
                {searchResult.totalHits === 0
                  ? 'No results'
                  : `Showing ${searchResult.offset + 1}–${Math.min(searchResult.offset + searchResult.hits.length, searchResult.totalHits)} of ${formatCount(searchResult.totalHits)}`}
              </span>
              <div className="pager-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={searching || searchOffset === 0}
                  onClick={() => setSearchOffset(Math.max(0, searchOffset - PAGE_SIZE))}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={searching || searchOffset + PAGE_SIZE >= searchResult.totalHits}
                  onClick={() => setSearchOffset(searchOffset + PAGE_SIZE)}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        ) : null}

        <p className="panel-foot-note">
          Plugin files are downloaded only from Modrinth’s CDN (<code>cdn.modrinth.com</code>) and verified with SHA-512 on your host before
          they are saved. LobbyForge is not affiliated with Modrinth. <a href={MCTOOLS.modrinthDocsUrl} target="_blank" rel="noreferrer noopener">Modrinth API docs <ExternalLink size={11} aria-hidden="true" /></a>
        </p>
      </section>

      <ConfirmDialog
        open={removing !== null}
        title={`Remove ${removing?.title ?? 'plugin'}?`}
        message={
          <>
            <p>
              This deletes <code>{removing?.fileName}</code> from the server’s <code>plugins/</code> folder. Any data the plugin stored inside
              its own plugin folder is left alone.
            </p>
            <p className="muted">The server is stopped, so nothing is locked. You can reinstall it from Modrinth at any time.</p>
          </>
        }
        confirmLabel={actionId === `remove:${removing?.id}` ? 'Removing…' : 'Remove plugin'}
        tone="danger"
        busy={actionId === `remove:${removing?.id}`}
        onConfirm={() => void confirmRemove()}
        onCancel={() => {
          if (!actionId) setRemoving(null);
        }}
      />
    </div>
  );
}
