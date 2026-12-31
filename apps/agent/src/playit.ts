import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  PLAYIT_PIN,
  defaultPlayitState,
  type PlayitNotice,
  type PlayitPendingTunnel,
  type PlayitState,
  type PlayitStatus,
  type PlayitTunnel,
} from '@lobbyforge/shared';

type EmitState = (state: PlayitState) => void;

interface PendingIpc {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface IpcServerMessage {
  message_kind?: string;
  data?: {
    protocol?: { ipc_version?: number; capabilities?: string[] };
    ipc_version?: number;
    request_id?: number;
    response?: { type?: string; data?: unknown };
    event?: { type?: string; data?: unknown };
  };
}

interface DaemonAgentState {
  version?: string;
  tunnels?: Array<{
    id: string;
    display_address: string;
    destination: string;
    is_disabled: boolean;
    disabled_reason?: string | null;
    certificate?: unknown;
  }>;
  pending_tunnels?: Array<{ id: string; status_msg: string }>;
  notices?: Array<{ priority: string; message: string; resolve_link?: string | null }>;
  account_status?: string;
  agent_id?: string;
  login_link?: string | null;
  start_time?: number;
}

const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
const HEX_SECRET_PATTERN = /^[0-9a-fA-F]{32,512}$/;
const CLAIM_CODE_PATTERN = /^[0-9a-fA-F]{8,32}$/;
const MAX_BINARY_BYTES = 160 * 1024 * 1024;

function stripAnsi(value: string): string {
  return value.replace(ANSI_PATTERN, '');
}

function cleanLine(value: string): string {
  return stripAnsi(value).replace(/\r/g, '').trim();
}

function lastNonEmptyLine(text: string): string {
  const lines = text.split(/\r?\n/).map(cleanLine).filter(Boolean);
  return lines[lines.length - 1] ?? '';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
  });
}

async function downloadVerified(
  url: string,
  destination: string,
  expectedSha256: string,
  label: string,
): Promise<void> {
  const partPath = `${destination}.part-${process.pid}`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { 'User-Agent': 'LobbyForge-Agent/0.1.0 (+https://github.com/lobbyforge/lobbyforge)' },
      redirect: 'follow',
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });
  } catch {
    throw new Error(`Could not download ${label} from GitHub. Check the host’s internet connection.`);
  }
  if (!response.ok || !response.body) {
    throw new Error(`Could not download ${label} (GitHub responded with HTTP ${response.status}).`);
  }
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_BINARY_BYTES) {
    throw new Error(`${label} download is larger than expected.`);
  }
  const output = fs.createWriteStream(partPath);
  let bytes = 0;
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      bytes += chunk.byteLength;
      if (bytes > MAX_BINARY_BYTES) throw new Error(`${label} download is larger than expected.`);
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      await new Promise<void>((resolve, reject) => {
        output.write(buffer, (error) => (error ? reject(error) : resolve()));
      });
    }
    await new Promise<void>((resolve, reject) => {
      output.end((error?: Error | null) => (error ? reject(error) : resolve()));
    });
    const actual = await sha256File(partPath);
    if (actual !== expectedSha256.toLowerCase()) {
      throw new Error(
        `Checksum verification failed for ${label}. The download was discarded because it did not match the pinned official binary hash.`,
      );
    }
    fs.rmSync(destination, { force: true });
    fs.renameSync(partPath, destination);
  } catch (error) {
    try {
      output.destroy();
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(partPath, { force: true });
    } catch {
      /* ignore */
    }
    if (error instanceof Error) throw error;
    throw new Error(`Could not download ${label}.`);
  }
}

function mapLifecycleState(state: string | undefined): PlayitStatus {
  switch (state) {
    case 'waiting_for_secret':
      return 'waiting_for_secret';
    case 'starting':
      return 'starting';
    case 'running':
      return 'running';
    case 'stopping':
      return 'stopping';
    case 'has_invalid_secret':
    case 'disabled_over_limit':
    case 'error':
      return 'error';
    case 'stopped':
      return 'stopped';
    default:
      return 'starting';
  }
}

/**
 * Runs the official Playit.gg daemon (playitd) as a child process over its stdio
 * IPC protocol. LobbyForge never sees the user's Playit password: linking uses
 * Playit's own claim flow (`playit claim ...`), and the resulting secret is
 * handed to playitd via IPC and never logged or sent to the LobbyForge API.
 */
