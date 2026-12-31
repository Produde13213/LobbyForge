import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Host, Server, ServerLogEntry } from '@lobbyforge/shared';
import { api, WS_BASE, type HostsResponse, type LogsResponse, type ServersResponse } from '../api';
import { useAuth } from './auth';

export type WsStatus = 'connecting' | 'live' | 'offline';

const MAX_LOGS_PER_SERVER = 1500;

interface LiveContextValue {
  hosts: Host[];
  servers: Server[];
  logs: Record<string, ServerLogEntry[]>;
  ws: WsStatus;
  /** True once hosts and servers have been loaded for the signed-in account. */
  ready: boolean;
  refreshAll: () => Promise<void>;
  refreshHosts: () => Promise<void>;
  refreshServers: () => Promise<void>;
  upsertHost: (host: Host) => void;
  upsertServer: (server: Server) => void;
  loadLogs: (serverId: string) => Promise<void>;
  clearLogs: (serverId: string) => void;
}

const LiveContext = createContext<LiveContextValue | null>(null);

function logKey(entry: ServerLogEntry): string {
  return `${entry.ts}\u0000${entry.stream}\u0000${entry.line}`;
}

function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  const index = list.findIndex((existing) => existing.id === item.id);
  if (index === -1) return [...list, item];
  const next = list.slice();
  next[index] = item;
  return next;
}

