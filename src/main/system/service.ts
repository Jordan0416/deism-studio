/**
 * System features: specs, gaming tweaks (with saved originals), screen colour
 * (gamma ramp + NVIDIA vibrance, restorable), RGB through OpenRGB, fan info.
 * Every change requires the "Allow system changes" master switch.
 */
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { aspectLabel, buildGammaRamp, hexToRgb, isNeutralColor, networkRecommendations, parseDisplayColor, recommendations, screenModeList, vibranceToLevel } from '../../shared/system';
import {
  type DisplayColor,
  NEUTRAL_COLOR,
  type NetworkInfo,
  type NetworkSnapshot,
  type PcSpecs,
  type PingResult,
  type PowerPlanChoice,
  type ProfileResolution,
  type RgbDevice,
  type RgbStatus,
  type ScreenModes,
  type SystemSnapshot,
  type TweakId,
  type TweakState,
  type VendorApp,
} from '../../shared/types';
import { AppError } from '../errors';
import { POWER_BALANCED, POWER_HIGH, type SystemBackend } from './backend';
import { type InstalledEntry, matchVendors } from './vendors';
import { DEFAULT_LIGHTING, type LightingConfig, cleanLighting } from '../../shared/lighting';
import { LightingEngine } from '../rgb/lighting';
import type { OpenRgbAppControl } from '../rgb/openrgb-app';

export interface RgbProvider {
  readonly connected: boolean;
  serverVersion: number | null;
  connect(): Promise<void>;
  devices(): Promise<(RgbDevice & { colors: [number, number, number][] })[]>;
  setColors(device: number, colors: [number, number, number][], customMode?: boolean): void;
  close(): void;
}

const GAMEBAR = 'HKCU\\Software\\Microsoft\\GameBar';
const GCS = 'HKCU\\System\\GameConfigStore';
const DVR = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR';

const ADVANCED = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced';
const CDM = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager';
const SEARCH = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Search';
const BG_APPS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications';
const PERSONALIZE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize';
const SERIALIZE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Serialize';
/** Tips, "suggested" apps in Start, lock-screen ads, the post-update welcome page, silently installed promo apps. */
const CDM_VALUES = ['SubscribedContent-338389Enabled', 'SubscribedContent-310093Enabled', 'SubscribedContent-338388Enabled', 'SubscribedContent-338387Enabled', 'SystemPaneSuggestionsEnabled', 'SoftLandingEnabled', 'SilentInstalledAppsEnabled', 'RotatingLockScreenOverlayEnabled'];
const FSE_VALUES = ['GameDVR_FSEBehaviorMode', 'GameDVR_FSEBehavior', 'GameDVR_HonorUserFSEBehaviorMode', 'GameDVR_DXGIHonorFSEWindowsCompatible'];

interface TweakDef {
  id: TweakId;
  title: string;
  description: string;
  group: 'gaming' | 'windows';
  applies: 'now' | 'signin';
  recommended: boolean | null;
  recommendNote: string;
  /** Value Gaming Boost sets; undefined = Boost leaves it alone. */
  boost?: boolean;
}

export const TWEAKS: readonly TweakDef[] = [
  {
    id: 'gameMode',
    title: 'Game Mode',
    description: 'Windows gives the game priority and holds back Windows Update installs and notifications while you play.',
    group: 'gaming',
    applies: 'now',
    recommended: true,
    recommendNote: 'Recommended on. Low risk and on by default in current Windows.',
    boost: true,
  },
  {
    id: 'gameDvr',
    title: 'Background recording (Game DVR)',
    description: 'Continuously records the last moments of gameplay so you can save clips. Manual recording still works when this is off.',
    group: 'gaming',
    applies: 'now',
    recommended: false,
    recommendNote: 'Recommended off. Background recording uses GPU encoder time and disk writes during play.',
    boost: false,
  },
  {
    id: 'mouseAccel',
    title: 'Enhance pointer precision (mouse acceleration)',
    description: 'Makes the pointer travel further when you move the mouse faster.',
    group: 'gaming',
    applies: 'now',
    recommended: false,
    recommendNote: 'Recommended off for aiming. The same hand movement then always moves the same distance.',
    boost: false,
  },
  {
    id: 'highPerformance',
    title: 'High performance power plan',
    description: 'Keeps the CPU at higher clocks instead of saving power.',
    group: 'gaming',
    applies: 'now',
    recommended: null,
    recommendNote: 'Optional. Small gains in some games for more power and heat. Game profiles can use it only while you play.',
    boost: true,
  },
  {
    id: 'accessibilityKeys',
    title: 'Sticky Keys and Filter Keys shortcuts',
    description: 'Pressing Shift five times (or holding right Shift) pops up a "turn on Sticky Keys?" box that throws you out of the game. The features still work from Settings when this is off.',
    group: 'gaming',
    applies: 'now',
    recommended: false,
    recommendNote: 'Recommended off for gaming, unless you use these accessibility features.',
    boost: false,
  },
  {
    id: 'fullscreenOptim',
    title: 'Fullscreen optimizations',
    description: 'Windows runs "exclusive" fullscreen games as a borderless window, so Alt+Tab and overlays are smoother. Turning it off gives true exclusive fullscreen again, which some players prefer for older games.',
    group: 'gaming',
    applies: 'now',
    recommended: null,
    recommendNote: 'Optional. Results vary by game; most modern games are fine with it on.',
  },
  {
    id: 'gameBarButton',
    title: 'Open Game Bar with the controller\'s Xbox button',
    description: 'The Xbox button on a controller opens Windows Game Bar on top of your game.',
    group: 'gaming',
    applies: 'now',
    recommended: null,
    recommendNote: 'Optional. Turn it off if the Xbox button keeps opening Game Bar by accident.',
  },
  {
    id: 'fileExtensions',
    title: 'Show file extensions',
    description: 'Shows the real type of every file in File Explorer, so "invoice.pdf.exe" can\'t pass as a PDF. Open File Explorer windows update after a refresh (F5).',
    group: 'windows',
    applies: 'now',
    recommended: true,
    recommendNote: 'Recommended on: one of the simplest protections against disguised malware.',
  },
  {
    id: 'tipsAds',
    title: 'Tips, suggestions and ads in Windows',
    description: '"Suggested" apps in Start, tips pop-ups, lock-screen ads, the welcome page after updates, and promotional apps Windows installs by itself.',
    group: 'windows',
    applies: 'now',
    recommended: false,
    recommendNote: 'Recommended off. Nothing useful is lost.',
  },
  {
    id: 'webSearch',
    title: 'Web results in Start menu search',
    description: 'Searching in the Start menu also searches Bing. Off makes Start search local-only, quicker and more private.',
    group: 'windows',
    applies: 'signin',
    recommended: false,
    recommendNote: 'Recommended off if you only use Start to open apps and files.',
  },
  {
    id: 'backgroundApps',
    title: 'Let Store apps run in the background',
    description: 'Microsoft Store apps can keep running and use memory and network when closed. Some (Mail, Phone Link) then can\'t notify you while closed.',
    group: 'windows',
    applies: 'now',
    recommended: null,
    recommendNote: 'Optional. Off frees a little memory and CPU.',
    boost: false,
  },
  {
    id: 'transparency',
    title: 'Transparency effects',
    description: 'The see-through blur on the taskbar, Start menu and Action Center.',
    group: 'windows',
    applies: 'now',
    recommended: null,
    recommendNote: 'Optional. Off saves a tiny amount of GPU work.',
  },
  {
    id: 'startupDelay',
    title: 'Startup apps delay',
    description: 'Windows waits about 10 seconds after you sign in before starting your startup apps. Off starts them right away.',
    group: 'windows',
    applies: 'signin',
    recommended: null,
    recommendNote: 'Optional. Off makes startup apps appear sooner; the desktop may feel busier for a moment.',
  },
];

