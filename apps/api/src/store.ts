import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CROSSPLAY,
  defaultPlayitState,
  getPlan,
  type Host,
  type HostInfo,
  type InstallStage,
  type InstalledMod,
  type MeResponse,
  type PlanId,
  type PlayitState,
  type Server,
  type ServerLogEntry,
  gameForSoftware,
  type ServerSoftware,
  type ServerStatus,
  type SessionInfo,
  type Usage,
  type User,
  type UserRole,
} from '@lobbyforge/shared';
import { config } from './config.ts';

export const nowIso = (): string => new Date().toISOString();

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: UserRole;
  plan: PlanId;
  created_at: string;
  updated_at: string;
}

export interface SessionRow {
  id: string;
  user_id: string;
  token_hash: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
  user_agent: string | null;
  ip: string | null;
}

export interface HostRow {
  id: string;
  user_id: string | null;
  name: string;
  platform: string | null;
  arch: string | null;
  agent_version: string | null;
  token_hash: string;
  is_local: number;
  local_slot: string | null;
  status: 'online' | 'offline';
  last_seen_at: string | null;
  created_at: string;
  paired_at: string | null;
  info_json: string;
  playit_json: string;
}

export interface PairingCodeRow {
  id: string;
  code_hash: string;
  user_id: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface ServerRow {
  id: string;
  user_id: string;
  host_id: string;
  name: string;
  software: ServerSoftware;
  mc_version: string;
  paper_build: number | null;
  channel: string | null;
  version_label: string;
  port: number;
  memory_mb: number;
  motd: string;
  max_players: number;
  online_mode: number;
  eula_accepted: number;
  crossplay_enabled: number;
  bedrock_port: number;
  status: ServerStatus;
  install_stage: InstallStage | null;
  install_progress: number;
  install_message: string | null;
  error: string | null;
  exit_code: number | null;
  started_at: string | null;
  cpu_percent: number;
  memory_bytes: number;
  players_online: number;
  players_max: number;
  player_names_json: string;
  java_major: number;
  created_at: string;
  updated_at: string;
}

export type ServerViewRow = ServerRow & {
  host_name: string;
  host_status: 'online' | 'offline';
  mod_count: number;
};

export interface ModRow {
  id: string;
  server_id: string;
  project_id: string;
  slug: string;
  title: string;
  description: string;
  icon_url: string | null;
  version_id: string;
  version_number: string;
  file_name: string;
  file_url: string;
  sha512: string;
  file_size: number | null;
  author: string | null;
  installed_at: string;
  updated_at: string;
}

export class Store {
  readonly db: DatabaseSync;

