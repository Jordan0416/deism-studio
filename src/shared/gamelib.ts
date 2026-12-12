/**
 * Ready-made setups for each game (graphics driver, screen colour, CPU
 * priority, power plan), a recommendation worked out from this PC, and the
 * shape of a shared setup (share codes).
 *
 * The setups describe common practice for each game (for example raised
 * digital vibrance in tactical shooters, Reflex instead of the driver's low
 * latency mode). They are starting points, not usage statistics.
 */
import { clamp } from './eq';
import { NV_KEYS, type CpuPriority, type NvKey } from './nvidia';
import { NEUTRAL_COLOR, type DisplayColor, type PcSpecs, type PowerPlanChoice } from './types';

export interface GameInfo {
  key: string;
  name: string;
  exes: string[];
  /** The game has NVIDIA Reflex built in (the driver's low latency mode is then ignored). */
  reflex: boolean;
  /** Fast-paced competitive game: frames per second and clarity matter more than looks. */
  competitive: boolean;
  /** Digital vibrance many players of this game use, if raising it is common. */
  vibrance: number | null;
}

export const GAME_LIBRARY: readonly GameInfo[] = [
  { key: 'cs2', name: 'Counter-Strike 2', exes: ['cs2.exe'], reflex: true, competitive: true, vibrance: 80 },
  { key: 'valorant', name: 'VALORANT', exes: ['VALORANT-Win64-Shipping.exe'], reflex: true, competitive: true, vibrance: 70 },
  { key: 'r6', name: 'Rainbow Six Siege', exes: ['RainbowSix.exe', 'RainbowSix_Vulkan.exe', 'RainbowSix_BE.exe'], reflex: true, competitive: true, vibrance: 70 },
  { key: 'fortnite', name: 'Fortnite', exes: ['FortniteClient-Win64-Shipping.exe'], reflex: true, competitive: true, vibrance: 65 },
  { key: 'apex', name: 'Apex Legends', exes: ['r5apex.exe', 'r5apex_dx12.exe'], reflex: true, competitive: true, vibrance: 65 },
  { key: 'overwatch', name: 'Overwatch 2', exes: ['Overwatch.exe'], reflex: true, competitive: true, vibrance: 65 },
  { key: 'marvel', name: 'Marvel Rivals', exes: ['Marvel-Win64-Shipping.exe'], reflex: true, competitive: true, vibrance: 60 },
  { key: 'pubg', name: 'PUBG: BATTLEGROUNDS', exes: ['TslGame.exe'], reflex: true, competitive: true, vibrance: 70 },
  { key: 'cod', name: 'Call of Duty', exes: ['cod.exe', 'cod24-cod.exe'], reflex: true, competitive: true, vibrance: 65 },
  { key: 'rocketleague', name: 'Rocket League', exes: ['RocketLeague.exe'], reflex: false, competitive: true, vibrance: null },
  { key: 'lol', name: 'League of Legends', exes: ['League of Legends.exe'], reflex: false, competitive: true, vibrance: null },
  { key: 'dota2', name: 'Dota 2', exes: ['dota2.exe'], reflex: false, competitive: true, vibrance: null },
];

/** The library entry for a profile's programs, if it's a game we know. */
export function gameFor(exes: readonly string[]): GameInfo | null {
  const set = new Set(exes.map((e) => e.toLowerCase()));
  return GAME_LIBRARY.find((g) => g.exes.some((e) => set.has(e.toLowerCase()))) ?? null;
}

/** Everything a setup sets. Every NVIDIA key is listed: null = use the global setting. */
export interface ResolvedSetup {
  id: string;
  name: string;
  summary: string;
  /** Why, in plain words (recommended setup only). */
  reasons: string[];
  nvidia: Record<NvKey, number | null>;
  /** null = don't change the screen colour for this game. */
  color: DisplayColor | null;
  cpu: CpuPriority;
  powerPlan: PowerPlanChoice;
}

export interface PcInfo {
  gpuName: string | null;
  /** Highest refresh rate the main display supports. */
  refreshHz: number | null;
  ramGb: number | null;
  /** Main display's desktop resolution (normally its native one). */
  screen: { w: number; h: number } | null;
}

/** One setting read from the game's own settings file, with advice for this PC. */
export interface InGameItem {
  key: string;
  label: string;
  value: string;
  advice: string | null;
  level: 'ok' | 'tip' | 'warn';
}