interface PersistedSystem {
  originals: Partial<Record<TweakId, boolean>>;
  originalPlan: string | null;
  /** Screen colour chosen on the System page; re-applied every start. */
  baseColor: DisplayColor | null;
  /** Vibrance levels before Deism Studio first changed them. */
  origVibrance: number[] | null;
  /** NVIDIA hue angles before Deism Studio first changed them. */
  origHue: number[] | null;
  /** Lighting chosen on the Lighting page; started again when OpenRGB connects. */
  lighting: LightingConfig;
  /** Reconnect to OpenRGB automatically on start. */
  rgbAuto: boolean;
  /** What the user switched each tweak to; re-applied on start if Windows reset it. */
  chosen: Partial<Record<TweakId, boolean>>;
  /** Display a game profile switched to another resolution; put back on the next start if Deism Studio closed mid-game. */
  screenChanged: string | null;
}

/**
 * A gamma ramp (256 red, then green, then blue values) that looks like a screen
 * calibration: rising throughout and within about 12% of neutral at every step.
 */
export function isCalibrationRamp(r: Uint16Array): boolean {
  if (r.length !== 768) return false;
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < 256; i++) {
      const v = r[c * 256 + i]!;
      if (i > 0 && v < r[c * 256 + i - 1]!) return false;
      if (Math.abs(v - i * 257) > 0.12 * 65535) return false;
    }
  }
  return true;
}

const EMPTY_STATE = (): PersistedSystem => ({ originals: {}, originalPlan: null, baseColor: null, origVibrance: null, origHue: null, lighting: { ...DEFAULT_LIGHTING, devices: {} }, rgbAuto: false, chosen: {}, screenChanged: null });
const TWEAK_ID_LIST: readonly TweakId[] = TWEAKS.map((t) => t.id);
const boolMap = (v: unknown): Partial<Record<TweakId, boolean>> => {
  const out: Partial<Record<TweakId, boolean>> = {};
  if (typeof v === 'object' && v) for (const id of TWEAK_ID_LIST) if (typeof (v as Record<string, unknown>)[id] === 'boolean') out[id] = (v as Record<TweakId, boolean>)[id];
  return out;
};

/** Lighting from the state file; an older file's single RGB colour becomes a Static lighting. */
function loadLighting(o: Record<string, unknown>): LightingConfig {
  const l = cleanLighting(o.lighting);
  if (l) return l;
  const old = typeof o.rgbColor === 'string' && /^#[0-9a-f]{6}$/i.test(o.rgbColor) ? o.rgbColor.toLowerCase() : null;
  return { ...DEFAULT_LIGHTING, devices: {}, ...(old ? { active: true, color: old } : {}) };
}

