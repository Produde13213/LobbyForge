#!/usr/bin/env node
// LobbyForge self-updater.
//
// Used by the API for automatic updates and by installers / power users:
//   node scripts/update.mjs --check
//   node scripts/update.mjs --apply [--restart] [--wait-pid <pid>]
//
// It downloads the newest GitHub release (or the newest commit on the update
// branch when no release exists yet), replaces the app files while keeping
// user data and environment files, then reinstalls and rebuilds.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(scriptDir, '..');
const DEFAULT_REPO = 'Produde13213/LobbyForge';
const PRESERVE = new Set(['data', 'node_modules', '.git', '.env', '.env.local', '.scratch', '.runtime']);

function parseArgs(argv) {
  const args = { check: false, apply: false, waitPid: null, restart: false, repo: null, dataDir: null, quiet: false };
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (raw === '--check') args.check = true;
    else if (raw === '--apply') args.apply = true;
    else if (raw === '--restart') args.restart = true;
    else if (raw === '--quiet') args.quiet = true;
    else if (raw === '--repo') args.repo = argv[++i] ?? null;
    else if (raw === '--data-dir') args.dataDir = argv[++i] ?? null;
    else if (raw === '--wait-pid') args.waitPid = Number(argv[++i] ?? NaN) || null;
    else if (raw === '--help' || raw === '-h') {
      console.log('Usage: node scripts/update.mjs --check | --apply [--restart] [--wait-pid <pid>] [--repo owner/repo] [--data-dir <dir>]');
      process.exit(0);
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const repo = (args.repo ?? process.env.LOBBYFORGE_UPDATE_REPO ?? DEFAULT_REPO).trim();
const branch = (process.env.LOBBYFORGE_UPDATE_BRANCH ?? 'main').trim() || 'main';
const dataDir = path.resolve(args.dataDir ?? process.env.LOBBYFORGE_DATA_DIR ?? path.join(ROOT, 'data'));
const token = process.env.LOBBYFORGE_UPDATE_TOKEN ?? '';

function log(message) {
  const line = `[update ${new Date().toISOString()}] ${message}`;
  if (!args.quiet) console.log(line);
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.appendFileSync(path.join(dataDir, 'update.log'), `${line}\n`);
  } catch {
    /* logging must never break an update */
  }
}

function readVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    return String(pkg.version ?? '0.0.0');
  } catch {
    return '0.0.0';
  }
}

function compareVersions(a, b) {
  const parts = (value) =>
    String(value)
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

function githubHeaders() {
  const headers = {
    'User-Agent': 'LobbyForge-Updater',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function fetchJson(url) {
  const response = await fetch(url, { headers: githubHeaders(), signal: AbortSignal.timeout(15_000), redirect: 'follow' });
  if (!response.ok) return { ok: false, status: response.status, data: null };
  try {
    return { ok: true, status: response.status, data: await response.json() };
  } catch {
    return { ok: false, status: response.status, data: null };
  }
}

async function checkForUpdate() {
  const currentVersion = readVersion();
  const base = {
    repo,
    currentVersion,
    latestVersion: currentVersion,
    updateAvailable: false,
    downloadUrl: null,
    releaseUrl: `https://github.com/${repo}`,
    notes: null,
    source: null,
    commit: null,
    tag: null,
  };

  const release = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`);
  if (release.ok && release.data) {
    const rawTag = String(release.data.tag_name ?? '');
    const version = rawTag.replace(/^v/i, '');
    if (version && compareVersions(version, currentVersion) > 0) {
      return {
        ...base,
        latestVersion: version,
        updateAvailable: true,
        downloadUrl: `https://github.com/${repo}/archive/refs/tags/${encodeURIComponent(rawTag)}.tar.gz`,
        releaseUrl: release.data.html_url ?? base.releaseUrl,
        notes: typeof release.data.body === 'string' ? release.data.body.slice(0, 2000) : null,
        source: 'release',
        tag: rawTag,
      };
    }
    return { ...base, latestVersion: version || currentVersion };
  }

  // No releases yet: fall back to tracking the newest commit on the branch.
  const visitor = await fetchJson(`https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`);
  if (!visitor.ok || !visitor.data?.sha) return base;
  const sha = String(visitor.data.sha);
  const baselinePath = path.join(dataDir, '.installed-commit');
  let baseline = '';
  try {
    baseline = fs.readFileSync(baselinePath, 'utf8').trim();
  } catch {
    /* first run */
  }
  if (!baseline) {
    // Record the current commit as the baseline so we only update on newer commits.
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(baselinePath, sha);
    } catch {
      /* ignore */
    }
    return base;
  }
  if (baseline === sha) return base;
  return {
    ...base,
    latestVersion: `${branch}-${sha.slice(0, 7)}`,
    updateAvailable: true,
    downloadUrl: `https://github.com/${repo}/archive/refs/heads/${encodeURIComponent(branch)}.tar.gz`,
    releaseUrl: `https://github.com/${repo}/commit/${sha}`,
    source: 'branch',
    commit: sha,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

async function waitForExit(pid, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await sleep(500);
  }
  return !isAlive(pid);
}

