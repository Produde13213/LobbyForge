import { WebSocket } from 'ws';
import type { AgentEventMap, AgentEventName } from '@lobbyforge/shared';

export interface ConnectionCallbacks {
  onOpen: () => void | Promise<void>;
  onWelcome: (message: { hostId: string; hostName: string }) => void;
  onClosed: (code: number, reason: string) => void;
  onRejected: (statusCode: number) => void;
  onRequest: (id: string, op: string, payload: unknown) => void;
}

/**
 * Persistent WebSocket link from the host agent to the LobbyForge API.
 * Events emitted while disconnected are dropped: the agent sends a complete
 * runtime snapshot in `host.hello` right after every reconnect.
 */
export class AgentConnection {
  private ws: WebSocket | null = null;
  private closedByUs = false;
  private credential: string;

  constructor(
    private readonly apiUrl: string,
    credential: string,
    private readonly callbacks: ConnectionCallbacks,
  ) {
    this.credential = credential;
  }

  setCredential(credential: string): void {
    this.credential = credential;
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect(): void {
    this.closedByUs = false;
    let url: URL;
    try {
      url = new URL('/ws/agent', this.apiUrl);
    } catch {
      this.callbacks.onRejected(0);
      return;
    }
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(url, {
      headers: {
        Authorization: `Bearer ${this.credential}`,
        'User-Agent': 'LobbyForge-Agent/0.1.0',
      },
      handshakeTimeout: 12_000,
      maxPayload: 1024 * 1024,
      perMessageDeflate: false,
    });
    this.ws = ws;
    let settled = false;

    ws.on('unexpected-response', (_request, response) => {
      if (settled) return;
      settled = true;
      const status = response.statusCode ?? 0;
      if (this.ws === ws) this.ws = null;
      response.resume();
      if (!this.closedByUs) this.callbacks.onRejected(status);
    });

    ws.on('open', () => {
      if (this.ws !== ws) {
        try {
          ws.terminate();
        } catch {
          /* ignore */
        }
        return;
      }
      void Promise.resolve(this.callbacks.onOpen()).catch(() => undefined);
    });

    ws.on('message', (raw) => {
      let message: { type?: string; id?: string; op?: string; payload?: unknown; hostId?: string; hostName?: string };
      try {
        message = JSON.parse(typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw));
      } catch {
        return;
      }
      if (!message || typeof message !== 'object') return;
      if (message.type === 'welcome') {
        this.callbacks.onWelcome({ hostId: String(message.hostId ?? ''), hostName: String(message.hostName ?? '') });
      } else if (message.type === 'req' && typeof message.id === 'string' && typeof message.op === 'string') {
        this.callbacks.onRequest(message.id, message.op, message.payload);
      }
    });

    ws.on('close', (code, reasonBuffer) => {
      if (this.ws === ws) this.ws = null;
      if (settled) return;
      settled = true;
      if (this.closedByUs) return;
      const reason = Buffer.isBuffer(reasonBuffer) ? reasonBuffer.toString('utf8') : String(reasonBuffer ?? '');
      this.callbacks.onClosed(code, reason);
    });

    ws.on('error', () => {
      // 'close' (or 'unexpected-response') always follows, which is where reconnects are scheduled.
    });
  }

  sendEvent<K extends AgentEventName>(event: K, payload: AgentEventMap[K]): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify({ type: 'event', event, payload }));
      return true;
    } catch {
      return false;
    }
  }

  sendResponse(id: string, ok: boolean, data?: unknown, error?: { code: string; message: string }): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(ok ? { type: 'res', id, ok: true, data } : { type: 'res', id, ok: false, error }));
    } catch {
      /* ignore */
    }
  }

  close(): void {
    this.closedByUs = true;
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    try {
      if (ws.readyState === WebSocket.OPEN) ws.close(1000, 'Agent shutting down');
      else ws.terminate();
    } catch {
      /* ignore */
    }
  }
}
