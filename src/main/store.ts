/**
 * Persistent app data (settings, current curve, user presets) in a single
 * JSON file under the app's userData folder. Loaded defensively: every field
 * is validated, and a corrupt file is set aside rather than crashing.
 */
import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import { type EqCurve, cloneCurve, flatCurve, parseCurve } from '../shared/eq';
import { MAX_USER_PRESETS, type Preset, isPresetId, parseStoredPreset } from '../shared/presets';
import { SEARCH_ENGINES, type SearchEngine } from '../shared/browser-url';
import { parseGameProfile } from '../shared/system';
import { ACCENTS, type Accent, BACKGROUNDS, type BackgroundStyle, BOOLEAN_SETTINGS, DEFAULT_SETTINGS, type GameProfile, isHomeBackdrop, type Notice, type Settings } from '../shared/types';
import { cleanName, cleanNotes, cleanWidgets } from '../shared/ipc';
import { cleanOverlayItems, isOverlayCorner } from '../shared/overlay';
import { type FsLike, atomicWrite, nodeFs, readOptional } from './apo/fsops';

export interface PersistedData {
  version: 1;
  curve: EqCurve;
  bypass: boolean;
  activePresetId: string | null;
  userPresets: Preset[];
  settings: Settings;
  gameProfiles: GameProfile[];
}

export function defaultData(): PersistedData {
  return {
    version: 1,
    curve: flatCurve(),
    bypass: false,
    activePresetId: 'builtin:flat',
    userPresets: [],
    settings: { ...DEFAULT_SETTINGS, dashWidgets: [...DEFAULT_SETTINGS.dashWidgets], wideWidgets: [...DEFAULT_SETTINGS.wideWidgets], overlayItems: [...DEFAULT_SETTINGS.overlayItems] },
    gameProfiles: [],
  };
}

export function newUserPresetId(): string {
  return `user:${randomBytes(8).toString('hex')}`;
}

/** Validate a parsed settings document field by field, keeping what is valid. */
export function sanitizeData(raw: unknown, notices: Notice[]): PersistedData {
  const d = defaultData();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    notices.push({ level: 'warning', message: 'Saved settings were unreadable and have been reset to defaults.' });
    return d;
  }
  const o = raw as Record<string, unknown>;
  let dropped = 0;
  try {
    d.curve = parseCurve(o.curve);
  } catch {
    if (o.curve !== undefined) dropped++;
  }
  if (typeof o.bypass === 'boolean') d.bypass = o.bypass;
  if (o.activePresetId === null || isPresetId(o.activePresetId)) d.activePresetId = (o.activePresetId as string | null) ?? null;
  if (Array.isArray(o.userPresets)) {
    const seen = new Set<string>();
    for (const p of o.userPresets.slice(0, MAX_USER_PRESETS)) {
      try {
        const preset = parseStoredPreset(p);
        if (seen.has(preset.id)) continue;
        seen.add(preset.id);
        d.userPresets.push(preset);
      } catch {
        dropped++;
      }
    }
  }
  if (typeof o.settings === 'object' && o.settings !== null) {
    const s = o.settings as Record<string, unknown>;
    for (const k of BOOLEAN_SETTINGS) {
      if (typeof s[k] === 'boolean') d.settings[k] = s[k] as boolean;
    }
    if (ACCENTS.includes(s.accent as Accent)) d.settings.accent = s.accent as Accent;
    if (SEARCH_ENGINES.includes(s.searchEngine as SearchEngine)) d.settings.searchEngine = s.searchEngine as SearchEngine;
    if (BACKGROUNDS.includes(s.background as BackgroundStyle)) d.settings.background = s.background as BackgroundStyle;
    if (s.motion === 'full' || s.motion === 'reduced') d.settings.motion = s.motion;
    for (const k of ['preferredOutput', 'preferredInput'] as const) {
      if (typeof s[k] === 'string' && /^\{0\.0\.[01]\.00000000\}\.\{[0-9a-f-]{36}\}$/.test(s[k] as string)) d.settings[k] = s[k] as string;
    }
    if (typeof s.userName === 'string') d.settings.userName = cleanName(s.userName);
    if (typeof s.notes === 'string') d.settings.notes = cleanNotes(s.notes);
    if (Array.isArray(s.dashWidgets)) d.settings.dashWidgets = cleanWidgets(s.dashWidgets);
    if (Array.isArray(s.wideWidgets)) d.settings.wideWidgets = cleanWidgets(s.wideWidgets);
    if (isHomeBackdrop(s.homeBackdrop)) d.settings.homeBackdrop = s.homeBackdrop;
    if (isOverlayCorner(s.overlayCorner)) d.settings.overlayCorner = s.overlayCorner;
    if (Array.isArray(s.overlayItems)) d.settings.overlayItems = cleanOverlayItems(s.overlayItems);
  }
  if (Array.isArray(o.gameProfiles)) {
    for (const g of o.gameProfiles.slice(0, 100)) {
      try {
        const p = parseGameProfile(g);
        if (!d.gameProfiles.some((x) => x.id === p.id)) d.gameProfiles.push(p);
      } catch {
        dropped++;
      }
    }
  }
  if (d.activePresetId?.startsWith('user:') && !d.userPresets.some((p) => p.id === d.activePresetId)) {
    d.activePresetId = null;
  }
  if (dropped > 0) {
    notices.push({ level: 'warning', message: `${dropped} invalid saved item(s) were ignored when loading settings.` });
  }
  return d;
}

