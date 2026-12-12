/** Running process image names via tasklist.exe (fixed arguments, read-only). */
import { execFile } from 'node:child_process';

export function parseTasklist(csv: string): string[] {
  const names = new Set<string>();
  for (const line of csv.split(/\r?\n/)) {
    const m = /^"([^"]+)"/.exec(line.trim());
    if (m) names.add(m[1]!);
  }
  return [...names];
}

export function listProcesses(): Promise<string[]> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile('tasklist.exe', ['/fo', 'csv', '/nh'], { windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024 }, (err, out) =>
      resolve(err ? [] : parseTasklist(String(out))),
    );
  });
}

/** Name and process id of every running process (tasklist CSV: "name","pid",...). */
export function parseTasklistPids(csv: string): { name: string; pid: number }[] {
  const out: { name: string; pid: number }[] = [];
  for (const line of csv.split(/\r?\n/)) {
    const m = /^"([^"]+)","(\d+)"/.exec(line.trim());
    if (m) out.push({ name: m[1]!, pid: Number(m[2]) });
  }
  return out;
}

export function listProcessIds(): Promise<{ name: string; pid: number }[]> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile('tasklist.exe', ['/fo', 'csv', '/nh'], { windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024 }, (err, out) =>
      resolve(err ? [] : parseTasklistPids(String(out))),
    );
  });
}