export class SystemService {
  private specs: PcSpecs | null = null;
  private specsPromise: Promise<PcSpecs> | null = null;
  private state: PersistedSystem = EMPTY_STATE();
  private color: DisplayColor = { ...NEUTRAL_COLOR };
  private savedRamps = new Map<string, Uint16Array>();
  private savedVibrance: number[] | null = null;
  private savedHue: number[] | null = null;
  private rgb: RgbProvider | null = null;
  private rgbError: string | null = null;
  private rgbDevices: (RgbDevice & { colors: [number, number, number][] })[] = [];
  /** OpenRGB's own colours before Deism Studio changed them, by device key. */
  private savedRgb: Map<string, [number, number, number][]> | null = null;
  private connecting: Promise<RgbStatus> | null = null;
  private connectedAt = 0;
  /** A game profile's colour, shown instead of the lighting while the game runs. */
  private gameColor: string | null = null;
  private appBusy: 'installing' | 'starting' | null = null;
  private appError: string | null = null;
  private appSeen = { installed: false, running: false };
  private readonly lights = new LightingEngine({
    client: () => this.rgb,
    devices: () => this.rgbDevices,
    cpuTemp: () => this.opts.cpuTemp?.() ?? Promise.resolve(null),
  });

  constructor(
    readonly backend: SystemBackend,
    private readonly stateFile: string,
    private readonly opts: {
      allow: () => boolean;
      collectSpecs: (b: SystemBackend) => Promise<PcSpecs>;
      rgbFactory: () => RgbProvider;
      processes: () => Promise<string[]>;
      installed: () => Promise<InstalledEntry[]>;
      network: () => Promise<NetworkInfo>;
      latency: (host: string, label: string, count: number, port: number) => Promise<PingResult>;
      /** OpenRGB the program (find, start, install). Without it those buttons say it isn't available. */
      openRgbApp?: OpenRgbAppControl;
      /** CPU temperature for the Temperature lighting effect. */
      cpuTemp?: () => Promise<number | null>;
    },
  ) {}

  async load(): Promise<void> {
    try {
      const o = JSON.parse(await fs.readFile(this.stateFile, 'utf8')) as Partial<PersistedSystem>;
      let base: DisplayColor | null = null;
      try {
        base = o.baseColor ? parseDisplayColor(o.baseColor) : null;
      } catch {
        base = null;
      }
      this.state = {
        originals: boolMap(o.originals),
        originalPlan: typeof o.originalPlan === 'string' ? o.originalPlan : null,
        baseColor: base,
        origVibrance: Array.isArray(o.origVibrance) && o.origVibrance.every((n) => Number.isInteger(n)) ? o.origVibrance : null,
        origHue: Array.isArray(o.origHue) && o.origHue.every((n) => Number.isInteger(n) && n >= 0 && n < 360) ? o.origHue : null,
        lighting: loadLighting(o as Record<string, unknown>),
        rgbAuto: o.rgbAuto === true,
        chosen: boolMap(o.chosen),
        screenChanged: typeof o.screenChanged === 'string' && /^[\w\\.-]{1,64}$/.test(o.screenChanged) ? o.screenChanged : null,
      };
    } catch {
      /* first run */
    }
  }

  private saving: Promise<void> = Promise.resolve();
  /** Background save, serialized; failures are ignored (state is re-saved on the next change). */
  private saveSoon(): void {
    this.saving = this.saving.then(() => this.save()).catch(() => undefined);
  }

