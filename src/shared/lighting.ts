/**
 * RGB lighting run by Deism Studio (through OpenRGB): the settings, their
 * checks, and the maths that turns them into one colour per LED at a moment
 * in time. Shared so the app's preview and the real LEDs use the same code.
 */

export type Rgb = [number, number, number];

export const LIGHT_EFFECTS = ['static', 'breathing', 'spectrum', 'wave', 'temperature', 'off'] as const;
export type LightEffect = (typeof LIGHT_EFFECTS)[number];

export const EFFECT_INFO: Record<LightEffect, { name: string; help: string }> = {
  static: { name: 'Static', help: 'One steady colour. Each device and zone can have its own.' },
  breathing: { name: 'Breathing', help: 'Fades in and out, using the same colours as Static.' },
  spectrum: { name: 'Colour cycle', help: 'Every LED slowly goes through all colours together.' },
  wave: { name: 'Rainbow wave', help: 'A rainbow that runs along each device.' },
  temperature: { name: 'Temperature', help: 'Cool colour when the CPU is cool, hot colour from 85 °C. Needs the fan helper for the temperature.' },
  off: { name: 'Off', help: 'Turns the lights off.' },
};

/** One device's own settings. `color` and `zones` are used by Static and Breathing. */
export interface LightDevice {
  /** Deism Studio drives this device. Off: its lights are left as they are. */
  on: boolean;
  /** Own colour instead of the main colour (null: use the main colour). */
  color: string | null;
  /** Zone name → colour. */
  zones: Record<string, string>;
}

export interface LightingConfig {
  /** Deism Studio is driving the lights (false: OpenRGB's own colours are back). */
  active: boolean;
  effect: LightEffect;
  /** Main colour; for Temperature the cool colour. */
  color: string;
  /** Hot colour for Temperature. */
  color2: string;
  /** 1 (slow) to 10 (fast). */
  speed: number;
  /** 0 to 100 %. */
  brightness: number;
  /** Device key → its settings. */
  devices: Record<string, LightDevice>;
}

export const DEFAULT_LIGHTING: LightingConfig = Object.freeze({
  active: false,
  effect: 'static',
  color: '#5ee1ff',
  color2: '#ff3b30',
  speed: 5,
  brightness: 100,
  devices: {},
}) as LightingConfig;

/** A device as the lighting maths sees it: LED count and its zones in LED order. */
export interface LightTarget {
  key: string;
  leds: number;
  zones: { name: string; leds: number }[];
}

const HEX = /^#[0-9a-f]{6}$/i;
const isHex = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);
const KEY = /^[\w .:#|()+\-[\]/]{1,120}$/;

/** Checks lighting settings from disk or the window; anything wrong falls back to the default. */
export function cleanLighting(v: unknown): LightingConfig | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const num = (x: unknown, lo: number, hi: number, d: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : d);
  const devices: Record<string, LightDevice> = {};
  if (o.devices && typeof o.devices === 'object') {
    for (const [k, d] of Object.entries(o.devices as Record<string, unknown>).slice(0, 64)) {
      if (!KEY.test(k) || !d || typeof d !== 'object') continue;
      const dd = d as Record<string, unknown>;
      const zones: Record<string, string> = {};
      if (dd.zones && typeof dd.zones === 'object') {
        for (const [z, c] of Object.entries(dd.zones as Record<string, unknown>).slice(0, 64)) if (z.length > 0 && z.length <= 80 && isHex(c)) zones[z] = c.toLowerCase();
      }
      devices[k] = { on: dd.on !== false, color: isHex(dd.color) ? dd.color.toLowerCase() : null, zones };
    }
  }
  return {
    active: o.active === true,
    effect: (LIGHT_EFFECTS as readonly string[]).includes(o.effect as string) ? (o.effect as LightEffect) : 'static',
    color: isHex(o.color) ? o.color.toLowerCase() : DEFAULT_LIGHTING.color,
    color2: isHex(o.color2) ? o.color2.toLowerCase() : DEFAULT_LIGHTING.color2,
    speed: num(o.speed, 1, 10, DEFAULT_LIGHTING.speed),
    brightness: num(o.brightness, 0, 100, DEFAULT_LIGHTING.brightness),
    devices,
  };
}

