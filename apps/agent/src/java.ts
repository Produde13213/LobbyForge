import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { JavaInfo } from '@lobbyforge/shared';

export interface JavaRuntime {
  info: JavaInfo;
  executable: string;
}

let cached: { runtime: JavaRuntime; expiresAt: number } | null = null;

function exeName(): string {
  return process.platform === 'win32' ? 'java.exe' : 'java';
}

export function resolveJavaExecutable(): string {
  const override = process.env.LOBBYFORGE_JAVA_PATH;
  if (override && fs.existsSync(override)) return override;
  for (const homeVar of ['LOBBYFORGE_JAVA_HOME', 'JAVA_HOME']) {
    const home = process.env[homeVar];
    if (!home) continue;
    const candidate = path.join(home, 'bin', exeName());
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'java';
}

function runJavaVersion(executable: string): Promise<{ version: string; major: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['-version'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Java version check timed out.'));
    }, 6000);
    const collect = (chunk: Buffer) => {
      output += chunk.toString('utf8');
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !output) {
        reject(new Error('Java did not report a version.'));
        return;
      }
      const match = output.match(/version "([^"]+)"/);
      if (!match) {
        reject(new Error('Could not parse the Java version.'));
        return;
      }
      const version = match[1]!;
      let major: number;
      if (version.startsWith('1.')) {
        major = Number(version.split('.')[1]);
      } else {
        major = Number.parseInt(version.split(/[.+-]/)[0] ?? '', 10);
      }
      if (!Number.isFinite(major)) {
        reject(new Error('Could not parse the Java major version.'));
        return;
      }
      resolve({ version, major });
    });
  });
}

export async function getJavaRuntime(force = false): Promise<JavaRuntime> {
  if (!force && cached && cached.expiresAt > Date.now()) return cached.runtime;
  const executable = resolveJavaExecutable();
  try {
    const { version, major } = await runJavaVersion(executable);
    const runtime: JavaRuntime = {
      executable,
      info: { available: true, version, major, path: executable, error: null },
    };
    cached = { runtime, expiresAt: Date.now() + 30_000 };
    return runtime;
  } catch (error) {
    const message = (error as Error).message || 'Java was not found on PATH.';
    const runtime: JavaRuntime = {
      executable,
      info: {
        available: false,
        version: null,
        major: null,
        path: executable,
        error:
          error && (error as NodeJS.ErrnoException).code === 'ENOENT'
            ? 'Java was not found. Install Java 21 or newer (Eclipse Temurin recommended) and restart the agent.'
            : message,
      },
    };
    cached = { runtime, expiresAt: Date.now() + 10_000 };
    return runtime;
  }
}
