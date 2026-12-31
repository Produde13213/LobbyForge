import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  consoleCommandSchema,
  fileNameSchema,
  crossplayEnablePayloadSchema,
  modInstallPayloadSchema,
  serverConfigurePayloadSchema,
  serverCreatePayloadSchema,
  type AgentEventMap,
  type AgentEventName,
  type InstallStage,
  CROSSPLAY,
  type ServerCreatePayload,
  type ServerDescriptor,
  type ServerSoftware,
  type ServerLogEntry,
  type ServerRuntimeSnapshot,
  type ServerStatus,
} from '@lobbyforge/shared';
import { getJavaRuntime } from './java.ts';
import { ProcessSampler } from './telemetry.ts';

export type AgentEmitter = <K extends AgentEventName>(event: K, payload: AgentEventMap[K]) => void;

interface ServerMeta extends ServerDescriptor {
  paperBuild: number | null;
  channel: string | null;
  createdAt: string;
  updatedAt: string;
  executable?: string | null;
  artifact?: {
    source: string;
    hashAlgorithm: string;
    hash: string | null;
    size: number | null;
    url: string;
  };
}

type RuntimeStatus = 'installing' | 'stopped' | 'starting' | 'running' | 'stopping' | 'error';

interface RuntimeServer {
  id: string;
  dir: string;
  meta: ServerMeta | null;
  status: RuntimeStatus;
  error: string | null;
  proc: ChildProcess | null;
  startedAt: string | null;
  exitCode: number | null;
  logs: ServerLogEntry[];
  logStream: fs.WriteStream | null;
  players: Set<string>;
  playersMax: number;
  stats: { cpuPercent: number; memoryBytes: number; sampledAt: string } | null;
  intentionalStop: boolean;
  pendingExitError: string | null;
  startTimer: NodeJS.Timeout | null;
  exitWaiters: Array<() => void>;
}

interface InstallJob {
  abort: AbortController;
  promise: Promise<void>;
}

const MAX_LOG_LINES = 1500;
const MAX_SERVER_JAR_BYTES = 512 * 1024 * 1024;
const MAX_PLUGIN_BYTES = 200 * 1024 * 1024;
const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;

class AbortedError extends Error {
  constructor() {
    super('Aborted');
    this.name = 'AbortedError';
  }
}

function stripAnsi(value: string): string {
  return value.replace(ANSI_PATTERN, '');
}

function assertUuid(value: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error('Invalid server id.');
  }
}

function friendlyError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function writeFileAtomic(filePath: string, content: string): void {
  const temp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(temp, content, 'utf8');
  fs.renameSync(temp, filePath);
}

function fileSha(filePath: string, algorithm: 'sha1' | 'sha256' | 'sha512'): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
  });
}

async function downloadToFile(input: {
  url: string;
  destination: string;
  signal: AbortSignal;
  maxBytes: number;
  onProgress?: (bytes: number, total: number | null) => void;
}): Promise<{ bytes: number; total: number | null }> {
  const timeout = AbortSignal.timeout(10 * 60 * 1000);
  const signal = AbortSignal.any([input.signal, timeout]);
  let response: Response;
  try {
    response = await fetch(input.url, {
      headers: { 'User-Agent': 'LobbyForge-Agent/0.1.0 (+https://github.com/lobbyforge/lobbyforge)' },
      redirect: 'follow',
      signal,
    });
  } catch (error) {
    if (input.signal.aborted) throw new AbortedError();
    throw new Error('Download failed: the download server could not be reached.');
  }
  if (!response.ok || !response.body) {
    throw new Error(`Download failed with HTTP ${response.status}.`);
  }
  const lengthHeader = Number(response.headers.get('content-length') ?? '');
  const total = Number.isFinite(lengthHeader) && lengthHeader > 0 ? lengthHeader : null;
  if (total && total > input.maxBytes) {
    throw new Error('The download is larger than the allowed size limit.');
  }
  const output = fs.createWriteStream(input.destination);
  let bytes = 0;
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      if (input.signal.aborted) throw new AbortedError();
      bytes += chunk.byteLength;
      if (bytes > input.maxBytes) throw new Error('The download exceeded the allowed size limit.');
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      await new Promise<void>((resolve, reject) => {
        output.write(buffer, (error) => (error ? reject(error) : resolve()));
      });
      input.onProgress?.(bytes, total);
    }
    await new Promise<void>((resolve, reject) => {
      output.end((error?: Error | null) => (error ? reject(error) : resolve()));
    });
  } catch (error) {
    output.destroy();
    try {
      fs.rmSync(input.destination, { force: true });
    } catch {
      /* ignore */
    }
    if (input.signal.aborted) throw new AbortedError();
    if (error instanceof Error) throw error;
    throw new Error('Download failed.');
  }
  return { bytes, total };
}

function escapePropertyValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, ' ')
    .replace(/^ /, '\\ ');
}

function escapeKey(key: string): string {
  return key.replace(/[=:\s]/g, (character) => `\\${character}`);
}

function writeProperties(
  filePath: string,
  updates: Record<string, string>,
  defaults: Record<string, string> | null,
): void {
  const existingLines = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8').split(/\r?\n/) : [];
  const pending = new Map<string, string>();
  for (const [key, value] of Object.entries(updates)) pending.set(key, value);
  if (defaults) {
    for (const [key, value] of Object.entries(defaults)) {
      if (!pending.has(key)) pending.set(key, value);
    }
  }
  const lines: string[] = ['#Minecraft server properties', `#${new Date().toUTCString()}`];
  const seen = new Set<string>();
  for (const line of existingLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
    const match = trimmed.match(/^((?:\\.|[^=:\s])+)\s*[=:]?\s*(.*)$/);
    if (!match) continue;
    const key = match[1]!.replace(/\\(.)/g, '$1');
    let value: string | undefined;
    if (pending.has(key)) {
      value = pending.get(key)!;
      seen.add(key);
    } else {
      value = match[2] ?? '';
    }
    lines.push(`${escapeKey(key)}=${escapePropertyValue(value)}`);
  }
  for (const [key, value] of pending) {
    if (seen.has(key)) continue;
    lines.push(`${escapeKey(key)}=${escapePropertyValue(value)}`);
  }
  writeFileAtomic(filePath, `${lines.join('\n')}\n`);
}

function metaToDescriptor(meta: ServerDescriptor): ServerDescriptor {
  return {
    id: meta.id,
    name: meta.name,
    software: meta.software,
    mcVersion: meta.mcVersion,
    versionLabel: meta.versionLabel,
    port: meta.port,
    memoryMb: meta.memoryMb,
    motd: meta.motd,
    maxPlayers: meta.maxPlayers,
    onlineMode: meta.onlineMode,
    eulaAccepted: meta.eulaAccepted,
    javaMajor: meta.javaMajor,
  };
}

const CROSSPLAY_MARKER_FILE = '.lobbyforge-crossplay.json';
const MANAGED_JAR_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+()\- ]*\.jar$/i;