export class PlayitManager {
  private readonly baseDir: string;
  private readonly binDir: string;
  private readonly secretPath: string;
  private readonly logPath: string;
  private readonly daemonPath: string;
  private readonly cliPath: string;
  private readonly usingCustomBinaries: boolean;

  private installed = false;
  private installChecked = false;
  private installMessage: string | null = null;
  private daemon: ChildProcess | null = null;
  private ready = false;
  private readyWaiters: Array<() => void> = [];
  private pending = new Map<number, PendingIpc>();
  private nextRequestId = 1;
  private stdoutBuffer = '';
  private verboseLogs = false;

  private phase: PlayitStatus | null = null;
  private phaseState: string | null = null;
  private message: string | null = null;
  private serviceVersion: string | null = null;
  private agentState: DaemonAgentState | null = null;
  private stats = { bytesIn: 0, bytesOut: 0, activeTcp: 0, activeUdp: 0 };

  private claimProcess: ChildProcess | null = null;
  private claimStatus: PlayitState['claimStatus'] = 'idle';
  private claimUrl: string | null = null;
  private claimError: string | null = null;
  private claimExpiresAt: string | null = null;

  private restartTimer: NodeJS.Timeout | null = null;
  private restartAttempts = 0;
  private intentionalStop = false;
  private disposed = false;
  private lastPublishedKey = '';
  private lastState: PlayitState;

  constructor(
    dataDir: string,
    private readonly emit: EmitState,
  ) {
    this.baseDir = path.join(dataDir, 'playit');
    this.binDir = path.join(this.baseDir, 'bin');
    this.secretPath = path.join(this.baseDir, 'playitd-secret.toml');
    this.logPath = path.join(this.baseDir, 'playitd.log');
    const envDaemon = process.env.LOBBYFORGE_PLAYITD_PATH;
    const envCli = process.env.LOBBYFORGE_PLAYIT_CLI_PATH;
    const exeSuffix = process.platform === 'win32' ? '.exe' : '';
    this.usingCustomBinaries = Boolean(envDaemon || envCli);
    this.daemonPath = envDaemon || path.join(this.binDir, `playitd${exeSuffix}`);
    this.cliPath = envCli || path.join(this.binDir, `playit${exeSuffix}`);
    this.lastState = defaultPlayitState();
  }

  // -------------------------------------------------------------------------
  // Binary management
  // -------------------------------------------------------------------------

  private hasBinaries(): boolean {
    return fs.existsSync(this.daemonPath) && fs.existsSync(this.cliPath);
  }

  private async verifyInstalledBinaries(): Promise<void> {
    fs.mkdirSync(this.baseDir, { recursive: true });
    fs.mkdirSync(this.binDir, { recursive: true });
    if (process.platform !== 'win32' || process.arch !== 'x64' || this.usingCustomBinaries) {
      this.installed = this.hasBinaries();
      if (!this.installed) {
        this.installMessage =
          process.platform === 'win32'
            ? 'Playit binaries are missing. Install Playit.gg manually or provide LOBBYFORGE_PLAYITD_PATH and LOBBYFORGE_PLAYIT_CLI_PATH.'
            : 'Automatic Playit installation is currently available on Windows x64 only. Install Playit’s playitd and playit CLI for this platform and set LOBBYFORGE_PLAYITD_PATH and LOBBYFORGE_PLAYIT_CLI_PATH.';
      }
      return;
    }
    this.installed = this.hasBinaries();
    if (this.installed) {
      try {
        const [daemonHash, cliHash] = await Promise.all([sha256File(this.daemonPath), sha256File(this.cliPath)]);
        if (
          daemonHash !== PLAYIT_PIN.windowsX64.daemonSha256 ||
          cliHash !== PLAYIT_PIN.windowsX64.cliSha256
        ) {
          this.installed = false;
          this.installMessage =
            'The Playit binaries on disk do not match the pinned official release. Run Playit setup again to download clean copies, or remove the files in the agent playit/bin folder.';
        } else {
          this.installMessage = null;
        }
      } catch (error) {
        this.installed = false;
        this.installMessage = `Could not verify the Playit binaries: ${(error as Error).message}`;
      }
    } else {
      this.installMessage = 'Playit.gg binaries have not been downloaded yet.';
    }
  }

