export type PlanId = 'free' | 'pro' | 'team';
export type UserRole = 'user' | 'admin';
export type ServerSoftware = 'paper' | 'vanilla' | 'bedrock' | 'terraria' | 'openttd' | 'mindustry';
export type GameId = 'minecraft-java' | 'minecraft-bedrock' | 'terraria' | 'openttd' | 'mindustry';

export interface GameDefinition {
  id: GameId;
  name: string;
  tagline: string;
  glyph: string;
  defaultSoftware: ServerSoftware;
  defaultPort: number;
  defaultMaxPlayers: number;
  /** True when the game runs one of the supported Minecraft Java server JARs. */
  minecraftJava: boolean;
  minecraft: boolean;
  usesJava: boolean;
  supportsPlugins: boolean;
  supportsCrossplay: boolean;
  supportsOnlineMode: boolean;
}

export const GAMES: Record<GameId, GameDefinition> = {
  'minecraft-java': {
    id: 'minecraft-java',
    name: 'Minecraft Java',
    tagline: 'Paper or Vanilla servers with optional plugins and Bedrock cross-play.',
    glyph: 'P',
    defaultSoftware: 'paper',
    defaultPort: 25565,
    defaultMaxPlayers: 20,
    minecraftJava: true,
    minecraft: true,
    usesJava: true,
    supportsPlugins: true,
    supportsCrossplay: true,
    supportsOnlineMode: true,
  },
  'minecraft-bedrock': {
    id: 'minecraft-bedrock',
    name: 'Minecraft Bedrock',
    tagline: 'Mojang’s official Bedrock Dedicated Server for phone, console and Windows players.',
    glyph: 'B',
    defaultSoftware: 'bedrock',
    defaultPort: 19132,
    defaultMaxPlayers: 10,
    minecraftJava: false,
    minecraft: true,
    usesJava: false,
    supportsPlugins: false,
    supportsCrossplay: false,
    supportsOnlineMode: true,
  },
  terraria: {
    id: 'terraria',
    name: 'Terraria',
    tagline: 'The official Terraria dedicated server for up to 200 players.',
    glyph: 'T',
    defaultSoftware: 'terraria',
    defaultPort: 7777,
    defaultMaxPlayers: 8,
    minecraftJava: false,
    minecraft: false,
    usesJava: false,
    supportsPlugins: false,
    supportsCrossplay: false,
    supportsOnlineMode: false,
  },
  openttd: {
    id: 'openttd',
    name: 'OpenTTD',
    tagline: 'A dedicated OpenTTD transport tycoon server with OpenGFX bundled.',
    glyph: 'O',
    defaultSoftware: 'openttd',
    defaultPort: 3979,
    defaultMaxPlayers: 8,
    minecraftJava: false,
    minecraft: false,
    usesJava: false,
    supportsPlugins: false,
    supportsCrossplay: false,
    supportsOnlineMode: false,
  },
  mindustry: {
    id: 'mindustry',
    name: 'Mindustry',
    tagline: 'The official Mindustry dedicated server JAR for co-op and PvP.',
    glyph: 'M',
    defaultSoftware: 'mindustry',
    defaultPort: 6567,
    defaultMaxPlayers: 12,
    minecraftJava: false,
    minecraft: false,
    usesJava: true,
    supportsPlugins: false,
    supportsCrossplay: false,
    supportsOnlineMode: false,
  },
};

export const GAME_LIST: GameDefinition[] = Object.values(GAMES);

export function gameForSoftware(software: ServerSoftware | string | null | undefined): GameId {
  switch (software) {
    case 'bedrock':
      return 'minecraft-bedrock';
    case 'terraria':
      return 'terraria';
    case 'openttd':
      return 'openttd';
    case 'mindustry':
      return 'mindustry';
    default:
      return 'minecraft-java';
  }
}

export function gameForSoftwareSafe(software: ServerSoftware | string | null | undefined): GameDefinition {
  return GAMES[gameForSoftware(software)];
}

