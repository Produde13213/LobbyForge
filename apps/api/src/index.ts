import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z, ZodError } from 'zod';
import {
  PLANS,
  agentPairSchema,
  changePasswordSchema,
  consoleCommandSchema,
  createServerSchema,
  getPlan,
  localBootstrapSchema,
  loginSchema,
  modInstallPayloadSchema,
  CROSSPLAY,
  isCrossplayProject,
  motdSchema,
  registerSchema,
  crossplayEnablePayloadSchema,
  crossplayToggleSchema,
  serverConfigurePayloadSchema,
  serverIdPayloadSchema,
  updateAccountSchema,
  updateServerSchema,
  type AgentEventMap,
  type ApiErrorBody,
  type HostInfo,
  type PlayitState,
  type Server,
  type ServerCreatePayload,
  type ServerDescriptor,
  type ServerSoftware,
} from '@lobbyforge/shared';
import { CatalogService, UpstreamError } from './catalog.ts';
import { config, userAgent } from './config.ts';
import { AppError, badRequest, conflict, forbidden, notFound, unauthorized } from './errors.ts';
import { AgentHub } from './hub.ts';
import { ModrinthService, type ModrinthVersion } from './modrinth.ts';
import { UpdateService } from './updater.ts';
import {
  clearSessionCookie,
  clientIp,
  corsMiddleware,
  csrfMiddleware,
  generatePairingCode,
  getDummyHash,
  hashPassword,
  isOriginAllowed,
  normalizeOrigin,
  normalizePairingCode,
  parseCookies,
  randomToken,
  rateLimitHit,
  requestOrigin,
  safeEqualText,
  SESSION_COOKIE,
  setSessionCookie,
  sha256Hex,
  verifyPassword,
} from './security.ts';
import {
  Store,
  buildMe,
  nowIso,
  toHost,
  toInstalledMod,
  toServer,
  toSessionInfo,
  toUser,
  type HostRow,
  type ModRow,
  type ServerRow,
  type UserRow,
} from './store.ts';

interface AuthContext {
  user: UserRow;
  sessionId: string;
  tokenHash: string;
}

type AuthedRequest = Request & { auth?: AuthContext };

const store = new Store();
const hub = new AgentHub(store);
const catalog = new CatalogService();
const modrinth = new ModrinthService();
const updater = new UpdateService();

// Hosts must never look online until their agent actually reconnects.
store.db.prepare("UPDATE hosts SET status = 'offline'").run();
store.deleteExpiredSessions();

function parseInput<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new AppError(400, 'VALIDATION_ERROR', first?.message ?? 'Invalid input.', {
      issues: result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
  }
  return result.data;
}

function canAccess(user: UserRow, ownerId: string | null): boolean {
  if (!ownerId) return false;
  return user.id === ownerId || user.role === 'admin';
}

function loadAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE];
  if (token) {
    const tokenHash = sha256Hex(token);
    const found = store.getSessionWithUser(tokenHash);
    if (found) {
      req.auth = { user: found.user, sessionId: found.session.id, tokenHash };
      const lastSeen = Date.parse(found.session.last_seen_at);
      if (!Number.isFinite(lastSeen) || Date.now() - lastSeen > 60_000) {
        store.touchSession(found.session.id);
      }
    }
  }
  next();
}

function requireAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  if (!req.auth) {
    next(unauthorized());
    return;
  }
  next();
}

function createSession(req: Request, res: Response, userId: string): { sessionId: string; expiresAt: Date } {
  const token = randomToken(32);
  const tokenHash = sha256Hex(token);
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + config.sessionTtlDays * 24 * 60 * 60 * 1000);
  store.createSession({
    id: sessionId,
    userId,
    tokenHash,
    expiresAt: expiresAt.toISOString(),
    userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300) || null,
    ip: clientIp(req),
  });
  setSessionCookie(req, res, token, expiresAt);
  return { sessionId, expiresAt };
}

function serverViewToApi(serverId: string): Server {
  const view = store.getServerViewById(serverId);
  if (!view) throw notFound('Server not found.');
  return toServer(view);
}

function getAccessibleServer(req: AuthedRequest, serverId: string): ServerRow {
  const user = req.auth!.user;
  const row = store.getServerRow(serverId);
  if (!row || !canAccess(user, row.user_id)) throw notFound('Server not found.');
  return row;
}

function getAccessibleHost(req: AuthedRequest, hostId: string): HostRow {
  const user = req.auth!.user;
  const row = store.getHostRowById(hostId);
  if (!row || !canAccess(user, row.user_id)) throw notFound('Host not found.');
  return row;
}

function hostView(hostId: string) {
  const row = store.getHostRowById(hostId);
  if (!row) throw notFound('Host not found.');
  return toHost(row, store.countServersForHost(hostId));
}

function publicOrigin(req: Request): string {
  if (config.publicUrl) return config.publicUrl;
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin, req)) return normalizeOrigin(origin);
  return normalizeOrigin(requestOrigin(req));
}

function limitBody(res: Response, retryAfterSec: number): void {
  res.setHeader('Retry-After', String(retryAfterSec));
  const body: ApiErrorBody = {
    error: { code: 'RATE_LIMITED', message: `Too many requests. Try again in ${retryAfterSec} seconds.` },
  };
  res.status(429).json(body);
}

// ---------------------------------------------------------------------------
// Express app
// ---------------------------------------------------------------------------

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: https://cdn.modrinth.com",
      "font-src 'self' data:",
      "connect-src 'self' ws: wss: https:",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
    ].join('; '),
  );
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  next();
});
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(corsMiddleware);
app.use(express.json({ limit: '100kb' }));
app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next();
  const result = rateLimitHit(`api:${clientIp(req)}`, 1200, 5 * 60 * 1000);
  if (!result.allowed) return limitBody(res, result.retryAfterSec);
  next();
});
app.use('/api', csrfMiddleware);
app.use(loadAuth);

// Quiet request log without query strings, bodies, cookies or tokens.
app.use((req, res, next) => {
  if (req.path.startsWith('/api/') && req.path !== '/api/health') {
    const started = Date.now();
    res.on('finish', () => {
      console.log(`${req.method} ${req.path} -> ${res.statusCode} (${Date.now() - started}ms)`);
    });
  }
  next();
});

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'lobbyforge-api', version: config.version, time: nowIso() });
});

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

