import { useMemo, useState } from 'react';
import { Plus, Search, Server as ServerIcon } from 'lucide-react';
import type { ServerStatus } from '@lobbyforge/shared';
import { useLive } from '../state/live';
import { NewServerModal } from '../components/NewServerModal';
import { ServerCard } from '../components/ServerCard';
import { EmptyState, PageLoader } from '../components/ui';

type FilterKey = 'all' | 'running' | 'stopped' | 'error' | 'installing';

const FILTERS: Array<{ key: FilterKey; label: string; match: (status: ServerStatus) => boolean }> = [
  { key: 'all', label: 'All', match: () => true },
  { key: 'running', label: 'Running', match: (status) => status === 'running' || status === 'starting' },
  { key: 'stopped', label: 'Stopped', match: (status) => status === 'stopped' || status === 'stopping' || status === 'offline' },
  { key: 'installing', label: 'Installing', match: (status) => status === 'installing' },
  { key: 'error', label: 'Needs attention', match: (status) => status === 'error' },
];

export function ServersPage() {
  const { servers, hosts, ready } = useLive();
  const [newOpen, setNewOpen] = useState(false);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [query, setQuery] = useState('');

  const hostMap = useMemo(() => new Map(hosts.map((host) => [host.id, host])), [hosts]);
  const activeFilter = FILTERS.find((item) => item.key === filter) ?? FILTERS[0]!;
  const visible = useMemo(() => {
    const text = query.trim().toLowerCase();
    return servers
      .filter((server) => activeFilter.match(server.status))
      .filter(
        (server) =>
          !text ||
          server.name.toLowerCase().includes(text) ||
          server.versionLabel.toLowerCase().includes(text) ||
          server.hostName.toLowerCase().includes(text),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [servers, activeFilter, query]);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="page-eyebrow">Servers</p>
          <h1>Every server, one place</h1>
          <p className="page-sub">Paper and Vanilla Minecraft Java servers running on your hosts. Status updates arrive live.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-primary" onClick={() => setNewOpen(true)}>
            <Plus size={17} aria-hidden="true" /> New server
          </button>
        </div>
      </header>

      <div className="toolbar">
        <div className="tabs" role="tablist" aria-label="Filter servers by status">
          {FILTERS.map((item) => {
            const count = servers.filter((server) => item.match(server.status)).length;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={filter === item.key}
                className={`tab${filter === item.key ? ' active' : ''}`}
                onClick={() => setFilter(item.key)}
              >
                {item.label} <span className="tab-count">{count}</span>
              </button>
            );
          })}
        </div>
        <div className="search-box">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            placeholder="Search by name, version or host"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search servers"
          />
        </div>
      </div>

      {!ready && servers.length === 0 ? (
        <PageLoader label="Loading servers…" />
      ) : visible.length === 0 ? (
        <div className="panel">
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
              Paper and Vanilla servers install straight onto your host with verified official downloads.
            </EmptyState>
          ) : (
            <EmptyState icon={<Search size={26} />} title="Nothing matches those filters">
              Try another status tab or clear the search box.
            </EmptyState>
          )}
        </div>
      ) : (
        <div className="server-grid server-grid-wide">
          {visible.map((server) => (
            <ServerCard key={server.id} server={server} host={hostMap.get(server.hostId) ?? null} />
          ))}
        </div>
      )}

      <NewServerModal open={newOpen} onClose={() => setNewOpen(false)} />
    </div>
  );
}
