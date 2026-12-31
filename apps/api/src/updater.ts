import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { UpdateStatus } from '@lobbyforge/shared';
import { ROOT_DIR, config } from './config.ts';

interface UpdateCheck {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  downloadUrl: string | null;
  releaseUrl: string | null;
  notes: string | null;
  commit: string | null;
  tag: string | null;
}

function compareVersions(a: string, b: string): number {
  const parts = (value: string): number[] =>
    value
      .replace(/^v/i, '')
      .split(/[^0-9]+/)
      .filter(Boolean)
      .map(Number);
  const left = parts(a);
  const right = parts(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': `LobbyForge/${config.version} (+${config.contact})`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (config.githubToken) headers.Authorization = `Bearer ${config.githubToken}`;
  return headers;
}

/**
 * Checks GitHub for newer LobbyForge versions and, when auto-update is on,
 * hands the update to scripts/update.mjs which replaces files, rebuilds and
 * relaunches the server after this process exits.
 */
export class UpdateService {
  private phase: UpdateStatus['phase'] = 'idle';
  private latestVersion: string | null = null;
  private updateAvailable = false;
  private lastCheckedAt: string | null = null;
  private error: string | null = null;
  private releaseUrl: string | null = null;
  private notes: string | null = null;
  private checking: Promise<UpdateStatus> | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private onShutdown: (() => void) | null = null;
  private canApply: () => boolean = () => true;

  init(options: { onShutdown: () => void; canApply: () => boolean }): void {
    this.onShutdown = options.onShutdown;
    this.canApply = options.canApply;
    if (!config.updateEnabled) return;
    const first = setTimeout(() => void this.scheduledCheck(), 5000);
    first.unref?.();
    const intervalMs = Math.max(1, config.updateIntervalMinutes) * 60_000;
    const timer = setInterval(() => void this.scheduledCheck(), intervalMs);
    timer.unref?.();
  }

  getStatus(): UpdateStatus {
    return {
      currentVersion: config.version,
      latestVersion: this.latestVersion,
      updateAvailable: this.updateAvailable,
      autoUpdate: config.autoUpdate,
      phase: this.phase,
      lastCheckedAt: this.lastCheckedAt,
      error: this.error,
      releaseUrl: this.releaseUrl,
      notes: this.notes,
    };
  }

  canApplyNow(): boolean {
    return this.canApply();
  }

  private async scheduledCheck(): Promise<void> {
    if (this.phase === 'updating') return;
    await this.check();
    this.maybeAutoApply();
  }

  async check(): Promise<UpdateStatus> {
    if (this.phase === 'updating') return this.getStatus();
    if (this.checking) return this.checking;
    this.phase = 'checking';
    this.error = null;
    this.checking = (async () => {
      try {
        const next = await this.fetchCheck();
        this.latestVersion = next.latestVersion;
        this.updateAvailable = next.updateAvailable;
        this.releaseUrl = next.releaseUrl;
        this.notes = next.notes;
        this.lastCheckedAt = new Date().toISOString();
        if (this.phase !== 'updating') this.phase = 'idle';
      } catch (error) {
        this.lastCheckedAt = new Date().toISOString();
        this.latestVersion = null;
        this.updateAvailable = false;
        this.error = error instanceof Error ? error.message : String(error);
        this.phase = 'error';
      } finally {
        this.checking = null;
      }
      return this.getStatus();
    })();
    return this.checking;
  }

  private async fetchCheck(): Promise<UpdateCheck> {
    const repo = config.updateRepo;
    const currentVersion = config.version;
    const base: UpdateCheck = {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      downloadUrl: null,
      releaseUrl: `https://github.com/${repo}`,
      notes: null,
      commit: null,
      tag: null,
    };
    const headers = githubHeaders();

    let releaseRes: Response;
    try {
      releaseRes = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error('Could not reach GitHub to check for updates.');
    }
    if (releaseRes.ok) {
      const release = (await releaseRes.json()) as { tag_name?: string; html_url?: string; body?: string };
      const rawTag = String(release.tag_name ?? '');
      const version = rawTag.replace(/^v/i, '');
      if (version && compareVersions(version, currentVersion) > 0) {
        return {
          ...base,
          latestVersion: version,
          updateAvailable: true,
          downloadUrl: `https://github.com/${repo}/archive/refs/tags/${encodeURIComponent(rawTag)}.tar.gz`,
          releaseUrl: release.html_url ?? base.releaseUrl,
          notes: typeof release.body === 'string' ? release.body.slice(0, 2000) : null,
          tag: rawTag,
        };
      }
      return { ...base, latestVersion: version || currentVersion };
    }

    // No releases yet: track the newest commit on the update branch.
    let commitRes: Response;
    try {
      commitRes = await fetch(`https://api.github.com/repos/${repo}/commits/${encodeURIComponent(config.updateBranch)}`, {
        headers,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error('Could not reach GitHub to check for updates.');
    }
    if (!commitRes.ok) return base; // e.g. the repository is still empty
    const commit = (await commitRes.json()) as { sha?: string };
    const sha = commit.sha ?? '';
    if (!sha) return base;
    const baselinePath = path.join(config.dataDir, '.installed-commit');
    let baseline = '';
    try {
      baseline = fs.readFileSync(baselinePath, 'utf8').trim();
    } catch {
      /* first run */
    }
    if (!baseline) {
      try {
        fs.mkdirSync(config.dataDir, { recursive: true });
        fs.writeFileSync(baselinePath, sha);
      } catch {
        /* ignore */
      }
      return base;
    }
    if (baseline === sha) return { ...base, latestVersion: currentVersion };
    return {
      ...base,
      latestVersion: `${config.updateBranch}-${sha.slice(0, 7)}`,
      updateAvailable: true,
      downloadUrl: `https://github.com/${repo}/archive/refs/heads/${encodeURIComponent(config.updateBranch)}.tar.gz`,
      releaseUrl: `https://github.com/${repo}/commit/${sha}`,
      commit: sha,
    };
  }

  private maybeAutoApply(): void {
    if (!config.autoUpdate || !this.updateAvailable || this.phase === 'updating') return;
    if (!this.canApply()) {
      // Running servers exist: apply automatically once they are stopped.
      if (!this.retryTimer) {
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          this.scheduledCheck().catch(() => undefined);
        }, 60_000);
        this.retryTimer.unref?.();
      }
      return;
    }
    this.apply();
  }

  apply(): boolean {
    if (this.phase === 'updating') return false;
    if (!fs.existsSync(path.join(ROOT_DIR, 'scripts', 'update.mjs'))) {
      this.phase = 'error';
      this.error = 'The update helper scripts/update.mjs is missing. Reinstall LobbyForge.';
      return false;
    }
    this.phase = 'updating';
    const childArgs = [
      path.join(ROOT_DIR, 'scripts', 'update.mjs'),
      '--apply',
      '--wait-pid',
      String(process.pid),
      '--restart',
      '--repo',
      config.updateRepo,
      '--data-dir',
      config.dataDir,
      '--quiet',
    ];
    try {
      const child = spawn(process.execPath, childArgs, {
        cwd: ROOT_DIR,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          LOBBYFORGE_DATA_DIR: config.dataDir,
          PORT: String(config.port),
          HOST: config.host,
        },
      });
      child.on('error', (error) => {
        this.phase = 'error';
        this.error = `Could not start the update helper: ${error.message}`;
      });
      child.unref();
    } catch (error) {
      this.phase = 'error';
      this.error = `Could not start the update helper: ${error instanceof Error ? error.message : String(error)}`;
      return false;
    }
    console.log(`[api] Updating LobbyForge to ${this.latestVersion ?? 'the latest version'}…`);
    const shutdownTimer = setTimeout(() => this.onShutdown?.(), 1500);
    shutdownTimer.unref?.();
    return true;
  }
}