app.post('/api/auth/register', async (req: Request, res: Response) => {
  const ip = clientIp(req);
  const limit = rateLimitHit(`register:${ip}`, 10, 15 * 60 * 1000);
  if (!limit.allowed) return limitBody(res, limit.retryAfterSec);
  const input = parseInput(registerSchema, req.body);
  if (store.getUserByEmail(input.email)) {
    throw conflict('EMAIL_TAKEN', 'An account with this email already exists. Try signing in instead.');
  }
  const passwordHash = await hashPassword(input.password);
  const userId = crypto.randomUUID();
  try {
    store.createUser({ id: userId, email: input.email, name: input.name, passwordHash, role: 'user', plan: 'free' });
  } catch (error) {
    if (String((error as Error).message).includes('UNIQUE')) {
      throw conflict('EMAIL_TAKEN', 'An account with this email already exists. Try signing in instead.');
    }
    throw error;
  }
  // On a fresh local installation the built-in host is adopted by its first account.
  if (store.getEarliestUser()?.id === userId) store.adoptUnownedLocalHost(userId);
  createSession(req, res, userId);
  store.addAudit(userId, 'auth.register', 'user', userId);
  hub.notifyHostsForUser(userId);
  const user = store.getUserById(userId)!;
  res.status(201).json(buildMe(store, user));
});

app.post('/api/auth/login', async (req: Request, res: Response) => {
  const ip = clientIp(req);
  const ipLimit = rateLimitHit(`login-ip:${ip}`, 30, 15 * 60 * 1000);
  if (!ipLimit.allowed) return limitBody(res, ipLimit.retryAfterSec);
  const input = parseInput(loginSchema, req.body);
  const emailLimit = rateLimitHit(`login-email:${sha256Hex(input.email)}`, 8, 15 * 60 * 1000);
  if (!emailLimit.allowed) return limitBody(res, emailLimit.retryAfterSec);
  const user = store.getUserByEmail(input.email);
  if (!user) {
    await verifyPassword(input.password, await getDummyHash());
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  }
  const valid = await verifyPassword(input.password, user.password_hash);
  if (!valid) throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  // Rotate the browser session: discard any session already attached to this request.
  const cookies = parseCookies(req.headers.cookie);
  const oldToken = cookies[SESSION_COOKIE];
  if (oldToken) store.deleteSessionByTokenHash(sha256Hex(oldToken));
  if (store.getEarliestUser()?.id === user.id) store.adoptUnownedLocalHost(user.id);
  createSession(req, res, user.id);
  store.addAudit(user.id, 'auth.login', 'user', user.id);
  res.json(buildMe(store, user));
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE];
  if (token) store.deleteSessionByTokenHash(sha256Hex(token));
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req: AuthedRequest, res: Response) => {
  if (!req.auth) {
    res.json({ user: null, billingEnabled: false });
    return;
  }
  store.adoptUnownedLocalHostIfEarliest(req.auth.user);
  res.json(buildMe(store, req.auth.user));
});

app.get('/api/auth/sessions', requireAuth, (req: AuthedRequest, res: Response) => {
  const auth = req.auth!;
  res.json({
    sessions: store.listSessionsForUser(auth.user.id).map((session) => toSessionInfo(session, auth.sessionId)),
  });
});

app.delete('/api/auth/sessions/:id', requireAuth, (req: AuthedRequest, res: Response) => {
  const auth = req.auth!;
  const session = store.getSessionById(String(req.params.id));
  if (!session || session.user_id !== auth.user.id) throw notFound('Session not found.');
  store.deleteSessionById(session.id);
  if (session.id === auth.sessionId) clearSessionCookie(req, res);
  store.addAudit(auth.user.id, 'auth.session_revoked', 'session', session.id);
  res.json({ ok: true, current: session.id === auth.sessionId });
});

app.post('/api/auth/change-password', requireAuth, async (req: AuthedRequest, res: Response) => {
  const auth = req.auth!;
  const input = parseInput(changePasswordSchema, req.body);
  const valid = await verifyPassword(input.currentPassword, auth.user.password_hash);
  if (!valid) throw new AppError(400, 'INVALID_PASSWORD', 'Your current password is incorrect.');
  if (input.currentPassword === input.newPassword) {
    throw badRequest('Choose a password that is different from your current password.');
  }
  const passwordHash = await hashPassword(input.newPassword);
  store.updateUserPassword(auth.user.id, passwordHash);
  // Rotate credentials: revoke every other session and replace this session token too.
  store.deleteOtherSessions(auth.user.id, auth.sessionId);
  store.deleteSessionById(auth.sessionId);
  createSession(req, res, auth.user.id);
  store.addAudit(auth.user.id, 'auth.password_changed', 'user', auth.user.id);
  res.json({ ok: true });
});

app.patch('/api/account', requireAuth, (req: AuthedRequest, res: Response) => {
  const auth = req.auth!;
  const input = parseInput(updateAccountSchema, req.body);
  store.updateUserName(auth.user.id, input.name);
  const updated = store.getUserById(auth.user.id)!;
  res.json(buildMe(store, updated));
});

app.get('/api/account/activity', requireAuth, (req: AuthedRequest, res: Response) => {
  res.json({ activity: store.listAudit(req.auth!.user.id, 50) });
});

// ---------------------------------------------------------------------------
// Hosts and pairing
// ---------------------------------------------------------------------------

app.get('/api/hosts', requireAuth, (req: AuthedRequest, res: Response) => {
  const user = req.auth!.user;
  const rows = store.listHostRowsForUser(user.id);
  res.json({ hosts: rows.map((row) => toHost(row, store.countServersForHost(row.id))) });
});

app.get('/api/hosts/:id', requireAuth, (req: AuthedRequest, res: Response) => {
  const host = getAccessibleHost(req, String(req.params.id));
  res.json({ host: hostView(host.id) });
});

