import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';
import {
  agentPairSchema,
  localBootstrapSchema,
  crossplayEnablePayloadSchema,
  modInstallPayloadSchema,
  serverCommandPayloadSchema,
  serverConfigurePayloadSchema,
  serverCreatePayloadSchema,
  serverIdPayloadSchema,
  serverLogsPayloadSchema,
  CROSSPLAY,
  type AgentEventMap,
  type HostInfo,
} from '@lobbyforge/shared';
import { AgentConnection } from './connection.ts';
import { deleteCredential, loadCredential, randomCredential, saveCredential, type StoredCredential } from './credentials.ts';
import { getJavaRuntime } from './java.ts';
import { PlayitManager } from './playit.ts';
import { ServerManager } from './servers.ts';

const AGENT_VERSION = '1.0.0';
const USER_AGENT = `LobbyForge-Agent/${AGENT_VERSION}`;

class OpError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'OpError';
    this.code = code;
  }
}

interface AgentArgs {
  local: boolean;
  pair: string | null;
  apiUrl: string | null;
  bootstrapSecret: string | null;
  name: string | null;
  dataDir: string | null;
  help: boolean;
}

function printUsage(): void {
  console.log(`LobbyForge host agent ${AGENT_VERSION}

Usage:
  node lobbyforge-agent.mjs --pair <code> --api-url <https://api.example.com> [--name "My host"]
  node lobbyforge-agent.mjs --local --api-url <http://127.0.0.1:8787> --bootstrap-secret <secret>
  node lobbyforge-agent.mjs                (uses the stored host credential)

Options:
  --pair <code>              Pair this machine with a LobbyForge account using a one-time code.
  --local                    Register with a local LobbyForge API using its per-boot bootstrap secret.
  --api-url <url>            LobbyForge API base URL.
  --bootstrap-secret <value> Secret printed/passed by the local API process.
  --name <name>              Display name for a newly paired host.
  --data-dir <path>          Where credentials, servers and Playit live (defaults per OS).
  --help                     Show this help.

Requires Node.js 22.5 or newer and Java 21+ to run modern Minecraft servers.`);
}

function parseArgs(argv: string[]): AgentArgs {
  const args: AgentArgs = {
    local: false,
    pair: null,
    apiUrl: null,
    bootstrapSecret: null,
    name: null,
    dataDir: null,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index]!;
    let flag = raw;
    let inlineValue: string | null = null;
    if (raw.startsWith('--') && raw.includes('=')) {
      const eq = raw.indexOf('=');
      flag = raw.slice(0, eq);
      inlineValue = raw.slice(eq + 1);
    }
    const takeValue = (): string => {
      if (inlineValue !== null) return inlineValue;
      const next = argv[index + 1];
      if (next === undefined) throw new Error(`Missing value for ${flag}`);
      index += 1;
      return next;
    };
    switch (flag) {
      case '--local':
        args.local = true;
        break;
      case '--pair':
        args.pair = takeValue();
        break;
      case '--api-url':
        args.apiUrl = takeValue();
        break;
      case '--bootstrap-secret':
        args.bootstrapSecret = takeValue();
        break;
      case '--name':
        args.name = takeValue();
        break;
      case '--data-dir':
        args.dataDir = takeValue();
        break;
      case '--help':
      case '-h':
        args.help = true;
        break;
      default:
        throw new Error(`Unknown argument: ${raw}`);
    }
  }
  return args;
}

function defaultDataDir(): string {
  if (process.env.LOBBYFORGE_AGENT_DATA_DIR) return path.resolve(process.env.LOBBYFORGE_AGENT_DATA_DIR);
  const home = os.homedir();
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'LobbyForge', 'agent');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'LobbyForge', 'agent');
  }
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'lobbyforge', 'agent');
}

function normalizeApiUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function log(message: string): void {
  console.log(`[agent] ${message}`);
}

