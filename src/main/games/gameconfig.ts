/**
 * "Connect" to a game: read its own settings file (never write it) and
 * compare it with this PC — frame cap vs. the screen's refresh rate, V-Sync,
 * Reflex, window mode, resolution.
 *
 * Supported: Rainbow Six Siege, Fortnite and VALORANT (Unreal-style ini),
 * Counter-Strike 2 (cs2_video.txt). The value meanings come from each game's
 * settings files as players document them; R6 and Fortnite were checked
 * against real files on the development PC.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { GameInfo, InGameItem, InGameReport, PcInfo } from '../../shared/gamelib';

export interface ConfigRoots {
  documents: string;
  localAppData: string;
  /** Steam install folder, if Steam is installed. */
  steam: string | null;
}

// ----- parsers ---------------------------------------------------------------------

/** INI: section -> key -> value (keys case-sensitive, last one wins). */
export function parseIni(text: string): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  let sec = new Map<string, string>();
  out.set('', sec);
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const s = /^\[(.+)\]$/.exec(line);
    if (s) {
      sec = out.get(s[1]!) ?? new Map();
      out.set(s[1]!, sec);
      continue;
    }
    const i = line.indexOf('=');
    if (i > 0) sec.set(line.slice(0, i).trim(), line.slice(i + 1).trim());
  }
  return out;
}

/** Valve key/values: lines like  "setting.defaultres"  "1920". */
export function parseVdfValues(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/^\s*"([^"]+)"\s+"([^"]*)"\s*$/gm)) out.set(m[1]!, m[2]!);
  return out;
}