app.post('/api/hosts/pairing', requireAuth, (req: AuthedRequest, res: Response) => {
  const user = req.auth!.user;
  const plan = getPlan(user.plan);
  store.deleteExpiredPairingCodes();
  const usedHosts = store.countHostsForUser(user.id);
  if (usedHosts >= plan.limits.hosts) {
    throw new AppError(
      403,
      'PLAN_LIMIT',
      `Your ${plan.name} plan includes up to ${plan.limits.hosts} host${plan.limits.hosts === 1 ? '' : 's'}. Remove a host or wait for paid plans to become available.`,
      { limit: plan.limits.hosts, used: usedHosts, plan: plan.id },
    );
  }
  const code = generatePairingCode();
  const expiresAt = new Date(Date.now() + config.pairingTtlMinutes * 60 * 1000);
  store.createPairingCode({
    id: crypto.randomUUID(),
    codeHash: sha256Hex(code),
    userId: user.id,
    expiresAt: expiresAt.toISOString(),
  });
  const origin = publicOrigin(req);
  const command = `node lobbyforge-agent.mjs --pair ${code} --api-url ${origin} --name "My Host"`;
  store.addAudit(user.id, 'host.pairing_code_created', 'pairing', undefined, { expiresAt: expiresAt.toISOString() });
  res.status(201).json({
    code,
    expiresAt: expiresAt.toISOString(),
    apiUrl: origin,
    command,
    agentScript: 'lobbyforge-agent.mjs',
    nodeRequirement: 'Node.js 22.5 or newer',
  });
});

app.delete('/api/hosts/:id', requireAuth, (req: AuthedRequest, res: Response) => {
  const host = getAccessibleHost(req, String(req.params.id));
  if (host.is_local === 1) {
    throw conflict('LOCAL_HOST', 'The built-in local host belongs to this LobbyForge installation and cannot be removed here.');
  }
  if (store.countServersForHost(host.id) > 0) {
    throw conflict('HOST_IN_USE', 'Delete the servers on this host before unpairing it.');
  }
  const ownerId = host.user_id;
  store.deleteHostRow(host.id);
  hub.kickHost(host.id);
  if (ownerId) hub.notifyHostDeleted(ownerId, host.id);
  store.addAudit(req.auth!.user.id, 'host.unpaired', 'host', host.id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Agent bootstrap / pairing (called by the host agent, not the browser)
// ---------------------------------------------------------------------------

app.post('/api/agent/pair', (req: Request, res: Response) => {
  const ip = clientIp(req);
  const limit = rateLimitHit(`pair:${ip}`, 20, 15 * 60 * 1000);
  if (!limit.allowed) return limitBody(res, limit.retryAfterSec);
  const input = parseInput(agentPairSchema, req.body);
  const normalized = normalizePairingCode(input.code);
  if (!normalized) throw new AppError(400, 'INVALID_PAIRING_CODE', 'That pairing code is invalid or has expired. Create a new code in LobbyForge.');
  const codeHash = sha256Hex(normalized);
  const record = store.findValidPairingCode(codeHash);
  if (!record) {
    rateLimitHit(`pair-fail:${ip}`, 10, 15 * 60 * 1000);
    throw new AppError(400, 'INVALID_PAIRING_CODE', 'That pairing code is invalid or has expired. Create a new code in LobbyForge.');
  }
  const owner = store.getUserById(record.user_id);
  if (!owner) throw new AppError(400, 'INVALID_PAIRING_CODE', 'The account that created this pairing code no longer exists.');
  const plan = getPlan(owner.plan);
  if (store.countHostsForUser(owner.id) >= plan.limits.hosts) {
    throw new AppError(403, 'PLAN_LIMIT', `This account has reached its host limit (${plan.limits.hosts} on ${plan.name}).`);
  }
  const consumed = store.consumePairingCode(codeHash);
  if (!consumed) throw new AppError(400, 'INVALID_PAIRING_CODE', 'That pairing code has already been used or has expired.');
  const hostId = crypto.randomUUID();
  const name = input.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40) || 'Remote host';
  store.createHost({
    id: hostId,
    userId: owner.id,
    name,
    platform: input.platform,
    arch: input.arch,
    agentVersion: input.agentVersion,
    tokenHash: sha256Hex(input.credential),
    isLocal: false,
    localSlot: null,
  });
  store.addAudit(owner.id, 'host.paired', 'host', hostId, { platform: input.platform, arch: input.arch });
  res.status(201).json({ hostId, hostName: name, userId: owner.id });
});

app.post('/api/agent/local-bootstrap', (req: Request, res: Response) => {
  const ip = clientIp(req);
  const limit = rateLimitHit(`local-bootstrap:${ip}`, 30, 15 * 60 * 1000);
  if (!limit.allowed) return limitBody(res, limit.retryAfterSec);
  const header = req.headers['x-lobbyforge-bootstrap'];
  const supplied = Array.isArray(header) ? header[0] ?? '' : header ?? '';
  if (!supplied || !safeEqualText(supplied, config.localBootstrapSecret)) {
    throw forbidden('Local agent bootstrap is not authorized.');
  }
  const input = parseInput(localBootstrapSchema, req.body);
  const tokenHash = sha256Hex(input.credential);
  const existing = store.getHostRowByLocalSlot('local');
  let hostId: string;
  let hostName: string;
  let userId: string | null;
  if (existing) {
    hostId = existing.id;
    store.updateHostCredentials(hostId, tokenHash);
    store.updateHostIdentity(hostId, {
      name: existing.name,
      platform: input.platform,
      arch: input.arch,
      agentVersion: input.agentVersion,
    });
    if (!existing.user_id) {
      const earliest = store.getEarliestUser();
      if (earliest) {
        store.adoptUnownedLocalHost(earliest.id);
        userId = earliest.id;
      } else {
        userId = null;
      }
    } else {
      userId = existing.user_id;
    }
    hostName = existing.name;
  } else {
    const earliest = store.getEarliestUser();
    userId = earliest?.id ?? null;
    hostId = crypto.randomUUID();
    hostName = input.hostname.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60) || 'This PC';
    store.createHost({
      id: hostId,
      userId,
      name: hostName,
      platform: input.platform,
      arch: input.arch,
      agentVersion: input.agentVersion,
      tokenHash,
      isLocal: true,
      localSlot: 'local',
    });
    store.addAudit(userId, 'host.local_bootstrapped', 'host', hostId);
  }
  res.status(201).json({ hostId, hostName, userId });
});

// ---------------------------------------------------------------------------
// Catalog (Minecraft / Paper)
// ---------------------------------------------------------------------------

app.get('/api/catalog/minecraft', requireAuth, async (_req: AuthedRequest, res: Response) => {
  res.json(await catalog.getCatalog());
});

app.get('/api/catalog/minecraft/paper/:version/builds', requireAuth, async (req: AuthedRequest, res: Response) => {
  const version = String(req.params.version);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(version)) throw badRequest('Invalid Minecraft version.');
  res.json(await catalog.listPaperBuilds(version));
});

// ---------------------------------------------------------------------------
// Servers
// ---------------------------------------------------------------------------