class ApiHttpError extends Error {
  readonly status: number;
  readonly code: string | null;
  constructor(status: number, code: string | null, message: string) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.code = code;
  }
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        ...headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    const cause = (error as { cause?: { code?: string } })?.cause?.code;
    const wrapped = new Error(
      `Could not reach the LobbyForge API at ${url}${cause ? ` (${cause})` : ''}. Check that the API is running and the URL is correct.`,
    ) as Error & { network?: boolean };
    wrapped.network = true;
    throw wrapped;
  }
  let json: Record<string, unknown> = {};
  try {
    json = (await response.json()) as Record<string, unknown>;
  } catch {
    json = {};
  }
  if (!response.ok) {
    const errorBody = (json.error ?? {}) as { code?: string; message?: string };
    throw new ApiHttpError(
      response.status,
      errorBody.code ?? null,
      errorBody.message || `The LobbyForge API responded with HTTP ${response.status}.`,
    );
  }
  return { status: response.status, json };
}

let shuttingDown = false;
let connection: AgentConnection | null = null;
let servers: ServerManager | null = null;
let playit: PlayitManager | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let reconnectAttempts = 0;
let localBootstrapRetry = 0;

async function buildHostInfo(dataDir: string): Promise<HostInfo> {
  const java = await getJavaRuntime(true);
  return {
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    agentVersion: AGENT_VERSION,
    osRelease: os.release(),
    java: java.info,
    cpuCount: os.cpus().length,
    totalMemoryBytes: os.totalmem(),
    agentDataDir: dataDir,
  };
}

async function localBootstrap(apiUrl: string, secret: string, dataDir: string, credential: string): Promise<StoredCredential> {
  const body = localBootstrapSchema.parse({
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    agentVersion: AGENT_VERSION,
    credential,
  });
  const { json } = await postJson(`${apiUrl}/api/agent/local-bootstrap`, body, { 'X-LobbyForge-Bootstrap': secret });
  const hostId = typeof json.hostId === 'string' ? json.hostId : '';
  if (!hostId) throw new Error('The LobbyForge API returned an invalid local-bootstrap response.');
  const stored: StoredCredential = { hostId, credential };
  await saveCredential(dataDir, stored);
  return stored;
}

async function pairHost(
  apiUrl: string,
  code: string,
  name: string,
  dataDir: string,
): Promise<StoredCredential> {
  const credential = randomCredential();
  const body = agentPairSchema.parse({
    code,
    name: name.trim().slice(0, 40) || os.hostname().slice(0, 40),
    platform: process.platform,
    arch: process.arch,
    agentVersion: AGENT_VERSION,
    credential,
  });
  const { json } = await postJson(`${apiUrl}/api/agent/pair`, body, {});
  const hostId = typeof json.hostId === 'string' ? json.hostId : '';
  if (!hostId) throw new Error('The LobbyForge API returned an invalid pairing response.');
  const stored: StoredCredential = { hostId, credential };
  await saveCredential(dataDir, stored);
  return stored;
}

async function gracefulShutdown(reason: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`Shutting down (${reason})…`);
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  try {
    connection?.close();
  } catch {
    /* ignore */
  }
  await Promise.allSettled([servers?.stopAllForShutdown(5000) ?? Promise.resolve(), playit?.shutdown() ?? Promise.resolve()]);
  process.exit(exitCode);
}

function describeError(error: unknown): { code: string; message: string } {
  if (error instanceof ZodError) {
    const first = error.issues[0];
    return { code: 'VALIDATION_ERROR', message: first?.message ?? 'Invalid request payload.' };
  }
  if (error instanceof OpError) return { code: error.code, message: error.message };
  if (error instanceof Error) return { code: 'OP_FAILED', message: error.message || 'The operation failed.' };
  return { code: 'OP_FAILED', message: 'The operation failed.' };
}