export interface InGameReport {
  game: string;
  /** Where the settings were read from. */
  file: string;
  modifiedAt: string | null;
  items: InGameItem[];
}

export type GpuTier = 'high' | 'mid' | 'entry' | 'unknown';

export function pcInfoFrom(s: PcSpecs | null): PcInfo {
  if (!s) return { gpuName: null, refreshHz: null, ramGb: null, screen: null };
  const gpu = [...s.gpus].sort((a, b) => (b.vramGb ?? 0) - (a.vramGb ?? 0))[0];
  const main = s.displays.find((d) => d.primary) ?? s.displays[0];
  return {
    gpuName: gpu?.name ?? null,
    refreshHz: main ? Math.max(main.maxRefreshHz, main.refreshHz) || null : null,
    ramGb: s.memory.totalGb || null,
    screen: main && main.width > 0 ? { w: main.width, h: main.height } : null,
  };
}

/** Rough class of graphics card from its name. */
export function gpuTier(name: string | null): GpuTier {
  if (!name) return 'unknown';
  const n = name.toLowerCase();
  let m = /rtx\s*(\d{2})(\d{2})/.exec(n);
  if (m) {
    const gen = Number(m[1]);
    const model = Number(m[2]);
    if (model >= 80 || (gen >= 40 && model >= 70)) return 'high';
    if (model >= 60) return gen >= 30 ? 'mid' : 'entry';
    return 'entry';
  }
  m = /rx\s*(\d)(\d)(\d)0/.exec(n);
  if (m) {
    const gen = Number(m[1]);
    const model = Number(m[2]);
    if (gen >= 7 && model >= 8) return 'high';
    if (gen >= 6 && model >= 7) return 'mid';
    return 'entry';
  }
  if (/arc\s*b?\d/.test(n) || /gtx\s*16|gtx\s*10[67]0/.test(n)) return 'entry';
  if (/intel|uhd|iris|radeon\(tm\) graphics|vega/.test(n)) return 'entry';
  return 'unknown';
}

const VSYNC_OFF = 0x08416747;
const VSYNC_APP = 0x60925292;
const TEX_HIGH_PERF = 20;
const TEX_HIGH_QUALITY = 0xfffffff6;

const allGlobal = (): Record<NvKey, number | null> => Object.fromEntries(NV_KEYS.map((k) => [k, null])) as Record<NvKey, number | null>;
const colorWith = (vibrance: number | null): DisplayColor | null => (vibrance === null ? null : { ...NEUTRAL_COLOR, vibrance });

/** A frame cap a little under the refresh rate keeps G-SYNC/FreeSync engaged and frame times even. */
export const capFor = (refreshHz: number | null): number | null => (refreshHz && refreshHz >= 60 ? clamp(Math.round(refreshHz) - 3, 20, 1000) : null);

/** The common setups for a game (or any game, when it isn't in the library). */
export function setupsFor(game: GameInfo | null, pc: PcInfo): ResolvedSetup[] {
  const competitive = game?.competitive ?? false;
  const latency = game?.reflex ? null : 1; // Reflex games: the driver setting does nothing; leave it global
  const cap = capFor(pc.refreshHz);
  const name = game?.name ?? 'this game';
  const out: ResolvedSetup[] = [
    {
      id: 'competitive',
      name: 'Competitive',
      summary: `Highest frame rate and lowest input lag: no V-Sync, graphics card kept at full speed, faster texture filtering, high CPU priority${game?.vibrance ? `, ${game.vibrance}% digital vibrance (common in ${name} to make players stand out)` : ''}.`,
      reasons: [],
      nvidia: { ...allGlobal(), lowLatency: latency, power: 1, vsync: VSYNC_OFF, textureQuality: TEX_HIGH_PERF, refresh: 1 },
      color: colorWith(game?.vibrance ?? null),
      cpu: 'high',
      powerPlan: 'high',
    },
    {
      id: 'smooth',
      name: 'Smooth',
      summary: `Even frame pacing: frames capped at ${cap ? `${cap} fps (just under your ${Math.round(pc.refreshHz!)} Hz screen)` : 'just under your screen\'s refresh rate'}, which keeps G-SYNC/FreeSync working and the PC cooler and quieter.`,
      reasons: [],
      nvidia: { ...allGlobal(), maxFps: cap, lowLatency: latency, power: 1, vsync: VSYNC_APP, refresh: 1 },
      color: null,
      cpu: 'above',
      powerPlan: 'high',
    },
    {
      id: 'quality',
      name: 'Best looks',
      summary: 'Sharpest textures, the game decides V-Sync, and no CPU priority change. For story games and screenshots.',
      reasons: [],
      nvidia: { ...allGlobal(), textureQuality: TEX_HIGH_QUALITY, vsync: VSYNC_APP },
      color: null,
      cpu: null,
      powerPlan: 'unchanged',
    },
  ];
  // Competitive games list Competitive first; others lead with Smooth.
  return competitive ? out : [out[1]!, out[2]!, out[0]!];
}

