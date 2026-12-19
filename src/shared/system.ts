/**
 * Pure logic for the System and Games pages: display gamma ramps, NVIDIA
 * vibrance mapping, gaming recommendations and game-profile validation.
 */
import { ValidationError, clamp } from './eq';
import { sanitizePresetName } from './presets';
import { isIntelRaptor } from './crash';
import type { DisplayColor, GameProfile, NetworkInfo, PcSpecs, PingResult, PowerPlanChoice, ProfileResolution, Recommendation, ScreenModes, TweakState } from './types';

// ----- display colour ----------------------------------------------------

const num = (v: unknown, field: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ValidationError(`${field} must be a number`);
  return v;
};

export function parseDisplayColor(input: unknown): DisplayColor {
  if (typeof input !== 'object' || input === null) throw new ValidationError('Display colour must be an object');
  const o = input as Record<string, unknown>;
  return {
    brightness: Math.round(clamp(num(o.brightness, 'brightness'), -50, 50)),
    contrast: Math.round(clamp(num(o.contrast, 'contrast'), -50, 50)),
    gamma: Math.round(clamp(num(o.gamma, 'gamma'), 50, 200)),
    temperature: Math.round(clamp(num(o.temperature, 'temperature'), -50, 50)),
    vibrance: o.vibrance === null || o.vibrance === undefined ? null : Math.round(clamp(num(o.vibrance, 'vibrance'), 50, 100)),
    // Older saved profiles have no hue: leave it unchanged.
    hue: o.hue === null || o.hue === undefined ? null : ((Math.round(num(o.hue, 'hue')) % 360) + 360) % 360,
  };
}

export function isNeutralColor(c: DisplayColor): boolean {
  return c.brightness === 0 && c.contrast === 0 && c.gamma === 100 && c.temperature === 0;
}

/**
 * 3 x 256 16-bit gamma ramp (R, G, B) for SetDeviceGammaRamp. Order of
 * operations: gamma curve, contrast around mid-grey, brightness offset,
 * per-channel colour temperature. Output is monotonic and clamped.
 */
export function buildGammaRamp(c: DisplayColor): Uint16Array {
  const ramp = new Uint16Array(768);
  const g = c.gamma / 100;
  const contrast = 1 + c.contrast / 100;
  const bright = c.brightness / 200;
  const t = c.temperature / 50; // -1 warm .. +1 cool
  const gain = t < 0 ? [1, 1 + 0.12 * t, 1 + 0.3 * t] : [1 - 0.25 * t, 1 - 0.08 * t, 1];
  for (let i = 0; i < 256; i++) {
    let v = Math.pow(i / 255, 1 / g);
    v = (v - 0.5) * contrast + 0.5 + bright;
    for (let ch = 0; ch < 3; ch++) {
      const out = clamp(v * gain[ch]!, 0, 1);
      ramp[ch * 256 + i] = Math.round(out * 65535);
    }
  }
  // Enforce monotonic non-decreasing per channel (Windows rejects some others).
  for (let ch = 0; ch < 3; ch++) {
    for (let i = 1; i < 256; i++) {
      const k = ch * 256 + i;
      if (ramp[k]! < ramp[k - 1]!) ramp[k] = ramp[k - 1]!;
    }
  }
  return ramp;
}

export function isIdentityRamp(r: Uint16Array, tolerance = 512): boolean {
  for (let ch = 0; ch < 3; ch++) {
    for (let i = 0; i < 256; i++) if (Math.abs(r[ch * 256 + i]! - i * 257) > tolerance) return false;
  }
  return true;
}

/** NVIDIA control panel shows 50 % (= level 0) .. 100 % (= max level). */
export function vibranceToLevel(percent: number, maxLevel: number): number {
  return Math.round(((clamp(percent, 50, 100) - 50) / 50) * maxLevel);
}
export function levelToVibrance(level: number, maxLevel: number): number {
  return maxLevel > 0 ? Math.round(50 + (clamp(level, 0, maxLevel) / maxLevel) * 50) : 50;
}

