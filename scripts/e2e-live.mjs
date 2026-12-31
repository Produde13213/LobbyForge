// Live end-to-end test for a running LobbyForge API with the embedded local agent.
// Usage (PowerShell):
//   $env:LF_BASE='http://127.0.0.1:8799'; $env:LF_AGENT_DIR='...\lf-e2e\agent'; node scripts/e2e-live.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const BASE = (process.env.LF_BASE ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const AGENT_DIR = process.env.LF_AGENT_DIR ?? '';
const AGENT_SCRIPT = process.env.LF_AGENT_SCRIPT ?? path.resolve('apps/agent/dist/lobbyforge-agent.mjs');
const phaseLabel = { value: 'startup' };
let cookie = '';
let passCount = 0;
const failures = [];

function log(message) {
  console.log(`${new Date().toISOString().slice(11, 19)} [${phaseLabel.value}] ${message}`);
}
function ok(name, detail = '') {
  passCount += 1;
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
}
function check(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(method, urlPath, { body, auth = true, headers = {}, cookieOverride } = {}) {
  const useCookie = cookieOverride !== undefined ? cookieOverride : cookie;
  const response = await fetch(`${BASE}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(auth && useCookie ? { Cookie: useCookie } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: response.status, json, headers: response.headers };
}

async function waitFor(label, fn, { timeoutMs = 120_000, intervalMs = 1000, onTick } = {}) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
      last = 'falsy';
    } catch (error) {
      last = error.message;
    }
    if (onTick) onTick();
    await sleep(intervalMs);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label} (last: ${JSON.stringify(last)})`);
}

function pluginFiles(serverId) {
  const dir = path.join(AGENT_DIR, 'servers', serverId, 'plugins');
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

async function runPhase(name, fn) {
  phaseLabel.value = name;
  console.log(`\n== ${name} ==`);
  try {
    await fn();
  } catch (error) {
    failures.push({ phase: name, error });
    console.error(`  FAIL ${name}: ${error.stack || error.message}`);
  }
}

// ---------------------------------------------------------------------------
// Dashboard WebSocket observer
// ---------------------------------------------------------------------------
const wsEvents = [];
let ws = null;
function connectDashboardWs() {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws/dashboard`, {
      headers: { Cookie: cookie, Origin: BASE },
    });
    ws = socket;
    const timer = setTimeout(() => reject(new Error('Dashboard WS did not become ready.')), 8000);
    socket.on('open', () => log('dashboard WebSocket connected'));
    socket.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (message.type === 'ready') {
        clearTimeout(timer);
        resolve();
      }
      if (message.type !== 'ready' && message.type !== 'pong') wsEvents.push(message);
    });
    socket.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function main() {
  const email = `e2e-${Date.now()}@example.com`;
  const password = 'LobbyForge-E2E-Password-42!';
  let host;
  let paperServer;
  let vanillaServer;
  const createdRemoteHostIds = [];
  let remoteAgent = null;
  let remoteDir = null;

  await runPhase('health', async () => {
    const health = await api('GET', '/api/health', { auth: false });
    check(health.status === 200 && health.json.ok === true, 'health endpoint returns ok');
    ok('API health', health.json.version);
    const headers = health.headers;
    check(headers.get('x-content-type-options') === 'nosniff', 'nosniff header');
    check(headers.get('x-frame-options') === 'DENY', 'frame options');
    check((headers.get('content-security-policy') ?? '').includes("default-src 'self'"), 'CSP present');
    ok('Security headers present');
    const me = await api('GET', '/api/auth/me', { auth: false });
    check(me.status === 200 && me.json.user === null && me.json.billingEnabled === false, 'anonymous me response');
  });

  await runPhase('auth', async () => {
    const register = await api('POST', '/api/auth/register', {
      auth: false,
      body: { name: 'E2E Admin', email, password },
    });
    check(register.status === 201, `register status ${register.status}`);
    check(register.json.user?.email === email && register.json.user?.plan === 'free', 'registered user payload');
    check(register.json.limits?.servers === 3 && register.json.limits?.maxMemoryMb === 4096, 'free plan limits');
    const setCookies = register.headers.getSetCookie();
    const sessionCookie = setCookies.find((value) => value.startsWith('lf_session='));
    check(sessionCookie, 'session cookie issued');
    check(/HttpOnly/i.test(sessionCookie), 'cookie HttpOnly');
    check(/SameSite=Lax/i.test(sessionCookie), 'cookie SameSite=Lax');
    cookie = sessionCookie.split(';')[0];
    ok('Registered first account', register.json.user.id.slice(0, 8));

    const duplicate = await api('POST', '/api/auth/register', {
      auth: false,
      body: { name: 'Dup', email, password },
    });
    check(duplicate.status === 409 && duplicate.json.error.code === 'EMAIL_TAKEN', 'duplicate email rejected');
    ok('Duplicate email rejected');

    const weak = await api('POST', '/api/auth/register', {
      auth: false,
      body: { name: 'Weak', email: `weak-${Date.now()}@example.com`, password: 'short' },
    });
    check(weak.status === 400 && weak.json.error.code === 'VALIDATION_ERROR', 'weak password rejected');
    ok('Weak password rejected');

    const badJson = await api('POST', '/api/auth/login', { auth: false, body: '{', headers: { 'Content-Type': 'application/json' } });
    check(badJson.status === 400 && badJson.json.error.code === 'INVALID_JSON', `invalid JSON status ${badJson.status}`);
    ok('Malformed JSON rejected cleanly');

    const wrong = await api('POST', '/api/auth/login', { auth: false, body: { email, password: 'Wrong-password-123' } });
    check(wrong.status === 401 && wrong.json.error.code === 'INVALID_CREDENTIALS', 'wrong password rejected');
    ok('Wrong password rejected');

    const noAuth = await api('GET', '/api/servers', { auth: false });
    check(noAuth.status === 401 && noAuth.json.error.code === 'UNAUTHORIZED', 'unauthenticated API rejected');
    ok('Unauthenticated request rejected');

    const evilOrigin = await api('POST', '/api/hosts/pairing', { headers: { Origin: 'https://evil.example' } });
    check(evilOrigin.status === 403 && evilOrigin.json.error.code === 'FORBIDDEN_ORIGIN', 'cross-origin POST rejected');
    ok('Cross-origin state change rejected');

    const me = await api('GET', '/api/auth/me');
    check(me.json.user.email === email, 'session cookie authenticates');
    ok('Session cookie works', `usage hosts=${me.json.usage.hosts} servers=${me.json.usage.servers}`);
  });

  await runPhase('local host', async () => {
    host = await waitFor('local host online', async () => {
      const hosts = await api('GET', '/api/hosts');
      check(hosts.status === 200, 'hosts list');
      const local = hosts.json.hosts.find((item) => item.isLocal);
      return local && local.status === 'online' && local.info ? local : null;
    }, { timeoutMs: 30000, intervalMs: 700 });
    check(host.info.java?.available === true, 'Java detected by agent');
    check(host.name.length > 0, 'local host has a name');
    ok('Local host registered and online', `${host.name} · ${host.platform}/${host.arch} · Java ${host.info.java.version} · agent ${host.agentVersion}`);
    log(`Playit state: ${host.playit.status} installed=${host.playit.installed} binary=${host.playit.binaryVersion ?? 'none'} msg=${host.playit.message ?? ''}`);
  });

  await runPhase('catalog', async () => {
    const catalog = await api('GET', '/api/catalog/minecraft');
    check(catalog.status === 200, `catalog status ${catalog.status}`);
    const versions = catalog.json.versions ?? [];
    check(versions.length >= 5, 'catalog has versions');
    ok('Minecraft catalog loaded', `${versions.length} releases · latest vanilla ${catalog.json.latestVanilla} · latest Paper stable ${catalog.json.latestPaperStable}`);
    const java25 = process.env.LF_JAVA_MAJOR ? Number(process.env.LF_JAVA_MAJOR) : 25;
    const paperCandidate =
      versions.find((item) => item.paper.stable && item.vanilla.javaMajor && item.vanilla.javaMajor <= java25) ??
      versions.find((item) => item.paper.available && item.vanilla.javaMajor && item.vanilla.javaMajor <= java25) ??
      versions.find((item) => item.paper.available);
    check(paperCandidate, 'a Paper-compatible version exists');
    const builds = await api('GET', `/api/catalog/minecraft/paper/${encodeURIComponent(paperCandidate.id)}/builds`);
    check(builds.status === 200 && builds.json.builds.length > 0, `Paper builds status ${builds.status}`);
    const build = builds.json.stable ?? builds.json.latest;
    ok('Paper builds listed', `MC ${paperCandidate.id} · ${builds.json.builds.length} builds · stable ${builds.json.stable?.build ?? 'none'} · latest ${builds.json.latest?.build ?? 'none'} · picked ${build.build} (${build.channel})`);
    globalThis.__paper = { version: paperCandidate.id, build: build.build };
    const vanillaVersion = catalog.json.latestVanilla ?? versions[0].id;
    globalThis.__vanillaVersion = vanillaVersion;

    const badVersion = await api('POST', '/api/servers', {
      body: {
        hostId: host.id, name: 'Bad Version', software: 'paper', mcVersion: '0.0-nonexistent', port: 25590,
        memoryMb: 1024, motd: 'Bad', maxPlayers: 10, onlineMode: true, eulaAccepted: true,
      },
    });
    check(badVersion.status === 400 || badVersion.status === 404, `unknown version rejected (${badVersion.status})`);
    ok('Unknown Minecraft version rejected', badVersion.json.error?.message?.slice(0, 70));
  });

  await runPhase('paper install', async () => {
    const { version, build } = globalThis.__paper;
    const create = await api('POST', '/api/servers', {
      body: {
        hostId: host.id, name: 'E2E Paper', software: 'paper', mcVersion: version, paperBuild: build,
        port: 25577, memoryMb: 1024, motd: 'LobbyForge E2E Paper', maxPlayers: 10, onlineMode: false, eulaAccepted: true,
      },
    });
    check(create.status === 201, `create status ${create.status} ${JSON.stringify(create.json).slice(0, 200)}`);
    paperServer = create.json.server;
    check(paperServer.status === 'installing', 'new server starts in installing state');
    ok('Paper server created', `${paperServer.id.slice(0, 8)} · ${paperServer.versionLabel}`);
    let lastMessage = '';
    let lastStatus = '';
    const ready = await waitFor('Paper install ready', async () => {
      const res = await api('GET', `/api/servers/${paperServer.id}`);
      const server = res.json.server;
      if (server.status !== lastStatus || server.installMessage !== lastMessage) {
        lastStatus = server.status;
        lastMessage = server.installMessage;
        log(`status=${server.status} stage=${server.installStage} progress=${server.installProgress}% — ${server.installMessage}`);
      }
      if (server.installStage === 'error' || server.status === 'error') {
        throw new Error(`Install failed: ${server.error}`);
      }
      return server.installStage === 'ready' && server.status === 'stopped' ? server : null;
    }, { timeoutMs: 180_000, intervalMs: 800 });
    paperServer = ready;
    ok('Paper downloaded, checksum verified and configured');

    const dir = path.join(AGENT_DIR, 'servers', paperServer.id);
    check(fs.existsSync(path.join(dir, 'server.jar')), 'server.jar exists');
    check(fs.statSync(path.join(dir, 'server.jar')).size > 1_000_000, 'server.jar has real content');
    check(/eula=true/.test(fs.readFileSync(path.join(dir, 'eula.txt'), 'utf8')), 'eula.txt written true');
    const props = fs.readFileSync(path.join(dir, 'server.properties'), 'utf8');
    check(/server-port=25577/.test(props), 'server.properties has port');
    check(/max-players=10/.test(props), 'server.properties has max players');
    check(/online-mode=false/.test(props), 'server.properties has online-mode');
    check(fs.existsSync(path.join(dir, 'lobbyforge-server.json')), 'lobbyforge-server.json exists');
    ok('Server files on disk verified', `jar ${(fs.statSync(path.join(dir, 'server.jar')).size / 1_048_576).toFixed(1)} MB`);

    const conflict = await api('POST', '/api/servers', {
      body: {
        hostId: host.id, name: 'E2E Conflict', software: 'paper', mcVersion: version, paperBuild: build,
        port: 25577, memoryMb: 1024, motd: 'Conflict', maxPlayers: 10, onlineMode: true, eulaAccepted: true,
      },
    });
    check(conflict.status === 409 && conflict.json.error.code === 'PORT_IN_USE', 'port conflict rejected');
    ok('Duplicate port rejected');

    const noEula = await api('POST', '/api/servers', {
      body: {
        hostId: host.id, name: 'E2E No Eula', software: 'paper', mcVersion: version, port: 25579,
        memoryMb: 1024, motd: 'No EULA', maxPlayers: 10, onlineMode: true, eulaAccepted: false,
      },
    });
    check(noEula.status === 400, 'EULA false rejected');
    ok('Unaccepted EULA rejected');
  });

  await runPhase('paper runtime', async () => {
    await connectDashboardWs();
    check(wsEvents.length >= 0, 'ws ready');
    const start = await api('POST', `/api/servers/${paperServer.id}/start`);
    check(start.status === 200, `start status ${start.status} ${JSON.stringify(start.json).slice(0, 200)}`);
    let lastStatus = '';
    const running = await waitFor('Paper running', async () => {
      const res = await api('GET', `/api/servers/${paperServer.id}`);
      const server = res.json.server;
      if (server.status !== lastStatus) {
        lastStatus = server.status;
        log(`server status=${server.status}${server.error ? ` error=${server.error}` : ''}`);
      }
      if (server.status === 'error') throw new Error(`Server error: ${server.error}`);
      return server.status === 'running' ? server : null;
    }, { timeoutMs: 240_000, intervalMs: 1500 });
    paperServer = running;
    ok('Paper server reached running state', `startedAt ${running.startedAt}`);

    await sleep(7000);
    const perf = (await api('GET', `/api/servers/${paperServer.id}`)).json.server;
    check(perf.cpuPercent >= 0 && perf.memoryBytes > 10_000_000, `telemetry populated (cpu ${perf.cpuPercent}, mem ${perf.memoryBytes})`);
    ok('Live telemetry', `CPU ${perf.cpuPercent}% · RAM ${(perf.memoryBytes / 1_048_576).toFixed(0)} MB`);

    const say = await api('POST', `/api/servers/${paperServer.id}/command`, { body: { command: 'say Hello from LobbyForge E2E' } });
    check(say.status === 200, 'say command accepted');
    const list = await api('POST', `/api/servers/${paperServer.id}/command`, { body: { command: '/list' } });
    check(list.status === 200, 'list command accepted');
    await sleep(1800);
    const logs = await api('GET', `/api/servers/${paperServer.id}/logs?limit=400`);
    check(logs.status === 200 && Array.isArray(logs.json.entries), 'logs endpoint');
    const text = logs.json.entries.map((entry) => entry.line).join('\n');
    check(/Hello from LobbyForge E2E/.test(text), 'console command output appears in logs');
    check(/Done \([\d.,]+s\)! For help, type "help"/.test(text), 'server "Done" line present in logs');
    check(/There are 0 of a max of 10 players|players online/.test(text), 'list command output present');
    ok('Console commands & logs', `${logs.json.entries.length} entries`);

    const configureWhileRunning = await api('PATCH', `/api/servers/${paperServer.id}`, {
      body: { name: 'E2E Paper Renamed', memoryMb: 1280, motd: 'Changed while running', maxPlayers: 12, onlineMode: true },
    });
    check(configureWhileRunning.status === 409 && configureWhileRunning.json.error.code === 'SERVER_RUNNING', 'config blocked while running');
    ok('Settings edit blocked while running');

    const wsTypes = new Set(wsEvents.map((event) => event.type));
    check(wsTypes.has('server.updated'), 'dashboard WS received server.updated');
    check(wsTypes.has('server.log'), 'dashboard WS received server.log');
    check(wsEvents.some((event) => event.type === 'server.stats' && event.serverId === paperServer.id), 'dashboard WS received server.stats');
    ok('Dashboard WebSocket live events', [...wsTypes].join(', '));
  });

  await runPhase('modrinth', async () => {
    // Plugins can only be installed while the server is stopped (Windows locks loaded JARs).
    const stopFirst = await api('POST', `/api/servers/${paperServer.id}/stop`);
    check(stopFirst.status === 200, `stop before plugins ${stopFirst.status}`);
    await waitFor('Paper stopped before plugins', async () => {
      const res = await api('GET', `/api/servers/${paperServer.id}`);
      if (res.json.server.status === 'error') throw new Error(res.json.server.error);
      return res.json.server.status === 'stopped' ? res.json.server : null;
    }, { timeoutMs: 60_000, intervalMs: 900 });
    ok('Server stopped for plugin management');

    const search = await api('GET', `/api/servers/${paperServer.id}/mods/search?q=essentialsx&limit=6`);
    check(search.status === 200, `mod search status ${search.status} ${JSON.stringify(search.json).slice(0, 200)}`);
    check(search.json.hits.length > 0, 'search hits');
    check(search.json.gameVersion === globalThis.__paper.version, 'search filtered to server version');
    const hit = search.json.hits.find((item) => item.slug === 'essentialsx') ?? search.json.hits[0];
    ok('Modrinth search', `${search.json.totalHits} hits for ${search.json.gameVersion} · top: ${hit.title} (${hit.slug})`);

    const install = await api('POST', `/api/servers/${paperServer.id}/mods`, { body: { projectId: hit.projectId } });
    check(install.status === 201, `mod install status ${install.status} ${JSON.stringify(install.json).slice(0, 300)}`);
    const mod = install.json.mod;
    ok('Plugin installed', `${mod.title} ${mod.versionNumber} → ${mod.fileName}`);
    const files = pluginFiles(paperServer.id);
    check(files.includes(mod.fileName), `plugin file present (${files.join(', ')})`);
    const jarSize = fs.statSync(path.join(AGENT_DIR, 'servers', paperServer.id, 'plugins', mod.fileName)).size;
    check(jarSize > 1000, 'plugin jar has content');

    const duplicate = await api('POST', `/api/servers/${paperServer.id}/mods`, { body: { projectId: hit.projectId } });
    check(duplicate.status === 409 && duplicate.json.error.code === 'ALREADY_INSTALLED', 'duplicate plugin rejected');
    ok('Duplicate plugin rejected');

    const list = await api('GET', `/api/servers/${paperServer.id}/mods`);
    check(list.status === 200 && list.json.mods.length === 1 && list.json.limit === 5, 'installed mods list');
    check(list.json.mods[0].updateAvailable === false, 'fresh install has no pending update');
    ok('Installed plugins listed', `limit ${list.json.limit}`);

    const update = await api('POST', `/api/servers/${paperServer.id}/mods/${mod.id}/update`);
    check(
      (update.status === 409 && update.json.error.code === 'ALREADY_UP_TO_DATE') || update.status === 200,
      `update status ${update.status} ${JSON.stringify(update.json).slice(0, 200)}`,
    );
    ok('Update check', update.status === 409 ? 'already up to date' : `updated to ${update.json.mod.versionNumber}`);

    const removal = await api('DELETE', `/api/servers/${paperServer.id}/mods/${mod.id}`);
    check(removal.status === 200, `mod removal status ${removal.status}`);
    check(!pluginFiles(paperServer.id).includes(mod.fileName), 'plugin file removed from plugins/');
    ok('Plugin removed from disk and database');

    const reinstall = await api('POST', `/api/servers/${paperServer.id}/mods`, { body: { projectId: hit.projectId } });
    check(reinstall.status === 201, 'plugin reinstall');
    const mod2 = reinstall.json.mod;
    ok('Plugin reinstalled for running-server test', mod2.versionNumber);
    globalThis.__installedMod = mod2;

    // Leave the plugin installed so we can confirm the server refuses plugin changes while running.
    const start = await api('POST', `/api/servers/${paperServer.id}/start`);
    check(start.status === 200, 'restart for plugin-lock test');
    await waitFor('Paper running again', async () => {
      const res = await api('GET', `/api/servers/${paperServer.id}`);
      return res.json.server.status === 'running' ? res.json.server : null;
    }, { timeoutMs: 180_000, intervalMs: 1500 });
    const lockedRemove = await api('DELETE', `/api/servers/${paperServer.id}/mods/${mod2.id}`);
    check(lockedRemove.status === 409 && lockedRemove.json.error.code === 'SERVER_RUNNING', 'plugin removal blocked while running');
    ok('Plugin change blocked while server is running');
  });

  await runPhase('configure & lifecycle', async () => {
    const stop = await api('POST', `/api/servers/${paperServer.id}/stop`);
    check(stop.status === 200, `stop status ${stop.status}`);
    await waitFor('Paper stopped', async () => {
      const res = await api('GET', `/api/servers/${paperServer.id}`);
      if (res.json.server.status === 'error') throw new Error(res.json.server.error);
      return res.json.server.status === 'stopped' ? res.json.server : null;
    }, { timeoutMs: 60_000, intervalMs: 900 });
    ok('Server stopped cleanly');

    const configure = await api('PATCH', `/api/servers/${paperServer.id}`, {
      body: { name: 'E2E Paper Renamed', memoryMb: 1280, motd: 'Updated E2E MOTD', maxPlayers: 12, onlineMode: true },
    });
    check(configure.status === 200 && configure.json.server.name === 'E2E Paper Renamed', `configure status ${configure.status}`);
    const props = fs.readFileSync(path.join(AGENT_DIR, 'servers', paperServer.id, 'server.properties'), 'utf8');
    check(/max-players=12/.test(props) && /online-mode=true/.test(props) && /motd=Updated E2E MOTD/.test(props), 'server.properties updated');
    ok('Settings saved to database and server.properties');

    const remove = await api('DELETE', `/api/servers/${paperServer.id}/mods/${globalThis.__installedMod.id}`);
    check(remove.status === 200, 'plugin removal after stop');
    ok('Plugin removed after stopping');

    const restart = await api('POST', `/api/servers/${paperServer.id}/restart`);
    check(restart.status === 200, `restart status ${restart.status} ${JSON.stringify(restart.json).slice(0, 200)}`);
    await waitFor('Paper running after restart', async () => {
      const res = await api('GET', `/api/servers/${paperServer.id}`);
      if (res.json.server.status === 'error') throw new Error(res.json.server.error);
      return res.json.server.status === 'running' ? res.json.server : null;
    }, { timeoutMs: 180_000, intervalMs: 1500 });
    ok('Restart reached running state');
    const stats = (await api('GET', `/api/servers/${paperServer.id}`)).json.server;
    log(`Post-restart: status=${stats.status} mem=${(stats.memoryBytes / 1_048_576).toFixed(0)}MB cpu=${stats.cpuPercent}%`);

    const stopAgain = await api('POST', `/api/servers/${paperServer.id}/stop`);
    check(stopAgain.status === 200, 'second stop');
    await waitFor('Paper stopped again', async () => {
      const res = await api('GET', `/api/servers/${paperServer.id}`);
      return res.json.server.status === 'stopped' ? res.json.server : null;
    }, { timeoutMs: 60_000, intervalMs: 900 });
    ok('Server stopped after restart test');
  });

  await runPhase('vanilla', async () => {
    const version = globalThis.__vanillaVersion;
    const create = await api('POST', '/api/servers', {
      body: {
        hostId: host.id, name: 'E2E Vanilla', software: 'vanilla', mcVersion: version, port: 25578,
        memoryMb: 1024, motd: 'LobbyForge E2E Vanilla', maxPlayers: 8, onlineMode: true, eulaAccepted: true,
      },
    });
    check(create.status === 201, `vanilla create ${create.status} ${JSON.stringify(create.json).slice(0, 250)}`);
    vanillaServer = create.json.server;
    ok('Vanilla server created', `${version}`);
    const ready = await waitFor('Vanilla install ready', async () => {
      const res = await api('GET', `/api/servers/${vanillaServer.id}`);
      const server = res.json.server;
      if (server.installStage === 'error' || server.status === 'error') throw new Error(`Install failed: ${server.error}`);
      return server.installStage === 'ready' && server.status === 'stopped' ? server : null;
    }, { timeoutMs: 240_000, intervalMs: 1200 });
    vanillaServer = ready;
    ok('Vanilla downloaded (SHA-1 verified) and configured');

    const mods = await api('GET', `/api/servers/${vanillaServer.id}/mods`);
    check(mods.status === 200 && mods.json.eligible === false && /Vanilla/i.test(mods.json.reason), 'vanilla mods report not eligible');
    const modsSearch = await api('GET', `/api/servers/${vanillaServer.id}/mods/search?q=essentialsx`);
    check(modsSearch.status === 409 && modsSearch.json.error.code === 'PLUGINS_UNSUPPORTED', 'vanilla plugin search blocked');
    ok('Vanilla correctly reports plugins are unsupported');

    const start = await api('POST', `/api/servers/${vanillaServer.id}/start`);
    check(start.status === 200, `vanilla start ${start.status} ${JSON.stringify(start.json).slice(0, 200)}`);
    await waitFor('Vanilla running', async () => {
      const res = await api('GET', `/api/servers/${vanillaServer.id}`);
      if (res.json.server.status === 'error') throw new Error(`Vanilla error: ${res.json.server.error}`);
      return res.json.server.status === 'running' ? res.json.server : null;
    }, { timeoutMs: 240_000, intervalMs: 1500 });
    ok('Vanilla server reached running state');
    await sleep(2500);
    const logs = await api('GET', `/api/servers/${vanillaServer.id}/logs?limit=200`);
    check(/Done \([\d.,]+s\)! For help, type "help"/.test(logs.json.entries.map((entry) => entry.line).join('\n')), 'vanilla logs include Done');
    ok('Vanilla console log captured');

    const stop = await api('POST', `/api/servers/${vanillaServer.id}/stop`);
    check(stop.status === 200, 'vanilla stop');
    await waitFor('Vanilla stopped', async () => {
      const res = await api('GET', `/api/servers/${vanillaServer.id}`);
      return res.json.server.status === 'stopped' ? res.json.server : null;
    }, { timeoutMs: 60_000, intervalMs: 900 });
    ok('Vanilla server stopped');
  });

  await runPhase('playit', async () => {
    const hostNow = (await api('GET', `/api/hosts/${host.id}`)).json.host;
    log(`Before setup: status=${hostNow.playit.status} installed=${hostNow.playit.installed} message=${hostNow.playit.message ?? ''}`);
    if (!hostNow.playit.installed) {
      check(/Automatic|download|Could not/i.test(hostNow.playit.message ?? ''), 'not installed has a reason');
      log('Playit binaries are not available in this test environment; skipping the claim flow.');
      return;
    }
    const setup = await api('POST', `/api/hosts/${host.id}/playit/setup`);
    check(setup.status === 200, `playit setup status ${setup.status} ${JSON.stringify(setup.json).slice(0, 300)}`);
    const state = setup.json.state;
    check(state.claimStatus === 'waiting', `claimStatus=${state.claimStatus}`);
    check(/^https:\/\/playit\.gg\/claim\/[0-9a-fA-F]+$/.test(state.claimUrl ?? ''), `claim URL (${state.claimUrl})`);
    check(state.claimExpiresAt && Date.parse(state.claimExpiresAt) > Date.now(), 'claim expiry in the future');
    ok('Playit claim URL generated', `${state.claimUrl} · status=${state.status}`);

    await sleep(2500);
    const hostAfter = (await api('GET', `/api/hosts/${host.id}`)).json.host;
    check(hostAfter.playit.claimStatus === 'waiting' && hostAfter.playit.claimUrl === state.claimUrl, 'claim state persisted to host');
    check(hostAfter.playit.status === 'claiming' || hostAfter.playit.status === 'waiting_for_secret', `status while claiming is ${hostAfter.playit.status}`);
    ok('Host reflects pending claim', hostAfter.playit.status);

    const cancel = await api('POST', `/api/hosts/${host.id}/playit/cancel`);
    check(cancel.status === 200 && cancel.json.state.claimStatus === 'idle' && cancel.json.state.claimUrl === null, 'claim cancelled');
    ok('Playit claim cancelled');

    const disconnect = await api('POST', `/api/hosts/${host.id}/playit/disconnect`);
    check(disconnect.status === 200 && disconnect.json.state.status === 'stopped', `disconnect status ${disconnect.json.state?.status}`);
    ok('Playit disconnected');

    const setupAgain = await api('POST', `/api/hosts/${host.id}/playit/setup`);
    check(setupAgain.status === 200 && setupAgain.json.state.claimUrl && setupAgain.json.state.claimUrl !== state.claimUrl, 'new claim URL after reconnect');
    ok('New claim URL generated after disconnect', setupAgain.json.state.claimUrl);
    const cancelAgain = await api('POST', `/api/hosts/${host.id}/playit/cancel`);
    check(cancelAgain.status === 200 && cancelAgain.json.state.claimStatus === 'idle', 'second claim cancelled');
    ok('Second claim cancelled');
  });

  await runPhase('delete servers', async () => {
    const del = await api('DELETE', `/api/servers/${paperServer.id}`);
    check(del.status === 200, `delete paper ${del.status} ${JSON.stringify(del.json).slice(0, 200)}`);
    check(!fs.existsSync(path.join(AGENT_DIR, 'servers', paperServer.id)), 'paper directory removed');
    ok('Paper server deleted with files');
    const delV = await api('DELETE', `/api/servers/${vanillaServer.id}`);
    check(delV.status === 200, `delete vanilla ${delV.status}`);
    check(!fs.existsSync(path.join(AGENT_DIR, 'servers', vanillaServer.id)), 'vanilla directory removed');
    ok('Vanilla server deleted with files');
    const remaining = await api('GET', '/api/servers');
    check(remaining.json.servers.length === 0, 'no servers left');
  });

  await runPhase('remote pairing', async () => {
    const pairing = await api('POST', '/api/hosts/pairing');
    check(pairing.status === 201, `pairing code status ${pairing.status}`);
    check(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(pairing.json.code), 'pairing code format');
    check(pairing.json.command.includes(pairing.json.code), 'pairing command shown');
    ok('Pairing code created', `${pairing.json.code} · expires ${pairing.json.expiresAt}`);

    const wrong = await api('POST', '/api/agent/pair', {
      auth: false,
      body: { code: 'AAAAA-AAAAA', name: 'Bad', platform: 'win32', arch: 'x64', agentVersion: '0.1.0', credential: 'x'.repeat(43) },
    });
    check(wrong.status === 400 && wrong.json.error.code === 'INVALID_PAIRING_CODE', 'wrong pairing code rejected');
    ok('Wrong pairing code rejected');

    remoteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-remote-agent-'));
    let output = '';
    remoteAgent = spawn(process.execPath, [
      AGENT_SCRIPT, '--pair', pairing.json.code, '--api-url', BASE, '--name', 'E2E Remote', '--data-dir', remoteDir,
    ], {
      cwd: process.cwd(),
      env: { ...process.env, LOBBYFORGE_PLAYITD_PATH: path.join(remoteDir, 'missing-playitd.exe'), LOBBYFORGE_PLAYIT_CLI_PATH: path.join(remoteDir, 'missing-playit.exe') },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    remoteAgent.stdout.on('data', (chunk) => { output += chunk.toString(); });
    remoteAgent.stderr.on('data', (chunk) => { output += chunk.toString(); });

    const remote = await waitFor('remote host online', async () => {
      const hosts = await api('GET', '/api/hosts');
      const found = hosts.json.hosts.find((item) => item.name === 'E2E Remote');
      return found && found.status === 'online' && found.info ? found : null;
    }, { timeoutMs: 30_000, intervalMs: 700 });
    createdRemoteHostIds.push(remote.id);
    check(remote.isLocal === false, 'remote host is not local');
    check(fs.existsSync(path.join(remoteDir, 'host-credential.json')), 'remote credential file stored');
    const credFile = JSON.parse(fs.readFileSync(path.join(remoteDir, 'host-credential.json'), 'utf8'));
    if (process.platform === 'win32') {
      check(credFile.protection === 'dpapi', 'credential protected by DPAPI');
      check(!JSON.stringify(credFile).includes('credential"'), 'no plaintext credential in file');
      ok('Remote agent paired via one-time code', 'credential stored with Windows DPAPI');
    } else {
      ok('Remote agent paired via one-time code', `credential protection: ${credFile.protection}`);
    }

    const reuse = await api('POST', '/api/agent/pair', {
      auth: false,
      body: { code: pairing.json.code, name: 'Reuse', platform: 'win32', arch: 'x64', agentVersion: '0.1.0', credential: 'y'.repeat(43) },
    });
    check(reuse.status === 400 && reuse.json.error.code === 'INVALID_PAIRING_CODE', 'pairing code is single-use');
    ok('Pairing code cannot be reused');

    const unpaired = await api('DELETE', `/api/hosts/${remote.id}`);
    check(unpaired.status === 200, `unpair status ${unpaired.status}`);
    const exited = await Promise.race([
      new Promise((resolve) => remoteAgent.once('exit', (code) => resolve(code))),
      sleep(12_000).then(() => 'timeout'),
    ]);
    check(exited !== 'timeout', 'remote agent exited after unpairing');
    check(!fs.existsSync(path.join(remoteDir, 'host-credential.json')), 'remote credential removed after unpairing');
    ok('Remote host unpaired and agent stopped', `exit code ${exited}`);
    log(`remote agent output tail: ${output.split(/\r?\n/).filter(Boolean).slice(-3).join(' | ').slice(0, 300)}`);
    const hostsAfter = (await api('GET', '/api/hosts')).json.hosts;
    check(!hostsAfter.some((item) => item.id === remote.id), 'remote host deleted from list');
  });

  await runPhase('account & sessions', async () => {
    const sessions = await api('GET', '/api/auth/sessions');
    check(sessions.status === 200 && sessions.json.sessions.length >= 1, 'sessions listed');
    check(sessions.json.sessions.some((session) => session.current), 'current session flagged');
    ok('Active sessions listed', `${sessions.json.sessions.length} session(s)`);

    const change = await api('POST', '/api/auth/change-password', {
      body: { currentPassword: password, newPassword: 'LobbyForge-E2E-Password-43!' },
    });
    check(change.status === 200, `password change status ${change.status}`);
    const newCookie = change.headers.getSetCookie().find((value) => value.startsWith('lf_session='));
    check(newCookie, 'new session cookie after password change');
    cookie = newCookie.split(';')[0];
    ok('Password changed and session rotated');

    const oldLogin = await api('POST', '/api/auth/login', { auth: false, body: { email, password } });
    check(oldLogin.status === 401, 'old password no longer works');
    const newLogin = await api('POST', '/api/auth/login', { auth: false, body: { email, password: 'LobbyForge-E2E-Password-43!' } });
    check(newLogin.status === 200, 'new password works');
    ok('Login with new password');

    const activity = await api('GET', '/api/account/activity');
    check(activity.status === 200 && activity.json.activity.length > 0, 'audit log entries');
    ok('Audit activity recorded', `${activity.json.activity.length} events`);

    const logout = await api('POST', '/api/auth/logout');
    check(logout.status === 200, 'logout');
    const afterLogout = await api('GET', '/api/auth/me');
    check(afterLogout.json.user === null, 'cookie invalid after logout');
    ok('Logout clears session');
  });

  // Cleanup remote agent if something failed earlier.
  if (remoteAgent && remoteAgent.exitCode === null) {
    try { remoteAgent.kill(); } catch { /* ignore */ }
  }
  for (const id of createdRemoteHostIds) {
    try { await api('DELETE', `/api/hosts/${id}`); } catch { /* ignore */ }
  }
  try { ws?.close(); } catch { /* ignore */ }
  if (remoteDir) {
    try { fs.rmSync(remoteDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  console.log(`\n=== ${passCount} checks passed, ${failures.length} phase(s) failed ===`);
  if (failures.length > 0) {
    for (const failure of failures) console.log(`FAILED PHASE ${failure.phase}: ${failure.error.message}`);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((error) => {
  console.error('FATAL', error);
  process.exit(1);
});
