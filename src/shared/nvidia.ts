/**
 * NVIDIA driver settings (the same per-program and global settings as the
 * NVIDIA Control Panel's "Manage 3D settings"), and per-game CPU priority.
 *
 * Setting ids and values are from NVIDIA's public NVAPI headers
 * (NvApiDriverSettings.h). The driver on the development PC confirmed every
 * id below by name ("Frame Rate Limiter", "Maximum pre-rendered frames", …).
 */
import { ValidationError } from './eq';

export type NvKey = 'maxFps' | 'lowLatency' | 'power' | 'vsync' | 'gsync' | 'textureQuality' | 'aniso' | 'anisoOpt' | 'negLod' | 'fxaa' | 'dlssPreset' | 'threaded' | 'refresh';

export interface NvOption {
  value: number;
  label: string;
}

export interface NvSettingDef {
  key: NvKey;
  id: number;
  label: string;
  help: string;
  /** 'fps' = a number (0 = off); otherwise a fixed list. */
  kind: 'fps' | 'list';
  options: NvOption[];
  /** What we'd suggest for competitive games, if anything. */
  suggest: number | null;
  /**
   * A second driver setting that must be set together with this one (written with
   * alue whenever this one is set, and removed with it). E.g. an anisotropic level
   * only applies when the selector says "use this level".
   */
  companion?: { id: number; value: number };
}

export const NV_SETTINGS: readonly NvSettingDef[] = [
  {
    key: 'maxFps',
    id: 0x10835002,
    label: 'Max frame rate',
    help: 'Caps the frame rate. A cap a few fps under your monitor\'s refresh rate keeps frame times even and lowers latency with G-SYNC. Off = no cap.',
    kind: 'fps',
    options: [],
    suggest: null,
  },
  {
    key: 'lowLatency',
    id: 0x007ba09e,
    label: 'Low latency mode',
    help: 'On keeps at most one frame waiting for the graphics card, which lowers input lag in games limited by the GPU. Games with NVIDIA Reflex use their own setting instead.',
    kind: 'list',
    options: [
      { value: 0, label: 'Off' },
      { value: 1, label: 'On' },
    ],
    suggest: 1,
  },
  {
    key: 'power',
    id: 0x1057eb71,
    label: 'Power management mode',
    help: 'Prefer maximum performance keeps the graphics card clocked up while this game runs, so frame times stay steady.',
    kind: 'list',
    options: [
      { value: 0, label: 'Adaptive' },
      { value: 1, label: 'Prefer maximum performance' },
    ],
    suggest: 1,
  },
  {
    key: 'vsync',
    id: 0x00a879cf,
    label: 'Vertical sync',
    help: 'Off gives the lowest latency but can tear. Fast avoids tearing at very high frame rates. With G-SYNC, many players use On together with a frame cap.',
    kind: 'list',
    options: [
      { value: 0x60925292, label: 'Use the 3D application setting' },
      { value: 0x08416747, label: 'Off' },
      { value: 0x47814940, label: 'On' },
      { value: 0x18888888, label: 'Fast' },
    ],
    suggest: null,
  },
  {
    key: 'gsync',
    id: 0x10a879cf, // VRR_APP_OVERRIDE
    label: 'G-SYNC / variable refresh',
    help: 'Lets your screen refresh exactly when a frame is ready (no tearing, little lag). Turn it off for a game that flickers or stutters with it.',
    kind: 'list',
    options: [
      { value: 0, label: 'On (when the screen supports it)' },
      { value: 1, label: 'Off for this game' },
      { value: 4, label: 'Fixed refresh rate' },
    ],
    suggest: null,
  },
  {
    key: 'dlssPreset',
    id: 0x10e41df3, // NGX_DLSS_SR_OVERRIDE_RENDER_PRESET_SELECTION
    label: 'DLSS model override',
    help: 'Makes a game that has DLSS use a newer DLSS model, like the NVIDIA app\'s "DLSS Override". Latest is sharper in motion; turn DLSS on in the game itself. Needs an RTX card and a recent driver.',
    kind: 'list',
    options: [
      { value: 0x00ffffff, label: 'Latest model' },
      { value: 11, label: 'Preset K (transformer)' },
      { value: 10, label: 'Preset J (transformer)' },
      { value: 5, label: 'Preset E (older, CNN)' },
    ],
    suggest: null,
    companion: { id: 0x10e41e01, value: 1 }, // NGX_DLSS_SR_OVERRIDE = ON
  },
  {
    key: 'textureQuality',
    id: 0x00ce2691,
    label: 'Texture filtering - Quality',
    help: 'High performance trades a little texture sharpness for a few fps. The difference is small on modern cards.',
    kind: 'list',
    options: [
      { value: 0xfffffff6, label: 'High quality' },
      { value: 0, label: 'Quality' },
      { value: 10, label: 'Performance' },
      { value: 20, label: 'High performance' },
    ],
    suggest: null,
  },
  {
    key: 'aniso',
    id: 0x101e61a9, // ANISO_MODE_LEVEL
    label: 'Anisotropic filtering',
    help: 'Keeps floors and walls sharp at an angle. 16x costs almost nothing on modern cards; it overrides the game\'s own setting.',
    kind: 'list',
    options: [
      { value: 1, label: 'Off' },
      { value: 2, label: '2x' },
      { value: 4, label: '4x' },
      { value: 8, label: '8x' },
      { value: 16, label: '16x' },
    ],
    suggest: null,
    companion: { id: 0x10d2bb16, value: 1 }, // ANISO_MODE_SELECTOR = user
  },
  {
    key: 'anisoOpt',
    id: 0x00e73211, // PS_TEXFILTER_ANISO_OPTS2
    label: 'Anisotropic sample optimization',
    help: 'Uses fewer texture samples for a tiny fps gain, at the cost of slight shimmering.',
    kind: 'list',
    options: [
      { value: 0, label: 'Off' },
      { value: 1, label: 'On' },
    ],
    suggest: null,
  },
  {
    key: 'negLod',
    id: 0x0019bb68, // PS_TEXFILTER_NO_NEG_LODBIAS
    label: 'Negative LOD bias',
    help: 'Clamp stops some games from making textures over-sharp, which shimmers in motion. Allow keeps the game\'s choice.',
    kind: 'list',
    options: [
      { value: 0, label: 'Allow' },
      { value: 1, label: 'Clamp' },
    ],
    suggest: null,
  },
  {
    key: 'fxaa',
    id: 0x1074c972, // FXAA_ENABLE
    label: 'FXAA (driver anti-aliasing)',
    help: 'Smooths jagged edges in any game for almost no fps, but makes the picture slightly softer. Leave off if the game has its own anti-aliasing.',
    kind: 'list',
    options: [
      { value: 0, label: 'Off' },
      { value: 1, label: 'On' },
    ],
    suggest: null,
  },
  {
    key: 'threaded',
    id: 0x20c1221e,
    label: 'Threaded optimization',
    help: 'Lets the driver use more CPU threads. Usually best left on Auto; some older OpenGL games run better with it off.',
    kind: 'list',
    options: [
      { value: 1, label: 'On' },
      { value: 2, label: 'Off' },
    ],
    suggest: null,
  },
  {
    key: 'refresh',
    id: 0x0064b541,
    label: 'Preferred refresh rate',
    help: 'Highest available makes the game use your monitor\'s top refresh rate even if it asks for less.',
    kind: 'list',
    options: [
      { value: 0, label: 'Application-controlled' },
      { value: 1, label: 'Highest available' },
    ],
    suggest: 1,
  },
];