// ----- recommendations ----------------------------------------------------

function monthsSince(iso: string | null): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : (Date.now() - d.getTime()) / (30.44 * 24 * 3600 * 1000);
}

/**
 * Kit speed encoded in common DDR4/DDR5 part numbers, e.g. G.Skill F5-6000J3636F16G,
 * Corsair CMK32GX5M2B6000C36, Kingston KF560C36BBE-16 (DDR5, "60" -> 6000), TeamGroup FF3D532G6000HC38A.
 */
export function kitSpeedFromPart(part: string): number | null {
  const p = part.toUpperCase();
  const kingston = /^KF([45])(\d{2})C\d/.exec(p); // generation digit, then speed in hundreds
  if (kingston) return Number(kingston[2]) * 100;
  for (const m of p.matchAll(/(\d{4})/g)) {
    const v = Number(m[1]);
    if (v >= 2133 && v <= 9600 && (v % 100 === 0 || [2133, 2666, 2933, 3466].includes(v))) return v;
  }
  return null;
}

/** Gaming advice from real readings only. Nothing here is guessed. */
export function recommendations(specs: PcSpecs | null, tweaks: TweakState[]): Recommendation[] {
  const out: Recommendation[] = [];

  for (const d of specs?.displays ?? []) {
    if (d.maxRefreshHz > d.refreshHz + 1) {
      out.push({
        id: `refresh-${d.device}`,
        level: 'warn',
        title: `${d.name} runs at ${d.refreshHz} Hz but supports ${d.maxRefreshHz} Hz`,
        detail: `Raising the refresh rate is one of the most noticeable upgrades for games. Set ${d.maxRefreshHz} Hz in Advanced display settings.`,
        action: { kind: 'openSettings', uri: 'ms-settings:display-advanced', label: 'Open display settings' },
      });
    } else if (d.refreshHz > 0) {
      out.push({ id: `refresh-${d.device}`, level: 'good', title: `${d.name} is at its highest refresh rate (${d.refreshHz} Hz)`, detail: '', action: null });
    }
  }

  const mods = specs?.memory.modules ?? [];
  if (mods.length && mods.every((m) => m.configuredMhz > 0)) {
    // Windows reports the JEDEC fallback speed; the kit's real (XMP/EXPO) rating is usually in its part number.
    const kit = Math.max(...mods.map((m) => Math.max(m.ratedMhz, kitSpeedFromPart(m.part) ?? 0)));
    const running = Math.min(...mods.map((m) => m.configuredMhz));
    if (kit > 0 && running < kit * 0.92) {
      out.push({
        id: 'ram-xmp',
        level: 'suggest',
        title: `Memory runs at ${running} MT/s, but the kit is rated ${kit} MT/s`,
        detail: `The part number (${mods[0]!.part || 'unknown'}) indicates a ${kit} MT/s kit. Enabling XMP/EXPO in the BIOS usually helps CPU-bound games. If the PC becomes unstable, turn it back off. The BIOS card below shows where it is and can restart you straight into the BIOS.`,
        action: null,
      });
    } else if (kit > 0) {
      out.push({ id: 'ram-xmp', level: 'good', title: `Memory runs at its rated speed (${running} MT/s)`, detail: '', action: null });
    }
  }

  const cpu = specs?.cpu;
  if (cpu && isIntelRaptor(cpu.name)) {
    const code = cpu.microcode ? parseInt(cpu.microcode, 16) : NaN;
    if (Number.isFinite(code) && code < 0x12b) {
      out.push({
        id: 'intel-microcode',
        level: 'warn',
        title: `CPU microcode 0x${code.toString(16).toUpperCase()} is older than Intel's 0x12B stability fix`,
        detail: 'Intel 13th/14th Gen desktop CPUs need a BIOS with microcode 0x12B or newer to prevent voltage-related degradation. Update your motherboard BIOS.',
        action: null,
      });
    } else if (Number.isFinite(code)) {
      out.push({ id: 'intel-microcode', level: 'good', title: `CPU microcode 0x${code.toString(16).toUpperCase()} includes Intel's 13th/14th Gen stability fixes`, detail: '', action: null });
    }
  }
  if (specs?.wheaLast30Days !== null && specs?.wheaLast30Days !== undefined) {
    const n = specs.wheaLast30Days;
    out.push(
      n > 0
        ? { id: 'whea', level: 'warn', title: `${n} Windows hardware error${n === 1 ? '' : 's'} (WHEA) in the last 30 days`, detail: 'WHEA errors can point to unstable hardware (CPU, memory, PCIe). Check Event Viewer > System > WHEA-Logger for details.', action: null }
        : { id: 'whea', level: 'good', title: 'No Windows hardware errors (WHEA) in the last 30 days', detail: '', action: null },
    );
  }

  for (const g of specs?.gpus ?? []) {
    const m = monthsSince(g.driverDate);
    if (m !== null && m > 6 && /nvidia|amd|radeon|intel\(r\) arc/i.test(g.name)) {
      out.push({ id: `driver-${g.name}`, level: 'suggest', title: `${g.name} driver is ${Math.floor(m)} months old`, detail: 'New GPU drivers often include game-specific fixes and performance improvements.', action: null });
    }
  }
  if (specs?.hags === false) {
    out.push({
      id: 'hags',
      level: 'info',
      title: 'Hardware-accelerated GPU scheduling is off',
      detail: 'Can slightly reduce latency on modern GPUs; results vary by game. Requires a restart. Changed in Windows Graphics settings.',
      action: { kind: 'openSettings', uri: 'ms-settings:display-advancedgraphics', label: 'Open graphics settings' },
    });
  }
  const sd = specs?.systemDrive;
  if (sd && sd.sizeGb > 0 && sd.freeGb / sd.sizeGb < 0.1) {
    out.push({ id: 'disk', level: 'warn', title: `Drive ${sd.letter} is almost full (${sd.freeGb.toFixed(0)} GB free)`, detail: 'Low free space slows updates, shader caches and game installs.', action: null });
  }

  for (const tw of tweaks) {
    if (!tw.available || tw.on === null || tw.recommended === null) continue;
    if (tw.on !== tw.recommended) {
      out.push({ id: `tweak-${tw.id}`, level: 'suggest', title: `${tw.recommended ? 'Turn on' : 'Turn off'}: ${tw.title}`, detail: tw.recommendNote, action: { kind: 'tweak', tweak: tw.id, on: tw.recommended } });
    }
  }
  const order = { warn: 0, suggest: 1, info: 2, good: 3 } as const;
  return out.sort((a, b) => order[a.level] - order[b.level]);
}

