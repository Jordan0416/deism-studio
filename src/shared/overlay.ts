/**
 * In-game overlay: what it shows and where. Pure, so it is easy to test.
 *
 * The overlay is an ordinary see-through window kept on top of the game, with
 * clicks passing through it. Nothing is injected into the game, so anti-cheat
 * (Vanguard, BattlEye, Easy Anti-Cheat) has nothing to object to. The flip side:
 * it shows over games in borderless or windowed mode, not exclusive fullscreen.
 */
import type { PerfLive } from './perf';
import type { MediaState } from './types';

export const OVERLAY_CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export type OverlayCorner = (typeof OVERLAY_CORNERS)[number];
export const isOverlayCorner = (v: unknown): v is OverlayCorner => OVERLAY_CORNERS.includes(v as OverlayCorner);

export const OVERLAY_ITEMS = ['fps', 'cpu', 'gpu', 'temps', 'clock', 'music'] as const;
export type OverlayItem = (typeof OVERLAY_ITEMS)[number];
export const DEFAULT_OVERLAY_ITEMS: readonly OverlayItem[] = ['fps', 'cpu', 'gpu', 'temps'];
export const OVERLAY_ITEM_LABELS: Record<OverlayItem, string> = { fps: 'FPS', cpu: 'CPU load', gpu: 'GPU load', temps: 'Temperatures', clock: 'Clock', music: 'Now playing' };

/** Known items, each once, in the fixed display order. */
export function cleanOverlayItems(v: readonly unknown[]): OverlayItem[] {
  return OVERLAY_ITEMS.filter((i) => v.includes(i));
}

/** The hotkey that hides and shows the overlay. */
export const OVERLAY_HOTKEY = 'CommandOrControl+Alt+O';
export const OVERLAY_HOTKEY_LABEL = 'Ctrl+Alt+O';

export type OverlayLevel = 'ok' | 'warn' | 'hot';

export interface OverlayRow {
  id: 'fps' | 'cpu' | 'gpu' | 'clock' | 'music';
  label: string;
  value: string;
  /** Smaller text after the value (temperature, "off"). */
  extra: string | null;
  level: OverlayLevel;
}

export interface OverlayView {
  corner: OverlayCorner;
  accent: string;
  /** The game's name, or null. */
  game: string | null;
  rows: OverlayRow[];
  /** A short line under the rows ("Hidden: Ctrl+Alt+O shows it again"). */
  note: string | null;
}

export interface OverlayInput {
  live: PerfLive | null;
  media: MediaState | null;
  items: readonly OverlayItem[];
  corner: OverlayCorner;
  accent: string;
  clock24: boolean;
  now: Date;
  note?: string | null;
}

const round = (n: number) => Math.round(n);
const tempLevel = (c: number | null, warn: number, hot: number): OverlayLevel => (c === null ? 'ok' : c >= hot ? 'hot' : c >= warn ? 'warn' : 'ok');
const worst = (a: OverlayLevel, b: OverlayLevel): OverlayLevel => (a === 'hot' || b === 'hot' ? 'hot' : a === 'warn' || b === 'warn' ? 'warn' : 'ok');
const temp = (c: number | null) => (c === null ? null : `${round(c)}°C`);