export function softwareLabel(software: ServerSoftware | string | null | undefined): string {
  switch (software) {
    case 'paper':
      return 'Paper';
    case 'vanilla':
      return 'Vanilla';
    case 'bedrock':
      return 'Bedrock';
    case 'terraria':
      return 'Terraria';
    case 'openttd':
      return 'OpenTTD';
    case 'mindustry':
      return 'Mindustry';
    default:
      return 'Paper';
  }
}
export type ServerStatus =
  | 'installing'
  | 'stopped'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'error'
  | 'offline';
export type InstallStage =
  | 'queued'
  | 'downloading'
  | 'verifying'
  | 'configuring'
  | 'ready'
  | 'error';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  plan: PlanId;
  createdAt: string;
}

export interface SessionInfo {
  id: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
  userAgent: string | null;
  ip: string | null;
  current: boolean;
}

export interface AccountLimits {
  hosts: number;
  servers: number;
  maxMemoryMb: number;
  pluginsPerServer: number;
  minMemoryMb: number;
}

export interface Usage {
  hosts: number;
  servers: number;
}

export interface MeResponse {
  user: User | null;
  limits?: AccountLimits;
  usage?: Usage;
  billingEnabled: boolean;
}

export interface JavaInfo {
  available: boolean;
  version: string | null;
  major: number | null;
  path: string | null;
  error?: string | null;
}

export interface HostInfo {
  hostname: string;
  platform: string;
  arch: string;
  agentVersion: string;
  osRelease?: string;
  java: JavaInfo;
  cpuCount?: number;
  totalMemoryBytes?: number;
  agentDataDir?: string;
}

export interface PlayitNotice {
  priority: string;
  message: string;
  resolveLink?: string | null;
}

export interface PlayitPendingTunnel {
  id: string;
  statusMsg: string;
}

export interface PlayitTunnel {
  id: string;
  displayAddress: string;
  destination: string;
  isDisabled: boolean;
  disabledReason?: string | null;
  certificate?: unknown;
}

export type PlayitStatus =
  | 'not_installed'
  | 'stopped'
  | 'starting'
  | 'waiting_for_secret'
  | 'claiming'
  | 'running'
  | 'stopping'
  | 'error';

export interface PlayitState {
  status: PlayitStatus;
  installed: boolean;
  version: string | null;
  binaryVersion: string | null;
  phase: string | null;
  message: string | null;
  claimUrl: string | null;
  claimStatus: 'idle' | 'waiting' | 'approved' | 'error';
  claimError: string | null;
  claimExpiresAt: string | null;
  tunnels: PlayitTunnel[];
  pendingTunnels: PlayitPendingTunnel[];
  notices: PlayitNotice[];
  accountStatus: string | null;
  loginLink: string | null;
  agentId: string | null;
  bytesIn: number;
  bytesOut: number;
  activeTcp: number;
  activeUdp: number;
  updatedAt: string;
}

export interface Host {
  id: string;
  userId: string | null;
  name: string;
  platform: string | null;
  arch: string | null;
  agentVersion: string | null;
  isLocal: boolean;
  status: 'online' | 'offline';
  lastSeenAt: string | null;
  createdAt: string;
  pairedAt: string | null;
  info: HostInfo | null;
  playit: PlayitState;
  serverCount: number;
}

export interface Server {
  id: string;
  hostId: string;
  hostName: string;
  hostOnline: boolean;
  name: string;
  software: ServerSoftware;
  game: GameId;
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
  crossplayEnabled: boolean;
  bedrockPort: number;
  status: ServerStatus;
  installStage: InstallStage | null;
  installProgress: number;
  installMessage: string | null;
  error: string | null;
  exitCode: number | null;
  startedAt: string | null;
  cpuPercent: number;
  memoryBytes: number;
  playersOnline: number;
  playersMax: number;
  playerNames: string[];
  javaMajor: number;
  createdAt: string;
  updatedAt: string;
  modCount?: number;
}

export interface ServerLogEntry {
  ts: string;
  stream: 'stdout' | 'stderr' | 'system';
  line: string;
}