  private async ensureBinaries(): Promise<void> {
    if (!this.installChecked) {
      await this.verifyInstalledBinaries();
      this.installChecked = true;
    }
    if (this.installed) return;
    if (process.platform !== 'win32' || process.arch !== 'x64' || this.usingCustomBinaries) {
      throw new Error(
        this.installMessage ??
          'Automatic Playit installation is not available on this platform. Install Playit manually and set LOBBYFORGE_PLAYITD_PATH and LOBBYFORGE_PLAYIT_CLI_PATH.',
      );
    }
    fs.mkdirSync(this.binDir, { recursive: true });
    const base = PLAYIT_PIN.releaseBaseUrl;
    if (!fs.existsSync(this.daemonPath)) {
      await downloadVerified(
        `${base}/${PLAYIT_PIN.windowsX64.daemonAsset}`,
        this.daemonPath,
        PLAYIT_PIN.windowsX64.daemonSha256,
        'Playit daemon (playitd)',
      );
    }
    if (!fs.existsSync(this.cliPath)) {
      await downloadVerified(
        `${base}/${PLAYIT_PIN.windowsX64.cliAsset}`,
        this.cliPath,
        PLAYIT_PIN.windowsX64.cliSha256,
        'Playit CLI (playit)',
      );
    }
    // Verify everything again even if one file already existed.
    const [daemonHash, cliHash] = await Promise.all([sha256File(this.daemonPath), sha256File(this.cliPath)]);
    if (
      daemonHash !== PLAYIT_PIN.windowsX64.daemonSha256 ||
      cliHash !== PLAYIT_PIN.windowsX64.cliSha256
    ) {
      fs.rmSync(this.daemonPath, { force: true });
      fs.rmSync(this.cliPath, { force: true });
      throw new Error('Playit binary verification failed. The downloaded files were removed.');
    }
    this.installed = true;
    this.installChecked = true;
    this.installMessage = null;
  }

  async init(): Promise<void> {
    fs.mkdirSync(this.baseDir, { recursive: true });
    if (process.platform === 'win32' && process.arch === 'x64' && !this.usingCustomBinaries) {
      try {
        await this.ensureBinaries();
      } catch (error) {
        this.installed = false;
        this.installChecked = true;
        this.installMessage = (error as Error).message;
        this.phase = null;
        this.publish();
        return;
      }
    } else {
      await this.verifyInstalledBinaries();
      this.installChecked = true;
    }
    if (!this.installed) {
      this.publish();
      return;
    }
    if (fs.existsSync(this.secretPath)) {
      this.startDaemon();
    } else {
      // No linked account yet: expose waiting state without spawning the daemon.
      this.phase = 'waiting_for_secret';
      this.phaseState = 'waiting_for_secret';
      this.message = 'Link this host to your Playit.gg account to connect the agent.';
    }
    this.publish();
  }

  // -------------------------------------------------------------------------
  // State projection
  // -------------------------------------------------------------------------

  private computeStatus(): PlayitStatus {
    if (!this.installed) return 'not_installed';
    if (this.claimStatus === 'waiting' && (this.phase === 'waiting_for_secret' || this.phase === null)) {
      return 'claiming';
    }
    if (this.phase) return this.phase;
    return 'stopped';
  }

