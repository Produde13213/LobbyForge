import crypto from 'node:crypto';
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  AgentEventMap,
  AgentEventName,
  AgentEventMessage,
  AgentResponseMessage,
  AgentWelcomeMessage,
  ApiToAgentMessage,
  HostInfo,
  PlayitState,
  ServerRuntimeSnapshot,
  ServerStatus,
} from '@lobbyforge/shared';
import { AppError } from './errors.ts';
import { SESSION_COOKIE, isOriginAllowed, parseCookies, sha256Hex } from './security.ts';
import { type HostRow, Store, nowIso, toHost, toServer } from './store.ts';

class AgentRpcError extends AppError {
  constructor(code: string, message: string, status = 502) {
    super(status, code, message);
    this.name = 'AgentRpcError';
  }
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface AgentConnection {
  ws: WebSocket;
  hostId: string;
  pending: Map<string, PendingRequest>;
  alive: boolean;
}

interface DashboardConnection {
  ws: WebSocket;
  userId: string;
  sessionId: string;
  alive: boolean;
}

function parseMessage(data: unknown): unknown {
  try {
    const text = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export class AgentHub {
  private readonly agentWss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  private readonly dashboardWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  private readonly agents = new Map<string, AgentConnection>();
  private readonly dashboards = new Set<DashboardConnection>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(private readonly store: Store) {}

  attach(server: http.Server): void {
    server.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket, head));
    this.heartbeatTimer = setInterval(() => this.heartbeat(), 25_000);
    this.heartbeatTimer.unref?.();
  }

  close(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    for (const conn of this.agents.values()) {
      try {
        conn.ws.close(1001, 'Server shutting down');
      } catch {
        /* ignore */
      }
    }
    for (const conn of this.dashboards) {
      try {
        conn.ws.close(1001, 'Server shutting down');
      } catch {
        /* ignore */
      }
    }
    this.agentWss.close();
    this.dashboardWss.close();
  }

  private heartbeat(): void {
    for (const conn of this.agents.values()) {
      if (!conn.alive) {
        conn.ws.terminate();
        continue;
      }
      conn.alive = false;
      try {
        conn.ws.ping();
      } catch {
        /* ignore */
      }
    }
    for (const conn of this.dashboards) {
      if (!conn.alive) {
        conn.ws.terminate();
        continue;
      }
      conn.alive = false;
      try {
        conn.ws.ping();
      } catch {
        /* ignore */
      }
    }
  }

  private rejectUpgrade(socket: Duplex, status: number, message: string): void {
    try {
      socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    } catch {
      /* ignore */
    }
    socket.destroy();
  }

  private handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    let pathname = '';
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      this.rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    if (pathname === '/ws/agent') {
      const auth = req.headers.authorization ?? '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      const host = token ? this.store.getHostRowByTokenHash(sha256Hex(token)) : undefined;
      if (!host) {
        this.rejectUpgrade(socket, 401, 'Unauthorized');
        return;
      }
      if (req.headers.origin && !isOriginAllowed(req.headers.origin, req as never)) {
        this.rejectUpgrade(socket, 403, 'Forbidden');
        return;
      }
      this.agentWss.handleUpgrade(req, socket, head, (ws) => this.onAgentConnected(ws, host));
      return;
    }

    if (pathname === '/ws/dashboard') {
      const cookies = parseCookies(req.headers.cookie);
      const token = cookies[SESSION_COOKIE];
      const session = token ? this.store.getSessionWithUser(sha256Hex(token)) : undefined;
      if (!session) {
        this.rejectUpgrade(socket, 401, 'Unauthorized');
        return;
      }
      if (req.headers.origin && !isOriginAllowed(req.headers.origin, req as never)) {
        this.rejectUpgrade(socket, 403, 'Forbidden');
        return;
      }
      this.dashboardWss.handleUpgrade(req, socket, head, (ws) =>
        this.onDashboardConnected(ws, session.user.id, session.session.id),
      );
      return;
    }

    this.rejectUpgrade(socket, 404, 'Not Found');
  }

