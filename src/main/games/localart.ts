/**
 * Game logos for games that aren't on Steam (VALORANT, Fortnite, …): the
 * game's own icon, taken from what's installed on this PC. Read-only.
 *
 * Where the icon comes from, in order:
 *  1. Windows' list of installed programs (the Uninstall keys in the registry):
 *     the entry whose name matches the game gives its DisplayIcon (an .ico or
 *     an .exe), or its install folder, where the game's .exe is looked for;
 *  2. Epic Games Launcher manifests: install folder + launch executable.
 * An .exe's icon is read straight from its resources (the largest image of its
 * first icon group, usually 256×256) and turned into an .ico, because Windows'
 * own "file icon" call only gives 32–48 px.
 */
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { namesMatch } from './art';

export interface InstalledEntry {
  name: string;
  icon: string | null;
  location: string | null;
}

/** Parse `reg query <Uninstall key> /s` output (pure). */
export function parseUninstall(text: string): InstalledEntry[] {
  const out: InstalledEntry[] = [];
  let cur: Record<string, string> | null = null;
  const flush = () => {
    if (cur?.DisplayName) out.push({ name: cur.DisplayName, icon: cur.DisplayIcon ?? null, location: cur.InstallLocation ?? null });
  };
  for (const line of text.split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) {
      flush();
      cur = {};
      continue;
    }
    const m = /^\s{2,}(\S[^\t]*?)\s{2,}REG_(?:SZ|EXPAND_SZ)\s{2,}(.*)$/.exec(line);
    if (m && cur) cur[m[1]!.trim()] = m[2]!.trim();
  }
  flush();
  return out;
}

/** `"C:\x\game.exe",0` → `C:\x\game.exe` (null for anything that isn't an .exe or .ico). */
export function iconPath(v: string | null): string | null {
  if (!v) return null;
  let s = v.trim().replace(/,\s*-?\d+$/, '').trim();
  s = s.replace(/^"(.*)"$/, '$1').trim();
  if (!/^[a-z]:[\\/]/i.test(s) || !/\.(exe|ico)$/i.test(s)) return null;
  // An uninstaller's or launcher's icon isn't the game's logo.
  if (/(^|[\\/])(unins\w*|uninstall\w*|setup\w*|update\w*)\.exe$/i.test(s)) return null;
  return path.normalize(s);
}