  private buildState(): PlayitState {
    const status = this.computeStatus();
    const tunnels: PlayitTunnel[] = (this.agentState?.tunnels ?? []).map((tunnel) => ({
      id: tunnel.id,
      displayAddress: tunnel.display_address,
      destination: tunnel.destination,
      isDisabled: Boolean(tunnel.is_disabled),
      disabledReason: tunnel.disabled_reason ?? null,
      certificate: tunnel.certificate ?? null,
    }));
    const pendingTunnels: PlayitPendingTunnel[] = (this.agentState?.pending_tunnels ?? []).map((tunnel) => ({
      id: tunnel.id,
      statusMsg: tunnel.status_msg ?? '',
    }));
    const notices: PlayitNotice[] = (this.agentState?.notices ?? []).map((notice) => ({
      priority: notice.priority,
      message: notice.message,
      resolveLink: notice.resolve_link ?? null,
    }));
    const running = status === 'running';
    let message = this.message;
    if (!message) {
      if (status === 'waiting_for_secret') message = 'Link this host to your Playit.gg account to connect the agent.';
      else if (status === 'claiming') message = 'Open the Playit.gg link and approve this host to finish linking.';
      else if (status === 'stopped') message = 'Playit agent is stopped.';
      else if (status === 'starting') message = 'Playit agent is starting…';
      else if (status === 'stopping') message = 'Playit agent is stopping…';
    }
    return {
      status,
      installed: this.installed,
      version: this.agentState?.version ?? this.serviceVersion,
      binaryVersion: this.installed ? (this.usingCustomBinaries ? 'custom' : PLAYIT_PIN.version) : null,
      phase: this.phaseState,
      message,
      claimUrl: this.claimUrl,
      claimStatus: this.claimStatus,
      claimError: this.claimError,
      claimExpiresAt: this.claimExpiresAt,
      tunnels: running ? tunnels : [],
      pendingTunnels: running ? pendingTunnels : [],
      notices: running ? notices : [],
      accountStatus: running ? (this.agentState?.account_status ?? null) : null,
      loginLink: running ? (this.agentState?.login_link ?? null) : null,
      agentId: running ? (this.agentState?.agent_id ?? null) : null,
      bytesIn: running ? this.stats.bytesIn : 0,
      bytesOut: running ? this.stats.bytesOut : 0,
      activeTcp: running ? this.stats.activeTcp : 0,
      activeUdp: running ? this.stats.activeUdp : 0,
      updatedAt: new Date().toISOString(),
    };
  }

  getState(): PlayitState {
    return this.buildState();
  }

  private publish(): void {
    const state = this.buildState();
    const { updatedAt: _ignored, ...comparable } = state;
    const key = JSON.stringify(comparable);
    if (key === this.lastPublishedKey) {
      this.lastState = state;
      return;
    }
    this.lastPublishedKey = key;
    this.lastState = state;
    try {
      this.emit(state);
    } catch {
      /* ignore emit failures */
    }
  }

  getLastPublished(): PlayitState {
    return this.lastState;
  }

  // -------------------------------------------------------------------------
  // Daemon IPC
  // -------------------------------------------------------------------------