function run(command, commandArgs, cwd) {
  const result = spawnSync(command, commandArgs, {
    cwd,
    stdio: args.quiet ? 'ignore' : 'inherit',
    shell: process.platform === 'win32',
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${commandArgs.join(' ')} failed (exit ${result.status ?? 'unknown'}).`);
  }
}

async function download(url, destination) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'LobbyForge-Updater', Accept: 'application/octet-stream' },
    signal: AbortSignal.timeout(120_000),
    redirect: 'follow',
  });
  if (!response.ok) throw new Error(`Download failed with HTTP ${response.status}.`);
  const buffer = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(destination, buffer);
  return buffer.length;
}

function copyTree(sourceRoot, targetRoot) {
  for (const entry of fs.readdirSync(sourceRoot, { withFileTypes: true })) {
    if (PRESERVE.has(entry.name)) continue;
    const source = path.join(sourceRoot, entry.name);
    const target = path.join(targetRoot, entry.name);
    fs.cpSync(source, target, { recursive: true, force: true });
  }
}

async function applyUpdate(check) {
  if (!check.updateAvailable || !check.downloadUrl) {
    log('Already up to date.');
    return false;
  }
  log(`Downloading LobbyForge ${check.latestVersion} (${check.source})…`);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lobbyforge-update-'));
  const archive = path.join(tempRoot, 'source.tar.gz');
  const extractDir = path.join(tempRoot, 'extract');
  try {
    fs.mkdirSync(extractDir, { recursive: true });
    const bytes = await download(check.downloadUrl, archive);
    log(`Downloaded ${(bytes / 1024 / 1024).toFixed(1)} MB. Extracting…`);
    const extract = spawnSync('tar', ['-xzf', archive, '-C', extractDir], { stdio: args.quiet ? 'ignore' : 'inherit' });
    if (extract.status !== 0) throw new Error('Could not extract the update archive.');
    const top = fs.readdirSync(extractDir, { withFileTypes: true }).find((entry) => entry.isDirectory());
    if (!top) throw new Error('The update archive was empty.');
    const sourceRoot = path.join(extractDir, top.name);

    log('Applying update files…');
    copyTree(sourceRoot, ROOT);

    for (const script of ['install.sh', 'start.sh', 'scripts/update.mjs']) {
      const file = path.join(ROOT, script);
      if (process.platform !== 'win32' && fs.existsSync(file)) {
        try {
          fs.chmodSync(file, 0o755);
        } catch {
          /* ignore */
        }
      }
    }

    log('Installing dependencies…');
    run('npm', ['install', '--no-audit', '--no-fund'], ROOT);
    log('Building LobbyForge…');
    run('npm', ['run', 'build'], ROOT);

    fs.mkdirSync(dataDir, { recursive: true });
    if (check.commit) fs.writeFileSync(path.join(dataDir, '.installed-commit'), check.commit);
    fs.writeFileSync(
      path.join(dataDir, '.update-info.json'),
      JSON.stringify({ updatedAt: new Date().toISOString(), version: check.latestVersion, source: check.source }, null, 2),
    );
    log(`Updated to ${check.latestVersion}.`);
    return true;
  } finally {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

function restartServer() {
  const entry = path.join(ROOT, 'apps', 'api', 'dist', 'index.js');
  if (!fs.existsSync(entry)) {
    log('Could not restart: apps/api/dist/index.js is missing.');
    return;
  }
  const child = spawn(process.execPath, [entry], {
    cwd: ROOT,
    detached: true,
    stdio: 'ignore',
    env: process.env,
    windowsHide: true,
  });
  child.unref();
  log('LobbyForge restarted. Open http://127.0.0.1:8787 if your browser does not reconnect.');
}

async function main() {
  if (args.check) {
    const check = await checkForUpdate();
    console.log(JSON.stringify(check, null, 2));
    return;
  }
  if (!args.apply) {
    const check = await checkForUpdate();
    console.log(JSON.stringify(check, null, 2));
    console.log('\nRun with --apply to install the update.');
    return;
  }

  if (args.waitPid) {
    log(`Waiting for LobbyForge (pid ${args.waitPid}) to exit…`);
    await waitForExit(args.waitPid);
  }
  const check = await checkForUpdate();
  const updated = await applyUpdate(check);
  if (updated && args.restart) restartServer();
}

main().catch((error) => {
  log(`Update failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