/** Find one of the game's .exe files inside its install folder (a few levels deep, bounded). */
export async function findExeIn(dir: string, exes: string[], maxDepth = 4, budget = { left: 3000 }): Promise<string | null> {
  const want = new Set(exes.map((e) => e.toLowerCase()));
  const walk = async (d: string, depth: number): Promise<string | null> => {
    let ents: import('node:fs').Dirent[];
    try {
      ents = await fs.readdir(d, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const e of ents) if (e.isFile() && want.has(e.name.toLowerCase())) return path.join(d, e.name);
    if (depth >= maxDepth) return null;
    for (const e of ents) {
      if (--budget.left <= 0) return null;
      if (e.isDirectory() && !e.isSymbolicLink() && !/^(\.|redist|_commonredist|directx|vcredist|support|easyanticheat|battleye|logs?|crash)/i.test(e.name)) {
        const hit = await walk(path.join(d, e.name), depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(dir, 0);
}

export interface LocalIconDeps {
  /** `reg query` output for the Uninstall keys. */
  uninstall: () => Promise<string>;
  /** Epic manifest folder (…\Epic\EpicGamesLauncher\Data\Manifests). */
  epicDir: string | null;
  exists: (p: string) => Promise<boolean>;
}

const exists = (p: string) => fs.access(p).then(() => true, () => false);

const UNINSTALL_KEYS = [
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
];

export const realLocalIconDeps = (): LocalIconDeps => ({
  uninstall: () =>
    Promise.all(
      UNINSTALL_KEYS.map(
        (k) => new Promise<string>((resolve) => execFile('reg.exe', ['query', k, '/s'], { windowsHide: true, timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }, (_e, out) => resolve(String(out ?? '')))),
      ),
    ).then((t) => t.join('\n')),
  epicDir: path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests'),
  exists,
});

/** The Epic launcher's catalog cache on this PC (base64 JSON with each game's store pictures). */
export const EPIC_CATCACHE = path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Catalog', 'catcache.bin');

/** Wide store picture types, best first (Epic's launcher tile is DieselGameBox). */
const EPIC_WIDE = ['DieselGameBox', 'OfferImageWide', 'DieselStoreFrontWide'];

/** Only Epic's own picture hosts, over https. */
export function epicImageUrl(u: unknown): string | null {
  if (typeof u !== 'string') return null;
  try {
    const url = new URL(u);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || !(host === 'cdn1.epicgames.com' || host === 'cdn2.unrealengine.com' || host.endsWith('.epicgamescdn.com'))) return null;
    url.search = '';
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * The wide (16:9) store picture of an Epic game, from the launcher's catalog cache text, or null.
 * The exact title wins over a close one; add-ons ("Fortnite Save the World Content") never match "Fortnite".
 * Epic's image server scales it down to 1280x720 (`resize`), which is sharp on any tile and small to download.
 */
export function epicArtUrl(catcache: string, name: string): string | null {
  let items: unknown;
  try {
    items = JSON.parse(Buffer.from(catcache.trim(), 'base64').toString('utf8'));
  } catch {
    return null;
  }
  if (!Array.isArray(items)) return null;
  const norm = (s: string) => s.toLowerCase().replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, '');
  const titled = items.filter((i): i is { title: string; keyImages?: unknown } => typeof i === 'object' && i !== null && typeof (i as { title?: unknown }).title === 'string');
  const exact = titled.filter((i) => norm(i.title) === norm(name));
  for (const item of exact.length ? exact : titled.filter((i) => namesMatch(name, i.title))) {
    const imgs = Array.isArray(item.keyImages) ? (item.keyImages as { type?: unknown; url?: unknown; width?: unknown; height?: unknown }[]) : [];
    for (const type of EPIC_WIDE) {
      const img = imgs.find((k) => k.type === type && typeof k.width === 'number' && typeof k.height === 'number' && k.width / k.height > 1.6 && k.width / k.height < 1.9);
      const url = img ? epicImageUrl(img.url) : null;
      if (url) return `${url}?resize=1&w=1280&h=720`;
    }
  }
  return null;
}

/** Reads the Epic catalog cache on this PC and returns the game's wide picture address, or null. */
export async function epicArtFromLauncher(name: string, file = EPIC_CATCACHE): Promise<string | null> {
  try {
    const st = await fs.stat(file);
    if (st.size > 50_000_000) return null;
    return epicArtUrl(await fs.readFile(file, 'utf8'), name);
  } catch {
    return null;
  }
}

/** The file (.ico or .exe) holding this game's icon, or null. */
export async function findGameIconFile(name: string, exes: string[], deps: LocalIconDeps): Promise<string | null> {
  // 1) installed programs
  const entries = parseUninstall(await deps.uninstall().catch(() => '')).filter((e) => namesMatch(name, e.name));
  for (const e of entries) {
    const ic = iconPath(e.icon);
    if (ic && (await deps.exists(ic))) return ic;
  }
  for (const e of entries) {
    const loc = e.location?.replace(/^"(.*)"$/, '$1');
    if (loc && exes.length) {
      const hit = await findExeIn(path.normalize(loc), exes);
      if (hit) return hit;
    }
  }
  // 2) Epic manifests
  if (deps.epicDir) {
    let files: string[] = [];
    try {
      files = (await fs.readdir(deps.epicDir)).filter((f) => f.endsWith('.item'));
    } catch {
      /* no Epic */
    }
    for (const f of files) {
      try {
        const j = JSON.parse(await fs.readFile(path.join(deps.epicDir, f), 'utf8')) as Record<string, unknown>;
        if (!namesMatch(name, String(j.DisplayName ?? ''))) continue;
        const loc = String(j.InstallLocation ?? '');
        const launch = String(j.LaunchExecutable ?? '');
        if (loc && launch && /\.exe$/i.test(launch)) {
          const p = path.join(loc, launch);
          if (await deps.exists(p)) return p;
        }
        if (loc && exes.length) {
          const hit = await findExeIn(loc, exes, 5);
          if (hit) return hit;
        }
      } catch {
        /* skip */
      }
    }
  }
  return null;
}

// ------------------------------------------------------- .exe icon reader ---

export type ReadAt = (offset: number, length: number) => Promise<Buffer>;

/** Read parts of a file without loading all of it (game .exe files can be hundreds of MB). */
export async function fileReader(file: string): Promise<{ read: ReadAt; close: () => Promise<void> }> {
  const h = await fs.open(file, 'r');
  return {
    read: async (offset, length) => {
      if (offset < 0 || length <= 0 || length > 8 * 1024 * 1024) return Buffer.alloc(0);
      const b = Buffer.alloc(length);
      const { bytesRead } = await h.read(b, 0, length, offset);
      return b.subarray(0, bytesRead);
    },
    close: () => h.close(),
  };
}

const RT_ICON = 3;
const RT_GROUP_ICON = 14;

/**
 * The largest image of an .exe's first icon group, as a one-image .ico file,
 * or null (not a PE file, no icon, or anything unexpected).
 */
export async function exeIconIco(read: ReadAt): Promise<Buffer | null> {
  try {
    const dos = await read(0, 64);
    if (dos.length < 64 || dos.readUInt16LE(0) !== 0x5a4d) return null;
    const peOff = dos.readUInt32LE(0x3c);
    const pe = await read(peOff, 24);
    if (pe.length < 24 || pe.readUInt32LE(0) !== 0x00004550) return null;
    const nSec = Math.min(pe.readUInt16LE(6), 96);
    const optSize = pe.readUInt16LE(20);
    const opt = await read(peOff + 24, optSize);
    const magic = opt.length >= 2 ? opt.readUInt16LE(0) : 0;
    const dd = magic === 0x20b ? 112 : magic === 0x10b ? 96 : -1;
    if (dd < 0 || opt.length < dd + 24) return null;
    const resRva = opt.readUInt32LE(dd + 16);
    if (!resRva) return null;
    const st = await read(peOff + 24 + optSize, nSec * 40);
    const secs: { va: number; size: number; ptr: number }[] = [];
    for (let i = 0; i + 40 <= st.length; i += 40) secs.push({ va: st.readUInt32LE(i + 12), size: Math.max(st.readUInt32LE(i + 8), st.readUInt32LE(i + 16)), ptr: st.readUInt32LE(i + 20) });
    const toOff = (rva: number) => {
      const s = secs.find((x) => rva >= x.va && rva < x.va + x.size);
      return s ? rva - s.va + s.ptr : -1;
    };
    const base = toOff(resRva);
    if (base < 0) return null;

    interface Ent { named: boolean; id: number; target: number }
    const dir = async (off: number): Promise<Ent[]> => {
      const h = await read(off, 16);
      if (h.length < 16) return [];
      const n = Math.min(h.readUInt16LE(12) + h.readUInt16LE(14), 4096);
      const e = await read(off + 16, n * 8);
      const out: Ent[] = [];
      for (let i = 0; i + 8 <= e.length; i += 8) {
        const nm = e.readUInt32LE(i);
        out.push({ named: (nm & 0x80000000) !== 0, id: nm & 0xffff, target: e.readUInt32LE(i + 4) });
      }
      return out;
    };
    const isDir = (t: number) => (t & 0x80000000) !== 0;
    const sub = (t: number) => base + (t & 0x7fffffff);
    /** Follow the first entry down to the data (name → language → data). */
    const dataOf = async (target: number): Promise<Buffer | null> => {
      let t = target;
      for (let depth = 0; depth < 4; depth++) {
        if (!isDir(t)) {
          const de = await read(base + t, 16);
          if (de.length < 16) return null;
          const off = toOff(de.readUInt32LE(0));
          const size = de.readUInt32LE(4);
          if (off < 0 || size <= 0 || size > 4 * 1024 * 1024) return null;
          const b = await read(off, size);
          return b.length === size ? b : null;
        }
        const d = await dir(sub(t));
        if (!d.length) return null;
        t = d[0]!.target;
      }
      return null;
    };

    const root = await dir(base);
    const grpType = root.find((e) => !e.named && e.id === RT_GROUP_ICON);
    const icoType = root.find((e) => !e.named && e.id === RT_ICON);
    if (!grpType || !icoType || !isDir(grpType.target) || !isDir(icoType.target)) return null;
    const groups = await dir(sub(grpType.target));
    if (!groups.length) return null;
    const grp = await dataOf(groups[0]!.target);
    if (!grp || grp.length < 6) return null;
    const count = Math.min(grp.readUInt16LE(4), 64);
    let best: { w: number; h: number; colors: number; planes: number; bits: number; id: number } | null = null;
    for (let i = 0; i < count && 6 + i * 14 + 14 <= grp.length; i++) {
      const o = 6 + i * 14;
      const w = grp[o] || 256;
      const bits = grp.readUInt16LE(o + 6);
      const cand = { w, h: grp[o + 1] || 256, colors: grp[o + 2]!, planes: grp.readUInt16LE(o + 4), bits, id: grp.readUInt16LE(o + 12) };
      if (!best || w > best.w || (w === best.w && bits > best.bits)) best = cand;
    }
    if (!best) return null;
    const icons = await dir(sub(icoType.target));
    const ent = icons.find((e) => !e.named && e.id === best!.id);
    if (!ent) return null;
    const img = await dataOf(ent.target);
    if (!img) return null;
    const head = Buffer.alloc(22);
    head.writeUInt16LE(0, 0);
    head.writeUInt16LE(1, 2);
    head.writeUInt16LE(1, 4);
    head[6] = best.w >= 256 ? 0 : best.w;
    head[7] = best.h >= 256 ? 0 : best.h;
    head[8] = best.colors;
    head[9] = 0;
    head.writeUInt16LE(best.planes, 10);
    head.writeUInt16LE(best.bits, 12);
    head.writeUInt32LE(img.length, 14);
    head.writeUInt32LE(22, 18);
    return Buffer.concat([head, img]);
  } catch {
    return null;
  }
}