app.get('/api/servers', requireAuth, (req: AuthedRequest, res: Response) => {
  const rows = store.listServerViewsForUser(req.auth!.user.id);
  res.json({ servers: rows.map(toServer) });
});

app.post('/api/servers', requireAuth, async (req: AuthedRequest, res: Response) => {
  const user = req.auth!.user;
  const input = parseInput(createServerSchema, req.body);
  const plan = getPlan(user.plan);
  if (store.countServersForUser(user.id) >= plan.limits.servers) {
    throw new AppError(
      403,
      'PLAN_LIMIT',
      `Your ${plan.name} plan includes up to ${plan.limits.servers} servers. Delete a server or wait for paid plans to become available.`,
      { limit: plan.limits.servers, plan: plan.id },
    );
  }
  if (input.memoryMb < plan.limits.minMemoryMb) {
    throw badRequest(`Memory must be at least ${plan.limits.minMemoryMb} MB.`);
  }
  if (input.memoryMb > plan.limits.maxMemoryMb) {
    throw new AppError(
      403,
      'PLAN_LIMIT',
      `Your ${plan.name} plan allows up to ${plan.limits.maxMemoryMb} MB of RAM per server.`,
      { limit: plan.limits.maxMemoryMb, plan: plan.id },
    );
  }
  const host = getAccessibleHost(req, input.hostId);
  if (host.status !== 'online' || !hub.isHostOnline(host.id)) {
    throw conflict('HOST_OFFLINE', 'That host is offline. Start its agent before creating a server.');
  }
  const portConflict = store.findPortConflict(host.id, input.port);
  if (portConflict) {
    const reservedFor =
      portConflict.kind === 'bedrock' ? ` as “${portConflict.server.name}”’s Bedrock cross-play port` : ` to “${portConflict.server.name}”`;
    throw conflict('PORT_IN_USE', `Port ${input.port} is already assigned${reservedFor} on this host. Choose a different port.`);
  }
  const artifact =
    input.software === 'paper' || input.software === 'vanilla'
      ? await catalog.resolveArtifact({
          software: input.software,
          mcVersion: input.mcVersion,
          paperBuild: input.software === 'paper' ? input.paperBuild ?? null : null,
        })
      : await catalog.resolveGameArtifact(input.software, input.mcVersion || 'latest', host.platform);
  const serverId = crypto.randomUUID();
  const row = store.createServerRow({
    id: serverId,
    userId: user.id,
    hostId: host.id,
    name: input.name,
    software: input.software,
    mcVersion: artifact.mcVersion,
    paperBuild: artifact.paperBuild,
    channel: artifact.channel,
    versionLabel: artifact.versionLabel,
    port: input.port,
    memoryMb: input.memoryMb,
    motd: input.motd,
    maxPlayers: input.maxPlayers,
    onlineMode: input.onlineMode,
    eulaAccepted: input.eulaAccepted,
    javaMajor: artifact.javaMajor,
  });
  const descriptor: ServerDescriptor = {
    id: serverId,
    name: input.name,
    software: input.software,
    mcVersion: artifact.mcVersion,
    versionLabel: artifact.versionLabel,
    port: input.port,
    memoryMb: input.memoryMb,
    motd: input.motd,
    maxPlayers: input.maxPlayers,
    onlineMode: input.onlineMode,
    eulaAccepted: input.eulaAccepted,
    javaMajor: artifact.javaMajor,
  };
  const payload: ServerCreatePayload = { ...descriptor, artifact };
  try {
    await hub.request(host.id, 'server.create', payload, 15_000);
  } catch (error) {
    store.deleteServerRow(serverId);
    throw error;
  }
  store.addAudit(user.id, 'server.created', 'server', serverId, {
    hostId: host.id,
    software: input.software,
    mcVersion: input.mcVersion,
    versionLabel: artifact.versionLabel,
    port: input.port,
  });
  hub.broadcastHostUpdated(host.id);
  const fresh = serverViewToApi(serverId);
  hub.broadcastServerUpdated(serverId);
  res.status(201).json({ server: fresh });
});

app.get('/api/servers/:id', requireAuth, (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  res.json({ server: serverViewToApi(row.id) });
});

app.patch('/api/servers/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  const input = parseInput(updateServerSchema, req.body);
  const owner = store.getUserById(row.user_id);
  const plan = getPlan(owner?.plan);
  if (input.memoryMb < plan.limits.minMemoryMb) throw badRequest(`Memory must be at least ${plan.limits.minMemoryMb} MB.`);
  if (input.memoryMb > plan.limits.maxMemoryMb) {
    throw new AppError(403, 'PLAN_LIMIT', `This account's ${plan.name} plan allows up to ${plan.limits.maxMemoryMb} MB of RAM per server.`);
  }
  if (row.install_stage !== 'ready') throw conflict('SERVER_NOT_READY', 'Wait for the installation to finish before editing settings.');
  if (row.status !== 'stopped' && row.status !== 'error') {
    throw conflict('SERVER_RUNNING', 'Stop the server before changing its settings.');
  }
  const payload = parseInput(serverConfigurePayloadSchema, {
    serverId: row.id,
    name: input.name,
    memoryMb: input.memoryMb,
    motd: input.motd,
    maxPlayers: input.maxPlayers,
    onlineMode: input.onlineMode,
  });
  await hub.request(row.host_id, 'server.configure', payload, 15_000);
  store.updateServerConfigure(row.id, payload);
  store.addAudit(req.auth!.user.id, 'server.configured', 'server', row.id, {
    name: input.name,
    memoryMb: input.memoryMb,
    maxPlayers: input.maxPlayers,
    onlineMode: input.onlineMode,
  });
  hub.broadcastServerUpdated(row.id);
  res.json({ server: serverViewToApi(row.id) });
});

app.delete('/api/servers/:id', requireAuth, async (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  if (!hub.isHostOnline(row.host_id)) {
    throw conflict('HOST_OFFLINE', 'The host agent must be online to delete the server and its files.');
  }
  await hub.request(row.host_id, 'server.delete', { serverId: row.id }, 45_000);
  const hostId = row.host_id;
  const ownerId = row.user_id;
  const name = row.name;
  store.deleteServerRow(row.id);
  store.addAudit(req.auth!.user.id, 'server.deleted', 'server', row.id, { hostId, name });
  hub.notifyServerDeleted(ownerId, row.id, hostId);
  hub.broadcastHostUpdated(hostId);
  res.json({ ok: true });
});