async function handleRequest(op: string, payload: unknown): Promise<unknown> {
  const serverManager = servers!;
  const playitManager = playit!;
  switch (op) {
    case 'host.shutdown': {
      shuttingDown = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      log('API requested shutdown; stopping servers and Playit…');
      await serverManager.stopAllForShutdown(6000);
      await playitManager.shutdown();
      return { ok: true };
    }
    case 'server.create': {
      const parsed = serverCreatePayloadSchema.parse(payload);
      return serverManager.createServer(parsed);
    }
    case 'server.start': {
      const { serverId } = serverIdPayloadSchema.parse(payload);
      return serverManager.startServer(serverId);
    }
    case 'server.stop': {
      const { serverId } = serverIdPayloadSchema.parse(payload);
      return serverManager.stopServer(serverId);
    }
    case 'server.restart': {
      const { serverId } = serverIdPayloadSchema.parse(payload);
      return serverManager.restartServer(serverId);
    }
    case 'server.delete': {
      const { serverId } = serverIdPayloadSchema.parse(payload);
      return serverManager.deleteServer(serverId);
    }
    case 'server.command': {
      const { serverId, command } = serverCommandPayloadSchema.parse(payload);
      return serverManager.sendCommand(serverId, command);
    }
    case 'server.logs': {
      const { serverId, limit } = serverLogsPayloadSchema.parse(payload);
      return serverManager.getLogs(serverId, limit ?? 300);
    }
    case 'server.configure': {
      const parsed = serverConfigurePayloadSchema.parse(payload);
      return serverManager.configureServer(parsed);
    }
    case 'server.mod.install': {
      const parsed = modInstallPayloadSchema.parse(payload);
      return serverManager.installMod(parsed);
    }
    case 'server.mod.remove': {
      const raw = payload as { serverId?: unknown; fileName?: unknown };
      return serverManager.removeMod(raw);
    }
    case 'server.crossplay.enable': {
      const parsed = crossplayEnablePayloadSchema.parse(payload);
      return serverManager.enableCrossplay(parsed);
    }
    case 'server.crossplay.disable': {
      const raw = payload as { serverId?: unknown };
      return serverManager.disableCrossplay(raw);
    }
    case 'playit.setup':
      return playitManager.setup();
    case 'playit.cancel_claim':
      return playitManager.cancelClaim();
    case 'playit.disconnect':
      return playitManager.disconnect();
    default:
      throw new OpError('UNKNOWN_OP', `Unknown operation: ${op}`);
  }
}

interface RuntimeContext {
  apiUrl: string;
  dataDir: string;
  mode: 'local' | 'remote' | 'stored';
  bootstrapSecret: string | null;
  pairedName: string | null;
  stored: StoredCredential;
}

function scheduleReconnect(ctx: RuntimeContext): void {
  if (shuttingDown || reconnectTimer) return;
  reconnectAttempts += 1;
  const delay = Math.min(10_000, 1000 * 2 ** Math.min(reconnectAttempts - 1, 4));
  log(`API connection lost. Reconnecting in ${Math.round(delay / 1000)}s…`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!shuttingDown) connection?.connect();
  }, delay);
}

async function handleAuthRejected(ctx: RuntimeContext): Promise<void> {
  if (shuttingDown) return;
  if (ctx.mode === 'local' && ctx.bootstrapSecret) {
    localBootstrapRetry += 1;
    log('Local host credential was rejected. Re-registering with the local API…');
    try {
      const stored = await localBootstrap(ctx.apiUrl, ctx.bootstrapSecret, ctx.dataDir, ctx.stored.credential);
      ctx.stored = stored;
      connection?.setCredential(stored.credential);
      localBootstrapRetry = 0;
      setTimeout(() => {
        if (!shuttingDown) connection?.connect();
      }, 800);
      return;
    } catch (error) {
      const delay = Math.min(10_000, 1500 * 2 ** Math.min(localBootstrapRetry, 3));
      log(`Local re-registration failed: ${(error as Error).message} Retrying in ${Math.round(delay / 1000)}s…`);
      setTimeout(() => void handleAuthRejected(ctx), delay);
      return;
    }
  }
  log('This host is no longer paired with the LobbyForge API (the host may have been removed).');
  log('Create a new pairing code in LobbyForge and run the agent again with --pair <code>.');
  deleteCredential(ctx.dataDir);
  await gracefulShutdown('credential rejected', 1);
}