  constructor() {
    fs.mkdirSync(config.dataDir, { recursive: true });
    this.db = new DatabaseSync(config.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        plan TEXT NOT NULL DEFAULT 'free',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        user_agent TEXT,
        ip TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

      CREATE TABLE IF NOT EXISTS hosts (
        id TEXT PRIMARY KEY,
        user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        platform TEXT,
        arch TEXT,
        agent_version TEXT,
        token_hash TEXT NOT NULL UNIQUE,
        is_local INTEGER NOT NULL DEFAULT 0,
        local_slot TEXT UNIQUE,
        status TEXT NOT NULL DEFAULT 'offline',
        last_seen_at TEXT,
        created_at TEXT NOT NULL,
        paired_at TEXT,
        info_json TEXT NOT NULL DEFAULT '{}',
        playit_json TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_hosts_user ON hosts(user_id);

      CREATE TABLE IF NOT EXISTS pairing_codes (
        id TEXT PRIMARY KEY,
        code_hash TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pairing_codes_hash ON pairing_codes(code_hash);

      CREATE TABLE IF NOT EXISTS servers (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        software TEXT NOT NULL,
        mc_version TEXT NOT NULL,
        paper_build INTEGER,
        channel TEXT,
        version_label TEXT NOT NULL,
        port INTEGER NOT NULL,
        memory_mb INTEGER NOT NULL,
        motd TEXT NOT NULL,
        max_players INTEGER NOT NULL DEFAULT 20,
        online_mode INTEGER NOT NULL DEFAULT 1,
        eula_accepted INTEGER NOT NULL DEFAULT 0,
        crossplay_enabled INTEGER NOT NULL DEFAULT 0,
        bedrock_port INTEGER NOT NULL DEFAULT 19142,
        status TEXT NOT NULL DEFAULT 'installing',
        install_stage TEXT,
        install_progress INTEGER NOT NULL DEFAULT 0,
        install_message TEXT,
        error TEXT,
        exit_code INTEGER,
        started_at TEXT,
        cpu_percent REAL NOT NULL DEFAULT 0,
        memory_bytes INTEGER NOT NULL DEFAULT 0,
        players_online INTEGER NOT NULL DEFAULT 0,
        players_max INTEGER NOT NULL DEFAULT 20,
        player_names_json TEXT NOT NULL DEFAULT '[]',
        java_major INTEGER NOT NULL DEFAULT 21,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_servers_user ON servers(user_id);
      CREATE INDEX IF NOT EXISTS idx_servers_host ON servers(host_id);

      CREATE TABLE IF NOT EXISTS server_mods (
        id TEXT PRIMARY KEY,
        server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL,
        slug TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        icon_url TEXT,
        version_id TEXT NOT NULL,
        version_number TEXT NOT NULL,
        file_name TEXT NOT NULL,
        file_url TEXT NOT NULL,
        sha512 TEXT NOT NULL,
        file_size INTEGER,
        author TEXT,
        installed_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(server_id, project_id)
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        action TEXT NOT NULL,
        target_type TEXT,
        target_id TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
    `);
    const serverColumns = new Set(
      (this.db.prepare('PRAGMA table_info(servers)').all() as unknown as Array<{ name: string }>).map((column) => column.name),
    );
    if (!serverColumns.has('crossplay_enabled')) {
      this.db.exec('ALTER TABLE servers ADD COLUMN crossplay_enabled INTEGER NOT NULL DEFAULT 0');
    }
    if (!serverColumns.has('bedrock_port')) {
      this.db.exec('ALTER TABLE servers ADD COLUMN bedrock_port INTEGER NOT NULL DEFAULT 19142');
    }
  }

  // ----- users -------------------------------------------------------------

  createUser(input: {
    id: string;
    email: string;
    name: string;
    passwordHash: string;
    role?: UserRole;
    plan?: PlanId;
  }): UserRow {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, role, plan, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.id, input.email, input.name, input.passwordHash, input.role ?? 'user', input.plan ?? 'free', now, now);
    return this.getUserById(input.id)!;
  }

  getUserById(id: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  }

  getUserByEmail(email: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;
  }

  countUsers(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  }

  getEarliestUser(): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users ORDER BY created_at ASC, rowid ASC LIMIT 1').get() as
      | UserRow
      | undefined;
  }

  updateUserName(id: string, name: string): void {
    this.db.prepare('UPDATE users SET name = ?, updated_at = ? WHERE id = ?').run(name, nowIso(), id);
  }

  updateUserPassword(id: string, passwordHash: string): void {
    this.db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(passwordHash, nowIso(), id);
  }

  // ----- sessions ----------------------------------------------------------

  createSession(input: {
    id: string;
    userId: string;
    tokenHash: string;
    expiresAt: string;
    userAgent: string | null;
    ip: string | null;
  }): void {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, last_seen_at, user_agent, ip)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.id, input.userId, input.tokenHash, now, input.expiresAt, now, input.userAgent, input.ip);
  }

  getSessionWithUser(tokenHash: string): { session: SessionRow; user: UserRow } | undefined {
    const session = this.db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash) as
      | SessionRow
      | undefined;
    if (!session) return undefined;
    if (Date.parse(session.expires_at) <= Date.now()) {
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(session.id);
      return undefined;
    }
    const user = this.getUserById(session.user_id);
    if (!user) return undefined;
    return { session, user };
  }

  touchSession(id: string): void {
    this.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(nowIso(), id);
  }

  listSessionsForUser(userId: string): SessionRow[] {
    return this.db
      .prepare('SELECT * FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC')
      .all(userId, nowIso()) as unknown as SessionRow[];
  }

  getSessionById(id: string): SessionRow | undefined {
    return this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined;
  }

  deleteSessionById(id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  deleteSessionByTokenHash(tokenHash: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  deleteOtherSessions(userId: string, keepSessionId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id <> ?').run(userId, keepSessionId);
  }

  deleteExpiredSessions(): void {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso());
  }

  // ----- hosts -------------------------------------------------------------

  createHost(input: {
    id: string;
    userId: string | null;
    name: string;
    platform: string | null;
    arch: string | null;
    agentVersion: string | null;
    tokenHash: string;
    isLocal: boolean;
    localSlot: string | null;
    status?: 'online' | 'offline';
  }): HostRow {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO hosts (id, user_id, name, platform, arch, agent_version, token_hash, is_local, local_slot, status, created_at, paired_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.userId,
        input.name,
        input.platform,
        input.arch,
        input.agentVersion,
        input.tokenHash,
        input.isLocal ? 1 : 0,
        input.localSlot,
        input.status ?? 'offline',
        now,
        now,
      );
    return this.getHostRowById(input.id)!;
  }

  getHostRowById(id: string): HostRow | undefined {
    return this.db.prepare('SELECT * FROM hosts WHERE id = ?').get(id) as HostRow | undefined;
  }

  getHostRowByTokenHash(tokenHash: string): HostRow | undefined {
    return this.db.prepare('SELECT * FROM hosts WHERE token_hash = ?').get(tokenHash) as HostRow | undefined;
  }

  getHostRowByLocalSlot(localSlot: string): HostRow | undefined {
    return this.db.prepare('SELECT * FROM hosts WHERE local_slot = ?').get(localSlot) as HostRow | undefined;
  }

  listHostRowsForUser(userId: string): HostRow[] {
    return this.db
      .prepare('SELECT * FROM hosts WHERE user_id = ? ORDER BY is_local DESC, created_at ASC')
      .all(userId) as unknown as HostRow[];
  }

  countHostsForUser(userId: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM hosts WHERE user_id = ?').get(userId) as { n: number }).n;
  }

  updateHostCredentials(id: string, tokenHash: string): void {
    this.db.prepare('UPDATE hosts SET token_hash = ? WHERE id = ?').run(tokenHash, id);
  }

  updateHostStatus(id: string, status: 'online' | 'offline'): void {
    const now = nowIso();
    this.db
      .prepare('UPDATE hosts SET status = ?, last_seen_at = COALESCE(?, last_seen_at) WHERE id = ?')
      .run(status, status === 'online' ? now : null, id);
  }

  updateHostIdentity(id: string, input: { name: string; platform: string; arch: string; agentVersion: string }): void {
    this.db
      .prepare('UPDATE hosts SET name = ?, platform = ?, arch = ?, agent_version = ? WHERE id = ?')
      .run(input.name, input.platform, input.arch, input.agentVersion, id);
  }

  updateHostInfo(id: string, info: HostInfo): void {
    this.db
      .prepare('UPDATE hosts SET info_json = ?, platform = ?, arch = ?, agent_version = ? WHERE id = ?')
      .run(JSON.stringify(info), info.platform, info.arch, info.agentVersion, id);
  }

  updateHostPlayit(id: string, playit: PlayitState): void {
    this.db.prepare('UPDATE hosts SET playit_json = ? WHERE id = ?').run(JSON.stringify(playit), id);
  }

  touchHost(id: string): void {
    this.db.prepare('UPDATE hosts SET last_seen_at = ? WHERE id = ?').run(nowIso(), id);
  }

  adoptUnownedLocalHost(userId: string): void {
    this.db.prepare('UPDATE hosts SET user_id = ? WHERE is_local = 1 AND user_id IS NULL').run(userId);
  }

  adoptUnownedLocalHostIfEarliest(user: UserRow): void {
    const earliest = this.getEarliestUser();
    if (earliest && earliest.id === user.id) this.adoptUnownedLocalHost(user.id);
  }

  deleteHostRow(id: string): void {
    this.db.prepare('DELETE FROM hosts WHERE id = ?').run(id);
  }

  // ----- pairing codes -----------------------------------------------------

  deleteExpiredPairingCodes(): void {
    this.db.prepare('DELETE FROM pairing_codes WHERE expires_at <= ? OR used_at IS NOT NULL').run(nowIso());
  }

  createPairingCode(input: { id: string; codeHash: string; userId: string; expiresAt: string }): void {
    this.db
      .prepare('INSERT INTO pairing_codes (id, code_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(input.id, input.codeHash, input.userId, input.expiresAt, nowIso());
  }

  findValidPairingCode(codeHash: string): PairingCodeRow | undefined {
    return this.db
      .prepare('SELECT * FROM pairing_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?')
      .get(codeHash, nowIso()) as PairingCodeRow | undefined;
  }

  consumePairingCode(codeHash: string): PairingCodeRow | undefined {
    const now = nowIso();
    const row = this.db
      .prepare('SELECT * FROM pairing_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?')
      .get(codeHash, now) as PairingCodeRow | undefined;
    if (!row) return undefined;
    this.db.prepare('UPDATE pairing_codes SET used_at = ? WHERE id = ?').run(now, row.id);
    return { ...row, used_at: now };
  }

  // ----- servers -----------------------------------------------------------

  private serverViewSelect(): string {
    return `
      SELECT s.*, h.name AS host_name, h.status AS host_status,
        (SELECT COUNT(*) FROM server_mods m WHERE m.server_id = s.id) AS mod_count
      FROM servers s JOIN hosts h ON h.id = s.host_id
    `;
  }

  createServerRow(input: {
    id: string;
    userId: string;
    hostId: string;
    name: string;
    software: ServerSoftware;
    mcVersion: string;
    paperBuild: number | null;
    channel: string | null;
    versionLabel: string;
    port: number;
    memoryMb: number;
    motd: string;
    maxPlayers: number;
    onlineMode: boolean;
    eulaAccepted: boolean;
    javaMajor: number;
  }): ServerViewRow {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO servers (
          id, user_id, host_id, name, software, mc_version, paper_build, channel, version_label,
          port, memory_mb, motd, max_players, online_mode, eula_accepted, status, install_stage,
          install_progress, install_message, players_max, java_major, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'installing', 'queued', 0, 'Queued for installation', ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.userId,
        input.hostId,
        input.name,
        input.software,
        input.mcVersion,
        input.paperBuild,
        input.channel,
        input.versionLabel,
        input.port,
        input.memoryMb,
        input.motd,
        input.maxPlayers,
        input.onlineMode ? 1 : 0,
        input.eulaAccepted ? 1 : 0,
        input.maxPlayers,
        input.javaMajor,
        now,
        now,
      );
    return this.getServerViewById(input.id)!;
  }

  getServerRow(id: string): ServerRow | undefined {
    return this.db.prepare('SELECT * FROM servers WHERE id = ?').get(id) as ServerRow | undefined;
  }

  getServerViewById(id: string): ServerViewRow | undefined {
    return this.db.prepare(`${this.serverViewSelect()} WHERE s.id = ?`).get(id) as ServerViewRow | undefined;
  }

  listServerViewsForUser(userId: string): ServerViewRow[] {
    return this.db
      .prepare(`${this.serverViewSelect()} WHERE s.user_id = ? ORDER BY s.created_at DESC`)
      .all(userId) as unknown as ServerViewRow[];
  }

  listServerRowsForHost(hostId: string): ServerRow[] {
    return this.db.prepare('SELECT * FROM servers WHERE host_id = ?').all(hostId) as unknown as ServerRow[];
  }

  countServersForUser(userId: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM servers WHERE user_id = ?').get(userId) as { n: number }).n;
  }

  countServersForHost(hostId: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM servers WHERE host_id = ?').get(hostId) as { n: number }).n;
  }

  /**
   * Finds a server on the host that has already claimed `port`, either as its Java/game port
   * or as an enabled Bedrock cross-play port. Pass `excludeServerId` when re-checking a server's
   * own configuration (for example when changing its cross-play port).
   */
  findPortConflict(
    hostId: string,
    port: number,
    options?: { excludeServerId?: string },
  ): { server: ServerRow; kind: 'game' | 'bedrock' } | undefined {
    const rows = this.db
      .prepare(
        'SELECT * FROM servers WHERE host_id = ? AND (port = ? OR (crossplay_enabled = 1 AND bedrock_port = ?))',
      )
      .all(hostId, port, port) as unknown as ServerRow[];
    for (const server of rows) {
      if (options?.excludeServerId && server.id === options.excludeServerId) continue;
      return { server, kind: server.port === port ? 'game' : 'bedrock' };
    }
    return undefined;
  }

  updateInstallState(
    id: string,
    input: { stage: InstallStage; progress: number; message: string; error?: string | null },
  ): void {
    const now = nowIso();
    if (input.stage === 'ready') {
      this.db
        .prepare(
          `UPDATE servers SET status = 'stopped', install_stage = 'ready', install_progress = 100,
             install_message = ?, error = NULL, updated_at = ? WHERE id = ?`,
        )
        .run(input.message, now, id);
    } else if (input.stage === 'error') {
      this.db
        .prepare(
          `UPDATE servers SET status = 'error', install_stage = 'error', install_progress = ?,
             install_message = ?, error = ?, updated_at = ? WHERE id = ?`,
        )
        .run(input.progress, input.message, input.error ?? input.message, now, id);
    } else {
      this.db
        .prepare(
          `UPDATE servers SET status = 'installing', install_stage = ?, install_progress = ?,
             install_message = ?, updated_at = ? WHERE id = ?`,
        )
        .run(input.stage, input.progress, input.message, now, id);
    }
  }

  updateServerStatus(
    id: string,
    input: {
      status: ServerStatus;
      error?: string | null;
      exitCode?: number | null;
      startedAt?: string | null;
    },
  ): void {
    const current = this.getServerRow(id);
    if (!current) return;
    const error = input.error !== undefined ? input.error : input.status === 'error' || input.status === 'stopped' ? null : current.error;
    const exitCode = input.exitCode !== undefined ? input.exitCode : current.exit_code;
    const startedAt = input.startedAt !== undefined ? input.startedAt : input.status === 'stopped' || input.status === 'error' ? null : current.started_at;
    const resetRuntime = input.status === 'stopped' || input.status === 'error';
    this.db
      .prepare(
        `UPDATE servers SET status = ?, error = ?, exit_code = ?, started_at = ?, updated_at = ?,
           cpu_percent = CASE WHEN ? THEN 0 ELSE cpu_percent END,
           memory_bytes = CASE WHEN ? THEN 0 ELSE memory_bytes END,
           players_online = CASE WHEN ? THEN 0 ELSE players_online END,
           player_names_json = CASE WHEN ? THEN '[]' ELSE player_names_json END
         WHERE id = ?`,
      )
      .run(
        input.status,
        error,
        exitCode,
        startedAt,
        nowIso(),
        resetRuntime ? 1 : 0,
        resetRuntime ? 1 : 0,
        resetRuntime ? 1 : 0,
        resetRuntime ? 1 : 0,
        id,
      );
  }

  updateServerStats(id: string, cpuPercent: number, memoryBytes: number): void {
    this.db.prepare('UPDATE servers SET cpu_percent = ?, memory_bytes = ?, updated_at = ? WHERE id = ?').run(
      Math.max(0, cpuPercent),
      Math.max(0, memoryBytes),
      nowIso(),
      id,
    );
  }

  updateServerPlayers(id: string, online: number, max: number, names: string[]): void {
    this.db
      .prepare(
        'UPDATE servers SET players_online = ?, players_max = ?, player_names_json = ?, updated_at = ? WHERE id = ?',
      )
      .run(online, max, JSON.stringify(names), nowIso(), id);
  }

  updateServerConfigure(
    id: string,
    input: { name: string; memoryMb: number; motd: string; maxPlayers: number; onlineMode: boolean },
  ): void {
    this.db
      .prepare(
        `UPDATE servers SET name = ?, memory_mb = ?, motd = ?, max_players = ?, online_mode = ?, updated_at = ? WHERE id = ?`,
      )
      .run(input.name, input.memoryMb, input.motd, input.maxPlayers, input.onlineMode ? 1 : 0, nowIso(), id);
  }

  updateServerCrossplay(id: string, enabled: boolean, bedrockPort: number): void {
    this.db
      .prepare('UPDATE servers SET crossplay_enabled = ?, bedrock_port = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, bedrockPort, nowIso(), id);
  }

  deleteServerRow(id: string): void {
    this.db.prepare('DELETE FROM servers WHERE id = ?').run(id);
  }

  // ----- mods --------------------------------------------------------------

  listModRows(serverId: string): ModRow[] {
    return this.db
      .prepare('SELECT * FROM server_mods WHERE server_id = ? ORDER BY installed_at DESC')
      .all(serverId) as unknown as ModRow[];
  }

  getModRow(serverId: string, modId: string): ModRow | undefined {
    return this.db.prepare('SELECT * FROM server_mods WHERE server_id = ? AND id = ?').get(serverId, modId) as
      | ModRow
      | undefined;
  }

  getModRowByProject(serverId: string, projectId: string): ModRow | undefined {
    return this.db
      .prepare('SELECT * FROM server_mods WHERE server_id = ? AND project_id = ?')
      .get(serverId, projectId) as ModRow | undefined;
  }

  countMods(serverId: string): number {
    return (
      this.db
        .prepare('SELECT COUNT(*) AS n FROM server_mods WHERE server_id = ? AND project_id NOT IN (?, ?)')
        .get(serverId, CROSSPLAY.geyserProjectId, CROSSPLAY.floodgateProjectId) as { n: number }
    ).n;
  }

  deleteModRowsByProject(serverId: string, projectIds: string[]): void {
    const statement = this.db.prepare('DELETE FROM server_mods WHERE server_id = ? AND project_id = ?');
    for (const projectId of projectIds) statement.run(serverId, projectId);
  }

  upsertMod(input: {
    id: string;
    serverId: string;
    projectId: string;
    slug: string;
    title: string;
    description: string;
    iconUrl: string | null;
    versionId: string;
    versionNumber: string;
    fileName: string;
    fileUrl: string;
    sha512: string;
    fileSize: number | null;
    author: string | null;
  }): ModRow {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO server_mods (
          id, server_id, project_id, slug, title, description, icon_url, version_id, version_number,
          file_name, file_url, sha512, file_size, author, installed_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(server_id, project_id) DO UPDATE SET
          slug = excluded.slug, title = excluded.title, description = excluded.description,
          icon_url = excluded.icon_url, version_id = excluded.version_id,
          version_number = excluded.version_number, file_name = excluded.file_name,
          file_url = excluded.file_url, sha512 = excluded.sha512, file_size = excluded.file_size,
          author = excluded.author, updated_at = excluded.updated_at`,
      )
      .run(
        input.id,
        input.serverId,
        input.projectId,
        input.slug,
        input.title,
        input.description,
        input.iconUrl,
        input.versionId,
        input.versionNumber,
        input.fileName,
        input.fileUrl,
        input.sha512,
        input.fileSize,
        input.author,
        now,
        now,
      );
    return this.getModRowByProject(input.serverId, input.projectId)!;
  }

  deleteModRow(id: string): void {
    this.db.prepare('DELETE FROM server_mods WHERE id = ?').run(id);
  }

  // ----- audit -------------------------------------------------------------

  addAudit(userId: string | null, action: string, targetType?: string, targetId?: string, metadata?: unknown): void {
    this.db
      .prepare(
        'INSERT INTO audit_logs (user_id, action, target_type, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(userId, action, targetType ?? null, targetId ?? null, JSON.stringify(metadata ?? {}), nowIso());
  }

  listAudit(userId: string, limit = 40): Array<{
    id: number;
    action: string;
    targetType: string | null;
    targetId: string | null;
    metadata: unknown;
    createdAt: string;
  }> {
    const rows = this.db
      .prepare('SELECT * FROM audit_logs WHERE user_id = ? ORDER BY id DESC LIMIT ?')
      .all(userId, Math.max(1, Math.min(limit, 200))) as unknown as Array<{
      id: number;
      user_id: string;
      action: string;
      target_type: string | null;
      target_id: string | null;
      metadata_json: string;
      created_at: string;
    }>;
    return rows.map((row) => {
      let metadata: unknown = {};
      try {
        metadata = JSON.parse(row.metadata_json);
      } catch {
        metadata = {};
      }
      return {
        id: row.id,
        action: row.action,
        targetType: row.target_type,
        targetId: row.target_id,
        metadata,
        createdAt: row.created_at,
      };
    });
  }
}

// ---------------------------------------------------------------------------
// Serializers
// ---------------------------------------------------------------------------

export function toUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    plan: row.plan,
    createdAt: row.created_at,
  };
}

export function toSessionInfo(row: SessionRow, currentSessionId: string): SessionInfo {
  return {
    id: row.id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastSeenAt: row.last_seen_at,
    userAgent: row.user_agent,
    ip: row.ip,
    current: row.id === currentSessionId,
  };
}

export function toHost(row: HostRow, serverCount: number): Host {
  let info: HostInfo | null = null;
  try {
    const parsed = JSON.parse(row.info_json || '{}');
    if (parsed && typeof parsed === 'object' && parsed.hostname) info = parsed as HostInfo;
  } catch {
    info = null;
  }
  let playit: PlayitState;
  try {
    playit = row.playit_json ? (JSON.parse(row.playit_json) as PlayitState) : defaultPlayitState();
  } catch {
    playit = defaultPlayitState();
  }
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    platform: row.platform,
    arch: row.arch,
    agentVersion: row.agent_version,
    isLocal: row.is_local === 1,
    status: row.status,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
    pairedAt: row.paired_at,
    info,
    playit,
    serverCount,
  };
}

export function toServer(row: ServerViewRow): Server {
  const online = row.host_status === 'online';
  let playerNames: string[] = [];
  try {
    const parsed = JSON.parse(row.player_names_json || '[]');
    if (Array.isArray(parsed)) playerNames = parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    playerNames = [];
  }
  return {
    id: row.id,
    hostId: row.host_id,
    hostName: row.host_name,
    hostOnline: online,
    name: row.name,
    software: row.software,
    game: gameForSoftware(row.software),
    mcVersion: row.mc_version,
    paperBuild: row.paper_build,
    channel: row.channel,
    versionLabel: row.version_label,
    port: row.port,
    memoryMb: row.memory_mb,
    motd: row.motd,
    maxPlayers: row.max_players,
    onlineMode: row.online_mode === 1,
    eulaAccepted: row.eula_accepted === 1,
    crossplayEnabled: row.crossplay_enabled === 1,
    bedrockPort: row.bedrock_port || 19142,
    status: online ? row.status : 'offline',
    installStage: row.install_stage,
    installProgress: row.install_progress,
    installMessage: row.install_message,
    error: row.error,
    exitCode: row.exit_code,
    startedAt: row.started_at,
    cpuPercent: online ? row.cpu_percent : 0,
    memoryBytes: online ? row.memory_bytes : 0,
    playersOnline: online ? row.players_online : 0,
    playersMax: row.players_max,
    playerNames: online ? playerNames : [],
    javaMajor: row.java_major,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    modCount: row.mod_count ?? 0,
  };
}

export function toInstalledMod(row: ModRow): InstalledMod {
  return {
    id: row.id,
    serverId: row.server_id,
    projectId: row.project_id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    iconUrl: row.icon_url,
    versionId: row.version_id,
    versionNumber: row.version_number,
    fileName: row.file_name,
    author: row.author,
    fileSize: row.file_size,
    installedAt: row.installed_at,
    updatedAt: row.updated_at,
  };
}

export function buildMe(store: Store, userRow: UserRow): MeResponse {
  const user = toUser(userRow);
  const plan = getPlan(user.plan);
  const usage: Usage = {
    hosts: store.countHostsForUser(user.id),
    servers: store.countServersForUser(user.id),
  };
  return {
    user,
    limits: plan.limits,
    usage,
    billingEnabled: false,
  };
}

export type { ServerLogEntry };
