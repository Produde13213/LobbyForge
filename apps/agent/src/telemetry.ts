import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';

export interface ProcessSample {
  cpuPercent: number;
  memoryBytes: number;
}

interface CpuMark {
  cpuSeconds: number;
  sampledAt: number;
}

function execFileText(file: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });
}

/**
 * Samples CPU and resident memory for arbitrary PIDs without native modules.
 * CPU percent is relative to one core (a process using two full cores reads 200%).
 */
export class ProcessSampler {
  private marks = new Map<number, CpuMark>();

  async sample(pids: number[]): Promise<Map<number, ProcessSample>> {
    const unique = Array.from(new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0)));
    for (const pid of this.marks.keys()) {
      if (!unique.includes(pid)) this.marks.delete(pid);
    }
    const now = Date.now();
    const raw = new Map<number, { cpuSeconds: number; memoryBytes: number }>();
    if (unique.length === 0) return new Map();

    try {
      if (process.platform === 'win32') {
        const filter = unique.map((pid) => `ProcessId=${pid}`).join(' OR ');
        const script = `Get-CimInstance Win32_Process -Filter "${filter}" | Select-Object ProcessId,WorkingSetSize,KernelModeTime,UserModeTime | ConvertTo-Json -Compress`;
        const text = await execFileText(
          'powershell.exe',
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
          8000,
        );
        const trimmed = text.trim();
        if (trimmed) {
          const parsed = JSON.parse(trimmed) as
            | { ProcessId: number; WorkingSetSize: number; KernelModeTime: number; UserModeTime: number }
            | Array<{ ProcessId: number; WorkingSetSize: number; KernelModeTime: number; UserModeTime: number }>;
          const list = Array.isArray(parsed) ? parsed : [parsed];
          for (const item of list) {
            const pid = Number(item.ProcessId);
            if (!Number.isFinite(pid)) continue;
            raw.set(pid, {
              cpuSeconds: (Number(item.KernelModeTime ?? 0) + Number(item.UserModeTime ?? 0)) / 10_000_000,
              memoryBytes: Number(item.WorkingSetSize ?? 0),
            });
          }
        }
      } else if (process.platform === 'linux') {
        const pageSize = 4096;
        for (const pid of unique) {
          try {
            const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8');
            const closeParen = stat.lastIndexOf(')');
            if (closeParen < 0) continue;
            const rest = stat.slice(closeParen + 2).trim().split(/\s+/);
            const utime = Number(rest[11] ?? 0);
            const stime = Number(rest[12] ?? 0);
            const rssPages = Number(rest[21] ?? 0);
            raw.set(pid, { cpuSeconds: (utime + stime) / 100, memoryBytes: rssPages * pageSize });
          } catch {
            /* process exited */
          }
        }
      } else {
        const text = await execFileText('ps', ['-o', 'pid=,time=,rss=', '-p', unique.join(',')], 5000);
        for (const line of text.split(/\r?\n/)) {
          const match = line.trim().match(/^(\d+)\s+(\S+)\s+(\d+)$/);
          if (!match) continue;
          const pid = Number(match[1]);
          const time = match[2]!;
          const parts = time.split(':').map(Number);
          let seconds = 0;
          if (parts.length === 3) seconds = parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
          else if (parts.length === 2) seconds = parts[0]! * 60 + parts[1]!;
          else seconds = parts[0] ?? 0;
          raw.set(pid, { cpuSeconds: seconds, memoryBytes: Number(match[3]) * 1024 });
        }
      }
    } catch {
      return new Map();
    }

    const result = new Map<number, ProcessSample>();
    for (const [pid, value] of raw) {
      const previous = this.marks.get(pid);
      let cpuPercent = 0;
      if (previous) {
        const wallSeconds = Math.max(0.05, (now - previous.sampledAt) / 1000);
        const cpuDelta = Math.max(0, value.cpuSeconds - previous.cpuSeconds);
        cpuPercent = (cpuDelta / wallSeconds) * 100;
      }
      this.marks.set(pid, { cpuSeconds: value.cpuSeconds, sampledAt: now });
      result.set(pid, { cpuPercent: Math.round(cpuPercent * 10) / 10, memoryBytes: value.memoryBytes });
    }
    return result;
  }
}