/** The setup we'd pick for this game on this PC, with the reasons. */
export function recommendSetup(game: GameInfo | null, pc: PcInfo): ResolvedSetup {
  const tier = gpuTier(pc.gpuName);
  const setups = setupsFor(game, pc);
  const reasons: string[] = [];
  const gpu = pc.gpuName ? pc.gpuName.replace(/^NVIDIA\s+(GeForce\s+)?/i, '') : 'your graphics card';
  const hz = pc.refreshHz ? `${Math.round(pc.refreshHz)} Hz` : null;
  let base: ResolvedSetup;
  if (game?.competitive) {
    base = { ...setups.find((s) => s.id === 'competitive')! };
    if (tier === 'high') reasons.push(`${gpu} runs ${game.name} well above ${hz ? `your ${hz} screen` : 'most screens'}, so no frame cap: more frames means less input lag.`);
    else if (tier === 'entry') reasons.push(`${gpu} is an entry-level card, so faster texture filtering and full GPU clocks help keep the frame rate up.`);
    else reasons.push(`Competitive settings get the most frames out of ${gpu}.`);
    if (game.reflex) reasons.push(`${game.name} has NVIDIA Reflex: turn it on in the game (On + Boost). The driver's low latency mode is left alone because Reflex replaces it.`);
    else reasons.push(`${game.name} has no Reflex, so the driver's low latency mode is turned on.`);
    if (game.vibrance) reasons.push(`Digital vibrance ${game.vibrance}%: many ${game.name} players raise it so enemies stand out. It is only applied while the game runs.`);
    reasons.push('High CPU priority and the High performance power plan, only while the game runs.');
    // Mid/entry cards with a fast screen: cap so frame times stay even.
    if (tier !== 'high' && tier !== 'unknown' && pc.refreshHz && pc.refreshHz >= 144) {
      const cap = capFor(pc.refreshHz);
      base = { ...base, nvidia: { ...base.nvidia, maxFps: cap } };
      reasons.push(`Frame cap ${cap} fps, just under your ${hz} screen, so frame times stay even when the card can't always keep up.`);
    }
  } else {
    base = { ...setups.find((s) => s.id === 'smooth')! };
    reasons.push(`${game ? game.name : 'This game'} isn't a fast competitive game, so smooth frame pacing beats the highest frame rate.`);
    if (hz) reasons.push(`Capped just under your ${hz} screen, which keeps G-SYNC/FreeSync working.`);
  }
  return { ...base, id: 'recommended', name: 'Recommended for your PC', reasons };
}

/** Everything the game panel shows besides the driver settings. */
export interface GameLibraryView {
  profileId: string;
  game: GameInfo | null;
  pc: PcInfo;
  setups: ResolvedSetup[];
  recommended: ResolvedSetup;
  /** The game's own settings file, read-only; null = not found or not a connected game. */
  inGame: InGameReport | null;
  /** Deism Studio knows how to read this game's settings file. */
  connected: boolean;
}

// ----- sharing ------------------------------------------------------------------------

/** What a share code carries. */
export interface SharedSetup {
  name: string;
  exes: string[];
  nvidia: Partial<Record<NvKey, number | null>>;
  color: DisplayColor | null;
  cpu: CpuPriority;
  powerPlan: PowerPlanChoice;
  /** Built-in EQ preset ("builtin:…"), if the profile uses one. */
  eqPresetId: string | null;
}

/** What a pasted code would do, before it is applied. */
export interface SharePreview {
  setup: SharedSetup;
  /** The existing profile it would update (matched by program, then name); null = a new profile. */
  matchId: string | null;
  matchName: string | null;
}