/** First value for a key in any section. */
const iniGet = (ini: Map<string, Map<string, string>>, key: string): string | undefined => {
  for (const sec of ini.values()) if (sec.has(key)) return sec.get(key);
  return undefined;
};
const num = (v: string | undefined): number | null => {
  if (v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const truthy = (v: string | undefined) => v !== undefined && /^(true|1)$/i.test(v);

// ----- advice ------------------------------------------------------------------------

function fpsItem(limit: number | null, pc: PcInfo, unlimitedAt = 0): InGameItem | null {
  if (limit === null) return null;
  const hz = pc.refreshHz ? Math.round(pc.refreshHz) : null;
  const off = limit <= unlimitedAt;
  const value = off ? 'Unlimited' : `${Math.round(limit)} fps`;
  if (!off && hz && limit < hz - 1) {
    return { key: 'fpsCap', label: 'Frame rate limit', value, advice: `Below your screen's ${hz} Hz, so it can never show every frame it could. Raise it to at least ${hz}, or Unlimited.`, level: 'warn' };
  }
  return { key: 'fpsCap', label: 'Frame rate limit', value, advice: null, level: 'ok' };
}

function vsyncItem(on: boolean | null, competitive: boolean): InGameItem | null {
  if (on === null) return null;
  return on && competitive
    ? { key: 'vsync', label: 'V-Sync', value: 'On', advice: 'Adds input lag. Competitive players turn it off (use a frame cap or G-SYNC instead to avoid tearing).', level: 'tip' }
    : { key: 'vsync', label: 'V-Sync', value: on ? 'On' : 'Off', advice: null, level: 'ok' };
}

function reflexItem(mode: number | null): InGameItem | null {
  if (mode === null) return null;
  const value = mode >= 2 ? 'On + Boost' : mode === 1 ? 'On' : 'Off';
  if (mode <= 0) return { key: 'reflex', label: 'NVIDIA Reflex', value, advice: 'Turn it on (On + Boost): it cuts input lag noticeably when the graphics card is the bottleneck.', level: 'warn' };
  if (mode === 1) return { key: 'reflex', label: 'NVIDIA Reflex', value, advice: 'On + Boost also keeps the graphics card clocked up, for a little less lag.', level: 'tip' };
  return { key: 'reflex', label: 'NVIDIA Reflex', value, advice: null, level: 'ok' };
}

function windowItem(mode: 'fullscreen' | 'borderless' | 'windowed' | null): InGameItem | null {
  if (!mode) return null;
  const value = mode === 'fullscreen' ? 'Fullscreen' : mode === 'borderless' ? 'Borderless window' : 'Windowed';
  return mode === 'fullscreen'
    ? { key: 'window', label: 'Display mode', value, advice: null, level: 'ok' }
    : { key: 'window', label: 'Display mode', value, advice: 'Fullscreen gives the lowest input lag and lets G-SYNC work reliably. Borderless is fine if you alt-tab a lot.', level: 'tip' };
}

function resolutionItem(w: number | null, h: number | null, pc: PcInfo): InGameItem | null {
  if (!w || !h) return null;
  const value = `${w}×${h}`;
  if (pc.screen && (w < pc.screen.w || h < pc.screen.h)) {
    return { key: 'resolution', label: 'Resolution', value, advice: `Lower than your screen's ${pc.screen.w}×${pc.screen.h}. Fine if you play stretched on purpose; otherwise the image is softer.`, level: 'tip' };
  }
  return { key: 'resolution', label: 'Resolution', value, advice: null, level: 'ok' };
}

function refreshItem(hz: number | null, pc: PcInfo): InGameItem | null {
  if (!hz) return null;
  const max = pc.refreshHz ? Math.round(pc.refreshHz) : null;
  const value = `${Math.round(hz)} Hz`;
  return max && hz < max - 1.5
    ? { key: 'refresh', label: 'Refresh rate', value, advice: `Your screen does ${max} Hz. Pick ${max} Hz in the game.`, level: 'warn' }
    : { key: 'refresh', label: 'Refresh rate', value, advice: null, level: 'ok' };
}

const keep = (items: (InGameItem | null)[]): InGameItem[] => items.filter((x): x is InGameItem => x !== null);

// ----- per game ----------------------------------------------------------------------

/** Unreal Engine GameUserSettings.ini (Fortnite, VALORANT). */
export function unrealItems(text: string, pc: PcInfo, competitive: boolean): InGameItem[] {
  const ini = parseIni(text);
  const mode = num(iniGet(ini, 'PreferredFullscreenMode') ?? iniGet(ini, 'FullscreenMode') ?? iniGet(ini, 'LastConfirmedFullscreenMode'));
  const vsync = iniGet(ini, 'bUseVSync');
  const motion = iniGet(ini, 'bMotionBlur');
  const dyn = iniGet(ini, 'bUseDynamicResolution');
  return keep([
    resolutionItem(num(iniGet(ini, 'ResolutionSizeX')), num(iniGet(ini, 'ResolutionSizeY')), pc),
    windowItem(mode === null ? null : mode === 0 ? 'fullscreen' : mode === 1 ? 'borderless' : 'windowed'),
    fpsItem(num(iniGet(ini, 'FrameRateLimit')), pc),
    vsyncItem(vsync === undefined ? null : truthy(vsync), competitive),
    reflexItem(num(iniGet(ini, 'LatencyTweak2'))),
    motion === undefined ? null : truthy(motion)
      ? { key: 'motionBlur', label: 'Motion blur', value: 'On', advice: 'Smears movement; competitive players turn it off.', level: 'tip' }
      : { key: 'motionBlur', label: 'Motion blur', value: 'Off', advice: null, level: 'ok' },
    dyn === undefined ? null : truthy(dyn) && competitive
      ? { key: 'dynamicRes', label: 'Dynamic resolution', value: 'On', advice: 'Lowers the resolution during busy fights, so the image goes soft exactly when you need it sharp. Turn it off if your frame rate allows.', level: 'tip' }
      : { key: 'dynamicRes', label: 'Dynamic resolution', value: truthy(dyn) ? 'On' : 'Off', advice: null, level: 'ok' },
  ]);
}

/** Rainbow Six Siege GameSettings.ini. */
export function r6Items(text: string, pc: PcInfo): InGameItem[] {
  const ini = parseIni(text);
  const wm = num(iniGet(ini, 'WindowMode'));
  const vs = num(iniGet(ini, 'VSync'));
  return keep([
    resolutionItem(num(iniGet(ini, 'ResolutionWidth')), num(iniGet(ini, 'ResolutionHeight')), pc),
    refreshItem(num(iniGet(ini, 'RefreshRate')), pc),
    windowItem(wm === null ? null : wm === 1 ? 'fullscreen' : wm === 2 ? 'borderless' : 'windowed'),
    fpsItem(num(iniGet(ini, 'FPSLimit')), pc),
    vsyncItem(vs === null ? null : vs > 0, true),
    reflexItem(num(iniGet(ini, 'NVReflex'))),
  ]);
}

/** Counter-Strike 2 cs2_video.txt. */
export function cs2Items(text: string, pc: PcInfo): InGameItem[] {
  const kv = parseVdfValues(text);
  const g = (k: string) => kv.get(`setting.${k}`);
  const full = g('fullscreen');
  const borderless = g('nowindowborder');
  const numer = num(g('refreshrate_numerator'));
  const denom = num(g('refreshrate_denominator'));
  return keep([
    resolutionItem(num(g('defaultres')), num(g('defaultresheight')), pc),
    numer && denom ? refreshItem(numer / denom, pc) : null,
    windowItem(full === undefined ? null : full === '1' ? 'fullscreen' : borderless === '1' ? 'borderless' : 'windowed'),
    vsyncItem(g('mat_vsync') === undefined ? null : g('mat_vsync') !== '0', true),
    reflexItem(num(g('r_low_latency'))),
  ]);
}

// ----- finding the files ---------------------------------------------------------------

/** Subfolders one level down (account folders), newest file first. */
async function newest(paths: string[]): Promise<{ file: string; mtime: Date } | null> {
  let best: { file: string; mtime: Date } | null = null;
  for (const f of paths) {
    const st = await fs.stat(f).catch(() => null);
    if (st?.isFile() && (!best || st.mtime > best.mtime)) best = { file: f, mtime: st.mtime };
  }
  return best;
}
async function subdirs(dir: string): Promise<string[]> {
  const e = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return e.filter((d) => d.isDirectory()).slice(0, 50).map((d) => path.join(dir, d.name));
}

async function locate(key: string, r: ConfigRoots): Promise<{ file: string; mtime: Date } | null> {
  switch (key) {
    case 'r6':
      return newest((await subdirs(path.join(r.documents, 'My Games', 'Rainbow Six - Siege'))).map((d) => path.join(d, 'GameSettings.ini')));
    case 'fortnite':
      return newest([path.join(r.localAppData, 'FortniteGame', 'Saved', 'Config', 'WindowsClient', 'GameUserSettings.ini')]);
    case 'valorant':
      return newest((await subdirs(path.join(r.localAppData, 'VALORANT', 'Saved', 'Config'))).map((d) => path.join(d, 'Windows', 'GameUserSettings.ini')));
    case 'cs2':
      if (!r.steam) return null;
      return newest((await subdirs(path.join(r.steam, 'userdata'))).map((d) => path.join(d, '730', 'local', 'cfg', 'cs2_video.txt')));
    default:
      return null;
  }
}

export const CONNECTED_GAMES: readonly string[] = ['cs2', 'valorant', 'r6', 'fortnite'];

/** Read a game's settings file and compare it with this PC. null = not supported or not found. */
export async function readGameSettings(game: GameInfo, pc: PcInfo, roots: ConfigRoots): Promise<InGameReport | null> {
  if (!CONNECTED_GAMES.includes(game.key)) return null;
  const hit = await locate(game.key, roots);
  if (!hit) return null;
  const st = await fs.stat(hit.file);
  if (st.size > 2 * 1024 * 1024) return null; // not a settings file
  const text = await fs.readFile(hit.file, 'utf8');
  const items = game.key === 'r6' ? r6Items(text, pc) : game.key === 'cs2' ? cs2Items(text, pc) : unrealItems(text, pc, game.competitive);
  return { game: game.name, file: hit.file, modifiedAt: hit.mtime.toISOString(), items };
}