export function LiveProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [hosts, setHosts] = useState<Host[]>([]);
  const [servers, setServers] = useState<Server[]>([]);
  const [logs, setLogs] = useState<Record<string, ServerLogEntry[]>>({});
  const [ws, setWs] = useState<WsStatus>('offline');
  const [ready, setReady] = useState(false);
  const loadedFor = useRef<string | null>(null);

  const refreshHosts = useCallback(async () => {
    const data = await api.get<HostsResponse>('/api/hosts');
    setHosts(data.hosts);
  }, []);

  const refreshServers = useCallback(async () => {
    const data = await api.get<ServersResponse>('/api/servers');
    setServers(data.servers);
  }, []);

  const refreshAll = useCallback(async () => {
    const [hostData, serverData] = await Promise.all([
      api.get<HostsResponse>('/api/hosts'),
      api.get<ServersResponse>('/api/servers'),
    ]);
    setHosts(hostData.hosts);
    setServers(serverData.servers);
  }, []);

  const upsertHost = useCallback((host: Host) => {
    setHosts((current) => upsertById(current, host));
  }, []);

  const upsertServer = useCallback((server: Server) => {
    setServers((current) => upsertById(current, server));
  }, []);

  const clearLogs = useCallback((serverId: string) => {
    setLogs((current) => {
      if (!(serverId in current)) return current;
      const next = { ...current };
      delete next[serverId];
      return next;
    });
  }, []);

  const loadLogs = useCallback(async (serverId: string) => {
    try {
      const data = await api.get<LogsResponse>(`/api/servers/${serverId}/logs?limit=600`);
      setLogs((current) => {
        const existing = current[serverId] ?? [];
        const seen = new Set(existing.map(logKey));
        const missing = data.entries.filter((entry) => !seen.has(logKey(entry)));
        return {
          ...current,
          [serverId]: [...missing, ...existing].slice(-MAX_LOGS_PER_SERVER),
        };
      });
    } catch {
      // The logs endpoint is best-effort; live events may still arrive over the socket.
    }
  }, []);

  // Reset when the signed-in account changes or signs out.
  useEffect(() => {
    if (!userId) {
      setHosts([]);
      setServers([]);
      setLogs({});
      setWs('offline');
      setReady(false);
      loadedFor.current = null;
      return;
    }
    if (loadedFor.current !== userId) {
      setReady(false);
      setHosts([]);
      setServers([]);
      setLogs({});
      loadedFor.current = userId;
    }
  }, [userId]);

  // Dashboard WebSocket with automatic reconnect.
  useEffect(() => {
    if (!userId) return;
    let disposed = false;
    let socket: WebSocket | null = null;
    let retryTimer: number | null = null;
    let attempts = 0;
    let receivedReady = false;

    const scheduleReconnect = () => {
      if (disposed || retryTimer !== null) return;
      const delay = Math.min(10_000, 1000 * 2 ** Math.min(attempts, 3));
      attempts += 1;
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        connect();
      }, delay);
    };

    const handleMessage = (raw: string) => {
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return;
      }
      switch (message.type) {
        case 'ready': {
          receivedReady = true;
          attempts = 0;
          setWs('live');
          setReady(true);
          // Resynchronise after any gap in connectivity.
          void refreshAll().catch(() => undefined);
          break;
        }
        case 'host.updated': {
          const host = message.host as Host | undefined;
          if (host?.id) setHosts((current) => upsertById(current, host));
          break;
        }
        case 'host.deleted': {
          const hostId = message.hostId as string | undefined;
          if (hostId) setHosts((current) => current.filter((host) => host.id !== hostId));
          break;
        }
        case 'server.updated': {
          const server = message.server as Server | undefined;
          if (server?.id) setServers((current) => upsertById(current, server));
          break;
        }
        case 'server.deleted': {
          const serverId = message.serverId as string | undefined;
          if (serverId) {
            setServers((current) => current.filter((server) => server.id !== serverId));
            setLogs((current) => {
              if (!(serverId in current)) return current;
              const next = { ...current };
              delete next[serverId];
              return next;
            });
          }
          break;
        }
        case 'server.stats': {
          const serverId = message.serverId as string | undefined;
          if (!serverId) break;
          const cpuPercent = typeof message.cpuPercent === 'number' ? message.cpuPercent : 0;
          const memoryBytes = typeof message.memoryBytes === 'number' ? message.memoryBytes : 0;
          setServers((current) =>
            current.map((server) => (server.id === serverId ? { ...server, cpuPercent, memoryBytes } : server)),
          );
          break;
        }
        case 'server.players': {
          const serverId = message.serverId as string | undefined;
          if (!serverId) break;
          const online = typeof message.online === 'number' ? message.online : 0;
          const max = typeof message.max === 'number' ? message.max : 0;
          const names = Array.isArray(message.names) ? (message.names as string[]) : [];
          setServers((current) =>
            current.map((server) =>
              server.id === serverId
                ? { ...server, playersOnline: online, playersMax: max || server.playersMax, playerNames: names }
                : server,
            ),
          );
          break;
        }
        case 'server.log': {
          const serverId = message.serverId as string | undefined;
          const entry = message.entry as ServerLogEntry | undefined;
          if (!serverId || !entry || typeof entry.line !== 'string') break;
          setLogs((current) => {
            const existing = current[serverId] ?? [];
            const next = [...existing, entry];
            if (next.length > MAX_LOGS_PER_SERVER) next.splice(0, next.length - MAX_LOGS_PER_SERVER);
            return { ...current, [serverId]: next };
          });
          break;
        }
        default:
          break;
      }
    };

    const connect = () => {
      if (disposed) return;
      setWs('connecting');
      let next: WebSocket;
      try {
        next = new WebSocket(`${WS_BASE}/ws/dashboard`);
      } catch {
        setWs('offline');
        scheduleReconnect();
        return;
      }
      socket = next;
      next.onopen = () => {
        // Wait for the server's "ready" frame before reporting live.
      };
      next.onmessage = (event) => {
        if (disposed) return;
        if (typeof event.data === 'string') handleMessage(event.data);
      };
      next.onerror = () => {
        // onclose always follows; reconnect is handled there.
      };
      next.onclose = () => {
        if (disposed) return;
        if (socket === next) socket = null;
        setWs('offline');
        if (!receivedReady) setReady((current) => current || loadedFor.current === userId);
        scheduleReconnect();
      };
    };

    // Initial data load for the account (also happens on every API reconnect via "ready").
    void refreshAll()
      .then(() => {
        if (!disposed && !receivedReady) setReady(true);
      })
      .catch(() => {
        if (!disposed) setWs('offline');
      });

    connect();

    const pingTimer = window.setInterval(() => {
      if (socket?.readyState === WebSocket.OPEN) {
        try {
          socket.send(JSON.stringify({ type: 'ping' }));
        } catch {
          /* ignore */
        }
      }
    }, 25_000);

    return () => {
      disposed = true;
      window.clearInterval(pingTimer);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (socket) {
        socket.onclose = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onopen = null;
        try {
          socket.close();
        } catch {
          /* ignore */
        }
      }
    };
  }, [userId, refreshAll]);

  const value = useMemo<LiveContextValue>(
    () => ({
      hosts,
      servers,
      logs,
      ws,
      ready,
      refreshAll,
      refreshHosts,
      refreshServers,
      upsertHost,
      upsertServer,
      loadLogs,
      clearLogs,
    }),
    [hosts, servers, logs, ws, ready, refreshAll, refreshHosts, refreshServers, upsertHost, upsertServer, loadLogs, clearLogs],
  );

  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

export function useLive(): LiveContextValue {
  const context = useContext(LiveContext);
  if (!context) throw new Error('useLive must be used inside LiveProvider');
  return context;
}