export function clockText(d: Date, h24: boolean): string {
  const m = String(d.getMinutes()).padStart(2, '0');
  if (h24) return `${String(d.getHours()).padStart(2, '0')}:${m}`;
  const h = d.getHours() % 12 || 12;
  return `${h}:${m} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}

/** A short, single-line "title · artist" (no control characters, at most 48 characters). */
export function songText(m: MediaState | null): string | null {
  if (!m?.found || !m.playing || !m.title.trim()) return null;
  const s = [m.title, m.artist].map((x) => x.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' · ');
  return s.length > 48 ? `${s.slice(0, 47).trimEnd()}…` : s;
}

export function overlayView(i: OverlayInput): OverlayView {
  const on = new Set(i.items);
  const s = i.live?.last ?? null;
  const rows: OverlayRow[] = [];
  if (i.live && on.has('fps')) {
    const fps = s?.fps ?? null;
    rows.push({ id: 'fps', label: 'FPS', value: fps === null ? '–' : String(round(fps)), extra: i.live.fpsTracked ? null : 'off', level: 'ok' });
  }
  if (i.live && (on.has('cpu') || on.has('temps'))) {
    const t = on.has('temps') ? (s?.cpuTemp ?? null) : null;
    const load = on.has('cpu') && s ? `${round(s.cpu)}%` : null;
    if (load || t !== null) rows.push({ id: 'cpu', label: 'CPU', value: load ?? temp(t)!, extra: load ? temp(t) : null, level: worst(load && s!.cpu >= 98 ? 'warn' : 'ok', tempLevel(t, 85, 95)) });
  }
  if (i.live && (on.has('gpu') || on.has('temps'))) {
    const t = on.has('temps') ? (s?.gpuTemp ?? null) : null;
    const load = on.has('gpu') && s?.gpu != null ? `${round(s.gpu)}%` : null;
    if (load || t !== null) rows.push({ id: 'gpu', label: 'GPU', value: load ?? temp(t)!, extra: load ? temp(t) : null, level: tempLevel(t, 80, 88) });
  }
  if (on.has('clock')) rows.push({ id: 'clock', label: 'Time', value: clockText(i.now, i.clock24), extra: null, level: 'ok' });
  const song = on.has('music') ? songText(i.media) : null;
  if (song) rows.push({ id: 'music', label: 'Music', value: song, extra: null, level: 'ok' });
  return { corner: i.corner, accent: i.accent, game: i.live?.game ?? null, rows, note: i.note ?? null };
}

/** Made-up numbers for "Show preview", so the look can be checked without a game. */
export function previewLive(now = Date.now()): PerfLive {
  return { profileId: 'preview', game: 'Preview', startedAt: now, fpsTracked: true, last: { t: 0, fps: 144, cpu: 37, gpu: 92, gpuTemp: 68, cpuTemp: 61, gpuClock: null, gpuPower: null } };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The part of a screen the overlay sits in: the whole screen when the game covers
 * it (borderless fullscreen, where the taskbar is behind the game), otherwise the
 * work area, so a windowed game's overlay stays clear of the taskbar.
 */
export function overlayArea(display: { bounds: Rect; workArea: Rect }, game: Rect | null): Rect {
  const b = display.bounds;
  const covers = game !== null && game.x <= b.x && game.y <= b.y && game.x + game.width >= b.x + b.width && game.y + game.height >= b.y + b.height;
  return covers ? b : display.workArea;
}

/** Whether the window in front belongs to the game (its program file is one of the profile's). */
export function isGameExe(exe: string | null, gameExes: readonly string[]): boolean {
  if (!exe) return false;
  const e = exe.toLowerCase();
  return gameExes.some((g) => g.toLowerCase() === e);
}

/** The overlay window's place: in the chosen corner of `area` (see overlayArea), `margin` px in. */
export function overlayBounds(area: Rect, corner: OverlayCorner, size = { width: 340, height: 220 }, margin = 16): Rect {
  const width = Math.min(size.width, Math.max(0, area.width - 2 * margin));
  const height = Math.min(size.height, Math.max(0, area.height - 2 * margin));
  const left = corner.endsWith('left');
  const top = corner.startsWith('top');
  return {
    x: Math.round(left ? area.x + margin : area.x + area.width - margin - width),
    y: Math.round(top ? area.y + margin : area.y + area.height - margin - height),
    width,
    height,
  };
}

export const OVERLAY_ACCENTS: Record<string, string> = { cyan: 'rgb(46 140 255)', violet: 'rgb(150 122 255)', mint: 'rgb(38 196 146)', amber: 'rgb(240 168 58)' };