  private onAgentConnected(ws: WebSocket, host: HostRow): void {
    const previous = this.agents.get(host.id);
    if (previous) {
      this.rejectPending(previous, new AgentRpcError('AGENT_REPLACED', 'A newer agent connection replaced this one.', 409));
      try {
        previous.ws.close(4001, 'Replaced by a newer connection');
      } catch {
        /* ignore */
      }
    }
    const conn: AgentConnection = { ws, hostId: host.id, pending: new Map(), alive: true };
    this.agents.set(host.id, conn);
    this.store.updateHostStatus(host.id, 'online');
    this.send(ws, {
      type: 'welcome',
      hostId: host.id,
      hostName: host.name,
    } satisfies AgentWelcomeMessage);
    this.broadcastHostUpdated(host.id);

    ws.on('pong', () => {
      conn.alive = true;
    });
    ws.on('message', (data) => {
      conn.alive = true;
      const message = parseMessage(data) as { type?: string } | null;
      if (!message || typeof message !== 'object') return;
      if (message.type === 'event') {
        const event = message as AgentEventMessage;
        try {
          this.handleAgentEvent(host.id, event.event, event.payload);
        } catch (error) {
          console.error(`[hub] Failed to apply agent event ${String(event.event)}:`, (error as Error).message);
        }
      } else if (message.type === 'res') {
        const response = message as AgentResponseMessage;
        const pending = conn.pending.get(response.id);
        if (!pending) return;
        conn.pending.delete(response.id);
        clearTimeout(pending.timer);
        if (response.ok) pending.resolve(response.data);
        else {
          pending.reject(
            new AgentRpcError(response.error?.code ?? 'AGENT_ERROR', response.error?.message ?? 'The host agent rejected the request.'),
          );
        }
      }
    });
    ws.on('close', () => {
      if (this.agents.get(host.id) !== conn) return;
      this.agents.delete(host.id);
      this.rejectPending(conn, new AgentRpcError('HOST_OFFLINE', 'The host agent disconnected before responding.', 409));
      this.store.updateHostStatus(host.id, 'offline');
      this.broadcastHostUpdated(host.id);
      this.broadcastServersForHost(host.id);
    });
    ws.on('error', () => {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    });
  }

  private onDashboardConnected(ws: WebSocket, userId: string, sessionId: string): void {
    const conn: DashboardConnection = { ws, userId, sessionId, alive: true };
    this.dashboards.add(conn);
    ws.on('pong', () => {
      conn.alive = true;
    });
    ws.on('message', (data) => {
      conn.alive = true;
      const message = parseMessage(data) as { type?: string } | null;
      if (message?.type === 'ping') this.send(ws, { type: 'pong' });
    });
    ws.on('close', () => {
      this.dashboards.delete(conn);
    });
    ws.on('error', () => {
      this.dashboards.delete(conn);
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    });
    this.send(ws, { type: 'ready' });
  }

