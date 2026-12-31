import type {
  AccountLimits,
  CatalogResponse,
  Host,
  MeResponse,
  ModSearchResponse,
  PlayitState,
  Server,
  SessionInfo,
  InstalledModsResponse,
} from '@lobbyforge/shared';

export const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');
export const WS_BASE = API_BASE
  ? API_BASE.replace(/^http/i, 'ws')
  : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      credentials: 'include',
      headers: body !== undefined ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the LobbyForge API. Check your connection and that the API is running.');
  }
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const envelope = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(
      response.status,
      envelope?.code ?? 'REQUEST_FAILED',
      envelope?.message ?? `The request failed (HTTP ${response.status}).`,
      envelope?.details,
    );
  }
  return data as T;
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>('GET', path, undefined, signal),
  post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  delete: <T>(path: string) => request<T>('DELETE', path),
};

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong. Please try again.';
}

// ---------------------------------------------------------------------------
// Response shapes not shared with the agent / API code
// ---------------------------------------------------------------------------

export interface PairingCodeResponse {
  code: string;
  expiresAt: string;
  apiUrl: string;
  command: string;
  agentScript: string;
  nodeRequirement: string;
}

export interface HostsResponse {
  hosts: Host[];
}

export interface HostResponse {
  host: Host;
}

export interface ServersResponse {
  servers: Server[];
}

export interface ServerResponse {
  server: Server;
}

export interface LogsResponse {
  entries: import('@lobbyforge/shared').ServerLogEntry[];
}

export interface SessionsResponse {
  sessions: SessionInfo[];
}

export interface ActivityEntry {
  id: number;
  action: string;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface PlayitStateResponse {
  state: PlayitState;
}

export interface AccountResponse extends MeResponse {}
export type { CatalogResponse, Host, MeResponse, ModSearchResponse, Server, InstalledModsResponse, AccountLimits };
