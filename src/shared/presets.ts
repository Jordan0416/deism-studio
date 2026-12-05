import { BAND_COUNT, CONTROL_CHARS, type EqCurve, ValidationError, flatCurve, parseCurve } from './eq';

export interface Preset {
  id: string;
  name: string;
  builtIn: boolean;
  description: string;
  curve: EqCurve;
}

export const PRESET_NAME_MAX = 40;
export const MAX_USER_PRESETS = 200;
export const MAX_IMPORT_PRESETS = 100;
export const MAX_IMPORT_BYTES = 256 * 1024;
export const PRESET_FILE_FORMAT = 'deism-studio-presets';
export const PRESET_FILE_VERSION = 1;

/**
 * Starting presets. These are adjustable starting points - they shape
 * frequency balance only and do not guarantee any listening or competitive
 * advantage.
 */
export const BUILTIN_PRESETS: readonly Preset[] = Object.freeze([
  {
    id: 'builtin:flat',
    name: 'Flat',
    builtIn: true,
    description: 'No EQ. Every band at 0 dB, high-pass off. The neutral reference.',
    curve: flatCurve(),
  },
  {
    id: 'builtin:music',
    name: 'Music',
    builtIn: true,
    description: 'Gentle low-end and treble lift for casual listening. A starting point to tune by ear.',
    curve: { preamp: 0, bands: [3, 2.5, 1.5, 0, -0.5, 0, 0.5, 1.5, 2, 2], highPass: { enabled: false, frequency: 25 } },
  },
  {
    id: 'builtin:voice',
    name: 'Voice',
    builtIn: true,
    description: 'Trims rumble and lifts the presence range to help speech stand out. Adjust to taste.',
    curve: { preamp: 0, bands: [-3, -2, -1, -1, 0, 1, 2.5, 2, 0.5, -0.5], highPass: { enabled: true, frequency: 80 } },
  },
  {
    id: 'builtin:footstep',
    name: 'Footstep Focus',
    builtIn: true,
    description:
      'Reduces deep bass and lifts upper mids where many game effects sit. An adjustable starting point, not a guaranteed competitive advantage.',
    curve: { preamp: 0, bands: [-3, -3, -2, -1, 0, 1, 3, 4, 2, 0], highPass: { enabled: true, frequency: 25 } },
  },
]);

export function findBuiltin(id: string): Preset | undefined {
  return BUILTIN_PRESETS.find((p) => p.id === id);
}

/** Normalise a user-supplied preset name. Throws if nothing usable remains. */
export function sanitizePresetName(input: unknown): string {
  if (typeof input !== 'string') throw new ValidationError('Preset name must be text');
  // eslint-disable-next-line no-control-regex
  const cleaned = input.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) throw new ValidationError('Preset name cannot be empty');
  return [...cleaned].slice(0, PRESET_NAME_MAX).join('');
}

const USER_ID_RE = /^user:[a-f0-9]{8,32}$/;

export function isUserPresetId(id: unknown): id is string {
  return typeof id === 'string' && USER_ID_RE.test(id);
}

export function isPresetId(id: unknown): id is string {
  return isUserPresetId(id) || (typeof id === 'string' && BUILTIN_PRESETS.some((p) => p.id === id));
}

/** Validate a stored user preset (from settings.json). */
export function parseStoredPreset(input: unknown): Preset {
  if (typeof input !== 'object' || input === null) throw new ValidationError('preset must be an object');
  const o = input as Record<string, unknown>;
  if (!isUserPresetId(o.id)) throw new ValidationError('preset id is invalid');
  return {
    id: o.id,
    name: sanitizePresetName(o.name),
    builtIn: false,
    description: typeof o.description === 'string' ? o.description.slice(0, 200) : '',
    curve: parseCurve(o.curve, 'preset.curve'),
  };
}

export interface ExportedPreset {
  name: string;
  preamp: number;
  bands: number[];
  highPass: { enabled: boolean; frequency: number };
}

export interface PresetFile {
  format: typeof PRESET_FILE_FORMAT;
  version: typeof PRESET_FILE_VERSION;
  bands: number[];
  presets: ExportedPreset[];
}

export function buildPresetFile(presets: readonly Preset[], bandFreqs: readonly number[]): PresetFile {
  return {
    format: PRESET_FILE_FORMAT,
    version: PRESET_FILE_VERSION,
    bands: [...bandFreqs],
    presets: presets.map((p) => ({
      name: p.name,
      preamp: p.curve.preamp,
      bands: [...p.curve.bands],
      highPass: { ...p.curve.highPass },
    })),
  };
}

export interface ImportResult {
  presets: { name: string; curve: EqCurve }[];
  warnings: string[];
}

/**
 * Parse an untrusted preset JSON document. The envelope and types are
 * strict; numeric values are clamped. Accepts the export envelope or a
 * single bare preset object.
 */
export function parsePresetFile(text: string): ImportResult {
  if (typeof text !== 'string') throw new ValidationError('File content must be text');
  if (text.length > MAX_IMPORT_BYTES) throw new ValidationError('File is too large to be a preset file');
  let doc: unknown;
  try {
    doc = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new ValidationError('File is not valid JSON');
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    throw new ValidationError('Preset file must be a JSON object');
  }
  const o = doc as Record<string, unknown>;
  let rawList: unknown[];
  if (o.format === PRESET_FILE_FORMAT) {
    if (o.version !== PRESET_FILE_VERSION) throw new ValidationError(`Unsupported preset file version: ${String(o.version)}`);
    if (o.bands !== undefined) {
      const ok =
        Array.isArray(o.bands) &&
        o.bands.length === BAND_COUNT &&
        o.bands.every((v, i) => v === [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000][i]);
      if (!ok) throw new ValidationError('Preset file uses a different band layout');
    }
    if (!Array.isArray(o.presets)) throw new ValidationError('"presets" must be an array');
    rawList = o.presets;
  } else if ('bands' in o && 'name' in o) {
    rawList = [o];
  } else {
    throw new ValidationError('Not a Deism Studio preset file');
  }
  if (rawList.length === 0) throw new ValidationError('Preset file contains no presets');
  if (rawList.length > MAX_IMPORT_PRESETS) throw new ValidationError(`Too many presets (max ${MAX_IMPORT_PRESETS})`);

  const warnings: string[] = [];
  const presets = rawList.map((raw, i) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new ValidationError(`Preset ${i + 1} must be an object`);
    }
    const p = raw as Record<string, unknown>;
    const name = sanitizePresetName(p.name);
    const curve = parseCurve(
      { preamp: p.preamp ?? 0, bands: p.bands, highPass: p.highPass ?? { enabled: false, frequency: 25 } },
      `presets[${i}]`,
    );
    const changed =
      curve.preamp !== p.preamp ||
      (Array.isArray(p.bands) && p.bands.some((b, j) => b !== curve.bands[j]));
    if (changed && p.preamp !== undefined) warnings.push(`"${name}": values outside the allowed range were clamped`);
    return { name, curve };
  });
  return { presets, warnings };
}