// ----- network --------------------------------------------------------------------

/** Network advice from real measurements only. */
export function networkRecommendations(info: NetworkInfo | null, pings: PingResult[]): Recommendation[] {
  const out: Recommendation[] = [];
  const main = info?.adapters.find((a) => a.gateway) ?? info?.adapters[0];
  if (main?.kind === 'wifi') {
    out.push({ id: 'net-wifi', level: 'suggest', title: 'You are on Wi-Fi', detail: 'A wired Ethernet connection usually gives lower and steadier ping in online games.', action: null });
    const sig = info?.wifi?.signalPct ?? null;
    if (sig !== null && sig < 60) out.push({ id: 'net-signal', level: 'warn', title: `Wi-Fi signal is weak (${sig}%)`, detail: 'Move closer to the router, use the 5 GHz band, or switch to Ethernet.', action: null });
  } else if (main?.kind === 'ethernet') {
    out.push({ id: 'net-wired', level: 'good', title: `Wired connection${main.linkMbps ? ` at ${main.linkMbps >= 1000 ? `${main.linkMbps / 1000} Gbps` : `${main.linkMbps} Mbps`}` : ''}`, detail: '', action: null });
    if (main.linkMbps !== null && main.linkMbps < 1000) out.push({ id: 'net-link', level: 'info', title: `Ethernet link is ${main.linkMbps} Mbps`, detail: 'A 1 Gbps link is standard; 100 Mbps can mean a damaged or old cable (Cat5) or port.', action: null });
  }
  for (const p of pings) {
    if (p.received === 0) {
      out.push({ id: `ping-${p.host}`, level: 'warn', title: `${p.label} did not answer`, detail: 'It may block test connections, or the network is down.', action: null });
      continue;
    }
    if (p.lossPct >= 3) out.push({ id: `loss-${p.host}`, level: 'warn', title: `${p.lossPct}% packet loss to ${p.label}`, detail: 'Packet loss causes rubber-banding in games. Check cables, Wi-Fi signal or your router.', action: null });
    const router = /router/i.test(p.label);
    if (router && p.avgMs !== null && p.avgMs > (main?.kind === 'wifi' ? 15 : 5)) out.push({ id: 'router-latency', level: 'warn', title: `Slow link to your router (${p.avgMs} ms)`, detail: 'Latency inside your home network should be a few ms. Wi-Fi interference or a busy router can cause this.', action: null });
    if (p.jitterMs !== null && p.jitterMs > 15) out.push({ id: `jitter-${p.host}`, level: 'warn', title: `Unstable ping to ${p.label} (jitter ${p.jitterMs} ms)`, detail: 'High jitter makes hit registration feel inconsistent. Pause downloads/streams or use Ethernet.', action: null });
  }
  if (pings.length && !out.some((r) => r.level === 'warn')) out.push({ id: 'net-ok', level: 'good', title: 'Latency and packet loss look healthy', detail: '', action: null });
  return out;
}