  private rejectPending(conn: AgentConnection, error: Error): void {
    for (const pending of conn.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    conn.pending.clear();
  }

  private send(ws: WebSocket, message: unknown): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(message));
    } catch {
      /* ignore */
    }
  }

  isHostOnline(hostId: string): boolean {
    return this.agents.has(hostId);
  }

  kickHost(hostId: string): void {
    const conn = this.agents.get(hostId);
    if (!conn) return;
    this.rejectPending(conn, new AgentRpcError('HOST_REMOVED', 'This host was unpaired.', 409));
    this.agents.delete(hostId);
    try {
      conn.ws.close(4003, 'Host unpaired');
    } catch {
      /* ignore */
    }
    this.store.updateHostStatus(hostId, 'offline');
    this.broadcastHostUpdated(hostId);
  }

  async request<T = unknown>(
    hostId: string,
    op: string,
    payload: unknown,
    timeoutMs = 20_000,
  ): Promise<T> {
    const conn = this.agents.get(hostId);
    if (!conn) {
      throw new AgentRpcError('HOST_OFFLINE', 'The host agent is offline. Make sure the host PC and LobbyForge agent are running.', 409);
    }
    const id = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        conn.pending.delete(id);
        reject(new AgentRpcError('AGENT_TIMEOUT', `The host agent did not respond to "${op}" in time.`, 504));
      }, timeoutMs);
      timer.unref?.();
      conn.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      const message: ApiToAgentMessage = { type: 'req', id, op, payload };
      try {
        conn.ws.send(JSON.stringify(message));
      } catch {
        clearTimeout(timer);
        conn.pending.delete(id);
        reject(new AgentRpcError('HOST_OFFLINE', 'Could not send the request to the host agent.', 502));
      }
    });
  }

  // ----- events -> database + dashboards ----------------------------------

  private ownerOfHost(hostId: string): string | null {
    return this.store.getHostRowById(hostId)?.user_id ?? null;
  }

  private handleAgentEvent(hostId: string, event: AgentEventName, payload: unknown): void {
    switch (event) {
      case 'host.hello':
        this.handleHello(hostId, payload as AgentEventMap['host.hello']);
        break;
      case 'host.playit':
        this.handlePlayit(hostId, payload as PlayitState);
        break;
      case 'server.install':
        this.handleInstall(payload as AgentEventMap['server.install']);
        break;
      case 'server.status':
        this.handleStatus(payload as AgentEventMap['server.status']);
        break;
      case 'server.stats':
        this.handleStats(payload as AgentEventMap['server.stats']);
        break;
      case 'server.players':
        this.handlePlayers(payload as AgentEventMap['server.players']);
        break;
      case 'server.log':
        this.handleLog(payload as AgentEventMap['server.log']);
        break;
      default:
        break;
    }
  }

  private handleHello(hostId: string, payload: AgentEventMap['host.hello']): void {
    if (!payload || typeof payload !== 'object' || !payload.info) return;
    const info = payload.info as HostInfo;
    if (typeof info.hostname !== 'string' || typeof info.platform !== 'string') return;
    this.store.updateHostInfo(hostId, info);
    const runtimeById = new Map<string, ServerRuntimeSnapshot>();
    for (const snapshot of payload.runtime ?? []) {
      if (snapshot && typeof snapshot.serverId === 'string') runtimeById.set(snapshot.serverId, snapshot);
    }
    const rows = this.store.listServerRowsForHost(hostId);
    for (const row of rows) {
      const runtime = runtimeById.get(row.id);
      if (runtime) {
        const runtimeStatus = runtime.status as ServerStatus;
        if (row.status === 'installing') {
          if (runtimeStatus === 'error') {
            this.store.updateInstallState(row.id, {
              stage: 'error',
              progress: row.install_progress,
              message: runtime.error ?? 'Installation failed.',
              error: runtime.error ?? 'Installation failed.',
            });
            this.store.updateServerStatus(row.id, { status: 'error', error: runtime.error ?? 'Installation failed.' });
          } else if (runtimeStatus === 'stopped' || runtimeStatus === 'running' || runtimeStatus === 'starting') {
            this.store.updateInstallState(row.id, {
              stage: 'ready',
              progress: 100,
              message: 'Installation complete.',
            });
            this.store.updateServerStatus(row.id, {
              status: runtimeStatus === 'stopped' ? 'stopped' : runtimeStatus,
              error: runtime.error ?? null,
              startedAt: runtime.startedAt ?? null,
            });
          }
        } else {
          const status: ServerStatus = runtimeStatus === 'offline' || runtimeStatus === 'installing' ? 'stopped' : runtimeStatus;
          this.store.updateServerStatus(row.id, {
            status,
            error: status === 'error' ? runtime.error ?? 'The server reported an error.' : null,
            startedAt: runtime.startedAt ?? null,
          });
        }
        if (runtime.status === 'running' || runtime.status === 'starting') {
          this.store.updateServerPlayers(row.id, runtime.playersOnline, runtime.playersMax, runtime.playerNames ?? []);
          if (runtime.stats) {
            this.store.updateServerStats(row.id, runtime.stats.cpuPercent, runtime.stats.memoryBytes);
          }
        }
      } else if (row.status === 'installing') {
        this.store.updateInstallState(row.id, {
          stage: 'error',
          progress: row.install_progress,
          message: 'The host agent restarted during installation. Delete this server and create it again.',
          error: 'The host agent restarted during installation. Delete this server and create it again.',
        });
        this.store.updateServerStatus(row.id, {
          status: 'error',
          error: 'The host agent restarted during installation. Delete this server and create it again.',
        });
      } else {
        const message = 'Server files were not found on the host. Delete this server and create it again.';
        this.store.updateServerStatus(row.id, { status: 'error', error: message });
      }
    }
    this.broadcastHostUpdated(hostId);
    this.broadcastServersForHost(hostId);
  }

  private handlePlayit(hostId: string, payload: PlayitState): void {
    if (!payload || typeof payload !== 'object' || typeof payload.status !== 'string') return;
    // Whitelist the fields we persist: this event must never carry account secrets.
    const sanitized: PlayitState = {
      status: payload.status,
      installed: Boolean(payload.installed),
      version: typeof payload.version === 'string' ? payload.version : null,
      binaryVersion: typeof payload.binaryVersion === 'string' ? payload.binaryVersion : null,
      phase: typeof payload.phase === 'string' ? payload.phase : null,
      message: typeof payload.message === 'string' ? payload.message.slice(0, 500) : null,
      claimUrl: typeof payload.claimUrl === 'string' && payload.claimUrl.startsWith('https://playit.gg/') ? payload.claimUrl : null,
      claimStatus: payload.claimStatus === 'waiting' || payload.claimStatus === 'approved' || payload.claimStatus === 'error' ? payload.claimStatus : 'idle',
      claimError: typeof payload.claimError === 'string' ? payload.claimError.slice(0, 500) : null,
      claimExpiresAt: typeof payload.claimExpiresAt === 'string' ? payload.claimExpiresAt : null,
      tunnels: Array.isArray(payload.tunnels)
        ? payload.tunnels
            .filter((tunnel) => tunnel && typeof tunnel.id === 'string' && typeof tunnel.displayAddress === 'string')
            .map((tunnel) => ({
              id: tunnel.id,
              displayAddress: tunnel.displayAddress,
              destination: String(tunnel.destination ?? ''),
              isDisabled: Boolean(tunnel.isDisabled),
              disabledReason: tunnel.disabledReason ?? null,
              certificate: tunnel.certificate ?? null,
            }))
        : [],
      pendingTunnels: Array.isArray(payload.pendingTunnels)
        ? payload.pendingTunnels
            .filter((tunnel) => tunnel && typeof tunnel.id === 'string')
            .map((tunnel) => ({ id: tunnel.id, statusMsg: String(tunnel.statusMsg ?? '') }))
        : [],
      notices: Array.isArray(payload.notices)
        ? payload.notices
            .filter((notice) => notice && typeof notice.message === 'string')
            .map((notice) => ({
              priority: String(notice.priority ?? 'info'),
              message: notice.message,
              resolveLink: notice.resolveLink ?? null,
            }))
        : [],
      accountStatus: typeof payload.accountStatus === 'string' ? payload.accountStatus : null,
      loginLink: typeof payload.loginLink === 'string' ? payload.loginLink : null,
      agentId: typeof payload.agentId === 'string' ? payload.agentId : null,
      bytesIn: Number.isFinite(payload.bytesIn) ? payload.bytesIn : 0,
      bytesOut: Number.isFinite(payload.bytesOut) ? payload.bytesOut : 0,
      activeTcp: Number.isFinite(payload.activeTcp) ? payload.activeTcp : 0,
      activeUdp: Number.isFinite(payload.activeUdp) ? payload.activeUdp : 0,
      updatedAt: typeof payload.updatedAt === 'string' ? payload.updatedAt : nowIso(),
    };
    this.store.updateHostPlayit(hostId, sanitized);
    this.broadcastHostUpdated(hostId);
  }

  private handleInstall(payload: AgentEventMap['server.install']): void {
    const row = this.store.getServerRow(payload.serverId);
    if (!row) return;
    if (payload.stage === 'ready') {
      this.store.updateInstallState(row.id, { stage: 'ready', progress: 100, message: payload.message || 'Installation complete.' });
    } else if (payload.stage === 'error') {
      this.store.updateInstallState(row.id, {
        stage: 'error',
        progress: row.install_progress,
        message: payload.error ?? payload.message ?? 'Installation failed.',
        error: payload.error ?? payload.message ?? 'Installation failed.',
      });
      this.store.updateServerStatus(row.id, { status: 'error', error: payload.error ?? payload.message ?? 'Installation failed.' });
    } else {
      this.store.updateInstallState(row.id, {
        stage: payload.stage,
        progress: Math.max(0, Math.min(100, Math.round(payload.progress))),
        message: payload.message,
      });
    }
    this.broadcastServerUpdated(row.id);
  }

  private handleStatus(payload: AgentEventMap['server.status']): void {
    const row = this.store.getServerRow(payload.serverId);
    if (!row) return;
    if (row.install_stage !== 'ready') return;
    const allowed: ServerStatus[] = ['stopped', 'starting', 'running', 'stopping', 'error'];
    if (!allowed.includes(payload.status)) return;
    const nextStartedAt =
      payload.startedAt !== undefined
        ? payload.startedAt
        : payload.status === 'stopped' || payload.status === 'error'
          ? null
          : row.started_at;
    this.store.updateServerStatus(row.id, {
      status: payload.status,
      error: payload.status === 'error' ? payload.error ?? 'The server reported an error.' : null,
      exitCode: payload.exitCode ?? null,
      startedAt: nextStartedAt,
    });
    this.broadcastServerUpdated(row.id);
  }

  private handleStats(payload: AgentEventMap['server.stats']): void {
    const row = this.store.getServerRow(payload.serverId);
    if (!row) return;
    this.store.updateServerStats(row.id, payload.cpuPercent, payload.memoryBytes);
    this.emitToUser(row.user_id, {
      type: 'server.stats',
      serverId: row.id,
      cpuPercent: payload.cpuPercent,
      memoryBytes: payload.memoryBytes,
      sampledAt: payload.sampledAt,
    });
  }

  private handlePlayers(payload: AgentEventMap['server.players']): void {
    const row = this.store.getServerRow(payload.serverId);
    if (!row) return;
    this.store.updateServerPlayers(row.id, payload.online, payload.max, payload.names);
    this.emitToUser(row.user_id, {
      type: 'server.players',
      serverId: row.id,
      online: payload.online,
      max: payload.max,
      names: payload.names,
    });
  }

  private handleLog(payload: AgentEventMap['server.log']): void {
    const row = this.store.getServerRow(payload.serverId);
    if (!row) return;
    this.emitToUser(row.user_id, { type: 'server.log', serverId: row.id, entry: payload.entry });
  }

  private emitToUser(userId: string | null, message: unknown): void {
    if (!userId) return;
    let serialized: string | null = null;
    for (const conn of this.dashboards) {
      if (conn.userId !== userId || conn.ws.readyState !== WebSocket.OPEN) continue;
      serialized ??= JSON.stringify(message);
      try {
        conn.ws.send(serialized);
      } catch {
        /* ignore */
      }
    }
  }

  broadcastHostUpdated(hostId: string): void {
    const row = this.store.getHostRowById(hostId);
    if (!row || !row.user_id) return;
    const host = toHost(row, this.store.countServersForHost(hostId));
    this.emitToUser(row.user_id, { type: 'host.updated', host });
  }

  broadcastServersForHost(hostId: string): void {
    for (const row of this.store.listServerRowsForHost(hostId)) {
      this.broadcastServerUpdated(row.id, { onlyIfOnline: true });
    }
  }

  broadcastServerUpdated(serverId: string, _options: { onlyIfOnline?: boolean } = {}): void {
    const view = this.store.getServerViewById(serverId);
    if (!view) return;
    this.emitToUser(view.user_id, { type: 'server.updated', server: toServer(view) });
  }

  notifyHostsForUser(userId: string): void {
    for (const row of this.store.listHostRowsForUser(userId)) {
      this.broadcastHostUpdated(row.id);
    }
  }

  notifyHostDeleted(userId: string, hostId: string): void {
    this.emitToUser(userId, { type: 'host.deleted', hostId });
  }

  notifyServerDeleted(ownerId: string, serverId: string, hostId: string): void {
    this.emitToUser(ownerId, { type: 'server.deleted', serverId, hostId });
  }
}