export function hexRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`;
}

/** Hue 0–360 at full saturation and value. */
export function hueRgb(h: number): Rgb {
  const x = (((h % 360) + 360) % 360) / 60;
  const i = Math.floor(x);
  const f = x - i;
  const q = Math.round(255 * (1 - f));
  const t = Math.round(255 * f);
  return ([[255, t, 0], [q, 255, 0], [0, 255, t], [0, q, 255], [t, 0, 255], [255, 0, q]] as Rgb[])[i % 6]!;
}

const mix = (a: Rgb, b: Rgb, k: number): Rgb => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

/** Does the effect change over time (needs frames), or is one write enough? */
export function isAnimated(effect: LightEffect): boolean {
  return effect === 'breathing' || effect === 'spectrum' || effect === 'wave' || effect === 'temperature';
}

/** Milliseconds for one breath / one trip round the colour wheel at a speed of 1–10. */
export function effectPeriod(effect: LightEffect, speed: number): number {
  const s = Math.min(10, Math.max(1, speed));
  if (effect === 'breathing') return Math.round(8000 - (s - 1) * 700); // 8 s … 1.7 s
  return Math.round(24000 - (s - 1) * 2400); // 24 s … 2.4 s
}

/** Temperatures for the Temperature effect: fully cool colour at or below, fully hot at or above. */
export const TEMP_RANGE = { cool: 40, hot: 85 } as const;

/** The static colour of each LED: zone colour, else device colour, else the main colour. */
function staticColors(cfg: LightingConfig, dev: LightTarget): Rgb[] {
  const d = cfg.devices[dev.key];
  const base = hexRgb(d?.color ?? cfg.color);
  const out: Rgb[] = [];
  for (const z of dev.zones) {
    const c = d?.zones[z.name] ? hexRgb(d.zones[z.name]!) : base;
    for (let i = 0; i < z.leds && out.length < dev.leds; i++) out.push(c);
  }
  while (out.length < dev.leds) out.push(base);
  return out;
}

/**
 * The colour of every LED of one device at time `t` (ms), or null when the
 * device isn't driven by Deism Studio. `tempC` is the CPU temperature for the
 * Temperature effect.
 */
export function frameFor(cfg: LightingConfig, dev: LightTarget, t: number, tempC: number | null = null): Rgb[] | null {
  if (cfg.devices[dev.key]?.on === false || dev.leds <= 0) return null;
  const n = dev.leds;
  const k = cfg.brightness / 100;
  let out: Rgb[];
  switch (cfg.effect) {
    case 'off':
      return Array.from({ length: n }, () => [0, 0, 0] as Rgb);
    case 'static':
      out = staticColors(cfg, dev);
      break;
    case 'breathing': {
      const p = effectPeriod('breathing', cfg.speed);
      const level = 0.06 + 0.94 * (0.5 - 0.5 * Math.cos((2 * Math.PI * (t % p)) / p));
      out = staticColors(cfg, dev).map((c) => mix([0, 0, 0], c, level));
      break;
    }
    case 'spectrum': {
      const c = hueRgb((360 * (t % effectPeriod('spectrum', cfg.speed))) / effectPeriod('spectrum', cfg.speed));
      out = Array.from({ length: n }, () => c);
      break;
    }
    case 'wave': {
      const p = effectPeriod('wave', cfg.speed);
      const h0 = (360 * (t % p)) / p;
      out = Array.from({ length: n }, (_, i) => hueRgb(h0 + (360 * i) / Math.max(n, 12)));
      break;
    }
    case 'temperature': {
      const x = tempC === null ? 0 : Math.min(1, Math.max(0, (tempC - TEMP_RANGE.cool) / (TEMP_RANGE.hot - TEMP_RANGE.cool)));
      const c = mix(hexRgb(cfg.color), hexRgb(cfg.color2), x);
      out = Array.from({ length: n }, () => c);
      break;
    }
  }
  return out.map((c) => [Math.round(c[0] * k), Math.round(c[1] * k), Math.round(c[2] * k)] as Rgb);
}

/** A stable key for a device across restarts and re-plugging: its name and serial (or location). */
export function deviceKey(name: string, serial: string, location: string, taken: Set<string>): string {
  const id = serial.trim() || location.trim();
  let h = 5381;
  for (let i = 0; i < id.length; i++) h = ((h << 5) + h + id.charCodeAt(i)) >>> 0;
  const base = `${name.replace(/[^\w .()+\-]/g, '').trim().slice(0, 80) || 'Device'}#${h.toString(16)}`;
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base}-${i}`;
  taken.add(key);
  return key;
}