// ----- game profiles ---------------------------------------------------------

const EXE_RE = /^[\w .()+\-[\]&']{1,120}\.exe$/i;
const HEX_RE = /^#[0-9a-f]{6}$/i;
const PRESET_RE = /^(builtin:[a-z]+|user:[a-f0-9]{8,32})$/;

export function isExeName(v: unknown): boolean {
  return typeof v === 'string' && EXE_RE.test(v) && !/[\\/:]/.test(v);
}

export function parseExeList(v: unknown): string[] {
  const list = typeof v === 'string' ? v.split(/[,;\n]/) : Array.isArray(v) ? v : [];
  const out: string[] = [];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const s = raw.trim();
    if (!s) continue;
    if (!isExeName(s)) throw new ValidationError(`"${s.slice(0, 40)}" is not a program name like Game.exe`);
    if (!out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  if (out.length > 12) throw new ValidationError('A profile can watch at most 12 programs');
  return out;
}

/** Validate a profile from the renderer or from settings.json. */
// ----- resolution while playing (stretched resolution) -------------------------

/** The common stretched resolution for 1080p screens. */
export const DEFAULT_RESOLUTION: ProfileResolution = Object.freeze({ enabled: false, width: 1440, height: 1080, stretch: true });

const dim = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null);

export function parseResolution(input: unknown): ProfileResolution {
  const o = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const width = dim(o.width, 320, 15360);
  const height = dim(o.height, 200, 8640);
  return {
    enabled: o.enabled === true && width !== null && height !== null,
    width: width ?? DEFAULT_RESOLUTION.width,
    height: height ?? DEFAULT_RESOLUTION.height,
    stretch: o.stretch !== false,
  };
}

/** Raw display modes to one entry per resolution (highest refresh rate), largest first; tiny modes dropped. */
export function screenModeList(raw: readonly { width: number; height: number; hz: number }[]): ScreenModes['modes'] {
  const best = new Map<string, { width: number; height: number; maxHz: number }>();
  for (const m of raw) {
    if (m.width < 640 || m.height < 480) continue;
    const key = `${m.width}x${m.height}`;
    const cur = best.get(key);
    if (!cur) best.set(key, { width: m.width, height: m.height, maxHz: m.hz });
    else cur.maxHz = Math.max(cur.maxHz, m.hz);
  }
  return [...best.values()].sort((a, b) => b.width * b.height - a.width * a.height || b.width - a.width);
}

/** "4:3", "16:9", "16:10", "5:4" … or the reduced ratio. */
export function aspectLabel(width: number, height: number): string {
  const known: [number, string][] = [[4 / 3, '4:3'], [5 / 4, '5:4'], [16 / 9, '16:9'], [16 / 10, '16:10'], [21 / 9, '21:9'], [32 / 9, '32:9'], [3 / 2, '3:2']];
  const r = width / height;
  const hit = known.find(([v]) => Math.abs(v - r) / v < 0.01);
  if (hit) return hit[1];
  const g = (a: number, b: number): number => (b ? g(b, a % b) : a);
  const d = g(width, height) || 1;
  return `${width / d}:${height / d}`;
}

export function parseGameProfile(input: unknown, idFallback?: string): GameProfile {
  if (typeof input !== 'object' || input === null) throw new ValidationError('Profile must be an object');
  const o = input as Record<string, unknown>;
  const id = typeof o.id === 'string' && /^game:[a-f0-9]{8,32}$/.test(o.id) ? o.id : idFallback;
  if (!id) throw new ValidationError('Profile id is invalid');
  const rgb = (o.rgb ?? {}) as Record<string, unknown>;
  const display = (o.display ?? {}) as Record<string, unknown>;
  const power: PowerPlanChoice = o.powerPlan === 'high' || o.powerPlan === 'balanced' ? o.powerPlan : 'unchanged';
  return {
    id,
    name: sanitizePresetName(o.name),
    exes: parseExeList(o.exes),
    enabled: o.enabled !== false,
    eqPresetId: typeof o.eqPresetId === 'string' && PRESET_RE.test(o.eqPresetId) ? o.eqPresetId : null,
    rgb: { enabled: rgb.enabled === true, color: typeof rgb.color === 'string' && HEX_RE.test(rgb.color) ? rgb.color.toLowerCase() : '#5ee1ff' },
    display: { enabled: display.enabled === true, ...parseDisplayColor({ brightness: 0, contrast: 0, gamma: 100, temperature: 0, vibrance: null, ...display }) },
    powerPlan: power,
    resolution: parseResolution(o.resolution),
    steamAppId: typeof o.steamAppId === 'number' && Number.isInteger(o.steamAppId) && o.steamAppId > 0 && o.steamAppId < 100_000_000 ? o.steamAppId : null,
  };
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Popular competitive games and their process names (used when a launcher manifest has none). */
export const KNOWN_GAMES: readonly { name: string; exes: string[]; match: RegExp }[] = [
  { name: 'VALORANT', exes: ['VALORANT-Win64-Shipping.exe'], match: /^valorant$/i },
  { name: 'League of Legends', exes: ['League of Legends.exe'], match: /^league of legends$/i },
  { name: 'Counter-Strike 2', exes: ['cs2.exe'], match: /counter-strike 2|^cs2$/i },
  { name: 'Fortnite', exes: ['FortniteClient-Win64-Shipping.exe'], match: /^fortnite$/i },
  { name: 'Apex Legends', exes: ['r5apex.exe', 'r5apex_dx12.exe'], match: /^apex legends$/i },
  { name: "Tom Clancy's Rainbow Six Siege", exes: ['RainbowSix.exe', 'RainbowSix_Vulkan.exe', 'RainbowSix_BE.exe'], match: /rainbow six siege|^rainbow six$/i },
  { name: 'Overwatch 2', exes: ['Overwatch.exe'], match: /^overwatch/i },
  { name: 'Rocket League', exes: ['RocketLeague.exe'], match: /^rocket league/i },
  { name: 'Marvel Rivals', exes: ['Marvel-Win64-Shipping.exe'], match: /^marvel rivals$/i },
  { name: 'PUBG: BATTLEGROUNDS', exes: ['TslGame.exe'], match: /pubg/i },
  { name: 'Dota 2', exes: ['dota2.exe'], match: /^dota 2$/i },
  { name: 'Call of Duty', exes: ['cod.exe', 'cod24-cod.exe'], match: /^call of duty/i },
];