app.post('/api/servers/:id/start', requireAuth, async (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  await hub.request(row.host_id, 'server.start', { serverId: row.id }, 20_000);
  store.addAudit(req.auth!.user.id, 'server.start_requested', 'server', row.id);
  hub.broadcastServerUpdated(row.id);
  res.json({ server: serverViewToApi(row.id) });
});

app.post('/api/servers/:id/stop', requireAuth, async (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  await hub.request(row.host_id, 'server.stop', { serverId: row.id }, 45_000);
  store.addAudit(req.auth!.user.id, 'server.stop_requested', 'server', row.id);
  hub.broadcastServerUpdated(row.id);
  res.json({ server: serverViewToApi(row.id) });
});

app.post('/api/servers/:id/restart', requireAuth, async (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  await hub.request(row.host_id, 'server.restart', { serverId: row.id }, 55_000);
  store.addAudit(req.auth!.user.id, 'server.restart_requested', 'server', row.id);
  hub.broadcastServerUpdated(row.id);
  res.json({ server: serverViewToApi(row.id) });
});

app.post('/api/servers/:id/command', requireAuth, async (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  const input = parseInput(consoleCommandSchema, req.body);
  if (row.status !== 'running') throw conflict('SERVER_NOT_RUNNING', 'The server is not running.');
  const command = input.command.replace(/^\//, '');
  await hub.request(row.host_id, 'server.command', { serverId: row.id, command }, 10_000);
  res.json({ ok: true });
});

app.get('/api/servers/:id/logs', requireAuth, async (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  const rawLimit = Number(req.query.limit ?? 300);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(1000, Math.floor(rawLimit))) : 300;
  if (!hub.isHostOnline(row.host_id)) {
    res.json({ entries: [] });
    return;
  }
  const data = await hub.request<{ entries: AgentEventMap['server.log']['entry'][] }>(
    row.host_id,
    'server.logs',
    { serverId: row.id, limit },
    10_000,
  );
  res.json({ entries: data?.entries ?? [] });
});

// ---------------------------------------------------------------------------
// Plugins (Modrinth) — Paper servers only
// ---------------------------------------------------------------------------

function pickLatestVersion(versions: ModrinthVersion[]): ModrinthVersion | null {
  for (const version of versions) {
    const file = version.files.find((candidate) => candidate.primary) ?? version.files[0];
    if (file && file.hashes?.sha512 && file.url.startsWith('https://cdn.modrinth.com/')) return version;
  }
  return null;
}

function modUpdateInfo(row: ModRow, versions: ModrinthVersion[]): { updateAvailable: boolean; latest: ModrinthVersion | null } {
  const latest = pickLatestVersion(versions);
  return { updateAvailable: Boolean(latest && latest.id !== row.version_id), latest };
}

function requirePluginEditable(row: ServerRow, hostOnline: boolean): void {
  if (row.software !== 'paper') {
    throw conflict('PLUGINS_UNSUPPORTED', 'Plugins are only supported on Paper servers. Vanilla servers cannot load plugins.');
  }
  if (row.install_stage !== 'ready') throw conflict('SERVER_NOT_READY', 'Wait for the server installation to finish before managing plugins.');
  if (!hostOnline) throw conflict('HOST_OFFLINE', 'The host agent must be online to manage plugins.');
  if (row.status !== 'stopped' && row.status !== 'error') {
    throw conflict('SERVER_RUNNING', 'Stop the server before installing, updating or removing plugins.');
  }
}

app.get('/api/servers/:id/mods', requireAuth, async (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  const owner = store.getUserById(row.user_id);
  const limit = getPlan(owner?.plan).limits.pluginsPerServer;
  if (row.software !== 'paper') {
    res.json({
      eligible: false,
      reason: `${row.software === 'vanilla' ? 'Vanilla' : row.software.charAt(0).toUpperCase() + row.software.slice(1)} servers do not load plugins. Create a Paper server to install plugins from Modrinth.`,
      loader: null,
      gameVersion: row.mc_version,
      mods: [],
      limit,
    });
    return;
  }
  const mods = store.listModRows(row.id);
  const enriched = await Promise.all(
    mods.map(async (mod) => {
      let updateAvailable = false;
      let latestVersionId: string | null = null;
      let latestVersionNumber: string | null = null;
      try {
        const versions = await modrinth.getCompatibleVersions(mod.project_id, row.mc_version);
        const info = modUpdateInfo(mod, versions);
        updateAvailable = info.updateAvailable;
        latestVersionId = info.latest?.id ?? null;
        latestVersionNumber = info.latest?.version_number ?? null;
      } catch {
        // An update check failure should never hide installed plugins.
      }
      return {
        ...toInstalledMod(mod),
        updateAvailable,
        latestVersionId,
        latestVersionNumber,
      };
    }),
  );
  res.json({
    eligible: true,
    reason: null,
    loader: 'paper',
    gameVersion: row.mc_version,
    mods: enriched,
    limit,
  });
});

app.get('/api/servers/:id/mods/search', requireAuth, async (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  if (row.software !== 'paper') {
    throw conflict('PLUGINS_UNSUPPORTED', 'Plugins are only supported on Paper servers.');
  }
  const query = typeof req.query.q === 'string' ? req.query.q : '';
  const rawOffset = Number(req.query.offset ?? 0);
  const rawLimit = Number(req.query.limit ?? 12);
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(20, Math.floor(rawLimit))) : 12;
  const result = await modrinth.searchPlugins({
    query: query.slice(0, 100),
    gameVersion: row.mc_version,
    offset,
    limit,
  });
  res.json(result);
});