export class Store {
  private data: PersistedData = defaultData();
  private readonly file: string;
  private writing: Promise<void> = Promise.resolve();
  /** The saved file exists but couldn't be read: never overwrite it this session. */
  private readOnly = false;

  constructor(
    private readonly dir: string,
    private readonly fs: FsLike = nodeFs,
  ) {
    this.file = path.join(dir, 'settings.json');
  }

  get filePath(): string {
    return this.file;
  }

  async load(): Promise<Notice[]> {
    const notices: Notice[] = [];
    let raw: Buffer | null = null;
    // A file that exists but can't be read right now (antivirus or a backup tool holding it):
    // try again for a moment. If it still fails, run on defaults WITHOUT saving over it.
    for (let attempt = 0; ; attempt++) {
      try {
        raw = await readOptional(this.fs, this.file);
        break;
      } catch (e) {
        if (attempt >= 4) {
          this.readOnly = true;
          this.data = defaultData();
          notices.push({ level: 'error', message: `Saved settings couldn't be read (${e instanceof Error ? e.message : String(e)}). Defaults are used for now and nothing will be saved, so your settings stay safe. Restart Deism Studio to try again.` });
          return notices;
        }
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    }
    if (!raw) {
      this.data = defaultData();
      return notices;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
    } catch {
      const aside = path.join(this.dir, `settings.corrupt-${Date.now()}.json`);
      await this.fs.rename(this.file, aside).catch(() => undefined);
      notices.push({ level: 'warning', message: `Saved settings were corrupt and were reset. The old file was kept as ${aside}.` });
      this.data = defaultData();
      return notices;
    }
    this.data = sanitizeData(parsed, notices);
    return notices;
  }

  get(): PersistedData {
    return {
      ...this.data,
      curve: cloneCurve(this.data.curve),
      userPresets: this.data.userPresets.map((p) => ({ ...p, curve: cloneCurve(p.curve) })),
      settings: { ...this.data.settings, dashWidgets: [...this.data.settings.dashWidgets], wideWidgets: [...this.data.settings.wideWidgets], overlayItems: [...this.data.settings.overlayItems] },
      gameProfiles: this.data.gameProfiles.map((g) => ({ ...g, exes: [...g.exes], rgb: { ...g.rgb }, display: { ...g.display }, resolution: { ...g.resolution } })),
    };
  }

  /** Apply a mutation and persist atomically. Writes are serialized. */
  async update(mutate: (d: PersistedData) => void): Promise<PersistedData> {
    const next = this.get();
    mutate(next);
    this.data = next;
    if (this.readOnly) return this.get();
    const snapshot = JSON.stringify(this.data, null, 2);
    this.writing = this.writing
      .catch(() => undefined)
      .then(async () => {
        await this.fs.mkdir(this.dir, { recursive: true });
        await atomicWrite(this.fs, this.file, Buffer.from(snapshot, 'utf8'));
      });
    await this.writing;
    return this.get();
  }
}