async function runRemoteOrStored(ctx: RuntimeContext): Promise<void> {
  await new Promise<void>((resolve) => {
    let opened = false;
    connection = new AgentConnection(ctx.apiUrl, ctx.stored.credential, {
      onOpen: async () => {
        opened = true;
        reconnectAttempts = 0;
        const info = await buildHostInfo(ctx.dataDir);
        connection?.sendEvent('host.hello', { info, runtime: servers!.listRuntimeSnapshots() });
        connection?.sendEvent('host.playit', playit!.getLastPublished());
      },
      onWelcome: ({ hostName, hostId }) => {
        log(`Connected to LobbyForge as "${hostName}" (${hostId.slice(0, 8)}…). Press Ctrl+C to stop.`);
      },
      onClosed: (code, reason) => {
        if (shuttingDown) return;
        if (code === 4003) {
          log('This host was removed from its LobbyForge account. Stopping the agent.');
          deleteCredential(ctx.dataDir);
          if (ctx.mode === 'local') {
            // A local host slot is never removed from the API; this is purely defensive.
            scheduleReconnect(ctx);
            return;
          }
          void gracefulShutdown('host unpaired', 1);
          return;
        }
        if (code === 4001) {
          log('Another agent connection replaced this one. Stopping this instance.');
          shuttingDown = true;
          if (reconnectTimer) clearTimeout(reconnectTimer);
          connection?.close();
          // Do not stop servers or Playit: the newer connection owns the host now.
          setTimeout(() => process.exit(0), 200);
          return;
        }
        if (!opened) log(`Could not connect to the LobbyForge API${reason ? `: ${reason}` : '.'}`);
        scheduleReconnect(ctx);
      },
      onRejected: (status) => {
        if (status === 401) {
          void handleAuthRejected(ctx);
          return;
        }
        if (status === 403) {
          log('The LobbyForge API rejected this agent connection (HTTP 403). Check APP_ORIGIN and API settings.');
        } else {
          log(`The LobbyForge API rejected the WebSocket handshake (HTTP ${status || 'unknown'}).`);
        }
        scheduleReconnect(ctx);
      },
      onRequest: (id, op, payload) => {
        handleRequest(op, payload)
          .then((data) => connection?.sendResponse(id, true, data))
          .catch((error) => connection?.sendResponse(id, false, undefined, describeError(error)));
      },
    });
    connection.connect();
    resolve();
  });
}

