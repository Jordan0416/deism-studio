/**
 * Two Optimize tools people ask for:
 *
 *  - Big files: the largest files in your own folders (Downloads, Desktop,
 *    Documents, Videos, Pictures, Music). Read-only; "Move to Recycle Bin" is
 *    done by the caller through Windows' Recycle Bin, so it can be undone.
 *  - App updates: apps with a newer version, from Windows' own package
 *    manager (winget). Updating runs `winget upgrade --id <id> --exact`, for an
 *    id from the list winget itself gave, never typed text.
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { AppUpdate, BigFile } from '../../shared/types';

export type { AppUpdate, BigFile };

// ------------------------------------------------------------ big files ---

export interface BigFileRoot {
  label: string;
  dir: string;
}

export function defaultBigFileRoots(env: NodeJS.ProcessEnv, fixture: string | null): BigFileRoot[] {
  if (fixture) return [{ label: 'Test files', dir: fixture }];
  const home = env.USERPROFILE;
  if (!home) return [];
  return ['Downloads', 'Desktop', 'Documents', 'Videos', 'Pictures', 'Music'].map((n) => ({ label: n, dir: path.join(home, n) }));
}

const idOf = (p: string) => createHash('sha256').update(p.toLowerCase()).digest('hex').slice(0, 16);

/** The largest files under the roots (no links followed; capped so it stays quick). */
export async function findBigFiles(roots: BigFileRoot[], opts: { minBytes?: number; limit?: number; maxDepth?: number; maxEntries?: number } = {}): Promise<{ files: BigFile[]; scanned: number }> {
  const minBytes = opts.minBytes ?? 100 * 1024 * 1024;
  const limit = opts.limit ?? 40;
  const maxDepth = opts.maxDepth ?? 8;
  const maxEntries = opts.maxEntries ?? 400_000;
  const found: BigFile[] = [];
  let scanned = 0;
  const walk = async (root: BigFileRoot, dir: string, depth: number): Promise<void> => {
    if (scanned > maxEntries) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < maxDepth && e.name !== 'node_modules' && !e.name.startsWith('.')) await walk(root, p, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      scanned++;
      try {
        const st = await fs.lstat(p);
        if (st.size >= minBytes) found.push({ id: idOf(p), name: e.name, path: p, folder: root.label, sizeBytes: st.size, modified: new Date(st.mtimeMs).toISOString() });
      } catch {
        /* vanished */
      }
    }
  };
  for (const r of roots) await walk(r, r.dir, 0);
  return { files: found.sort((a, b) => b.sizeBytes - a.sizeBytes).slice(0, limit), scanned };
}

// ---------------------------------------------------------- app updates ---

/**
 * Read `winget upgrade`'s table. Columns are found from the header's word
 * positions (works in any language), rows end at the first blank line.
 */
export function parseWingetUpgrade(text: string): AppUpdate[] {
  // Spinner frames are separated by bare \r; keep only what was drawn last.
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.split('\r').pop()!.replace(/\s+$/, ''));
  const dash = lines.findIndex((l, i) => i > 0 && /^-{10,}$/.test(l.trim()));
  if (dash < 1) return [];
  const header = lines[dash - 1]!;
  const starts = [...header.matchAll(/\S+/g)].map((m) => m.index!);
  if (starts.length < 4) return [];
  const cut = (l: string, i: number) => l.slice(starts[i]!, i + 1 < starts.length ? starts[i + 1] : undefined).trim();
  const out: AppUpdate[] = [];
  for (const l of lines.slice(dash + 1)) {
    if (!l.trim()) break;
    if (l.length < starts[3]!) continue;
    const row = { name: cut(l, 0), id: cut(l, 1), current: cut(l, 2), available: cut(l, 3), source: starts.length > 4 ? cut(l, 4) : '' };
    if (!/^[A-Za-z0-9][\w.+-]{1,127}$/.test(row.id) || !row.available) continue;
    out.push(row);
  }
  return out;
}

export interface AppUpdater {
  readonly dryRun: boolean;
  list(): Promise<AppUpdate[]>;
  upgrade(id: string): Promise<void>;
}

export const WINGET_ARGS = ['--accept-source-agreements', '--disable-interactivity'];

export function winget(args: string[], timeout: number): Promise<{ code: number; out: string }> {
  return new Promise((resolve, reject) => {
    execFile('winget.exe', args, { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, stdout) => {
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error('Windows Package Manager (winget) isn\'t installed. Get "App Installer" from the Microsoft Store.'));
      resolve({ code: err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0, out: String(stdout ?? '') });
    });
  });
}

export class WingetUpdater implements AppUpdater {
  readonly dryRun = false;
  async list(): Promise<AppUpdate[]> {
    const r = await winget(['upgrade', ...WINGET_ARGS], 120_000);
    return parseWingetUpgrade(r.out);
  }
  async upgrade(id: string): Promise<void> {
    const r = await winget(['upgrade', '--id', id, '--exact', '--silent', '--accept-package-agreements', ...WINGET_ARGS], 30 * 60_000);
    if (r.code !== 0) {
      const last = r.out.split(/\r?\n/).map((l) => l.split('\r').pop()!.trim()).filter(Boolean).pop() ?? '';
      throw new Error(last ? `winget: ${last.slice(0, 200)}` : `The update didn't finish (code ${r.code}).`);
    }
  }
}

/** Test mode: a fixed list; updating only removes it from the list. */
export class DryRunUpdater implements AppUpdater {
  readonly dryRun = true;
  readonly upgraded: string[] = [];
  private items: AppUpdate[] = [
    { id: 'Example.Player', name: 'Example Player', current: '1.2.0', available: '1.3.1', source: 'winget' },
    { id: 'Example.Chat', name: 'Example Chat', current: '0.9.4', available: '1.0.0', source: 'winget' },
  ];
  async list(): Promise<AppUpdate[]> {
    return this.items.map((x) => ({ ...x }));
  }
  async upgrade(id: string): Promise<void> {
    this.upgraded.push(id);
    this.items = this.items.filter((x) => x.id !== id);
  }
}

/** Keeps the last list so only ids winget reported can be updated. */
export class AppUpdates {
  private last: AppUpdate[] = [];
  constructor(private readonly backend: AppUpdater) {}
  get dryRun(): boolean {
    return this.backend.dryRun;
  }
  async list(): Promise<AppUpdate[]> {
    this.last = await this.backend.list();
    return this.last.map((x) => ({ ...x }));
  }
  async upgrade(id: string): Promise<AppUpdate[]> {
    if (!this.last.some((x) => x.id === id)) throw new Error('That app is no longer in the update list. Check again.');
    await this.backend.upgrade(id);
    return this.list();
  }
}