app.post('/api/servers/:id/mods', requireAuth, async (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  const hostOnline = hub.isHostOnline(row.host_id);
  requirePluginEditable(row, hostOnline);
  const body = parseInput(
    z.object({
      projectId: z
        .string()
        .trim()
        .min(2)
        .max(64)
        .regex(/^[A-Za-z0-9_-]+$/, 'Invalid Modrinth project.'),
    }),
    req.body,
  );
  if (isCrossplayProject(body.projectId)) {
    throw conflict('CROSSPLAY_MANAGED', 'Geyser and Floodgate are managed by the Bedrock cross-play toggle in Settings, not by the plugin installer.');
  }
  const owner = store.getUserById(row.user_id);
  const limit = getPlan(owner?.plan).limits.pluginsPerServer;
  if (store.countMods(row.id) >= limit) {
    throw new AppError(
      403,
      'PLAN_LIMIT',
      `Your plan allows up to ${limit} plugin${limit === 1 ? '' : 's'} per server. Remove a plugin or upgrade when paid plans become available.`,
      { limit, plan: getPlan(owner?.plan).id },
    );
  }
  const resolved = await modrinth.resolveLatestPlugin(body.projectId, row.mc_version);
  // Also check the resolved canonical ID so slugs or aliases cannot bypass the early check.
  if (isCrossplayProject(resolved.project.id)) {
    throw conflict('CROSSPLAY_MANAGED', 'Geyser and Floodgate are managed by the Bedrock cross-play toggle in Settings, not by the plugin installer.');
  }
  if (store.getModRowByProject(row.id, resolved.project.id)) {
    throw conflict('ALREADY_INSTALLED', 'That plugin is already installed. Use Update to install the newest compatible version.');
  }
  const installPayload = parseInput(modInstallPayloadSchema, {
    serverId: row.id,
    fileName: resolved.fileName,
    previousFileName: null,
    url: resolved.fileUrl,
    sha512: resolved.sha512,
    fileSize: resolved.fileSize || null,
    maxBytes: 200 * 1024 * 1024,
  });
  await hub.request(row.host_id, 'server.mod.install', installPayload, 120_000);
  const mod = store.upsertMod({
    id: crypto.randomUUID(),
    serverId: row.id,
    projectId: resolved.project.id,
    slug: resolved.project.slug,
    title: resolved.project.title,
    description: resolved.project.description ?? '',
    iconUrl: resolved.project.icon_url ?? null,
    versionId: resolved.version.id,
    versionNumber: resolved.version.version_number,
    fileName: resolved.fileName,
    fileUrl: resolved.fileUrl,
    sha512: resolved.sha512,
    fileSize: resolved.fileSize || null,
    author: resolved.author,
  });
  store.addAudit(req.auth!.user.id, 'plugin.installed', 'server', row.id, {
    projectId: resolved.project.id,
    slug: resolved.project.slug,
    version: resolved.version.version_number,
  });
  hub.broadcastServerUpdated(row.id);
  res.status(201).json({ mod: toInstalledMod(mod) });
});

app.post('/api/servers/:id/mods/:modId/update', requireAuth, async (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  requirePluginEditable(row, hub.isHostOnline(row.host_id));
  const mod = store.getModRow(row.id, String(req.params.modId));
  if (!mod) throw notFound('Plugin not found.');
  const resolved = await modrinth.resolveLatestPlugin(mod.project_id, row.mc_version);
  if (resolved.version.id === mod.version_id) {
    throw conflict('ALREADY_UP_TO_DATE', 'That plugin is already on the newest compatible version.');
  }
  const installPayload = parseInput(modInstallPayloadSchema, {
    serverId: row.id,
    fileName: resolved.fileName,
    previousFileName: mod.file_name,
    url: resolved.fileUrl,
    sha512: resolved.sha512,
    fileSize: resolved.fileSize || null,
    maxBytes: 200 * 1024 * 1024,
  });
  await hub.request(row.host_id, 'server.mod.install', installPayload, 120_000);
  const updated = store.upsertMod({
    id: mod.id,
    serverId: row.id,
    projectId: resolved.project.id,
    slug: resolved.project.slug,
    title: resolved.project.title,
    description: resolved.project.description ?? '',
    iconUrl: resolved.project.icon_url ?? null,
    versionId: resolved.version.id,
    versionNumber: resolved.version.version_number,
    fileName: resolved.fileName,
    fileUrl: resolved.fileUrl,
    sha512: resolved.sha512,
    fileSize: resolved.fileSize || null,
    author: resolved.author,
  });
  store.addAudit(req.auth!.user.id, 'plugin.updated', 'server', row.id, {
    projectId: resolved.project.id,
    version: resolved.version.version_number,
  });
  hub.broadcastServerUpdated(row.id);
  res.json({ mod: toInstalledMod(updated) });
});