/**
 * Patch the values LobbyForge manages in Geyser's `config.yml` while leaving every other key,
 * comment and nested setting untouched. Geyser fills in missing defaults itself when it starts, so
 * this works both for a brand-new config (minimal stub) and an existing full config.
 */
export function patchGeyserConfig(text: string, bedrockPort: number): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.length ? text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : [];

  const topLevelKeyPattern = (key: string): RegExp => new RegExp(`^${key}:[ \\t]*(?:#.*)?$`);
  const topLevelValuePattern = (key: string): RegExp => new RegExp(`^${key}:[ \\t]+\\S.*$`);
  const trimTrailingBlank = (): void => {
    while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop();
  };
  const setChildValue = (section: string, key: string, value: string): void => {
    const headerIndex = lines.findIndex((line) => topLevelKeyPattern(section).test(line));
    if (headerIndex === -1) {
      trimTrailingBlank();
      lines.push(`${section}:`, `  ${key}: ${value}`);
      return;
    }
    let end = lines.length;
    for (let i = headerIndex + 1; i < lines.length; i += 1) {
      if (/^\S/.test(lines[i]!)) {
        end = i;
        break;
      }
    }
    let indent = '  ';
    for (let i = headerIndex + 1; i < end; i += 1) {
      const match = /^(\s+)\S/.exec(lines[i]!);
      if (match) {
        indent = match[1]!;
        break;
      }
    }
    const escapedIndent = indent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const keyPattern = new RegExp(`^${escapedIndent}${key}:(?:[ \\t].*)?$`);
    for (let i = headerIndex + 1; i < end; i += 1) {
      if (keyPattern.test(lines[i]!)) {
        lines[i] = `${indent}${key}: ${value}`;
        return;
      }
    }
    // Insert after the section's last content line, before trailing blank lines and any
    // top-level comment block that introduces the next section.
    let insertAt = end;
    while (insertAt > headerIndex + 1) {
      const previous = lines[insertAt - 1]!;
      if (previous.trim() === '' || /^#/.test(previous)) insertAt -= 1;
      else break;
    }
    lines.splice(insertAt, 0, `${indent}${key}: ${value}`);
  };
  const setTopLevelValue = (key: string, value: string): void => {
    const index = lines.findIndex((line) => topLevelValuePattern(key).test(line));
    if (index !== -1) {
      lines[index] = `${key}: ${value}`;
      return;
    }
    trimTrailingBlank();
    lines.push(`${key}: ${value}`);
  };

  setChildValue('bedrock', 'address', '0.0.0.0');
  setChildValue('bedrock', 'port', String(bedrockPort));
  // Never mirror the Java port. The Bedrock listener must keep its own port so the server's
  // existing Java port stays exactly as configured.
  setChildValue('bedrock', 'clone-remote-port', 'false');
  // Bedrock players authenticate through Floodgate instead of a Java account.
  setChildValue('java', 'auth-type', 'floodgate');
  // Stamp the config version LobbyForge targets so Geyser migrates instead of regenerating defaults.
  setTopLevelValue('config-version', '12');

  return `${lines.join(eol)}${eol}`;
}

export class ServerManager {
  private readonly serversDir: string;
  private readonly runtimes = new Map<string, RuntimeServer>();
  private readonly installs = new Map<string, InstallJob>();
  private readonly locks = new Map<string, Promise<void>>();
  private readonly sampler = new ProcessSampler();
  private telemetryTimer: NodeJS.Timeout | null = null;
  private telemetryBusy = false;
  private disposed = false;

  constructor(
    private readonly dataDir: string,
    private readonly emit: AgentEmitter,
  ) {
    this.serversDir = path.join(dataDir, 'servers');
  }