  /** Wait for any background saves to finish. */
  flush(): Promise<void> {
    return this.saving;
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.stateFile), { recursive: true });
    // Write then rename, so a crash or power cut never leaves a half-written file.
    const tmp = `${this.stateFile}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.state, null, 2));
    await fs.rename(tmp, this.stateFile);
  }

  private requireAllow(): void {
    if (!this.opts.allow()) {
      throw new AppError('VALIDATION', 'Turn on "Allow system changes" on the System page first.');
    }
  }

  // ----- specs ---------------------------------------------------------------

  getSpecs(refresh = false): Promise<PcSpecs> {
    if (this.specs && !refresh) return Promise.resolve(this.specs);
    if (!this.specsPromise || refresh) {
      this.specsPromise = this.opts.collectSpecs(this.backend).then((s) => {
        this.specs = s;
        return s;
      });
    }
    return this.specsPromise;
  }

  // ----- tweaks ----------------------------------------------------------------

  private async readTweak(id: TweakId): Promise<{ on: boolean | null; available: boolean }> {
    const b = this.backend;
    switch (id) {
      case 'gameMode': {
        const v = await b.regGetDword(GAMEBAR, 'AutoGameModeEnabled');
        return { on: v === null ? true : v !== 0, available: true };
      }
      case 'gameDvr': {
        const a = await b.regGetDword(GCS, 'GameDVR_Enabled');
        const c = await b.regGetDword(DVR, 'AppCaptureEnabled');
        return { on: (a ?? 1) !== 0 && (c ?? 1) !== 0, available: true };
      }
      case 'mouseAccel':
        return { on: await b.getMouseAccel(), available: true };
      case 'highPerformance': {
        const plans = await b.powerPlans();
        const has = plans.some((p) => p.guid === POWER_HIGH);
        return { on: has ? plans.find((p) => p.active)?.guid === POWER_HIGH : null, available: has };
      }
      case 'accessibilityKeys':
        return { on: await b.getAccessKeys(), available: true };
      case 'fullscreenOptim':
        return { on: (await b.regGetDword(GCS, 'GameDVR_FSEBehaviorMode')) !== 2, available: true };
      case 'gameBarButton':
        return { on: ((await b.regGetDword(GAMEBAR, 'UseNexusForGameBarEnabled')) ?? 1) !== 0, available: true };
      case 'fileExtensions':
        return { on: ((await b.regGetDword(ADVANCED, 'HideFileExt')) ?? 1) === 0, available: true };
      case 'tipsAds': {
        const vals = await Promise.all(CDM_VALUES.map((n) => b.regGetDword(CDM, n)));
        return { on: vals.some((v) => (v ?? 1) !== 0), available: true };
      }
      case 'webSearch':
        return { on: ((await b.regGetDword(SEARCH, 'BingSearchEnabled')) ?? 1) !== 0, available: true };
      case 'backgroundApps':
        return { on: (await b.regGetDword(BG_APPS, 'GlobalUserDisabled')) !== 1, available: true };
      case 'transparency':
        return { on: ((await b.regGetDword(PERSONALIZE, 'EnableTransparency')) ?? 1) !== 0, available: true };
      case 'startupDelay':
        return { on: (await b.regGetDword(SERIALIZE, 'StartupDelayInMSec')) !== 0, available: true };
    }
  }

  private async writeTweak(id: TweakId, on: boolean): Promise<void> {
    const b = this.backend;
    switch (id) {
      case 'gameMode':
        await b.regSetDword(GAMEBAR, 'AutoGameModeEnabled', on ? 1 : 0);
        await b.regSetDword(GAMEBAR, 'AllowAutoGameMode', on ? 1 : 0);
        return;
      case 'gameDvr':
        await b.regSetDword(GCS, 'GameDVR_Enabled', on ? 1 : 0);
        await b.regSetDword(DVR, 'AppCaptureEnabled', on ? 1 : 0);
        return;
      case 'mouseAccel':
        await b.setMouseAccel(on);
        return;
      case 'highPerformance': {
        const plans = await b.powerPlans();
        if (on) {
          if (!plans.some((p) => p.guid === POWER_HIGH)) throw new AppError('VALIDATION', 'The High performance plan is not available on this PC.');
          const cur = plans.find((p) => p.active)?.guid ?? null;
          if (cur && cur !== POWER_HIGH && !this.state.originalPlan) this.state.originalPlan = cur;
          await b.setPowerPlan(POWER_HIGH);
        } else {
          const back = this.state.originalPlan && this.state.originalPlan !== POWER_HIGH ? this.state.originalPlan : POWER_BALANCED;
          await b.setPowerPlan(back);
        }
        return;
      }
      case 'accessibilityKeys':
        await b.setAccessKeys(on);
        return;
      case 'fullscreenOptim':
        // Off = the values Windows' own compatibility tab writes for "Disable fullscreen optimizations", system-wide.
        for (const n of FSE_VALUES) await b.regSetDword(GCS, n, on ? 0 : n === 'GameDVR_FSEBehaviorMode' || n === 'GameDVR_FSEBehavior' ? 2 : 1);
        return;
      case 'gameBarButton':
        await b.regSetDword(GAMEBAR, 'UseNexusForGameBarEnabled', on ? 1 : 0);
        return;
      case 'fileExtensions':
        await b.regSetDword(ADVANCED, 'HideFileExt', on ? 0 : 1);
        return;
      case 'tipsAds':
        for (const n of CDM_VALUES) await b.regSetDword(CDM, n, on ? 1 : 0);
        return;
      case 'webSearch':
        await b.regSetDword(SEARCH, 'BingSearchEnabled', on ? 1 : 0);
        await b.regSetDword(SEARCH, 'CortanaConsent', on ? 1 : 0);
        return;
      case 'backgroundApps':
        await b.regSetDword(BG_APPS, 'GlobalUserDisabled', on ? 0 : 1);
        await b.regSetDword(SEARCH, 'BackgroundAppGlobalToggle', on ? 1 : 0);
        return;
      case 'transparency':
        await b.regSetDword(PERSONALIZE, 'EnableTransparency', on ? 1 : 0);
        return;
      case 'startupDelay':
        if (on) await b.regDelete(SERIALIZE, 'StartupDelayInMSec');
        else await b.regSetDword(SERIALIZE, 'StartupDelayInMSec', 0);
    }
  }

  async tweaks(): Promise<TweakState[]> {
    return Promise.all(
      TWEAKS.map(async (d) => {
        const r = await this.readTweak(d.id).catch(() => ({ on: null, available: false }));
        return { ...d, ...r, original: this.state.originals[d.id] ?? null };
      }),
    );
  }

  async setTweak(id: TweakId, on: boolean): Promise<void> {
    this.requireAllow();
    if (!(id in this.state.originals)) {
      const cur = await this.readTweak(id);
      if (cur.on !== null) this.state.originals[id] = cur.on;
    }
    await this.writeTweak(id, on);
    this.state.chosen = { ...this.state.chosen, [id]: on };
    await this.save();
  }

  /** Put every tweak back to the value it had before Deism Studio changed it. */
  async restoreTweaks(): Promise<number> {
    this.requireAllow();
    let n = 0;
    for (const [id, on] of Object.entries(this.state.originals) as [TweakId, boolean][]) {
      await this.writeTweak(id, on);
      n++;
    }
    this.state = { ...this.state, originals: {}, originalPlan: null, chosen: {} };
    await this.save();
    return n;
  }

  /** Switches the user set that Windows has since put back (e.g. after an update). */
  private async reapplyChosen(): Promise<number> {
    let n = 0;
    for (const [id, want] of Object.entries(this.state.chosen) as [TweakId, boolean][]) {
      const cur = await this.readTweak(id).catch(() => null);
      if (!cur?.available || cur.on === null || cur.on === want) continue;
      await this.writeTweak(id, want).catch(() => undefined);
      n++;
    }
    return n;
  }

  /** The switches whose chosen value is saved and kept. */
  get chosenTweaks(): Partial<Record<TweakId, boolean>> {
    return { ...this.state.chosen };
  }

  // ----- Gaming Boost: every recommended switch in one go ---------------------------

  /** The value each switch takes when Gaming Boost is on. */
  private boostTargets(): [TweakId, boolean][] {
    return TWEAKS.filter((t) => t.boost !== undefined).map((t) => [t.id, t.boost!] as [TweakId, boolean]);
  }

  async setBoost(on: boolean): Promise<void> {
    this.requireAllow();
    if (!on) {
      await this.undoBoost();
      return;
    }
    const current = await this.tweaks();
    for (const [id, want] of this.boostTargets()) {
      const t = current.find((x) => x.id === id);
      if (t?.available && t.on !== want) await this.setTweak(id, want);
    }
  }

  /**
   * Gaming Boost off: put back only Boost's own switches, and only those still at their
   * Boost value. Other switches the user changed (e.g. file extensions) stay as they are.
   */
  private async undoBoost(): Promise<void> {
    const originals = { ...this.state.originals };
    const chosen = { ...this.state.chosen };
    let plan = this.state.originalPlan;
    for (const [id, want] of this.boostTargets()) {
      const before = originals[id];
      if (before === undefined) continue; // Boost didn't change it
      if (chosen[id] !== undefined && chosen[id] !== want) continue; // the user picked something else since
      await this.writeTweak(id, before);
      delete originals[id];
      delete chosen[id];
      if (id === 'highPerformance') plan = null;
    }
    this.state = { ...this.state, originals, chosen, originalPlan: plan };
    await this.save();
  }

  /** True when every available boost switch is at its boost value. */
  async boostActive(): Promise<boolean> {
    const current = await this.tweaks();
    return this.boostTargets().every(([id, want]) => {
      const t = current.find((x) => x.id === id);
      return !t?.available || t.on === null || t.on === want;
    });
  }

  /** On start: re-apply what the user turned on (Windows updates sometimes reset these). */
  async startup(boost: boolean): Promise<void> {
    // Deism Studio closed while a game profile had changed the resolution: put the screen back.
    if (this.state.screenChanged) {
      try {
        this.restoreResolution();
      } catch {
        /* display unavailable */
      }
    }
    if (!this.opts.allow()) return;
    if (boost && !(await this.boostActive())) await this.setBoost(true).catch(() => undefined);
    await this.reapplyChosen().catch(() => 0);
    if (this.state.baseColor) {
      try {
        this.applyColor(this.state.baseColor);
      } catch {
        /* display unavailable */
      }
    }
    if (this.state.rgbAuto || this.state.lighting.active) {
      await this.rgbConnect();
      // OpenRGB not running yet: start it (installed, lighting in use) and connect when it's ready.
      if (!this.rgb?.connected && this.state.lighting.active && this.appSeen.installed && !this.appSeen.running) void this.rgbStartApp().catch(() => undefined);
    }
  }

  // ----- power plan for profiles -------------------------------------------------

  async activePlan(): Promise<string | null> {
    return (await this.backend.powerPlans()).find((p) => p.active)?.guid ?? null;
  }

  async applyPlan(choice: PowerPlanChoice): Promise<void> {
    if (choice === 'unchanged') return;
    this.requireAllow();
    const guid = choice === 'high' ? POWER_HIGH : POWER_BALANCED;
    if ((await this.backend.powerPlans()).some((p) => p.guid === guid)) await this.backend.setPowerPlan(guid);
  }

  async setPlanGuid(guid: string): Promise<void> {
    await this.backend.setPowerPlan(guid);
  }

  // ----- screen colour ------------------------------------------------------------

  get currentColor(): DisplayColor {
    return { ...this.color };
  }

  get vibranceSupported(): boolean {
    return (this.backend.getVibrance()?.length ?? 0) > 0;
  }

  /**
   * Apply a colour to every display. With `persist` (System page) it becomes the
   * base colour that is re-applied on every start; profiles apply temporarily.
   */
  applyColor(c: DisplayColor, persist = false): { refused: string[] } {
    this.requireAllow();
    if (persist) {
      this.state.baseColor = isNeutralColor(c) && c.vibrance === null ? null : { ...c };
      this.saveSoon();
    }
    const refused: string[] = [];
    const ramp = buildGammaRamp(c);
    for (const d of this.backend.displays()) {
      if (!this.savedRamps.has(d.device)) {
        const cur = this.backend.getRamp(d.device);
        if (cur) this.savedRamps.set(d.device, cur);
      }
      if (!this.backend.setRamp(d.device, ramp)) refused.push(d.name);
    }
    const vib = this.backend.getVibrance();
    if (vib) {
      if (!this.savedVibrance) this.savedVibrance = this.state.origVibrance ?? vib.map((v) => v.cur);
      if (!this.state.origVibrance) {
        this.state.origVibrance = [...this.savedVibrance];
        this.saveSoon();
      }
      if (c.vibrance !== null) this.backend.setVibrance(vib.map((v) => vibranceToLevel(c.vibrance!, v.max)));
      else this.backend.setVibrance(this.savedVibrance);
    }
    const hue = this.backend.getHue();
    if (hue) {
      if (!this.savedHue) this.savedHue = this.state.origHue ?? [...hue];
      if (!this.state.origHue) {
        this.state.origHue = [...this.savedHue];
        this.saveSoon();
      }
      if (c.hue !== null) this.backend.setHue(hue.map(() => c.hue!));
      else this.backend.setHue(this.savedHue);
    }
    this.color = { ...c };
    if (refused.length && isNeutralColor(c)) refused.length = 0;
    return { refused };
  }

  /** Reset button: neutral ramps and the original vibrance, and forget the base colour. */
  resetColor(clearBase = true): void {
    // Back to the screen's own ramp when it looked like a calibration (close to neutral);
    // anything else (e.g. a colour left over from a crash) goes back to neutral.
    for (const d of this.backend.displays()) {
      const saved = this.savedRamps.get(d.device);
      this.backend.setRamp(d.device, saved && isCalibrationRamp(saved) ? saved : buildGammaRamp(NEUTRAL_COLOR));
    }
    const orig = this.state.origVibrance ?? this.savedVibrance;
    if (orig) this.backend.setVibrance(orig);
    const origHue = this.state.origHue ?? this.savedHue;
    if (origHue) this.backend.setHue(origHue);
    this.savedRamps.clear();
    this.savedVibrance = null;
    this.savedHue = null;
    this.color = { ...NEUTRAL_COLOR };
    if (clearBase && this.state.baseColor) {
      this.state.baseColor = null;
      this.saveSoon();
    }
  }

  /** After a game profile ends: back to the user's saved colour, or neutral. */
  restoreBaseColor(): void {
    if (this.state.baseColor && this.opts.allow()) this.applyColor(this.state.baseColor);
    else this.resetColor(false);
  }

  // ----- resolution while playing --------------------------------------------------

  /** The screen games run on: the main display. */
  private mainDisplay() {
    const all = this.backend.displays();
    return all.find((d) => d.primary) ?? all[0] ?? null;
  }

  screenModes(): ScreenModes {
    const d = this.mainDisplay();
    if (!d) return { display: null, current: null, modes: [], dryRun: this.backend.dryRun };
    const modes = screenModeList(this.backend.screenModes(d.device));
    return { display: d.name, current: { width: d.width, height: d.height, hz: d.refreshHz }, modes, dryRun: this.backend.dryRun };
  }

  /**
   * Switch the main screen to a profile's resolution at the highest refresh rate it
   * offers there. Temporary: a restart always puts the screen back. Returns a note
   * when the driver wouldn't take the stretch request.
   */
  applyResolution(r: ProfileResolution): { note: string | null } {
    this.requireAllow();
    const d = this.mainDisplay();
    if (!d) throw new AppError('VALIDATION', 'No screen found');
    const mode = screenModeList(this.backend.screenModes(d.device)).find((m) => m.width === r.width && m.height === r.height);
    if (!mode) {
      throw new AppError('VALIDATION', `${d.name} doesn't offer ${r.width}×${r.height}. Add it as a custom resolution in NVIDIA Control Panel (Change resolution → Customize) or AMD Software (Display → Custom Resolutions), then pick it again`);
    }
    // Remember before changing, so a crash mid-game still gets the screen put back on the next start.
    if (this.state.screenChanged !== d.device) {
      this.state.screenChanged = d.device;
      this.saveSoon();
    }
    const res = this.backend.setScreenMode(d.device, { width: mode.width, height: mode.height, hz: mode.maxHz, stretch: r.stretch });
    if (res.code !== 0) {
      this.restoreResolution();
      throw new AppError('IO_ERROR', `Windows refused ${r.width}×${r.height} (code ${res.code})`);
    }
    const note = r.stretch && !res.stretched && aspectLabel(mode.width, mode.height) !== aspectLabel(d.width, d.height)
      ? 'your graphics driver chose the scaling, so the picture may have black bars. Set scaling to Full-screen in NVIDIA Control Panel (Adjust desktop size and position, "Perform scaling on: GPU") or turn on GPU Scaling with Full panel in AMD Software'
      : null;
    return { note };
  }

  /** Back to the resolution saved in Windows' display settings. */
  restoreResolution(): void {
    const dev = this.state.screenChanged;
    if (!dev) return;
    this.backend.resetScreenMode(dev);
    this.state.screenChanged = null;
    this.saveSoon();
  }

  get colorChanged(): boolean {
    return this.savedRamps.size > 0 || this.savedVibrance !== null || this.savedHue !== null;
  }

  get baseColor(): DisplayColor | null {
    return this.state.baseColor ? { ...this.state.baseColor } : null;
  }

  // ----- RGB (OpenRGB) ----------------------------------------------------------------

  rgbStatus(): RgbStatus {
    return {
      connected: Boolean(this.rgb?.connected),
      error: this.rgbError,
      devices: this.rgbDevices.map(({ colors: _c, ...d }) => d),
      serverVersion: this.rgb?.serverVersion ?? null,
      lighting: structuredClone(this.state.lighting),
      app: { installed: this.appSeen.installed, running: this.appSeen.running, busy: this.appBusy, error: this.appError, dryRun: this.opts.openRgbApp?.dryRun ?? false },
      gameColor: this.gameColor,
    };
  }

  private appCheckedAt = 0;
  /** Is OpenRGB installed and running? Checked at most every 10 s unless forced. */
  private async refreshApp(force = false): Promise<void> {
    const a = this.opts.openRgbApp;
    if (!a || (!force && Date.now() - this.appCheckedAt < 10_000)) return;
    this.appCheckedAt = Date.now();
    const [exe, running] = await Promise.all([a.find().catch(() => null), a.running().catch(() => false)]);
    this.appSeen = { installed: exe !== null || running, running };
  }

  /** One connect at a time: the 15 s watch and the Connect button could otherwise close each other's client. */
  rgbConnect(): Promise<RgbStatus> {
    this.connecting ??= this.connectOnce().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async connectOnce(): Promise<RgbStatus> {
    this.lights.stop();
    this.rgb?.close();
    const client = this.opts.rgbFactory();
    this.rgb = client;
    try {
      await client.connect();
      this.rgbDevices = await client.devices();
      this.connectedAt = Date.now();
      this.rgbError = this.rgbDevices.length ? null : 'OpenRGB is running but reports no devices yet. It can take a few seconds after it starts: press Connect again.';
      if (!this.state.rgbAuto) {
        this.state.rgbAuto = true; // reconnect automatically next time
        this.saveSoon();
      }
      this.resumeLighting();
    } catch (e) {
      this.rgbError = e instanceof Error ? e.message : String(e);
      this.rgbDevices = [];
      client.close();
    }
    await this.refreshApp(true);
    return this.rgbStatus();
  }

  /** Remember OpenRGB's own colours for devices not seen before (by device, not position). */
  private rememberColors(): void {
    this.savedRgb ??= new Map();
    for (const d of this.rgbDevices) if (!this.savedRgb.has(d.key) && d.colors.length) this.savedRgb.set(d.key, d.colors);
  }

  /** Show the saved lighting, unless a game's colour is showing or changes aren't allowed. */
  private resumeLighting(): void {
    const l = this.state.lighting;
    if (!this.rgb?.connected || this.gameColor || !l.active || !this.opts.allow()) return;
    this.rememberColors();
    // Already running (an edit): keep the devices in custom mode instead of switching them again.
    this.lights.start(l, this.lights.running);
  }

  /** Put back the colours OpenRGB had before Deism Studio changed them. */
  private handBack(): void {
    this.lights.stop();
    if (this.rgb?.connected && this.savedRgb) {
      for (const d of this.rgbDevices) {
        const colors = this.savedRgb.get(d.key);
        if (colors?.length && colors.length === d.leds) this.rgb.setColors(d.index, colors);
      }
    }
    this.savedRgb = null;
  }

  /**
   * Lighting page: save the lighting and show it (`active`), or stop and put
   * OpenRGB's own colours back. Settings of devices that aren't connected now are kept.
   * A game profile's colour stays on screen until the game closes.
   */
  rgbLighting(cfg: LightingConfig): RgbStatus {
    this.requireAllow();
    // Not connected: saved now, shown when OpenRGB connects.
    const before = this.state.lighting;
    this.state.lighting = { ...cfg, devices: { ...before.devices, ...cfg.devices } };
    this.saveSoon();
    if (cfg.active) {
      // A device just switched off gets its own colours back instead of keeping the last frame.
      if (before.active && this.rgb?.connected && !this.gameColor) {
        for (const d of this.rgbDevices) {
          const saved = this.savedRgb?.get(d.key);
          if (saved?.length && this.state.lighting.devices[d.key]?.on === false && before.devices[d.key]?.on !== false) this.rgb.setColors(d.index, saved);
        }
      }
      this.resumeLighting();
    } else if (before.active) this.handBack();
    return this.rgbStatus();
  }

  /** How many frames the lighting has written since it last started (tests, status). */
  get lightingFrames(): number {
    return this.lights.frames;
  }

  /**
   * One colour on every LED. Game profiles use it while a game runs; with
   * `persist` it becomes the Static lighting instead.
   */
  rgbSetAll(hex: string, persist = false): void {
    this.requireAllow();
    if (!this.rgb?.connected) throw new AppError('VALIDATION', 'Not connected to OpenRGB.');
    if (persist) {
      this.rgbLighting({ ...this.state.lighting, active: true, effect: 'static', color: hex.toLowerCase() });
      return;
    }
    this.lights.stop();
    this.gameColor = hex.toLowerCase();
    this.rememberColors();
    const c = hexToRgb(hex);
    for (const d of this.rgbDevices) if (d.leds > 0) this.rgb.setColors(d.index, Array.from({ length: d.leds }, () => c));
  }

  /** "Restore previous colours": stop the lighting and put back what OpenRGB had. */
  rgbRestore(): void {
    if (this.state.lighting.active) {
      this.state.lighting = { ...this.state.lighting, active: false };
      this.saveSoon();
    }
    this.gameColor = null;
    this.handBack();
  }

  /** After a game profile ends: back to the lighting, or the original colours. */
  rgbRestoreBase(): void {
    this.gameColor = null;
    if (this.state.lighting.active && this.rgb?.connected && this.opts.allow()) this.resumeLighting();
    else this.handBack();
  }

  /**
   * Called every 15 s: reconnect (and start the lighting again) if OpenRGB came back. For two
   * minutes after connecting it also lists the devices again: at boot OpenRGB is often still
   * finding hardware when Deism Studio connects, and would otherwise stay at the first (short) list.
   */
  async rgbWatch(): Promise<void> {
    if (this.appBusy || this.connecting) return;
    if (this.rgb?.connected) {
      if (Date.now() - this.connectedAt > 120_000 && this.rgbDevices.length) return;
      const client = this.rgb;
      const running = this.lights.running;
      this.lights.stop();
      try {
        const list = await client.devices();
        const changed = list.map((d) => `${d.key}:${d.leds}`).join(',') !== this.rgbDevices.map((d) => `${d.key}:${d.leds}`).join(',');
        if (changed && this.rgb === client) {
          this.rgbDevices = list;
          this.rgbError = list.length ? null : this.rgbError;
        }
      } catch {
        /* the next tick reconnects if the connection dropped */
      }
      if (running || this.state.lighting.active) this.resumeLighting();
      return;
    }
    if (!this.state.lighting.active) return;
    await this.rgbConnect();
  }

  /** Install OpenRGB with winget (one Windows prompt), then start it. */
  async rgbInstallApp(): Promise<RgbStatus> {
    const a = this.opts.openRgbApp;
    if (!a) throw new AppError('VALIDATION', 'Installing OpenRGB isn\'t available here.');
    if (this.appBusy) return this.rgbStatus();
    this.appBusy = 'installing';
    this.appError = null;
    try {
      await a.install();
      await this.refreshApp(true);
      if (!this.appSeen.installed) throw new Error('winget finished but OpenRGB wasn\'t found. Get it from openrgb.org instead.');
    } catch (e) {
      this.appError = e instanceof Error ? e.message : String(e);
      this.appBusy = null;
      return this.rgbStatus();
    }
    this.appBusy = null;
    return this.rgbStartApp();
  }

  /** Start OpenRGB in the tray with its SDK server on, then connect (it needs a few seconds to find devices). */
  async rgbStartApp(): Promise<RgbStatus> {
    const a = this.opts.openRgbApp;
    if (!a) throw new AppError('VALIDATION', 'Starting OpenRGB isn\'t available here.');
    if (this.appBusy) return this.rgbStatus();
    this.appBusy = 'starting';
    this.appError = null;
    try {
      await this.refreshApp(true);
      const wasRunning = this.appSeen.running;
      if (!wasRunning) await a.start();
      for (let i = 0; i < (wasRunning ? 1 : 15); i++) {
        if (i) await new Promise((r) => setTimeout(r, 2000));
        await this.rgbConnect();
        if (this.rgb?.connected && this.rgbDevices.length) break;
      }
      if (!this.rgb?.connected) {
        this.appError = wasRunning
          ? 'OpenRGB is open but its SDK server is off. In OpenRGB, open the SDK Server tab and press Start Server, or close OpenRGB and press Start OpenRGB here.'
          : 'OpenRGB started but its SDK server didn\'t answer. Open OpenRGB from the tray, check the SDK Server tab, then press Connect.';
      }
    } catch (e) {
      this.appError = e instanceof Error ? e.message : String(e);
    } finally {
      this.appBusy = null;
    }
    return this.rgbStatus();
  }

  // ----- fan / RGB software (any brand) ---------------------------------------------

  private installedCache: { at: number; list: InstalledEntry[] } | null = null;
  private vendorExe = new Map<string, string>();

  async vendors(): Promise<VendorApp[]> {
    if (!this.installedCache || Date.now() - this.installedCache.at > 60_000) {
      this.installedCache = { at: Date.now(), list: await this.opts.installed().catch(() => []) };
    }
    const found = matchVendors(this.installedCache.list, await this.opts.processes());
    this.vendorExe = new Map(found.filter((v) => v.exe).map((v) => [v.id, v.exe!]));
    return found.map(({ exe: _e, ...v }) => v);
  }

  /** Executable for a detected vendor app (path comes from detection only). */
  vendorPath(id: string): string | null {
    const p = this.vendorExe.get(id);
    return p && existsSync(p) ? p : null;
  }

  // ----- network ---------------------------------------------------------------------

  private netInfo: NetworkInfo | null = null;
  private pings: PingResult[] = [];

  async network(refresh = false): Promise<NetworkSnapshot> {
    if (!this.netInfo || refresh) this.netInfo = await this.opts.network();
    return { info: this.netInfo, pings: this.pings, recommendations: networkRecommendations(this.netInfo, this.pings) };
  }

  /** Latency to the router, Cloudflare and Google, plus an optional host the user typed. */
  async runLatency(extraHost: string | null): Promise<NetworkSnapshot> {
    if (!this.netInfo) this.netInfo = await this.opts.network();
    const gw = this.netInfo.adapters.find((a) => a.gateway)?.gateway ?? null;
    const targets: { host: string; label: string; ports: number[] }[] = [];
    if (gw) targets.push({ host: gw, label: 'Your router', ports: [80, 53, 443] });
    targets.push({ host: '1.1.1.1', label: 'Cloudflare (1.1.1.1)', ports: [443] }, { host: '8.8.8.8', label: 'Google (8.8.8.8)', ports: [443] });
    if (extraHost) targets.push({ host: extraHost, label: extraHost, ports: [443, 80] });
    const results: PingResult[] = [];
    for (const t of targets) {
      let r: PingResult | null = null;
      for (const port of t.ports) {
        r = await this.opts.latency(t.host, t.label, 10, port);
        if (r.received > 0) break;
      }
      results.push(r!);
    }
    this.pings = results;
    return this.network();
  }

  // ----- snapshot -----------------------------------------------------------------------

  private lastSnap: SystemSnapshot | null = null;

  /** The last snapshot with fresh RGB status: for lighting changes, which come many times a second while dragging. */
  async quickSnapshot(): Promise<SystemSnapshot> {
    if (!this.lastSnap) return this.snapshot();
    return { ...this.lastSnap, allowChanges: this.opts.allow(), rgb: this.rgbStatus() };
  }

  async snapshot(): Promise<SystemSnapshot> {
    this.lastSnap = await this.buildSnapshot();
    return this.lastSnap;
  }

  private async buildSnapshot(): Promise<SystemSnapshot> {
    const [tweaks, vendors] = await Promise.all([this.tweaks(), this.vendors(), this.refreshApp()]);
    return {
      allowChanges: this.opts.allow(),
      dryRun: this.backend.dryRun,
      specs: this.specs,
      tweaks,
      recommendations: recommendations(this.specs, tweaks),
      color: this.currentColor,
      vibranceSupported: this.vibranceSupported,
      rgb: this.rgbStatus(),
      vendors,
    };
  }

  /**
   * Called on quit. Settings the user chose on the System page stay applied (and
   * are re-applied next start); anything a game profile changed was already put
   * back by the game manager.
   */
  shutdown(): void {
    this.lights.stop();
    try {
      this.rgb?.close();
    } catch {
      /* best effort */
    }
  }
}