async function main(): Promise<void> {
  let args: AgentArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[agent] ${(error as Error).message}`);
    printUsage();
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    printUsage();
    return;
  }

  const dataDir = path.resolve(args.dataDir ?? defaultDataDir());
  fs.mkdirSync(dataDir, { recursive: true });

  let mode: RuntimeContext['mode'];
  let apiUrl: string;
  let bootstrapSecret: string | null = null;
  let pairedName: string | null = null;
  let stored: StoredCredential | null = null;

  if (args.pair) {
    mode = 'remote';
    apiUrl = normalizeApiUrl(args.apiUrl ?? process.env.LOBBYFORGE_API_URL ?? '');
    if (!apiUrl) {
      console.error('[agent] --api-url is required with --pair (for example https://api.example.com).');
      process.exitCode = 2;
      return;
    }
    log('Pairing this host with LobbyForge…');
    try {
      stored = await pairHost(apiUrl, args.pair, args.name ?? os.hostname(), dataDir);
    } catch (error) {
      if (error instanceof ApiHttpError) {
        console.error(`[agent] Pairing failed: ${error.message}`);
      } else {
        console.error(`[agent] Pairing failed: ${(error as Error).message}`);
      }
      process.exitCode = 1;
      return;
    }
    pairedName = args.name ?? os.hostname();
    log(`Paired successfully. Host credential saved${process.platform === 'win32' ? ' with Windows DPAPI encryption' : ' with owner-only file permissions'}.`);
  } else if (args.local) {
    mode = 'local';
    apiUrl = normalizeApiUrl(args.apiUrl ?? process.env.LOBBYFORGE_API_URL ?? 'http://127.0.0.1:8787');
    bootstrapSecret = args.bootstrapSecret ?? process.env.LOBBYFORGE_LOCAL_BOOTSTRAP_SECRET ?? null;
    if (!bootstrapSecret) {
      console.error('[agent] Local mode needs --bootstrap-secret (provided automatically when the API launches the agent).');
      process.exitCode = 2;
      return;
    }
    const existing = await loadCredential(dataDir);
    const credential = existing?.credential ?? randomCredential();
    let lastError: unknown = null;
    for (let attempt = 1; attempt <= 12; attempt += 1) {
      try {
        stored = await localBootstrap(apiUrl, bootstrapSecret, dataDir, credential);
        lastError = null;
        break;
      } catch (error) {
        if (error instanceof ApiHttpError) {
          // 403 = wrong bootstrap secret; retrying will not help.
          lastError = error;
          break;
        }
        lastError = error;
        if (attempt < 12) await sleep(700);
      }
    }
    if (!stored) {
      const message = lastError instanceof Error ? lastError.message : 'Local bootstrap failed.';
      console.error(`[agent] Local bootstrap failed: ${message}`);
      process.exitCode = 1;
      return;
    }
  } else {
    mode = 'stored';
    const existing = await loadCredential(dataDir);
    if (!existing) {
      console.error('[agent] No host credential found in the agent data directory.');
      console.error('[agent] Pair this host with --pair <code> --api-url <url>, or let LobbyForge start the agent locally.');
      printUsage();
      process.exitCode = 1;
      return;
    }
    stored = existing;
    apiUrl = normalizeApiUrl(args.apiUrl ?? process.env.LOBBYFORGE_API_URL ?? '');
    if (!apiUrl) {
      console.error('[agent] --api-url (or LOBBYFORGE_API_URL) is required to reconnect a stored host. For example: --api-url https://api.example.com');
      process.exitCode = 2;
      return;
    }
  }

  if (!stored) {
    process.exitCode = 1;
    return;
  }

  const ctx: RuntimeContext = {
    apiUrl,
    dataDir,
    mode,
    bootstrapSecret,
    pairedName,
    stored,
  };

  log(`Starting LobbyForge agent ${AGENT_VERSION} (${process.platform}/${process.arch}), data directory: ${dataDir}`);

  const emit = <K extends keyof AgentEventMap>(event: K, payload: AgentEventMap[K]): void => {
    connection?.sendEvent(event, payload);
  };

  playit = new PlayitManager(dataDir, (state) => {
    emit('host.playit', state);
  });
  servers = new ServerManager(dataDir, emit);

  try {
    await servers.init();
    servers.startTelemetry();
    await playit.init();
  } catch (error) {
    console.error(`[agent] Failed to initialise: ${(error as Error).message}`);
    process.exitCode = 1;
    return;
  }

  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
  process.on('uncaughtException', (error) => {
    console.error(`[agent] Uncaught exception: ${error.message}`);
  });
  process.on('unhandledRejection', (reason) => {
    console.error(`[agent] Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`);
  });

  if (pairedName) log(`Registering host "${pairedName}"…`);
  await runRemoteOrStored(ctx);
}

void main().catch((error) => {
  console.error(`[agent] Fatal error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
