import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export interface StoredCredential {
  hostId: string;
  credential: string;
}

function isWindows(): boolean {
  return process.platform === 'win32';
}

function runPowerShell(script: string, input: string, timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    );
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('DPAPI helper timed out.'));
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`DPAPI helper failed (${code}): ${stderr.trim().slice(0, 200)}`));
    });
    child.stdin.end(input, 'utf8');
  });
}

const DPAPI_PROTECT = [
  'Add-Type -AssemblyName System.Security',
  "$raw = [Console]::In.ReadToEnd().Trim()",
  '$bytes = [Convert]::FromBase64String($raw)',
  "$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser",
  '$out = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope)',
  '[Console]::Out.Write([Convert]::ToBase64String($out))',
].join('; ');

const DPAPI_UNPROTECT = [
  'Add-Type -AssemblyName System.Security',
  "$raw = [Console]::In.ReadToEnd().Trim()",
  '$bytes = [Convert]::FromBase64String($raw)',
  "$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser",
  '$out = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, $scope)',
  '[Console]::Out.Write([Convert]::ToBase64String($out))',
].join('; ');

interface CredentialFile {
  version: 1;
  protection: 'dpapi' | 'file-permissions' | 'plaintext-fallback';
  hostId: string;
  payload: string;
}

/**
 * Stores the long-lived host credential. On Windows it is encrypted with
 * DPAPI (CurrentUser scope) so another user account cannot read it. On
 * Unix-like systems it is written with mode 0600.
 */
export async function saveCredential(dataDir: string, stored: StoredCredential): Promise<void> {
  const filePath = path.join(dataDir, 'host-credential.json');
  fs.mkdirSync(dataDir, { recursive: true });
  if (isWindows()) {
    try {
      const combined = JSON.stringify(stored);
      const protectedB64 = await runPowerShell(DPAPI_PROTECT, Buffer.from(combined, 'utf8').toString('base64'));
      const file: CredentialFile = { version: 1, protection: 'dpapi', hostId: stored.hostId, payload: protectedB64 };
      fs.writeFileSync(filePath, JSON.stringify(file), { mode: 0o600 });
      return;
    } catch (error) {
      console.warn(`[agent] DPAPI encryption failed (${(error as Error).message}); refusing to store the host credential in plaintext.`);
      throw error;
    }
  }
  const file: CredentialFile = {
    version: 1,
    protection: 'file-permissions',
    hostId: stored.hostId,
    payload: Buffer.from(JSON.stringify(stored), 'utf8').toString('base64'),
  };
  fs.writeFileSync(filePath, JSON.stringify(file), { mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    /* best effort */
  }
}

export async function loadCredential(dataDir: string): Promise<StoredCredential | null> {
  const filePath = path.join(dataDir, 'host-credential.json');
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as CredentialFile;
    if (parsed.version !== 1 || typeof parsed.hostId !== 'string' || typeof parsed.payload !== 'string') return null;
    if (parsed.protection === 'dpapi') {
      const plainB64 = await runPowerShell(DPAPI_UNPROTECT, parsed.payload);
      const plain = Buffer.from(plainB64, 'base64').toString('utf8');
      const stored = JSON.parse(plain) as StoredCredential;
      if (typeof stored.credential !== 'string' || typeof stored.hostId !== 'string') return null;
      return stored;
    }
    if (parsed.protection === 'file-permissions' || parsed.protection === 'plaintext-fallback') {
      const plain = Buffer.from(parsed.payload, 'base64').toString('utf8');
      const stored = JSON.parse(plain) as StoredCredential;
      if (typeof stored.credential !== 'string' || typeof stored.hostId !== 'string') return null;
      return stored;
    }
    return null;
  } catch {
    return null;
  }
}

export function deleteCredential(dataDir: string): void {
  const filePath = path.join(dataDir, 'host-credential.json');
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    /* ignore */
  }
}

export function randomCredential(): string {
  return crypto.randomBytes(32).toString('base64url');
}