export const NV_KEYS: readonly NvKey[] = NV_SETTINGS.map((s) => s.key);
export const nvDef = (k: NvKey): NvSettingDef => NV_SETTINGS.find((s) => s.key === k)!;

/** A setting as the driver has it for one profile. value null = not set here (the global / driver default applies). */
export interface NvValue {
  key: NvKey;
  value: number | null;
  /** NVIDIA set this value for the game (not you). */
  nvidiaDefault: boolean;
}

export type CpuPriority = 'high' | 'above' | null;

export interface NvidiaState {
  available: boolean;
  reason: string | null;
  dryRun: boolean;
  /** Global settings (the driver's base profile). */
  global: NvValue[];
}

export interface GameTuneView {
  profileId: string;
  nvidia: { available: boolean; reason: string | null; profileName: string | null; values: NvValue[]; global: NvValue[] };
  cpuPriority: CpuPriority;
  dryRun: boolean;
}

/** Changes to apply: a value, or null to go back to the global/driver default. Keys not present are left alone. */
export type NvChange = Partial<Record<NvKey, number | null>>;

export function vNvChange(input: unknown): NvChange {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new ValidationError('Settings must be an object');
  const out: NvChange = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!NV_KEYS.includes(k as NvKey)) throw new ValidationError(`Unknown graphics setting "${k.slice(0, 30)}"`);
    const def = nvDef(k as NvKey);
    if (v === null) {
      out[def.key] = null;
      continue;
    }
    if (typeof v !== 'number' || !Number.isInteger(v)) throw new ValidationError(`${def.label}: invalid value`);
    if (def.kind === 'fps') {
      if (v !== 0 && (v < 20 || v > 1000)) throw new ValidationError('Max frame rate must be Off or between 20 and 1000 fps');
    } else if (!def.options.some((o) => o.value === v)) throw new ValidationError(`${def.label}: invalid value`);
    out[def.key] = v;
  }
  return out;
}

export function vCpuPriority(v: unknown): CpuPriority {
  if (v === null || v === 'high' || v === 'above') return v;
  throw new ValidationError('CPU priority must be High, Above normal or Normal');
}

export function nvValueLabel(key: NvKey, value: number | null): string {
  if (value === null) return 'Not set';
  const def = nvDef(key);
  if (def.kind === 'fps') return value === 0 ? 'Off' : `${value} fps`;
  return def.options.find((o) => o.value === value)?.label ?? `Custom (0x${(value >>> 0).toString(16)})`;
}

/** NVAPI status codes we explain. */
export function nvError(rc: number): string {
  switch (rc) {
    case -137:
      return 'needs administrator rights';
    case -3:
      return 'no NVIDIA graphics driver was found';
    case -160:
      return 'that setting is not set';
    case -163:
      return 'the NVIDIA profile was not found';
    case -166:
      return 'the program is not in any NVIDIA profile';
    case -9:
      return 'this NVIDIA driver is too old or too new for this request';
    default:
      return `the NVIDIA driver returned error ${rc}`;
  }
}