export interface ArtifactExtra {
  url: string;
  fileName: string;
  hashAlgorithm: 'sha256' | 'sha1' | 'none';
  hash: string | null;
  size: number | null;
  maxBytes: number;
  /** Directory (relative to the server folder) the archive contents are extracted into. */
  extractTo: string;
}

export interface ArtifactDescriptor {
  url: string;
  fileName: string;
  hashAlgorithm: 'sha256' | 'sha1' | 'sha512' | 'none';
  hash: string | null;
  size: number | null;
  versionLabel: string;
  /** Game version string stored with the server (Minecraft version, Bedrock version, etc.). */
  mcVersion: string;
  javaMajor: number;
  channel: string | null;
  paperBuild: number | null;
  source: ServerSoftware;
  extras?: ArtifactExtra[];
}

export interface GameCatalogEntry {
  game: GameId;
  software: ServerSoftware;
  name: string;
  available: boolean;
  version: string | null;
  versionLabel: string | null;
  note: string | null;
}

export interface CatalogBuild {
  build: number;
  channel: string;
  time: string | null;
}

export interface CatalogVersion {
  id: string;
  type: string;
  releasedAt: string;
  vanilla: {
    available: boolean;
    javaMajor: number | null;
    size: number | null;
  };
  paper: {
    available: boolean;
    stable: CatalogBuild | null;
    latest: CatalogBuild | null;
  };
}

export interface CatalogResponse {
  fetchedAt: string;
  latestVanilla: string | null;
  latestPaperStable: string | null;
  versions: CatalogVersion[];
}

export interface PaperBuildsResponse {
  version: string;
  latest: CatalogBuild | null;
  stable: CatalogBuild | null;
  builds: CatalogBuild[];
}

export interface ServerDescriptor {
  id: string;
  name: string;
  software: ServerSoftware;
  mcVersion: string;
  versionLabel: string;
  port: number;
  memoryMb: number;
  motd: string;
  maxPlayers: number;
  onlineMode: boolean;
  eulaAccepted: boolean;
  javaMajor: number;
}

export interface ServerCreatePayload extends ServerDescriptor {
  artifact: ArtifactDescriptor;
}

export type ServerCreateDescriptor = ServerCreatePayload;

export interface InstalledMod {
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
  author: string | null;
  fileSize: number | null;
  installedAt: string;
  updatedAt: string;
  updateAvailable?: boolean;
  latestVersionId?: string | null;
  latestVersionNumber?: string | null;
}

export interface ModSearchHit {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  iconUrl: string | null;
  author: string;
  downloads: number;
  follows: number;
  categories: string[];
  versions: string[];
  dateModified: string | null;
}

export interface ModSearchResponse {
  hits: ModSearchHit[];
  offset: number;
  limit: number;
  totalHits: number;
  gameVersion: string;
}

export interface InstalledModsResponse {
  eligible: boolean;
  reason: string | null;
  loader: string | null;
  gameVersion: string;
  mods: InstalledMod[];
  limit: number;
}

// ---------------------------------------------------------------------------
// Agent wire protocol (API <-> host agent)
// ---------------------------------------------------------------------------

export interface ServerRuntimeSnapshot {
  serverId: string;
  status: ServerStatus;
  error: string | null;
  startedAt: string | null;
  playersOnline: number;
  playersMax: number;
  playerNames: string[];
  stats?: {
    cpuPercent: number;
    memoryBytes: number;
    sampledAt: string;
  } | null;
}

export type AgentEventName =
  | 'host.hello'
  | 'host.playit'
  | 'server.install'
  | 'server.status'
  | 'server.log'
  | 'server.stats'
  | 'server.players';