  async init(): Promise<void> {
    fs.mkdirSync(this.serversDir, { recursive: true });
    for (const entry of fs.readdirSync(this.serversDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(this.serversDir, entry.name);
      const metaPath = path.join(dir, 'lobbyforge-server.json');
      if (!fs.existsSync(metaPath)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ServerMeta;
        if (!meta?.id || typeof meta.id !== 'string' || !meta.port) continue;
        const rt = this.createRuntime(meta.id, dir, meta);
        const expected = meta.executable || 'server.jar';
        if (!fs.existsSync(path.join(dir, expected))) {
          rt.status = 'error';
          rt.error = `${expected} is missing from the server directory. Delete this server and create it again.`;
        }
        this.runtimes.set(meta.id, rt);
        // Remove stale partial downloads from a previous crash.
        for (const file of fs.readdirSync(dir)) {
          if (file.endsWith('.part') || file.endsWith('.tmp') || file.endsWith('.bak')) {
            try {
              fs.rmSync(path.join(dir, file), { force: true });
            } catch {
              /* ignore */
            }
          }
        }
      } catch (error) {
        console.warn(`[agent] Skipping unreadable server directory ${entry.name}: ${friendlyError(error)}`);
      }
    }
  }

  startTelemetry(): void {
    if (this.telemetryTimer) return;
    this.telemetryTimer = setInterval(() => void this.telemetryTick(), 2000);
  }

  private createRuntime(id: string, dir: string, meta: ServerMeta | null): RuntimeServer {
    return {
      id,
      dir,
      meta,
      status: meta ? 'stopped' : 'installing',
      error: null,
      proc: null,
      startedAt: null,
      exitCode: null,
      logs: [],
      logStream: null,
      players: new Set(),
      playersMax: meta?.maxPlayers ?? 20,
      stats: null,
      intentionalStop: false,
      pendingExitError: null,
      startTimer: null,
      exitWaiters: [],
    };
  }

  private metaPath(serverId: string): string {
    return path.join(this.serversDir, serverId, 'lobbyforge-server.json');
  }

  private serverDir(serverId: string): string {
    assertUuid(serverId);
    return path.join(this.serversDir, serverId);
  }

  private pluginsDir(serverId: string): string {
    return path.join(this.serverDir(serverId), 'plugins');
  }

  private async withLock<T>(serverId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(serverId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.catch(() => undefined).then(() => gate);
    this.locks.set(serverId, chained);
    await previous.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
    }
  }

  private requireRuntime(serverId: string): RuntimeServer {
    assertUuid(serverId);
    const rt = this.runtimes.get(serverId);
    if (!rt) throw new Error('Server not found on this host.');
    return rt;
  }

  private pushLog(rt: RuntimeServer, stream: ServerLogEntry['stream'], rawLine: string, broadcast = true): void {
    const line = stripAnsi(rawLine).replace(/\r$/, '');
    if (!line) return;
    const entry: ServerLogEntry = { ts: new Date().toISOString(), stream, line };
    rt.logs.push(entry);
    if (rt.logs.length > MAX_LOG_LINES) rt.logs.splice(0, rt.logs.length - MAX_LOG_LINES);
    if (rt.logStream && !rt.logStream.destroyed) {
      try {
        rt.logStream.write(`${JSON.stringify(entry)}\n`);
      } catch {
        /* ignore log file write errors */
      }
    }
    if (broadcast) this.emit('server.log', { serverId: rt.id, entry });
  }

  private emitStatus(
    rt: RuntimeServer,
    status: Exclude<ServerStatus, 'offline' | 'installing'>,
    extra: { error?: string | null; exitCode?: number | null; startedAt?: string | null } = {},
  ): void {
    if (status === 'stopped' || status === 'error') {
      rt.startedAt = null;
    }
    this.emit('server.status', {
      serverId: rt.id,
      status,
      error: extra.error ?? (status === 'error' ? rt.error : null),
      exitCode: extra.exitCode ?? rt.exitCode,
      startedAt: extra.startedAt !== undefined ? extra.startedAt : rt.startedAt,
    });
  }

  private emitInstall(
    serverId: string,
    stage: InstallStage,
    progress: number,
    message: string,
    error?: string | null,
  ): void {
    this.emit('server.install', { serverId, stage, progress, message, error: error ?? null });
  }

  private openLogStream(rt: RuntimeServer, rotate: boolean): void {
    const logsDir = path.join(rt.dir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const logPath = path.join(logsDir, 'console.jsonl');
    if (rt.logStream && !rt.logStream.destroyed) {
      rt.logStream.end();
      rt.logStream = null;
    }
    if (rotate) {
      try {
        const stat = fs.statSync(logPath);
        if (stat.size > 4 * 1024 * 1024) {
          const previous = path.join(logsDir, 'console.prev.jsonl');
          fs.rmSync(previous, { force: true });
          fs.renameSync(logPath, previous);
          rt.logs = [];
        }
      } catch {
        /* no existing log */
      }
    }
    rt.logStream = fs.createWriteStream(logPath, { flags: 'a' });
    rt.logStream.on('error', () => undefined);
  }

  private closeLogStream(rt: RuntimeServer): void {
    if (rt.logStream) {
      try {
        rt.logStream.end();
      } catch {
        /* ignore */
      }
      rt.logStream = null;
    }
  }

  // -------------------------------------------------------------------------
  // Installation
  // -------------------------------------------------------------------------

  async createServer(payload: ServerCreatePayload): Promise<{ accepted: true }> {
    assertUuid(payload.id);
    if (this.runtimes.has(payload.id)) throw new Error('A server with this id already exists on the host.');
    const dir = this.serverDir(payload.id);
    fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
    const rt = this.createRuntime(payload.id, dir, null);
    this.runtimes.set(payload.id, rt);
    const abort = new AbortController();
    const promise = this.runInstall(payload, rt, abort)
      .catch(() => undefined)
      .finally(() => {
        const job = this.installs.get(payload.id);
        if (job && job.abort === abort) this.installs.delete(payload.id);
      });
    this.installs.set(payload.id, { abort, promise });
    return { accepted: true };
  }

  private async runInstall(payload: ServerCreatePayload, rt: RuntimeServer, abort: AbortController): Promise<void> {
    const dir = rt.dir;
    const partPath = path.join(dir, 'server.jar.part');
    const targetJar = path.join(dir, 'server.jar');
    let metadataWritten = false;
    try {
      this.emitInstall(rt.id, 'downloading', 2, `Preparing download of ${payload.versionLabel}…`);
      let lastEmit = 0;
      let lastPercent = -1;
      const download = await downloadToFile({
        url: payload.artifact.url,
        destination: partPath,
        signal: abort.signal,
        maxBytes: MAX_SERVER_JAR_BYTES,
        onProgress: (bytes, total) => {
          const now = Date.now();
          const fraction = total ? bytes / total : 0;
          const percent = total ? Math.max(2, Math.min(75, Math.round(fraction * 75))) : 15;
          if (now - lastEmit < 650 && percent === lastPercent) return;
          lastEmit = now;
          lastPercent = percent;
          const detail = total
            ? `${(bytes / 1_048_576).toFixed(1)} / ${(total / 1_048_576).toFixed(1)} MB`
            : `${(bytes / 1_048_576).toFixed(1)} MB downloaded`;
          this.emitInstall(rt.id, 'downloading', percent, `Downloading ${payload.versionLabel} — ${detail}`);
        },
      });
      if (abort.signal.aborted) throw new AbortedError();
      if (payload.artifact.size && download.total && payload.artifact.size !== download.total) {
        // Content-Length can differ from the published size in rare proxy cases; hash verification remains authoritative.
      }
      if (payload.artifact.size && download.bytes !== payload.artifact.size) {
        throw new Error(
          `Download size mismatch (expected ${payload.artifact.size} bytes, received ${download.bytes}). The partial file was removed.`,
        );
      }
      if (payload.artifact.hashAlgorithm !== 'none' && payload.artifact.hash) {
        const algorithmLabel =
          payload.artifact.hashAlgorithm === 'sha256'
            ? 'SHA-256'
            : payload.artifact.hashAlgorithm === 'sha512'
              ? 'SHA-512'
              : 'SHA-1';
        this.emitInstall(rt.id, 'verifying', 82, `Verifying ${algorithmLabel} checksum…`);
        const actualHash = await fileSha(partPath, payload.artifact.hashAlgorithm as 'sha1' | 'sha256' | 'sha512');
        if (actualHash !== payload.artifact.hash.toLowerCase()) {
          throw new Error(
            `Checksum verification failed for server.jar (${algorithmLabel}). The download may be corrupted or tampered with, so it was discarded.`,
          );
        }
      } else {
        this.emitInstall(rt.id, 'verifying', 82, 'Skipping checksum verification (no hash provided).');
      }

      this.emitInstall(rt.id, 'configuring', 90, 'Configuring server files…');
      const downloadName = payload.artifact.fileName || 'server.jar';
      const isArchive = /\.(zip|tar\.xz|tar\.gz|tgz)$/i.test(downloadName);
      let executable = downloadName;
      fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
      if (isArchive) {
        const extractDir = path.join(dir, `.extract-${Date.now()}`);
        fs.mkdirSync(extractDir, { recursive: true });
        this.extractArchive(partPath, extractDir, downloadName);
        const expectedNames = this.expectedExecutableNames(payload.software);
        const found = this.findFile(extractDir, expectedNames);
        if (!found) {
          throw new Error('Could not find the server executable inside the downloaded archive.');
        }
        const srcDir = path.dirname(found);
        fs.cpSync(srcDir, dir, { recursive: true });
        fs.rmSync(extractDir, { recursive: true, force: true });
        fs.rmSync(partPath, { force: true });
        executable = path.basename(found);
      } else {
        const finalPath = path.join(dir, downloadName);
        fs.rmSync(finalPath, { force: true });
        fs.renameSync(partPath, finalPath);
        executable = downloadName;
      }
      const now = new Date().toISOString();
      const meta: ServerMeta = {
        ...metaToDescriptor(payload),
        paperBuild: payload.artifact.paperBuild,
        channel: payload.artifact.channel,
        executable,
        createdAt: now,
        updatedAt: now,
        artifact: {
          source: payload.artifact.source,
          hashAlgorithm: payload.artifact.hashAlgorithm,
          hash: payload.artifact.hash,
          size: payload.artifact.size,
          url: payload.artifact.url,
        },
      };
      // Software-specific configuration
      if (payload.software === 'paper' || payload.software === 'vanilla') {
        fs.writeFileSync(
          path.join(dir, 'eula.txt'),
          `#By changing the setting below to TRUE you are indicating your agreement to our EULA (https://aka.ms/MinecraftEULA).\n#Accepted in LobbyForge by the account owner before installation.\neula=${payload.eulaAccepted ? 'true' : 'false'}\n`,
          'utf8',
        );
        writeProperties(
          path.join(dir, 'server.properties'),
          {
            'server-port': String(meta.port),
            'max-players': String(meta.maxPlayers),
            motd: meta.motd,
            'online-mode': String(meta.onlineMode),
          },
          {
            'enable-rcon': 'false',
            'enable-query': 'false',
            'view-distance': '10',
            'simulation-distance': '10',
            difficulty: 'easy',
            gamemode: 'survival',
            pvp: 'true',
            'white-list': 'false',
            'enforce-whitelist': 'false',
            'allow-flight': 'false',
            'spawn-protection': '16',
            'level-name': 'world',
            'allow-nether': 'true',
            'generate-structures': 'true',
            hardcore: 'false',
            'enable-command-block': 'false',
            'server-ip': '',
          },
        );
      } else if (payload.software === 'bedrock') {
        writeProperties(
          path.join(dir, 'server.properties'),
          {
            'server-port': String(meta.port),
            'max-players': String(meta.maxPlayers),
            'server-name': meta.name,
          },
          null,
        );
      } else if (payload.software === 'openttd') {
        const cfgPath = path.join(dir, 'openttd.cfg');
        if (fs.existsSync(cfgPath)) {
          let text = fs.readFileSync(cfgPath, 'utf8');
          text = text.replace(/server_name\s*=.*/i, `server_name = ${meta.name}`);
          text = text.replace(/server_port\s*=.*/i, `server_port = ${meta.port}`);
          text = text.replace(/max_clients\s*=.*/i, `max_clients = ${meta.maxPlayers}`);
          fs.writeFileSync(cfgPath, text, 'utf8');
        }
      } else if (payload.software === 'terraria') {
        fs.writeFileSync(
          path.join(dir, 'serverconfig.txt'),
          `world=worlds/LFWorld.wld\nworldpath=worlds\nautocreate=1\nworldname=LFWorld\ndifficulty=0\nmaxplayers=${meta.maxPlayers}\nport=${meta.port}\nmotd=${meta.motd}\nupnp=0\nnoupnp=1\nlanguage=en-US\n`,
          'utf8',
        );
      }
      writeFileAtomic(this.metaPath(rt.id), JSON.stringify(meta, null, 2));
      metadataWritten = true;
      rt.meta = meta;
      rt.playersMax = meta.maxPlayers;
      rt.status = 'stopped';
      rt.error = null;
      this.emitInstall(rt.id, 'ready', 100, 'Installation complete. Ready to start.');
    } catch (error) {
      try {
        fs.rmSync(partPath, { force: true });
      } catch {
        /* ignore */
      }
      if (error instanceof AbortedError || abort.signal.aborted) {
        return;
      }
      const message = friendlyError(error);
      if (!metadataWritten) {
        try {
          fs.rmSync(targetJar, { force: true });
        } catch {
          /* ignore */
        }
        rt.meta = null;
      }
      rt.status = 'error';
      rt.error = message;
      this.emitInstall(rt.id, 'error', 0, message, message);
    }
  }

  // -------------------------------------------------------------------------
  // Process lifecycle
  // -------------------------------------------------------------------------

  private donePattern = /Done \([^)]*\)! For help, type "help"/;

  private isReadyLine(software: string | null | undefined, line: string): boolean {
    switch (software) {
      case 'paper':
      case 'vanilla':
        return this.donePattern.test(line);
      case 'mindustry':
        return /Opened a server on port/.test(line);
      case 'bedrock':
        return /Server started\./.test(line);
      case 'openttd':
        return /Starting dedicated server/.test(line);
      case 'terraria':
        return /Listening on port/.test(line);
      default:
        return this.donePattern.test(line);
    }
  }

  private handleLine(rt: RuntimeServer, stream: 'stdout' | 'stderr', rawLine: string): void {
    const line = stripAnsi(rawLine);
    this.pushLog(rt, stream, line);
    if (rt.status === 'starting' && this.isReadyLine(rt.meta?.software, line)) {
      rt.status = 'running';
      if (rt.startTimer) {
        clearTimeout(rt.startTimer);
        rt.startTimer = null;
      }
      const startedAt = rt.startedAt ?? new Date().toISOString();
      rt.startedAt = startedAt;
      this.emitStatus(rt, 'running', { startedAt, error: null });
      this.emit('server.players', {
        serverId: rt.id,
        online: rt.players.size,
        max: rt.meta?.maxPlayers ?? rt.playersMax,
        names: Array.from(rt.players),
      });
      return;
    }
    const join = line.match(/([A-Za-z0-9_]{1,16}) joined the game\s*$/);
    if (join) {
      const name = join[1]!;
      if (!rt.players.has(name)) {
        rt.players.add(name);
        this.emit('server.players', {
          serverId: rt.id,
          online: rt.players.size,
          max: rt.meta?.maxPlayers ?? rt.playersMax,
          names: Array.from(rt.players),
        });
      }
      return;
    }
    const leave = line.match(/([A-Za-z0-9_]{1,16}) left the game\s*$/);
    if (leave) {
      const name = leave[1]!;
      if (rt.players.delete(name)) {
        this.emit('server.players', {
          serverId: rt.id,
          online: rt.players.size,
          max: rt.meta?.maxPlayers ?? rt.playersMax,
          names: Array.from(rt.players),
        });
      }
    }
  }

  private handleExit(rt: RuntimeServer, code: number | null, signal: NodeJS.Signals | null): void {
    if (rt.startTimer) {
      clearTimeout(rt.startTimer);
      rt.startTimer = null;
    }
    rt.proc = null;
    rt.exitCode = code;
    const previousStatus = rt.status;
    rt.players.clear();
    rt.stats = null;
    this.emit('server.players', {
      serverId: rt.id,
      online: 0,
      max: rt.meta?.maxPlayers ?? rt.playersMax,
      names: [],
    });
    this.emit('server.stats', {
      serverId: rt.id,
      cpuPercent: 0,
      memoryBytes: 0,
      sampledAt: new Date().toISOString(),
    });
    let finalStatus: 'stopped' | 'error' = 'stopped';
    let errorMessage: string | null = null;
    if (rt.pendingExitError) {
      finalStatus = 'error';
      errorMessage = rt.pendingExitError;
    } else if (rt.intentionalStop) {
      finalStatus = 'stopped';
    } else if (code === 0) {
      finalStatus = 'stopped';
    } else if (previousStatus === 'starting') {
      finalStatus = 'error';
      errorMessage = `The server exited during startup (${code !== null ? `exit code ${code}` : `signal ${signal ?? 'unknown'}`}). Check the console output for details.`;
    } else {
      finalStatus = 'error';
      errorMessage = `The server process exited unexpectedly (${code !== null ? `exit code ${code}` : `signal ${signal ?? 'unknown'}`}). Check the console output for details.`;
    }
    rt.status = finalStatus;
    rt.error = errorMessage;
    rt.startedAt = finalStatus === 'stopped' ? null : null;
    this.pushLog(
      rt,
      'system',
      finalStatus === 'stopped'
        ? `Server stopped${code !== null ? ` (exit code ${code})` : ''}.`
        : errorMessage ?? 'Server process exited.',
    );
    this.emitStatus(rt, finalStatus, {
      error: errorMessage,
      exitCode: code,
      startedAt: null,
    });
    this.closeLogStream(rt);
    rt.pendingExitError = null;
    rt.intentionalStop = false;
    for (const resolve of rt.exitWaiters.splice(0)) resolve();
  }

  private waitForExit(rt: RuntimeServer, timeoutMs: number): Promise<boolean> {
    if (!rt.proc) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (exited: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(exited);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      rt.exitWaiters.push(() => finish(true));
    });
  }

