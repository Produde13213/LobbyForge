import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const thisDir = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(thisDir, '../../..');

function readVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')) as { version?: string };
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function parseOrigins(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((value) => value.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

const isProduction = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '127.0.0.1';
const dataDir = path.resolve(process.env.LOBBYFORGE_DATA_DIR ?? path.join(ROOT_DIR, 'data'));
const appOrigins = parseOrigins(process.env.APP_ORIGIN);
if (!isProduction) {
  appOrigins.push('http://localhost:5173', 'http://127.0.0.1:5173');
}

export const config = {
  isProduction,
  port,
  host,
  dataDir,
  dbPath: path.join(dataDir, 'lobbyforge.db'),
  webDist: path.join(ROOT_DIR, 'apps', 'web', 'dist'),
  agentEntry: process.env.LOBBYFORGE_AGENT_ENTRY ?? path.join(ROOT_DIR, 'apps', 'agent', 'dist', 'lobbyforge-agent.mjs'),
  embedAgent: process.env.LOBBYFORGE_EMBED_AGENT !== '0',
  localBootstrapSecret:
    process.env.LOBBYFORGE_LOCAL_BOOTSTRAP_SECRET ?? crypto.randomBytes(32).toString('base64url'),
  localAgentDataDir:
    process.env.LOBBYFORGE_AGENT_DATA_DIR ?? path.join(dataDir, 'agent'),
  trustProxy: process.env.TRUST_PROXY === '1',
  allowedOrigins: Array.from(new Set(appOrigins)),
  publicUrl: process.env.PUBLIC_URL?.replace(/\/$/, '') ?? null,
  contact: process.env.LOBBYFORGE_CONTACT ?? 'https://github.com/Produde13213/LobbyForge',
  updateEnabled: process.env.LOBBYFORGE_UPDATE_ENABLED !== '0',
  autoUpdate: process.env.LOBBYFORGE_AUTO_UPDATE !== '0',
  updateRepo: process.env.LOBBYFORGE_UPDATE_REPO ?? 'Produde13213/LobbyForge',
  updateBranch: process.env.LOBBYFORGE_UPDATE_BRANCH ?? 'main',
  updateIntervalMinutes: Math.max(1, Number(process.env.LOBBYFORGE_UPDATE_INTERVAL_MINUTES ?? 30) || 30),
  githubToken: process.env.LOBBYFORGE_UPDATE_TOKEN ?? '',
  cookieSameSite: (process.env.COOKIE_SAMESITE ?? 'Lax') as 'Lax' | 'Strict' | 'None',
  cookieSecureEnv: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : null,
  sessionTtlDays: 30,
  pairingTtlMinutes: 10,
  version: readVersion(),
} as const;

export function userAgent(): string {
  return `LobbyForge/${config.version} (+${config.contact})`;
}