export interface AgentEventMap {
  'host.hello': {
    info: HostInfo;
    runtime: ServerRuntimeSnapshot[];
  };
  'host.playit': PlayitState;
  'server.install': {
    serverId: string;
    stage: InstallStage;
    progress: number;
    message: string;
    error?: string | null;
  };
  'server.status': {
    serverId: string;
    status: Exclude<ServerStatus, 'offline' | 'installing'>;
    error?: string | null;
    exitCode?: number | null;
    startedAt?: string | null;
  };
  'server.log': {
    serverId: string;
    entry: ServerLogEntry;
  };
  'server.stats': {
    serverId: string;
    cpuPercent: number;
    memoryBytes: number;
    sampledAt: string;
  };
  'server.players': {
    serverId: string;
    online: number;
    max: number;
    names: string[];
  };
}

export interface AgentEventMessage<K extends AgentEventName = AgentEventName> {
  type: 'event';
  event: K;
  payload: AgentEventMap[K];
}

export interface AgentRequestMessage {
  type: 'req';
  id: string;
  op: string;
  payload: unknown;
}

export interface AgentResponseMessage {
  type: 'res';
  id: string;
  ok: boolean;
  data?: unknown;
  error?: { code: string; message: string };
}

export interface AgentWelcomeMessage {
  type: 'welcome';
  hostId: string;
  hostName: string;
}

export type AgentToApiMessage = AgentEventMessage | AgentResponseMessage;
export type ApiToAgentMessage = AgentRequestMessage | AgentWelcomeMessage;

export interface ModInstallPayload {
  serverId: string;
  fileName: string;
  previousFileName?: string | null;
  url: string;
  sha512: string;
  fileSize: number | null;
  maxBytes: number;
}

export interface ServerConfigurePayload {
  serverId: string;
  name: string;
  memoryMb: number;
  motd: string;
  maxPlayers: number;
  onlineMode: boolean;
}

export interface CrossplayArtifact {
  url: string;
  fileName: string;
  hashAlgorithm: 'sha256' | 'sha512';
  hash: string;
  versionLabel: string;
  maxBytes: number;
}

export interface CrossplayEnablePayload {
  serverId: string;
  bedrockPort: number;
  remotePort: number;
  geyser: CrossplayArtifact;
  floodgate: CrossplayArtifact;
  /** Installed when the server software predates the Java version Geyser connects as. */
  viaVersion?: CrossplayArtifact | null;
}

export const CROSSPLAY = {
  geyserProjectId: 'wKkoqHrH',
  floodgateProjectId: 'bWrNNfkb',
  viaVersionProjectId: 'P1OZGk5p',
  geyserFileName: 'Geyser-Spigot.jar',
  floodgateFileName: 'floodgate-spigot.jar',
  defaultBedrockPort: 19142,
  geyserConfigPath: 'Geyser-Spigot/config.yml',
  geyserApiUrl: 'https://download.geysermc.org/v2',
  docsUrl: 'https://geysermc.org/wiki/geyser/setup/',
  /** Newest Java protocol version this Geyser build joins as; older servers need ViaVersion. */
  geyserJavaTarget: '26.4.1',
} as const;

export function isCrossplayProject(projectId: string): boolean {
  return projectId === CROSSPLAY.geyserProjectId || projectId === CROSSPLAY.floodgateProjectId;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export interface UpdateStatus {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  autoUpdate: boolean;
  phase: 'idle' | 'checking' | 'updating' | 'error';
  lastCheckedAt: string | null;
  error: string | null;
  releaseUrl: string | null;
  notes: string | null;
}

export const MCTOOLS = {
  eulaUrl: 'https://aka.ms/MinecraftEULA',
  playitDownloadUrl: 'https://playit.gg/download',
  playitTunnelsUrl: 'https://playit.gg/account/tunnels',
  playitAccountUrl: 'https://playit.gg/account',
  modrinthUrl: 'https://modrinth.com',
  modrinthDocsUrl: 'https://docs.modrinth.com/api/',
  paperDocsUrl: 'https://docs.papermc.io/',
  javaDownloadUrl: 'https://adoptium.net/temurin/releases/',
  mojangEulaNotice:
    'By starting a Minecraft server you confirm that you accept the Minecraft EULA and that you have the rights to run and distribute content on your server.',
} as const;
