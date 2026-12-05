/**
 * Read-only discovery of installed games from launcher data on disk:
 * Steam (libraryfolders.vdf + appmanifest_*.acf), Epic (manifest .item JSON),
 * Ubisoft Connect (registry install dirs) and Riot (metadata folders).
 */
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { KNOWN_GAMES, isExeName } from '../../shared/system';
import type { DetectedGame } from '../../shared/types';

type Vdf = { [k: string]: string | Vdf };

/** Minimal Valve KeyValues (VDF/ACF) parser: quoted keys/values and braces. */
export function parseVdf(text: string): Vdf {
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}]/g) ?? [];
  let i = 0;
  const unq = (t: string) => t.slice(1, -1).replace(/\\\\/g, '\\').replace(/\\"/g, '"');
  const obj = (): Vdf => {
    const o: Vdf = {};
    while (i < tokens.length) {
      const t = tokens[i++]!;
      if (t === '}') return o;
      if (t === '{') continue;
      const key = unq(t);
      const next = tokens[i++];
      if (next === undefined) break;
      o[key] = next === '{' ? obj() : unq(next);
    }
    return o;
  };
  return obj();
}

const SKIP_EXE = /unins|crash|report|setup|redist|vc_?redist|directx|dxsetup|helper|prereq|easyanticheat|battleye|be_service|dotnet|launcherpatcher|updater|cefprocess|webhelper|install/i;
const SKIP_APP = /redistributable|steamworks|proton|sdk|dedicated server|soundtrack/i;

function knownFor(name: string): string[] | null {
  return KNOWN_GAMES.find((k) => k.match.test(name.trim()))?.exes ?? null;
}

/** Find likely game executables in an install folder (two levels deep). */
export async function scanExes(dir: string, gameName: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (d: string, depth: number) => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (found.length > 40) return;
      if (e.isFile() && /\.exe$/i.test(e.name) && !SKIP_EXE.test(e.name) && isExeName(e.name)) found.push(e.name);
      else if (e.isDirectory() && depth < 2 && !/^(_|redist|support|tools|directx|engine)/i.test(e.name)) await walk(path.join(d, e.name), depth + 1);
    }
  };
  await walk(dir, 0);
  const key = gameName.toLowerCase().replace(/[^a-z0-9]/g, '');
  const score = (n: string) => {
    const b = n.toLowerCase().replace(/\.exe$/, '').replace(/[^a-z0-9]/g, '');
    return (key.includes(b) || b.includes(key.slice(0, 5)) ? 2 : 0) + (/shipping|win64|game|client/i.test(n) ? 1 : 0);
  };
  return [...new Set(found)].sort((a, b) => score(b) - score(a)).slice(0, 4);
}

function reg(args: string[]): Promise<string> {
  return new Promise((resolve) => execFile('reg.exe', args, { windowsHide: true, timeout: 8000 }, (_e, out) => resolve(String(out ?? ''))));
}

async function steam(): Promise<DetectedGame[]> {
  const q = await reg(['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath']);
  const m = /SteamPath\s+REG_SZ\s+(.+)/i.exec(q);
  if (!m) return [];
  const root = path.normalize(m[1]!.trim());
  let libs: string[] = [root];
  try {
    const v = parseVdf(await fs.readFile(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8'));
    const lf = (v.libraryfolders ?? v.LibraryFolders) as Vdf | undefined;
    if (lf) libs = Object.values(lf).map((x) => (typeof x === 'object' ? String(x.path ?? '') : String(x))).filter(Boolean).map((p) => path.normalize(p));
  } catch {
    /* default library only */
  }
  const out: DetectedGame[] = [];
  for (const lib of libs) {
    const sa = path.join(lib, 'steamapps');
    let files: string[] = [];
    try {
      files = (await fs.readdir(sa)).filter((f) => /^appmanifest_\d+\.acf$/.test(f));
    } catch {
      continue;
    }
    for (const f of files) {
      try {
        const st = parseVdf(await fs.readFile(path.join(sa, f), 'utf8')).AppState as Vdf | undefined;
        const name = String(st?.name ?? '');
        if (!name || SKIP_APP.test(name)) continue;
        const exes = knownFor(name) ?? (await scanExes(path.join(sa, 'common', String(st?.installdir ?? '')), name));
        const appId = Number(st?.appid);
      out.push({ id: `steam:${st?.appid ?? f}`, name, source: 'Steam', exes, ...(Number.isInteger(appId) && appId > 0 ? { steamAppId: appId } : {}) });
      } catch {
        /* skip unreadable manifest */
      }
    }
  }
  return out;
}

async function epic(): Promise<DetectedGame[]> {
  const dir = path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
  const out: DetectedGame[] = [];
  let files: string[] = [];
  try {
    files = (await fs.readdir(dir)).filter((f) => f.endsWith('.item'));
  } catch {
    return out;
  }
  for (const f of files) {
    try {
      const j = JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')) as Record<string, unknown>;
      const cats = Array.isArray(j.AppCategories) ? j.AppCategories : [];
      const name = String(j.DisplayName ?? '');
      if (!name || (cats.length && !cats.includes('games'))) continue;
      const launch = path.basename(String(j.LaunchExecutable ?? ''));
      const exes = knownFor(name) ?? (isExeName(launch) ? [launch] : await scanExes(String(j.InstallLocation ?? ''), name));
      out.push({ id: `epic:${String(j.AppName ?? f)}`, name, source: 'Epic', exes });
    } catch {
      /* skip */
    }
  }
  return out;
}

async function ubisoft(): Promise<DetectedGame[]> {
  const q = await reg(['query', 'HKLM\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs', '/s', '/v', 'InstallDir']);
  const out: DetectedGame[] = [];
  for (const m of q.matchAll(/Installs\\(\d+)[\s\S]*?InstallDir\s+REG_SZ\s+(.+)/gi)) {
    const dir = path.normalize(m[2]!.trim());
    const name = path.basename(dir.replace(/[\\/]+$/, ''));
    if (!name) continue;
    out.push({ id: `ubisoft:${m[1]}`, name, source: 'Ubisoft', exes: knownFor(name) ?? (await scanExes(dir, name)) });
  }
  return out;
}

async function riot(): Promise<DetectedGame[]> {
  const meta = path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Riot Games', 'Metadata');
  const out: DetectedGame[] = [];
  const has = async (p: string) => fs.access(path.join(meta, p)).then(() => true, () => false);
  if (await has('valorant.live')) out.push({ id: 'riot:valorant', name: 'VALORANT', source: 'Riot', exes: knownFor('VALORANT')! });
  if (await has('league_of_legends.live')) out.push({ id: 'riot:lol', name: 'League of Legends', source: 'Riot', exes: knownFor('League of Legends')! });
  return out;
}

export async function detectGames(): Promise<DetectedGame[]> {
  if (process.platform !== 'win32') return [];
  const all = (await Promise.all([steam(), epic(), ubisoft(), riot()].map((p) => p.catch(() => [] as DetectedGame[])))).flat();
  const seen = new Set<string>();
  return all
    .filter((g) => g.exes.length > 0)
    .filter((g) => {
      const k = g.name.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
