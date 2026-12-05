import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import * as path from 'node:path';

export interface ApoLocation {
  configDir: string;
  source: 'registry' | 'default-path' | 'override';
}

export const OVERRIDE_ENV = 'DEISM_STUDIO_APO_CONFIG_DIR';

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Query Equalizer APO's ConfigPath from the 64-bit registry view (fixed arguments, no shell). */
export function queryRegistryConfigPath(): Promise<string | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      'reg.exe',
      ['query', 'HKLM\\SOFTWARE\\EqualizerAPO', '/v', 'ConfigPath', '/reg:64'],
      { windowsHide: true, timeout: 5000 },
      (err, stdout) => {
        if (err) return resolve(null);
        resolve(parseRegQuery(stdout));
      },
    );
  });
}

export function parseRegQuery(stdout: string): string | null {
  const m = /^\s*ConfigPath\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/im.exec(stdout);
  if (!m) return null;
  const value = m[1]!.replace(/%([^%]+)%/g, (_, v: string) => process.env[v] ?? `%${v}%`);
  return path.isAbsolute(value) ? path.normalize(value) : null;
}

/**
 * Find Equalizer APO's config directory. A test override (environment
 * variable) is honoured so automated runs never touch the real install;
 * the UI always shows when it is active.
 */
export async function locateApo(
  env: NodeJS.ProcessEnv = process.env,
  queryRegistry: () => Promise<string | null> = queryRegistryConfigPath,
): Promise<ApoLocation | null> {
  const override = env[OVERRIDE_ENV];
  if (override) {
    const p = path.resolve(override);
    return isDir(p) ? { configDir: p, source: 'override' } : null;
  }
  const reg = await queryRegistry();
  if (reg && isDir(reg)) return { configDir: reg, source: 'registry' };
  const pf = env.ProgramW6432 ?? env.ProgramFiles ?? 'C:\\Program Files';
  const fallback = path.join(pf, 'EqualizerAPO', 'config');
  if (isDir(fallback) && existsSync(path.join(fallback, '..', 'EqualizerAPO.dll'))) {
    return { configDir: fallback, source: 'default-path' };
  }
  return null;
}
