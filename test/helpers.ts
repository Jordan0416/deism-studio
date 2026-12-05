import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { ApoAdapter, type AdapterDeps } from '../src/main/apo/adapter';
import type { ApoLocation } from '../src/main/apo/locate';

/**
 * Fixture resembling a stock Equalizer APO config.txt: CRLF line endings
 * and NO trailing newline (the hardest case for byte-exact restoration).
 */
export const STOCK_CONFIG = Buffer.from(
  'Preamp: -6 dB\r\nInclude: example.txt\r\nGraphicEQ: 25 0; 40 0; 63 0; 100 0; 160 0; 250 0; 400 0; 630 0; 1000 0; 1600 0; 2500 0; 4000 0; 6300 0; 10000 0; 16000 0',
  'latin1',
);

/** A config with a UTF-8 BOM, LF endings, a non-UTF-8 byte and a trailing newline. */
export const ODD_CONFIG = Buffer.concat([
  Buffer.from([0xef, 0xbb, 0xbf]),
  Buffer.from('# Caf\xe9 config \xff\xfe-ish bytes\nPreamp: -3 dB\nInclude: room-correction.txt\n', 'latin1'),
]);

export interface Env {
  root: string;
  configDir: string;
  configFile: string;
  userData: string;
  backupDir: string;
  stateFile: string;
  ownedDir: string;
  generatedFile: string;
  cleanup(): void;
}

export function makeEnv(config: Buffer | null = STOCK_CONFIG): Env {
  const root = mkdtempSync(path.join(tmpdir(), 'deism-studio-test-'));
  const configDir = path.join(root, 'EqualizerAPO', 'config');
  mkdirSync(configDir, { recursive: true });
  const configFile = path.join(configDir, 'config.txt');
  if (config) writeFileSync(configFile, config);
  // An unrelated file in the config folder that must never be touched.
  writeFileSync(path.join(configDir, 'example.txt'), 'Filter: ON PK Fc 1000 Hz Gain 0 dB Q 1\r\n');
  const userData = path.join(root, 'userData');
  return {
    root,
    configDir,
    configFile,
    userData,
    backupDir: path.join(userData, 'backups'),
    stateFile: path.join(userData, 'integration.json'),
    ownedDir: path.join(configDir, 'DeismStudio'),
    generatedFile: path.join(configDir, 'DeismStudio', 'deism-studio.txt'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

export function makeAdapter(env: Env, overrides: Partial<AdapterDeps> = {}, source: ApoLocation['source'] = 'override'): ApoAdapter {
  return new ApoAdapter({
    locate: async () => ({ configDir: env.configDir, source }),
    stateFile: env.stateFile,
    backupDir: env.backupDir,
    ...overrides,
  });
}

/** Recursive listing of every file with its bytes, for "nothing changed" checks. */
export function snapshotTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      if (statSync(p).isDirectory()) {
        out[path.relative(dir, p) + '/'] = '<dir>';
        walk(p);
      } else out[path.relative(dir, p)] = readFileSync(p).toString('base64');
    }
  };
  walk(dir);
  return out;
}

export function listTmpFiles(dir: string): string[] {
  const found: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.tmp')) found.push(p);
    }
  };
  walk(dir);
  return found;
}