app.delete('/api/servers/:id/mods/:modId', requireAuth, async (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  requirePluginEditable(row, hub.isHostOnline(row.host_id));
  const mod = store.getModRow(row.id, String(req.params.modId));
  if (!mod) throw notFound('Plugin not found.');
  await hub.request(row.host_id, 'server.mod.remove', { serverId: row.id, fileName: mod.file_name }, 20_000);
  store.deleteModRow(mod.id);
  store.addAudit(req.auth!.user.id, 'plugin.removed', 'server', row.id, { projectId: mod.project_id, slug: mod.slug });
  hub.broadcastServerUpdated(row.id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Bedrock cross-play (Geyser + Floodgate)
// ---------------------------------------------------------------------------

/** Compare dotted Minecraft/Java version labels such as "26.3" and "26.4.1". */
function compareDottedVersions(a: string, b: string): number {
  const parts = (value: string): number[] =>
    value
      .split(/[^0-9]+/)
      .filter(Boolean)
      .map((part) => Number(part));
  const left = parts(a);
  const right = parts(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

async function resolveGeyserArtifact(): Promise<{
  url: string;
  fileName: string;
  hashAlgorithm: 'sha256' | 'sha512';
  hash: string;
  versionLabel: string;
  maxBytes: number;
}> {
  const infoRes = await fetch(`${CROSSPLAY.geyserApiUrl}/projects/geyser/versions/latest/builds/latest`);
  if (!infoRes.ok) throw new AppError(502, 'UPSTREAM_ERROR', 'Could not fetch the latest Geyser build.');
  const info = (await infoRes.json()) as { version: string; build: number; downloads: { spigot: { name: string; sha256: string } } };
  const url = `${CROSSPLAY.geyserApiUrl}/projects/geyser/versions/${info.version}/builds/${info.build}/downloads/spigot`;
  return {
    url,
    fileName: CROSSPLAY.geyserFileName,
    hashAlgorithm: 'sha256',
    hash: info.downloads.spigot.sha256,
    versionLabel: `Geyser ${info.version} build ${info.build}`,
    maxBytes: 128 * 1024 * 1024,
  };
}

async function resolveFloodgateArtifact(): Promise<{
  url: string;
  fileName: string;
  hashAlgorithm: 'sha256' | 'sha512';
  hash: string;
  versionLabel: string;
  maxBytes: number;
}> {
  const infoRes = await fetch(`${CROSSPLAY.geyserApiUrl}/projects/floodgate/versions/latest/builds/latest`);
  if (!infoRes.ok) throw new AppError(502, 'UPSTREAM_ERROR', 'Could not fetch the latest Floodgate build.');
  const info = (await infoRes.json()) as { version: string; build: number; downloads: { spigot: { name: string; sha256: string } } };
  const url = `${CROSSPLAY.geyserApiUrl}/projects/floodgate/versions/${info.version}/builds/${info.build}/downloads/spigot`;
  return {
    url,
    fileName: CROSSPLAY.floodgateFileName,
    hashAlgorithm: 'sha256',
    hash: info.downloads.spigot.sha256,
    versionLabel: `Floodgate ${info.version} build ${info.build}`,
    maxBytes: 64 * 1024 * 1024,
  };
}

app.post('/api/servers/:id/crossplay', requireAuth, async (req: AuthedRequest, res: Response) => {
  const row = getAccessibleServer(req, String(req.params.id));
  if (row.software !== 'paper') {
    throw conflict('CROSSPLAY_UNSUPPORTED', 'Bedrock cross-play is only available on Paper servers.');
  }
  const input = parseInput(crossplayToggleSchema, req.body);
  if (!hub.isHostOnline(row.host_id)) throw conflict('HOST_OFFLINE', 'The host agent must be online.');
  if (row.install_stage !== 'ready') throw conflict('SERVER_NOT_READY', 'Wait for installation to finish.');
  if (row.status !== 'stopped' && row.status !== 'error') {
    throw conflict('SERVER_RUNNING', 'Stop the server before changing cross-play.');
  }
  const storedBedrockPort = row.bedrock_port || CROSSPLAY.defaultBedrockPort;
  // Keep a previously chosen Bedrock port when disabling (or when re-enabling without an explicit
  // port) so custom ports are not silently reset to 19142.
  const bedrockPort = input.enabled ? (input.bedrockPort ?? storedBedrockPort) : storedBedrockPort;
  if (input.enabled) {
    if (bedrockPort === row.port) {
      throw conflict(
        'PORT_IN_USE',
        `The Bedrock port must be different from this server’s Java port (${row.port}). Choose a different Bedrock port.`,
      );
    }
    const portConflict = store.findPortConflict(row.host_id, bedrockPort, { excludeServerId: row.id });
    if (portConflict) {
      const reservedFor =
        portConflict.kind === 'game'
          ? `to “${portConflict.server.name}”’s Java port`
          : `as “${portConflict.server.name}”’s Bedrock cross-play port`;
      throw conflict('PORT_IN_USE', `Port ${bedrockPort} is already assigned ${reservedFor} on this host. Choose a different Bedrock port.`);
    }
    const geyser = await resolveGeyserArtifact();
    const floodgate = await resolveFloodgateArtifact();
    let viaVersion = null;
    // Geyser joins as its target Java version. Older servers need ViaVersion to accept that
    // connection. If the user already installed ViaVersion from the Plugins tab, use that copy
    // instead of writing a second jar next to it; otherwise fetch the newest stable release.
    const needsViaVersion = compareDottedVersions(row.mc_version, CROSSPLAY.geyserJavaTarget) < 0;
    if (needsViaVersion && !store.getModRowByProject(row.id, CROSSPLAY.viaVersionProjectId)) {
      try {
        const resolved = await modrinth.resolveLatestPlugin(CROSSPLAY.viaVersionProjectId, row.mc_version, {
          preferStable: true,
        });
        viaVersion = {
          url: resolved.fileUrl,
          fileName: resolved.fileName,
          hashAlgorithm: 'sha512' as const,
          hash: resolved.sha512,
          versionLabel: `ViaVersion ${resolved.version.version_number}`,
          maxBytes: 64 * 1024 * 1024,
        };
      } catch (error) {
        console.warn(`[api] Could not resolve ViaVersion for ${row.mc_version}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const payload = parseInput(crossplayEnablePayloadSchema, {
      serverId: row.id,
      bedrockPort,
      remotePort: row.port,
      geyser,
      floodgate,
      viaVersion,
    });
    await hub.request(row.host_id, 'server.crossplay.enable', payload, 300_000);
    store.updateServerCrossplay(row.id, true, bedrockPort);
    store.addAudit(req.auth!.user.id, 'server.crossplay_enabled', 'server', row.id, { bedrockPort });
  } else {
    await hub.request(row.host_id, 'server.crossplay.disable', { serverId: row.id }, 30_000);
    store.updateServerCrossplay(row.id, false, bedrockPort);
    store.addAudit(req.auth!.user.id, 'server.crossplay_disabled', 'server', row.id);
  }
  hub.broadcastServerUpdated(row.id);
  res.json({ server: serverViewToApi(row.id) });
});

// ---------------------------------------------------------------------------
// Playit.gg control (through the host agent)
// ---------------------------------------------------------------------------

app.post('/api/hosts/:id/playit/setup', requireAuth, async (req: AuthedRequest, res: Response) => {
  const host = getAccessibleHost(req, String(req.params.id));
  if (!hub.isHostOnline(host.id)) throw conflict('HOST_OFFLINE', 'The host agent is offline.');
  const state = await hub.request<PlayitState>(host.id, 'playit.setup', {}, 30_000);
  store.addAudit(req.auth!.user.id, 'playit.setup_requested', 'host', host.id);
  res.json({ state });
});

app.post('/api/hosts/:id/playit/cancel', requireAuth, async (req: AuthedRequest, res: Response) => {
  const host = getAccessibleHost(req, String(req.params.id));
  if (!hub.isHostOnline(host.id)) throw conflict('HOST_OFFLINE', 'The host agent is offline.');
  const state = await hub.request<PlayitState>(host.id, 'playit.cancel_claim', {}, 15_000);
  res.json({ state });
});

app.post('/api/hosts/:id/playit/disconnect', requireAuth, async (req: AuthedRequest, res: Response) => {
  const host = getAccessibleHost(req, String(req.params.id));
  if (!hub.isHostOnline(host.id)) throw conflict('HOST_OFFLINE', 'The host agent is offline.');
  const state = await hub.request<PlayitState>(host.id, 'playit.disconnect', {}, 30_000);
  store.addAudit(req.auth!.user.id, 'playit.disconnected', 'host', host.id);
  res.json({ state });
});

// ---------------------------------------------------------------------------
// Application updates (GitHub auto-update)
// ---------------------------------------------------------------------------

app.get('/api/update/status', requireAuth, (_req: AuthedRequest, res: Response) => {
  res.json({ update: updater.getStatus() });
});

app.post('/api/update/check', requireAuth, async (_req: AuthedRequest, res: Response) => {
  res.json({ update: await updater.check() });
});

app.post('/api/update/apply', requireAuth, async (_req: AuthedRequest, res: Response) => {
  const status = await updater.check();
  if (!status.updateAvailable) throw conflict('NO_UPDATE', 'LobbyForge is already up to date.');
  if (!updater.canApplyNow()) {
    throw conflict('SERVERS_RUNNING', 'Stop running servers before updating LobbyForge. The update applies automatically once they are stopped.');
  }
  updater.apply();
  res.json({ update: updater.getStatus() });
});

// ---------------------------------------------------------------------------
// API 404 + error handler
// ---------------------------------------------------------------------------

app.use('/api', (_req, _res, next) => {
  next(notFound('API endpoint not found.'));
});

app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof ZodError) {
    const body: ApiErrorBody = {
      error: {
        code: 'VALIDATION_ERROR',
        message: err.issues[0]?.message ?? 'Invalid input.',
        details: { issues: err.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })) },
      },
    };
    res.status(400).json(body);
    return;
  }
  if (err instanceof AppError) {
    const body: ApiErrorBody = { error: { code: err.code, message: err.message, details: err.details } };
    res.status(err.status).json(body);
    return;
  }
  if (err instanceof UpstreamError) {
    const body: ApiErrorBody = {
      error: { code: err.status === 429 ? 'UPSTREAM_RATE_LIMITED' : 'UPSTREAM_ERROR', message: err.message },
    };
    res.status(err.status).json(body);
    return;
  }
  const parseError = err as { type?: string; status?: number };
  if (parseError?.type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' } });
    return;
  }
  if (parseError?.type === 'entity.parse.failed' || (err instanceof SyntaxError && parseError?.status === 400)) {
    res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' } });
    return;
  }
  const error = err as Error;
  console.error(`[api] Unhandled error on ${req.method} ${req.path}: ${error?.message}`);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on the LobbyForge server.' } });
});

// ---------------------------------------------------------------------------
// Static dashboard hosting (production / local npm start)
// ---------------------------------------------------------------------------

const indexHtml = path.join(config.webDist, 'index.html');
if (fs.existsSync(indexHtml)) {
  app.use(
    express.static(config.webDist, {
      index: false,
      setHeaders: (res, filePath) => {
        if (/\.[A-Za-z0-9]{8,}\.(js|css|woff2?)$/.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/ws')) {
      next();
      return;
    }
    if (!String(req.headers.accept ?? '').includes('text/html')) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtml);
  });
} else {
  app.get('/', (_req, res) => {
    res
      .status(200)
      .type('text/plain')
      .send('LobbyForge API is running. The dashboard has not been built yet — run "npm run build" or use "npm run dev".');
  });
}

// Final non-API 404
app.use((_req, res) => {
  res.status(404).type('text/plain').send('Not found.');
});

// ---------------------------------------------------------------------------
// Local embedded agent + lifecycle
// ---------------------------------------------------------------------------

const server = http.createServer(app);
hub.attach(server);
let localAgent: ChildProcess | null = null;
let shuttingDown = false;

function startLocalAgent(): void {
  if (!config.embedAgent) return;
  if (!fs.existsSync(config.agentEntry)) {
    console.warn(`[api] Local agent bundle not found at ${config.agentEntry}. Run "npm run build" first.`);
    return;
  }
  fs.mkdirSync(config.localAgentDataDir, { recursive: true });
  const args = [
    config.agentEntry,
    '--local',
    '--api-url',
    `http://127.0.0.1:${config.port}`,
    '--bootstrap-secret',
    config.localBootstrapSecret,
    '--data-dir',
    config.localAgentDataDir,
  ];
  localAgent = spawn(process.execPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, LOBBYFORGE_AGENT_EMBEDDED: '1' },
    windowsHide: true,
  });
  localAgent.stdout?.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString('utf8').split(/\r?\n/)) {
      if (line.trim()) console.log(`[agent] ${line}`);
    }
  });
  localAgent.stderr?.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString('utf8').split(/\r?\n/)) {
      if (line.trim()) console.error(`[agent] ${line}`);
    }
  });
  localAgent.on('exit', (code) => {
    if (!shuttingDown && code !== 0) console.warn(`[api] Local agent exited with code ${code}.`);
    localAgent = null;
  });
  localAgent.on('error', (error) => {
    console.error(`[api] Could not start the local agent: ${error.message}`);
  });
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[api] ${signal} received, shutting down...`);
  const forced = setTimeout(() => process.exit(0), 16_000);
  forced.unref?.();
  try {
    const localRow = store.getHostRowByLocalSlot('local');
    if (localRow && localAgent && hub.isHostOnline(localRow.id)) {
      await hub.request(localRow.id, 'host.shutdown', {}, 14_000).catch(() => undefined);
    }
  } finally {
    if (localAgent) {
      const child = localAgent;
      localAgent = null;
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    hub.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref?.();
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('uncaughtException', (error) => {
  console.error(`[api] Uncaught exception: ${error.message}`);
});
process.on('unhandledRejection', (reason) => {
  console.error(`[api] Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`);
});

function openBrowser(url: string): void {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    /* opening the browser is a convenience only */
  }
}

server.listen(config.port, config.host, () => {
  console.log(`[api] LobbyForge API ${config.version} listening on http://${config.host}:${config.port}`);
  console.log(`[api] Data directory: ${config.dataDir}`);
  if (fs.existsSync(indexHtml)) console.log(`[api] Dashboard: http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
  else console.log('[api] Web dashboard not built yet. Use "npm run dev" or run "npm run build".');
  startLocalAgent();
  if (process.env.LOBBYFORGE_OPEN_BROWSER === '1') {
    const displayHost = config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host;
    openBrowser(`http://${displayHost}:${config.port}`);
  }
  updater.init({
    onShutdown: () => void shutdown('update'),
    canApply: () => {
      const row = store.db
        .prepare("SELECT COUNT(*) AS count FROM servers WHERE status IN ('running', 'starting', 'installing')")
        .get() as { count?: number } | undefined;
      return (row?.count ?? 0) === 0;
    },
  });
});

// Expose internals for the verification script when imported (never used by the web app).
export { app, server, store, hub, catalog, modrinth };
void userAgent;