  private waitForReady(timeoutMs: number): Promise<void> {
    if (this.ready) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('The Playit daemon did not become ready in time.'));
      }, timeoutMs);
      timer.unref?.();
      this.readyWaiters.push(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private sendIpc(request: Record<string, unknown>, timeoutMs = 10_000): Promise<unknown> {
    const child = this.daemon;
    if (!child || !child.stdin || child.stdin.destroyed) {
      return Promise.reject(new Error('The Playit daemon is not running.'));
    }
    const requestId = this.nextRequestId;
    this.nextRequestId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('The Playit daemon did not respond in time.'));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(requestId, { resolve, reject, timer });
      const envelope = JSON.stringify({ ipc_version: 3, request_id: requestId, request });
      try {
        child.stdin!.write(`${envelope}\n`);
      } catch {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(new Error('Could not send the request to the Playit daemon.'));
      }
    });
  }

  private rejectAllPending(message: string): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
    this.pending.clear();
  }

  private resetDaemonState(): void {
    this.phase = null;
    this.phaseState = null;
    this.agentState = null;
    this.serviceVersion = null;
    this.stats = { bytesIn: 0, bytesOut: 0, activeTcp: 0, activeUdp: 0 };
    this.ready = false;
    this.stdoutBuffer = '';
  }

  private startDaemon(): void {
    if (this.disposed || !this.installed || this.daemon) return;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.intentionalStop = false;
    this.resetDaemonState();
    fs.mkdirSync(this.baseDir, { recursive: true });
    this.phase = 'starting';
    this.phaseState = 'starting';
    this.message = 'Starting Playit agent…';
    this.publish();

    let child: ChildProcess;
    try {
      child = spawn(this.daemonPath, ['--ipc', 'stdio', '--secret-path', this.secretPath, '--log-path', this.logPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      this.phase = 'error';
      this.phaseState = 'error';
      this.message = `Could not start the Playit daemon: ${(error as Error).message}`;
      this.publish();
      return;
    }
    this.daemon = child;
    const isCurrent = () => this.daemon === child;

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (!isCurrent()) return;
      this.stdoutBuffer += chunk;
      let newline = this.stdoutBuffer.indexOf('\n');
      while (newline >= 0) {
        const line = this.stdoutBuffer.slice(0, newline).replace(/\r$/, '');
        this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
        if (line.trim()) this.handleDaemonLine(line);
        newline = this.stdoutBuffer.indexOf('\n');
      }
      if (this.stdoutBuffer.length > 4 * 1024 * 1024) this.stdoutBuffer = '';
    });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      if (!isCurrent()) return;
      for (const raw of String(chunk).split(/\r?\n/)) {
        const line = cleanLine(raw);
        if (!line) continue;
        // Daemon stderr is logging output; never include it if it looks like a secret.
        if (HEX_SECRET_PATTERN.test(line)) continue;
        if (/secret/i.test(line)) {
          console.warn('[playit] daemon reported a secret-related message (details redacted).');
        } else if (this.verboseLogs) {
          console.warn(`[playit] ${line.slice(0, 300)}`);
        }
      }
    });
    child.once('error', (error) => {
      if (!isCurrent()) return;
      this.message = `Playit daemon error: ${error.message}`;
      this.phase = 'error';
      this.phaseState = 'error';
      this.publish();
    });
    child.once('exit', (code, signal) => {
      if (!isCurrent()) return;
      this.daemon = null;
      this.ready = false;
      this.rejectAllPending('The Playit daemon stopped before responding.');
      this.agentState = null;
      this.stats = { bytesIn: 0, bytesOut: 0, activeTcp: 0, activeUdp: 0 };
      if (this.disposed || this.intentionalStop) {
        this.phase = 'stopped';
        this.phaseState = 'stopped';
        this.message = null;
        this.publish();
        return;
      }
      this.restartAttempts += 1;
      const delaySeconds = Math.min(30, 2 ** Math.min(this.restartAttempts, 4));
      this.phase = 'error';
      this.phaseState = 'error';
      this.message = `The Playit daemon exited unexpectedly (${code !== null ? `exit code ${code}` : `signal ${signal ?? 'unknown'}`}). Restarting in ${delaySeconds}s…`;
      this.publish();
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        if (!this.disposed) this.startDaemon();
      }, delaySeconds * 1000);
      this.restartTimer.unref?.();
    });
  }

  private handleDaemonLine(line: string): void {
    let message: IpcServerMessage;
    try {
      message = JSON.parse(line) as IpcServerMessage;
    } catch {
      return;
    }
    if (message.message_kind === 'hello') {
      this.ready = true;
      for (const resolve of this.readyWaiters.splice(0)) resolve();
      // Subscribe first to get a full snapshot, then fetch status for extra fields.
      this.sendIpc({ type: 'subscribe' })
        .then((data) => this.applySubscribe(data))
        .catch((error) => {
          this.message = `Playit IPC subscribe failed: ${(error as Error).message}`;
          this.publish();
        });
      this.sendIpc({ type: 'get_status' })
        .then((data) => this.applyStatus(data))
        .catch(() => undefined);
      return;
    }
    if (message.message_kind === 'response') {
      const response = message.data?.response;
      const requestId = message.data?.request_id;
      if (!response || typeof requestId !== 'number') return;
      const pending = this.pending.get(requestId);
      if (!pending) return;
      this.pending.delete(requestId);
      clearTimeout(pending.timer);
      if (response.type === 'error') {
        const errorData = (response.data ?? {}) as { code?: string; message?: string };
        pending.reject(new Error(errorData.message || 'The Playit daemon rejected the request.'));
      } else {
        pending.resolve(response.data);
      }
      return;
    }
    if (message.message_kind === 'event') {
      const event = message.data?.event;
      if (!event?.type) return;
      switch (event.type) {
        case 'lifecycle':
          this.applyLifecycle(event.data as { state?: string; data?: unknown });
          break;
        case 'status':
          this.applyStatus(event.data);
          break;
        case 'stats':
          this.applyStats(event.data);
          break;
        case 'log':
          // Log entries can contain tunnel metadata; they are not needed for UI state.
          break;
        default:
          break;
      }
    }
  }

  private applySubscribe(data: unknown): void {
    const payload = data as {
      protocol?: { ipc_version?: number };
      snapshot?: { status?: unknown; lifecycle?: { state?: string; data?: unknown }; stats?: unknown };
    } | null;
    if (!payload?.snapshot) return;
    if (payload.snapshot.status) this.applyStatus(payload.snapshot.status);
    if (payload.snapshot.lifecycle) this.applyLifecycle(payload.snapshot.lifecycle);
    if (payload.snapshot.stats) this.applyStats(payload.snapshot.stats);
    this.publish();
  }

  private applyStatus(data: unknown): void {
    const status = data as { phase?: string; version?: string; last_error?: { message?: string } | null } | null;
    if (!status || typeof status !== 'object') return;
    if (typeof status.version === 'string' && status.version) this.serviceVersion = status.version;
    if (typeof status.phase === 'string' && !this.phaseState) {
      this.phaseState = status.phase;
      if (!this.phase) {
        this.phase = mapLifecycleState(status.phase);
        if (this.phase === 'error' && status.last_error?.message) this.message = status.last_error.message;
      }
    }
    this.publish();
  }

  private applyStats(data: unknown): void {
    const stats = data as
      | { bytes_in?: number; bytes_out?: number; active_tcp?: number; active_udp?: number }
      | null;
    if (!stats || typeof stats !== 'object') return;
    this.stats = {
      bytesIn: Number.isFinite(stats.bytes_in) ? Number(stats.bytes_in) : 0,
      bytesOut: Number.isFinite(stats.bytes_out) ? Number(stats.bytes_out) : 0,
      activeTcp: Number.isFinite(stats.active_tcp) ? Number(stats.active_tcp) : 0,
      activeUdp: Number.isFinite(stats.active_udp) ? Number(stats.active_udp) : 0,
    };
    this.publish();
  }

  private applyLifecycle(data: unknown): void {
    const lifecycle = data as { state?: string; data?: unknown } | null;
    if (!lifecycle || typeof lifecycle.state !== 'string') return;
    const state = lifecycle.state;
    this.phaseState = state;
    this.phase = mapLifecycleState(state);
    if (state === 'running') {
      this.restartAttempts = 0;
      this.message = null;
      const agentState = (lifecycle.data ?? {}) as DaemonAgentState;
      if (!Array.isArray(agentState.tunnels)) agentState.tunnels = [];
      if (!Array.isArray(agentState.pending_tunnels)) agentState.pending_tunnels = [];
      if (!Array.isArray(agentState.notices)) agentState.notices = [];
      this.agentState = agentState;
      if (typeof agentState.version === 'string' && agentState.version) this.serviceVersion = agentState.version;
    } else if (state === 'waiting_for_secret') {
      this.agentState = null;
      if (this.claimStatus === 'approved') {
        // The daemon accepted the IPC call but Playit rejected the secret: let the user link again.
        this.claimStatus = 'idle';
        this.message = 'Playit did not accept the saved secret. Connect Playit.gg again to get a fresh link.';
      } else {
        this.message = 'Link this host to your Playit.gg account to connect the agent.';
      }
    } else if (state === 'starting') {
      this.message = 'Playit agent is starting…';
    } else if (state === 'stopping') {
      this.message = 'Playit agent is stopping…';
    } else if (state === 'has_invalid_secret' || state === 'disabled_over_limit' || state === 'error') {
      this.agentState = null;
      const errorData = (lifecycle.data ?? {}) as { message?: string };
      this.message =
        errorData.message ||
        (state === 'has_invalid_secret'
          ? 'The saved Playit secret is invalid. Disconnect Playit and link the host again.'
          : state === 'disabled_over_limit'
            ? 'The Playit agent is disabled because the account exceeded its limits.'
            : 'The Playit daemon reported an error.');
    }
    this.publish();
  }

  // -------------------------------------------------------------------------
  // Claim flow
  // -------------------------------------------------------------------------

  private runCliOnce(args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawn(this.cliPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      } catch (error) {
        reject(error);
        return;
      }
      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        if (!settled) {
          settled = true;
          reject(new Error('The Playit CLI did not respond in time.'));
        }
      }, timeoutMs);
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        stdout = (stdout + chunk).slice(-64 * 1024);
      });
      child.stderr?.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-64 * 1024);
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(error);
        }
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve({ code, stdout, stderr });
        }
      });
    });
  }

  private claimName(): string {
    const host = os
      .hostname()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24);
    return `lobbyforge-${host || 'host'}`;
  }

  async setup(): Promise<PlayitState> {
    if (this.claimProcess) return this.getState();
    try {
      await this.ensureBinaries();
    } catch (error) {
      this.installMessage = (error as Error).message;
      this.installed = false;
      this.publish();
      throw error;
    }
    this.publish();
    if (!this.daemon) {
      this.startDaemon();
    }
    try {
      await this.waitForReady(12_000);
    } catch (error) {
      this.claimStatus = 'error';
      this.claimError = 'The Playit daemon did not start. Check that no other Playit agent is running and try again.';
      this.publish();
      throw new Error(this.claimError);
    }
    this.claimError = null;
    this.claimStatus = 'idle';
    let code: string;
    try {
      const generated = await this.runCliOnce(['claim', 'generate'], 15_000);
      code = lastNonEmptyLine(generated.stdout);
      if (generated.code !== 0 || !CLAIM_CODE_PATTERN.test(code)) {
        throw new Error('Playit CLI could not generate a claim code.');
      }
    } catch (error) {
      // Never include raw CLI output here: it comes from the claim flow.
      this.claimStatus = 'error';
      this.claimError = 'Could not create a Playit.gg claim link. Check the host’s internet connection and try again.';
      this.publish();
      throw new Error(this.claimError);
    }
    let claimUrl: string;
    try {
      const urlResult = await this.runCliOnce(
        ['claim', 'url', code, '--name', this.claimName(), '--type', 'self-managed'],
        15_000,
      );
      claimUrl = lastNonEmptyLine(urlResult.stdout);
      if (urlResult.code !== 0 || !/^https:\/\/playit\.gg\/claim\/[0-9a-fA-F]+$/.test(claimUrl)) {
        throw new Error('Unexpected claim URL');
      }
    } catch {
      this.claimStatus = 'error';
      this.claimError = 'Could not create a Playit.gg claim link. Check the host’s internet connection and try again.';
      this.publish();
      throw new Error(this.claimError);
    }

    this.claimStatus = 'waiting';
    this.claimUrl = claimUrl;
    this.claimError = null;
    this.claimExpiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    this.message = null;
    this.publish();

    this.startClaimExchange(code);
    return this.getState();
  }

  private startClaimExchange(code: string): void {
    let child: ChildProcess;
    try {
      child = spawn(this.cliPath, ['claim', 'exchange', code, '--wait', '600'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch {
      this.claimStatus = 'error';
      this.claimError = 'Could not start the Playit claim process.';
      this.claimUrl = null;
      this.publish();
      return;
    }
    this.claimProcess = child;
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    // Capture stdout in memory only: it contains the secret once approved.
    child.stdout?.on('data', (chunk: string) => {
      stdout = (stdout + chunk).slice(-16 * 1024);
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4 * 1024);
    });
    let handled = false;
    child.once('error', () => {
      if (handled || this.claimProcess !== child) return;
      handled = true;
      this.claimProcess = null;
      this.claimStatus = 'error';
      this.claimError = 'The Playit claim process could not start.';
      this.publish();
    });
    child.once('close', (exitCode) => {
      if (handled || this.claimProcess !== child) return;
      handled = true;
      this.claimProcess = null;
      void this.finishClaim(exitCode, stdout, stderr);
    });
  }

  private extractSecret(output: string): string | null {
    const lines = output.split(/\r?\n/).map(cleanLine).filter(Boolean);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index]!;
      if (HEX_SECRET_PATTERN.test(line) && line.length % 2 === 0) return line;
    }
    return null;
  }

  private async finishClaim(exitCode: number | null, stdout: string, stderr: string): Promise<void> {
    if (exitCode !== 0) {
      const combined = `${stdout}\n${stderr}`.toLowerCase();
      if (/timed out|timeout/.test(combined)) {
        this.claimError = 'The claim link expired before it was approved. Start again to get a new link.';
      } else if (/not approved|rejected|denied/.test(combined)) {
        this.claimError = 'The claim was not approved in your Playit account. Start again to get a new link.';
      } else {
        this.claimError = 'Playit linking did not complete. Start again to get a new link.';
      }
      this.claimStatus = 'error';
      this.claimUrl = null;
      this.publish();
      return;
    }
    const secret = this.extractSecret(stdout);
    if (!secret) {
      this.claimStatus = 'error';
      this.claimError = 'Playit did not return a secret key. Start again to get a new link.';
      this.claimUrl = null;
      this.publish();
      return;
    }
    try {
      if (!this.daemon) this.startDaemon();
      await this.waitForReady(12_000);
      await this.sendIpc({ type: 'set_secret', secret }, 15_000);
      this.claimStatus = 'approved';
      this.claimUrl = null;
      this.claimError = null;
      this.claimExpiresAt = null;
      if (this.phase === 'waiting_for_secret' || this.phase === null) {
        this.phase = 'starting';
        this.phaseState = 'starting';
        this.message = 'Secret saved. Playit agent is starting…';
      }
      this.publish();
      // If the daemon does not move forward on its own, ask it for a fresh snapshot.
      setTimeout(() => {
        if (this.daemon && this.ready && this.phase === 'starting') {
          void this.sendIpc({ type: 'get_status' }, 5000).catch(() => undefined);
        }
      }, 4000).unref?.();
    } catch (error) {
      this.claimStatus = 'error';
      this.claimUrl = null;
      this.claimError =
        'Playit approved the link, but the local Playit daemon did not accept the secret. Try again, or disconnect and reconnect Playit.';
      this.publish();
      void error;
    }
    // Drop sensitive buffers promptly.
    stdout = '';
  }

  cancelClaim(): PlayitState {
    const child = this.claimProcess;
    this.claimProcess = null;
    if (child) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    this.claimStatus = 'idle';
    this.claimUrl = null;
    this.claimError = null;
    this.claimExpiresAt = null;
    if (this.phase === 'waiting_for_secret') this.message = null;
    this.publish();
    return this.getState();
  }

  // -------------------------------------------------------------------------
  // Stop / disconnect / shutdown
  // -------------------------------------------------------------------------

  private async stopDaemon(): Promise<void> {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.daemon;
    if (!child) {
      this.phase = 'stopped';
      this.phaseState = 'stopped';
      this.agentState = null;
      return;
    }
    this.intentionalStop = true;
    this.phase = 'stopping';
    this.phaseState = 'stopping';
    this.message = 'Stopping Playit agent…';
    this.publish();
    const exited = new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
    });
    try {
      await this.sendIpc({ type: 'stop' }, 4000);
    } catch {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    const finished = await Promise.race([
      exited.then(() => true),
      sleep(6000).then(() => false),
    ]);
    if (!finished) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      await Promise.race([exited, sleep(2000)]);
    }
  }

  async disconnect(): Promise<PlayitState> {
    const child = this.claimProcess;
    this.claimProcess = null;
    if (child) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    await this.stopDaemon();
    try {
      fs.rmSync(this.secretPath, { force: true });
    } catch {
      /* ignore */
    }
    this.agentState = null;
    this.phase = 'stopped';
    this.phaseState = 'stopped';
    this.claimStatus = 'idle';
    this.claimUrl = null;
    this.claimError = null;
    this.claimExpiresAt = null;
    this.stats = { bytesIn: 0, bytesOut: 0, activeTcp: 0, activeUdp: 0 };
    this.message = 'Disconnected from Playit.gg. Connect again to link an account.';
    this.publish();
    return this.getState();
  }

  async shutdown(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const claim = this.claimProcess;
    this.claimProcess = null;
    if (claim) {
      try {
        claim.kill();
      } catch {
        /* ignore */
      }
    }
    if (this.daemon) {
      this.intentionalStop = true;
      const child = this.daemon;
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      try {
        await this.sendIpc({ type: 'stop' }, 2500);
      } catch {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      }
      const finished = await Promise.race([exited.then(() => true), sleep(3500).then(() => false)]);
      if (!finished) {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      }
      this.daemon = null;
    }
    this.rejectAllPending('The agent is shutting down.');
  }
}