  private async checkPortFree(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const tester = net.createServer();
      tester.once('error', () => resolve(false));
      tester.once('listening', () => {
        tester.close(() => resolve(true));
      });
      tester.listen({ port, host: '0.0.0.0', exclusive: true });
    });
  }

  private async failStart(rt: RuntimeServer, message: string): Promise<never> {
    rt.status = 'error';
    rt.error = message;
    rt.proc = null;
    rt.startedAt = null;
    this.emitStatus(rt, 'error', { error: message, startedAt: null });
    throw new Error(message);
  }

  private async startServerLocked(rt: RuntimeServer): Promise<{ status: 'starting' }> {
    if (rt.status === 'installing' || this.installs.has(rt.id) || !rt.meta) {
      throw new Error('The server is still installing. Wait for installation to finish.');
    }
    if (rt.proc || rt.status === 'running' || rt.status === 'starting') {
      throw new Error('The server is already running or starting.');
    }
    if (rt.status === 'stopping') throw new Error('The server is still stopping.');
    const meta = rt.meta;
    const executable = meta.executable || 'server.jar';
    const execPath = path.join(rt.dir, executable);
    if (!fs.existsSync(execPath)) {
      return this.failStart(rt, `${executable} is missing. Delete this server and create it again.`);
    }
    const javaBased = meta.software === 'paper' || meta.software === 'vanilla' || meta.software === 'mindustry';
    let java: Awaited<ReturnType<typeof getJavaRuntime>> | null = null;
    if (javaBased) {
      java = await getJavaRuntime(true);
      if (!java.info.available || java.info.major === null) {
        return this.failStart(
          rt,
          `${java.info.error ?? 'Java is not available.'} LobbyForge needs Java ${meta.javaMajor} or newer on this host.`,
        );
      }
      if (java.info.major < meta.javaMajor) {
        return this.failStart(
          rt,
          `This server needs Java ${meta.javaMajor} or newer, but this host has Java ${java.info.major}. Install a newer Java (Eclipse Temurin recommended) and restart the LobbyForge agent.`,
        );
      }
    }
    const portFree = await this.checkPortFree(meta.port);
    if (!portFree) {
      return this.failStart(
        rt,
        `Port ${meta.port} is already in use on this host by another program. Stop the other program or create a server on a different port.`,
      );
    }
    if (this.disposed) throw new Error('The agent is shutting down.');

    rt.players.clear();
    rt.exitCode = null;
    rt.error = null;
    rt.pendingExitError = null;
    rt.intentionalStop = false;
    rt.stats = null;
    rt.playersMax = meta.maxPlayers;
    this.openLogStream(rt, true);
    const startedAt = new Date().toISOString();
    rt.startedAt = startedAt;
    rt.status = 'starting';
    this.pushLog(
      rt,
      'system',
      javaBased
        ? `[LobbyForge] Starting ${meta.versionLabel} on port ${meta.port} with Java ${java!.info.version} (${meta.memoryMb} MB heap).`
        : `[LobbyForge] Starting ${meta.versionLabel} on port ${meta.port}.`,
    );
    let child: ChildProcess;
    let args: string[] = [];
    try {
      if (javaBased) {
        args = [
          `-Xms${Math.min(meta.memoryMb, 512)}M`,
          `-Xmx${meta.memoryMb}M`,
          '-jar',
          executable,
        ];
        if (meta.software === 'paper' || meta.software === 'vanilla') args.push('nogui');
        child = spawn(java!.executable, args, {
          cwd: rt.dir,
          env: { ...process.env },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } else if (meta.software === 'bedrock') {
        child = spawn(execPath, [], {
          cwd: rt.dir,
          env: { ...process.env },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } else if (meta.software === 'openttd') {
        child = spawn(execPath, ['-D'], {
          cwd: rt.dir,
          env: { ...process.env },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } else if (meta.software === 'terraria') {
        child = spawn(execPath, ['-config', 'serverconfig.txt'], {
          cwd: rt.dir,
          env: { ...process.env },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } else {
        throw new Error(`Unsupported server software: ${meta.software}`);
      }
    } catch (error) {
      return this.failStart(rt, `Could not start server: ${friendlyError(error)}`);
    }
    rt.proc = child;

    if (meta.software === 'mindustry') {
      setTimeout(() => {
        try {
          child.stdin?.write(`config port ${meta.port}\n`);
          child.stdin?.write(`playerlimit ${meta.maxPlayers}\n`);
          child.stdin?.write('host\n');
        } catch {
          /* ignore */
        }
      }, 500);
    }

    const spawnResult = await new Promise<{ ok: boolean; error?: Error }>((resolve) => {
      let settled = false;
      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        resolve({ ok: true });
      });
      child.once('error', (error) => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, error });
      });
    });
    if (!spawnResult.ok) {
      rt.proc = null;
      return this.failStart(
        rt,
        `Could not start Java: ${spawnResult.error?.message ?? 'unknown error'}. Make sure Java ${meta.javaMajor}+ is installed.`,
      );
    }

    const wireOutput = (stream: NodeJS.ReadableStream | null, kind: 'stdout' | 'stderr') => {
      if (!stream) return;
      const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
      lines.on('line', (line) => this.handleLine(rt, kind, line));
    };
    wireOutput(child.stdout, 'stdout');
    wireOutput(child.stderr, 'stderr');
    child.stdin?.on('error', () => undefined);

    child.once('error', (error) => {
      this.pushLog(rt, 'system', `[LobbyForge] Process error: ${error.message}`);
    });
    child.once('exit', (code, signal) => this.handleExit(rt, code, signal));

    rt.startTimer = setTimeout(() => {
      if (rt.status === 'starting' && rt.proc) {
        rt.pendingExitError = 'The server did not finish starting within 180 seconds and was stopped. Check the console output.';
        this.pushLog(rt, 'system', `[LobbyForge] ${rt.pendingExitError}`);
        try {
          rt.proc.kill();
        } catch {
          /* ignore */
        }
      }
    }, 180_000);
    rt.startTimer.unref?.();

    if (meta.software === 'vanilla') {
      // Vanilla servers require the EULA flag to be present before first launch.
      try {
        const eulaPath = path.join(rt.dir, 'eula.txt');
        if (!fs.existsSync(eulaPath)) {
          fs.writeFileSync(eulaPath, `eula=${meta.eulaAccepted ? 'true' : 'false'}\n`);
        }
      } catch {
        /* non-fatal; server logs will show EULA errors */
      }
    }

    this.emitStatus(rt, 'starting', { startedAt, error: null });
    return { status: 'starting' };
  }

  async startServer(serverId: string): Promise<{ status: string }> {
    assertUuid(serverId);
    return this.withLock(serverId, async () => {
      const rt = this.requireRuntime(serverId);
      return this.startServerLocked(rt);
    });
  }

  private async stopServerInternal(rt: RuntimeServer, timeoutMs = 30_000): Promise<{ status: string }> {
    if (!rt.proc) {
      if (rt.status === 'error') {
        rt.status = 'stopped';
        rt.error = null;
        this.emitStatus(rt, 'stopped', { error: null, startedAt: null });
      }
      return { status: rt.status };
    }
    if (rt.startTimer) {
      clearTimeout(rt.startTimer);
      rt.startTimer = null;
    }
    rt.intentionalStop = true;
    rt.pendingExitError = null;
    rt.status = 'stopping';
    rt.error = null;
    this.emitStatus(rt, 'stopping', { error: null });
    const child = rt.proc;
    const software = rt.meta?.software;
    const stopCommand =
      software === 'paper' || software === 'vanilla'
        ? 'stop'
        : software === 'mindustry'
          ? 'exit'
          : software === 'openttd'
            ? 'quit'
            : software === 'terraria'
              ? 'exit'
              : null;
    let requested = false;
    if (stopCommand) {
      try {
        if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
          child.stdin.write(`${stopCommand}\n`);
          requested = true;
        }
      } catch {
        requested = false;
      }
    }
    if (!requested) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    let exited = await this.waitForExit(rt, timeoutMs);
    if (!exited && rt.proc) {
      this.pushLog(rt, 'system', `[LobbyForge] Server did not stop within ${Math.round(timeoutMs / 1000)} seconds; terminating the process.`);
      try {
        rt.proc.kill();
      } catch {
        /* ignore */
      }
      exited = await this.waitForExit(rt, 6000);
      if (!exited) {
        this.pushLog(rt, 'system', '[LobbyForge] Process did not exit after termination request.');
      }
    }
    return { status: rt.status };
  }

  async stopServer(serverId: string): Promise<{ status: string }> {
    assertUuid(serverId);
    return this.withLock(serverId, async () => {
      const rt = this.requireRuntime(serverId);
      if (rt.status === 'installing' || !rt.meta) throw new Error('The server is still installing.');
      return this.stopServerInternal(rt, 30_000);
    });
  }

  async restartServer(serverId: string): Promise<{ status: string }> {
    assertUuid(serverId);
    return this.withLock(serverId, async () => {
      const rt = this.requireRuntime(serverId);
      if (rt.status === 'installing' || this.installs.has(serverId) || !rt.meta) {
        throw new Error('The server is still installing.');
      }
      if (rt.proc) {
        await this.stopServerInternal(rt, 30_000);
        if (rt.status !== 'stopped') {
          throw new Error(rt.error ?? 'The server could not be stopped cleanly, so it was not restarted.');
        }
      }
      return this.startServerLocked(rt);
    });
  }

  async deleteServer(serverId: string): Promise<{ deleted: true }> {
    assertUuid(serverId);
    return this.withLock(serverId, async () => {
      const rt = this.runtimes.get(serverId);
      const job = this.installs.get(serverId);
      if (job) {
        job.abort.abort();
        try {
          await job.promise;
        } catch {
          /* ignore */
        }
      }
      if (rt) {
        if (rt.proc) {
          await this.stopServerInternal(rt, 12_000);
        }
        if (rt.startTimer) clearTimeout(rt.startTimer);
        this.closeLogStream(rt);
        this.runtimes.delete(serverId);
      }
      const dir = this.serverDir(serverId);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
          break;
        } catch (error) {
          if (attempt === 3) throw new Error(`Could not delete server files: ${friendlyError(error)}`);
          await sleep(500);
        }
      }
      return { deleted: true };
    });
  }

  async configureServer(payload: unknown): Promise<{ updated: true }> {
    const input = serverConfigurePayloadSchema.parse(payload);
    return this.withLock(input.serverId, async () => {
      const rt = this.requireRuntime(input.serverId);
      if (rt.status === 'installing' || !rt.meta) throw new Error('The server is still installing.');
      if (rt.proc || (rt.status !== 'stopped' && rt.status !== 'error')) {
        throw new Error('Stop the server before changing its settings.');
      }
      const now = new Date().toISOString();
      const meta: ServerMeta = {
        ...rt.meta,
        name: input.name,
        memoryMb: input.memoryMb,
        motd: input.motd,
        maxPlayers: input.maxPlayers,
        onlineMode: input.onlineMode,
        updatedAt: now,
      };
      writeProperties(
        path.join(rt.dir, 'server.properties'),
        {
          'server-port': String(meta.port),
          'max-players': String(meta.maxPlayers),
          motd: meta.motd,
          'online-mode': String(meta.onlineMode),
        },
        null,
      );
      writeFileAtomic(this.metaPath(rt.id), JSON.stringify(meta, null, 2));
      rt.meta = meta;
      rt.playersMax = meta.maxPlayers;
      rt.error = null;
      if (rt.status === 'error') rt.status = 'stopped';
      return { updated: true };
    });
  }

  async sendCommand(serverId: string, command: string): Promise<{ ok: true }> {
    assertUuid(serverId);
    const input = consoleCommandSchema.parse({ command });
    const rt = this.requireRuntime(serverId);
    if (rt.status !== 'running' || !rt.proc || !rt.proc.stdin || rt.proc.stdin.destroyed) {
      throw new Error('The server is not running.');
    }
    rt.proc.stdin.write(`${input.command.replace(/^\//, '')}\n`);
    return { ok: true };
  }

  async getLogs(serverId: string, limit = 300): Promise<{ entries: ServerLogEntry[] }> {
    assertUuid(serverId);
    const rt = this.runtimes.get(serverId);
    if (!rt) return { entries: [] };
    let entries = rt.logs;
    if (entries.length === 0) {
      const logPath = path.join(rt.dir, 'logs', 'console.jsonl');
      try {
        const text = fs.readFileSync(logPath, 'utf8');
        const lines = text.split(/\r?\n/).filter(Boolean);
        // Only parse the tail of the file so large logs stay cheap.
        const tail = lines.slice(-Math.max(limit, 300));
        const parsed: ServerLogEntry[] = [];
        for (const line of tail) {
          try {
            const entry = JSON.parse(line) as ServerLogEntry;
            if (entry && typeof entry.line === 'string') parsed.push(entry);
          } catch {
            /* skip malformed line */
          }
        }
        entries = parsed;
      } catch {
        entries = [];
      }
    }
    const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)));
    return { entries: entries.slice(-safeLimit) };
  }

  // -------------------------------------------------------------------------
  // Plugins
  // -------------------------------------------------------------------------

  async installMod(payload: unknown): Promise<{ installed: true; fileName: string }> {
    const input = modInstallPayloadSchema.parse(payload);
    return this.withLock(input.serverId, async () => {
      const rt = this.requireRuntime(input.serverId);
      if (!rt.meta) throw new Error('The server is not installed.');
      if (rt.proc || (rt.status !== 'stopped' && rt.status !== 'error')) {
        throw new Error('Stop the server before installing or updating plugins.');
      }
      const plugins = this.pluginsDir(input.serverId);
      fs.mkdirSync(plugins, { recursive: true });
      const target = path.join(plugins, input.fileName);
      const temp = path.join(plugins, `.${input.fileName}.${crypto.randomBytes(4).toString('hex')}.part`);
      const maxBytes = Math.min(input.maxBytes, MAX_PLUGIN_BYTES);
      try {
        await downloadToFile({
          url: input.url,
          destination: temp,
          signal: new AbortController().signal,
          maxBytes,
        });
        const actual = await fileSha(temp, 'sha512');
        if (actual !== input.sha512.toLowerCase()) {
          throw new Error('Plugin checksum verification failed. The file was not installed.');
        }
        const backup = path.join(plugins, `.${input.fileName}.prev`);
        const hadExistingTarget = fs.existsSync(target);
        if (hadExistingTarget) {
          fs.rmSync(backup, { force: true });
          fs.renameSync(target, backup);
        }
        try {
          fs.renameSync(temp, target);
        } catch (error) {
          if (hadExistingTarget && fs.existsSync(backup) && !fs.existsSync(target)) {
            fs.renameSync(backup, target);
          }
          throw error;
        }
        if (fs.existsSync(backup)) fs.rmSync(backup, { force: true });
        if (input.previousFileName && input.previousFileName !== input.fileName) {
          const oldPath = path.join(plugins, input.previousFileName);
          try {
            fs.rmSync(oldPath, { force: true });
          } catch (error) {
            console.warn(`[agent] Could not remove previous plugin file ${input.previousFileName}: ${friendlyError(error)}`);
          }
        }
        return { installed: true, fileName: input.fileName };
      } catch (error) {
        try {
          fs.rmSync(temp, { force: true });
        } catch {
          /* ignore */
        }
        if (error instanceof Error && /checksum/i.test(error.message)) throw error;
        throw new Error(`Plugin download failed: ${friendlyError(error)}`);
      }
    });
  }

  async removeMod(payload: unknown): Promise<{ removed: boolean }> {
    const raw = payload as { serverId?: string; fileName?: string };
    const serverId = String(raw?.serverId ?? '');
    assertUuid(serverId);
    const fileName = fileNameSchema.parse(raw?.fileName);
    return this.withLock(serverId, async () => {
      const rt = this.requireRuntime(serverId);
      if (!rt.meta) throw new Error('The server is not installed.');
      if (rt.proc || (rt.status !== 'stopped' && rt.status !== 'error')) {
        throw new Error('Stop the server before removing plugins.');
      }
      const target = path.join(this.pluginsDir(serverId), fileName);
      let removed = false;
      try {
        fs.rmSync(target);
        removed = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new Error(`Could not remove ${fileName}: ${friendlyError(error)}`);
        }
      }
      return { removed };
    });
  }

  // -------------------------------------------------------------------------
  // Bedrock cross-play (Geyser + Floodgate)
  // -------------------------------------------------------------------------

  async enableCrossplay(payload: unknown): Promise<{ enabled: true }> {
    const input = crossplayEnablePayloadSchema.parse(payload);
    return this.withLock(input.serverId, async () => {
      const rt = this.requireRuntime(input.serverId);
      if (!rt.meta) throw new Error('The server is not installed.');
      if (rt.proc || (rt.status !== 'stopped' && rt.status !== 'error')) {
        throw new Error('Stop the server before enabling cross-play.');
      }
      const plugins = this.pluginsDir(input.serverId);
      fs.mkdirSync(plugins, { recursive: true });
      const geyserDir = path.join(plugins, 'Geyser-Spigot');
      fs.mkdirSync(geyserDir, { recursive: true });
      const markerPath = path.join(plugins, CROSSPLAY_MARKER_FILE);

      // Remember which ViaVersion jar a previous cross-play enable installed so updating or
      // disabling cross-play only removes files that LobbyForge itself placed in plugins/.
      let previousViaVersionFile: string | null = null;
      try {
        if (fs.existsSync(markerPath)) {
          const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as { viaVersionFile?: unknown };
          if (typeof marker.viaVersionFile === 'string' && MANAGED_JAR_NAME_PATTERN.test(marker.viaVersionFile)) {
            previousViaVersionFile = marker.viaVersionFile;
          }
        }
      } catch {
        previousViaVersionFile = null;
      }

      const installArtifact = async (artifact: { url: string; hashAlgorithm: 'sha256' | 'sha512'; hash: string; maxBytes: number }, fileName: string) => {
        const target = path.join(plugins, fileName);
        const temp = path.join(plugins, `.${fileName}.${crypto.randomBytes(4).toString('hex')}.part`);
        const maxBytes = Math.min(artifact.maxBytes, MAX_PLUGIN_BYTES);
        try {
          await downloadToFile({ url: artifact.url, destination: temp, signal: new AbortController().signal, maxBytes });
          const actual = await fileSha(temp, artifact.hashAlgorithm);
          if (actual !== artifact.hash.toLowerCase()) {
            throw new Error(`Checksum verification failed for ${fileName}.`);
          }
          fs.rmSync(target, { force: true });
          fs.renameSync(temp, target);
        } catch (error) {
          try {
            fs.rmSync(temp, { force: true });
          } catch {
            /* ignore */
          }
          if (error instanceof Error && /checksum/i.test(error.message)) throw error;
          throw new Error(`Download failed for ${fileName}: ${friendlyError(error)}`);
        }
      };

      await installArtifact(input.geyser, CROSSPLAY.geyserFileName);
      await installArtifact(input.floodgate, CROSSPLAY.floodgateFileName);

      let viaVersionFile: string | null = null;
      if (input.viaVersion) {
        await installArtifact(input.viaVersion, input.viaVersion.fileName);
        viaVersionFile = input.viaVersion.fileName;
      }

      // Remove a cross-play-managed ViaVersion jar that is no longer needed (release file name
      // changed, or the user now supplies ViaVersion from the Plugins tab).
      if (previousViaVersionFile && previousViaVersionFile !== viaVersionFile) {
        try {
          fs.rmSync(path.join(plugins, previousViaVersionFile), { force: true });
        } catch {
          /* ignore */
        }
      }

      // Patch the Geyser config so the Bedrock listener uses the chosen port, never mirrors the
      // Java port, and authenticates Bedrock players through Floodgate.
      const configPath = path.join(geyserDir, 'config.yml');
      try {
        const existing = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '';
        writeFileAtomic(configPath, patchGeyserConfig(existing, input.bedrockPort));
      } catch (error) {
        throw new Error(`Could not write the Geyser config: ${friendlyError(error)}`);
      }

      writeFileAtomic(
        markerPath,
        `${JSON.stringify(
          {
            managedBy: 'LobbyForge',
            geyserFile: CROSSPLAY.geyserFileName,
            floodgateFile: CROSSPLAY.floodgateFileName,
            viaVersionFile,
            bedrockPort: input.bedrockPort,
          },
          null,
          2,
        )}\n`,
      );

      return { enabled: true };
    });
  }

  async disableCrossplay(payload: unknown): Promise<{ disabled: true }> {
    const raw = payload as { serverId?: string };
    const serverId = String(raw?.serverId ?? '');
    assertUuid(serverId);
    return this.withLock(serverId, async () => {
      const rt = this.requireRuntime(serverId);
      if (!rt.meta) throw new Error('The server is not installed.');
      if (rt.proc || (rt.status !== 'stopped' && rt.status !== 'error')) {
        throw new Error('Stop the server before disabling cross-play.');
      }
      const plugins = this.pluginsDir(serverId);
      const markerPath = path.join(plugins, CROSSPLAY_MARKER_FILE);
      let viaVersionFile: string | null = null;
      try {
        if (fs.existsSync(markerPath)) {
          const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as { viaVersionFile?: unknown };
          if (typeof marker.viaVersionFile === 'string' && MANAGED_JAR_NAME_PATTERN.test(marker.viaVersionFile)) {
            viaVersionFile = marker.viaVersionFile;
          }
        }
      } catch {
        viaVersionFile = null;
      }
      const managed: string[] = [CROSSPLAY.geyserFileName, CROSSPLAY.floodgateFileName];
      if (viaVersionFile) managed.push(viaVersionFile);
      for (const fileName of managed) {
        try {
          fs.rmSync(path.join(plugins, fileName), { force: true });
        } catch {
          /* ignore */
        }
      }
      try {
        fs.rmSync(markerPath, { force: true });
      } catch {
        /* ignore */
      }
      // Keep the Geyser-Spigot folder (config, locales, cached packs) so re-enabling is faster.
      return { disabled: true };
    });
  }

  // -------------------------------------------------------------------------
  // Archive helpers
  // -------------------------------------------------------------------------

  private extractArchive(archivePath: string, destDir: string, archiveName: string): void {
    if (/\.zip$/i.test(archiveName)) {
      if (process.platform === 'win32') {
        const result = spawnSync(
          'powershell.exe',
          ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${archivePath}' -DestinationPath '${destDir}' -Force`],
          { stdio: 'pipe', windowsHide: true },
        );
        if (result.status !== 0) {
          throw new Error(`Failed to extract zip: ${result.stderr?.toString() || result.error?.message || 'unknown error'}`);
        }
      } else {
        let result = spawnSync('unzip', ['-o', archivePath, '-d', destDir], { stdio: 'pipe' });
        if (result.status !== 0) {
          result = spawnSync('python3', ['-m', 'zipfile', '-e', archivePath, destDir], { stdio: 'pipe' });
          if (result.status !== 0) {
            throw new Error(`Failed to extract zip: ${result.stderr?.toString() || result.error?.message || 'unknown error'}`);
          }
        }
      }
      return;
    }
    // tar archives
    const result = spawnSync('tar', ['-xf', archivePath, '-C', destDir], { stdio: 'pipe' });
    if (result.status !== 0) {
      throw new Error(`Failed to extract archive: ${result.stderr?.toString() || result.error?.message || 'unknown error'}`);
    }
  }

  private expectedExecutableNames(software: ServerSoftware): string[] {
    switch (software) {
      case 'bedrock':
        return process.platform === 'win32' ? ['bedrock_server.exe'] : ['bedrock_server'];
      case 'openttd':
        return process.platform === 'win32' ? ['openttd.exe'] : ['openttd'];
      case 'terraria':
        return process.platform === 'win32'
          ? ['TerrariaServer.exe']
          : ['TerrariaServer.bin.x86_64', 'TerrariaServer.bin.x86'];
      default:
        return ['server.jar'];
    }
  }

  private findFile(root: string, names: string[]): string | null {
    const wanted = new Set(names);
    const stack: string[] = [root];
    while (stack.length > 0) {
      const current = stack.pop()!;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (wanted.has(entry.name)) {
          return full;
        }
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Telemetry & snapshots
  // -------------------------------------------------------------------------

  private async telemetryTick(): Promise<void> {
    if (this.telemetryBusy) return;
    this.telemetryBusy = true;
    try {
      const running: Array<{ rt: RuntimeServer; pid: number }> = [];
      for (const rt of this.runtimes.values()) {
        if (rt.proc?.pid && (rt.status === 'running' || rt.status === 'starting')) {
          running.push({ rt, pid: rt.proc.pid });
        }
      }
      if (running.length === 0) return;
      const samples = await this.sampler.sample(running.map((item) => item.pid));
      const sampledAt = new Date().toISOString();
      for (const { rt, pid } of running) {
        const sample = samples.get(pid);
        if (!sample || !rt.proc) continue;
        rt.stats = { cpuPercent: sample.cpuPercent, memoryBytes: sample.memoryBytes, sampledAt };
        this.emit('server.stats', {
          serverId: rt.id,
          cpuPercent: sample.cpuPercent,
          memoryBytes: sample.memoryBytes,
          sampledAt,
        });
      }
    } finally {
      this.telemetryBusy = false;
    }
  }

  listRuntimeSnapshots(): ServerRuntimeSnapshot[] {
    const result: ServerRuntimeSnapshot[] = [];
    for (const rt of this.runtimes.values()) {
      result.push({
        serverId: rt.id,
        status: rt.status,
        error: rt.status === 'error' ? rt.error : null,
        startedAt: rt.status === 'running' || rt.status === 'starting' || rt.status === 'stopping' ? rt.startedAt : null,
        playersOnline: rt.players.size,
        playersMax: rt.meta?.maxPlayers ?? rt.playersMax,
        playerNames: Array.from(rt.players),
        stats: rt.stats,
      });
    }
    return result;
  }

  async stopAllForShutdown(timeoutMs = 5000): Promise<void> {
    this.disposed = true;
    if (this.telemetryTimer) {
      clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
    for (const job of this.installs.values()) job.abort.abort();
    const jobs: Array<Promise<unknown>> = [];
    for (const rt of this.runtimes.values()) {
      if (rt.proc) jobs.push(this.stopServerInternal(rt, timeoutMs).catch(() => undefined));
    }
    await Promise.allSettled(jobs);
    for (const rt of this.runtimes.values()) this.closeLogStream(rt);
  }
}
