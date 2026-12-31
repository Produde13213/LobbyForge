import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { config } from './config.ts';

// ---------------------------------------------------------------------------
// Random tokens, hashes and pairing codes
// ---------------------------------------------------------------------------

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export const SESSION_COOKIE = 'lf_session';

const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generatePairingCode(): string {
  const bytes = crypto.randomBytes(10);
  let raw = '';
  for (let index = 0; index < 10; index += 1) {
    raw += PAIRING_ALPHABET[bytes[index]! % PAIRING_ALPHABET.length];
  }
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}

export function normalizePairingCode(value: string): string {
  const raw = value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (raw.length !== 10) return '';
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}

// ---------------------------------------------------------------------------
// Password hashing (scrypt, Node built-in, no native dependency)
// ---------------------------------------------------------------------------

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 160 * 1024 * 1024;

function scryptAsync(password: string, salt: Buffer, keylen: number, options: crypto.ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password.normalize('NFKC'), salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$N=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    const parts = stored.split('$');
    if (parts.length !== 4 || parts[0] !== 'scrypt') return false;
    const params = Object.fromEntries(
      parts[1]!.split(',').map((pair) => {
        const [key, value] = pair.split('=');
        return [key, Number(value)];
      }),
    );
    if (params.N !== SCRYPT_N || params.r !== SCRYPT_R || params.p !== SCRYPT_P) return false;
    const salt = Buffer.from(parts[2]!, 'base64');
    const expected = Buffer.from(parts[3]!, 'base64');
    if (expected.length !== SCRYPT_KEYLEN) return false;
    const actual = await scryptAsync(password.normalize('NFKC'), salt, expected.length, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      maxmem: SCRYPT_MAXMEM,
    });
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/**
 * A small dummy hash used to keep failed-login timing similar for unknown emails.
 */
let dummyHashPromise: Promise<string> | null = null;
export function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) dummyHashPromise = hashPassword(randomToken(24));
  return dummyHashPromise;
}

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

export function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(value);
    } catch {
      result[key] = value;
    }
  }
  return result;
}

function isSecureRequest(req: Request): boolean {
  if (config.cookieSecureEnv !== null) return config.cookieSecureEnv;
  return req.secure;
}

export function setSessionCookie(req: Request, res: Response, token: string, expiresAt: Date): void {
  const secure = isSecureRequest(req);
  const sameSite = config.cookieSameSite === 'None' ? 'None' : config.cookieSameSite;
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `SameSite=${sameSite}`,
    `Expires=${expiresAt.toUTCString()}`,
    `Max-Age=${Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000))}`,
  ];
  if (secure || sameSite === 'None') parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const secure = isSecureRequest(req);
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    `SameSite=${config.cookieSameSite}`,
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'Max-Age=0',
  ];
  if (secure || config.cookieSameSite === 'None') parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

// ---------------------------------------------------------------------------
// Origins / CORS / CSRF
// ---------------------------------------------------------------------------

export function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/$/, '');
}

export function requestOrigin(req: Request): string {
  const host = req.headers['x-forwarded-host'] ?? req.headers.host ?? `localhost:${config.port}`;
  const hostValue = Array.isArray(host) ? host[0]! : host;
  const forwardedProto = req.headers['x-forwarded-proto'];
  const proto = (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto) ?? req.protocol ?? 'http';
  return `${String(proto).split(',')[0]!.trim()}://${hostValue.split(',')[0]!.trim()}`;
}

export function isOriginAllowed(origin: string | undefined, req: Request): boolean {
  if (!origin) return true;
  const normalized = normalizeOrigin(origin);
  if (config.allowedOrigins.includes(normalized)) return true;
  if (normalizeOrigin(requestOrigin(req)) === normalized) return true;
  return false;
}

export function corsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin, req)) {
    res.setHeader('Access-Control-Allow-Origin', normalizeOrigin(origin));
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
}

export function csrfMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  const origin = req.headers.origin;
  if (origin && !isOriginAllowed(origin, req)) {
    res.status(403).json({ error: { code: 'FORBIDDEN_ORIGIN', message: 'Request origin is not allowed.' } });
    return;
  }
  next();
}

// ---------------------------------------------------------------------------
// Rate limiting (in-memory sliding window; single-instance API)
// ---------------------------------------------------------------------------

interface Bucket {
  hits: number[];
}

const buckets = new Map<string, Bucket>();
let lastSweep = 0;

export function rateLimitHit(key: string, limit: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  if (now - lastSweep > 60_000) {
    lastSweep = now;
    for (const [bucketKey, bucket] of buckets) {
      const fresh = bucket.hits.filter((time) => now - time < windowMs);
      if (fresh.length === 0) buckets.delete(bucketKey);
      else bucket.hits = fresh;
    }
  }
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = { hits: [] };
    buckets.set(key, bucket);
  }
  bucket.hits = bucket.hits.filter((time) => now - time < windowMs);
  if (bucket.hits.length >= limit) {
    const oldest = bucket.hits[0] ?? now;
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)) };
  }
  bucket.hits.push(now);
  return { allowed: true, retryAfterSec: 0 };
}

export function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

export function safeEqualText(a: string, b: string): boolean {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);
  if (bufferA.length !== bufferB.length) return false;
  return crypto.timingSafeEqual(bufferA, bufferB);
}
