/**
 * System features: specs, gaming tweaks (with saved originals), screen colour
 * (gamma ramp + NVIDIA vibrance, restorable), RGB through OpenRGB, fan info.
 * Every change requires the "Allow system changes" master switch.
 */
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { buildGammaRamp, hexToRgb, isNeutralColor, networkRecommendations, parseDisplayColor, recommendations, vibranceToLevel } from '../../shared/system';
import {
  type DisplayColor,
  NEUTRAL_COLOR,
  type NetworkInfo,
  type NetworkSnapshot,
  type PcSpecs,
  type PingResult,
  type PowerPlanChoice,
  type RgbDevice,
  type RgbStatus,
  type SystemSnapshot,
  type TweakId,
  type TweakState,
  type VendorApp,
} from '../../shared/types';
import { AppError } from '../errors';
import { POWER_BALANCED, POWER_HIGH, type SystemBackend } from './backend';
import { type InstalledEntry, matchVendors } from './vendors';

export interface RgbProvider {
  readonly connected: boolean;
  serverVersion: number | null;
  connect(): Promise<void>;
  devices(): Promise<(RgbDevice & { colors: [number, number, number][] })[]>;
  setColors(device: number, colors: [number, number, number][]): void;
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
  /** RGB colour chosen on the System page; re-applied when OpenRGB connects. */
  rgbColor: string | null;
  /** Reconnect to OpenRGB automatically on start. */
  rgbAuto: boolean;
  /** What the user switched each tweak to; re-applied on start if Windows reset it. */
  chosen: Partial<Record<TweakId, boolean>>;
}

const EMPTY_STATE = (): PersistedSystem => ({ originals: {}, originalPlan: null, baseColor: null, origVibrance: null, origHue: null, rgbColor: null, rgbAuto: false, chosen: {} });
const TWEAK_ID_LIST: readonly TweakId[] = TWEAKS.map((t) => t.id);
const boolMap = (v: unknown): Partial<Record<TweakId, boolean>> => {
  const out: Partial<Record<TweakId, boolean>> = {};
  if (typeof v === 'object' && v) for (const id of TWEAK_ID_LIST) if (typeof (v as Record<string, unknown>)[id] === 'boolean') out[id] = (v as Record<TweakId, boolean>)[id];
  return out;
};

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
  private savedRgb: Map<number, [number, number, number][]> | null = null;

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
        rgbColor: typeof o.rgbColor === 'string' && /^#[0-9a-f]{6}$/i.test(o.rgbColor) ? o.rgbColor : null,
        rgbAuto: o.rgbAuto === true,
        chosen: boolMap(o.chosen),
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
      await this.restoreTweaks();
      return;
    }
    const current = await this.tweaks();
    for (const [id, want] of this.boostTargets()) {
      const t = current.find((x) => x.id === id);
      if (t?.available && t.on !== want) await this.setTweak(id, want);
    }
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
    if (this.state.rgbAuto) {
      await this.rgbConnect();
      if (this.rgb?.connected && this.state.rgbColor) {
        try {
          this.rgbSetAll(this.state.rgbColor);
        } catch {
          /* ignore */
        }
      }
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
    for (const d of this.backend.displays()) this.backend.setRamp(d.device, buildGammaRamp(NEUTRAL_COLOR));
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
    };
  }

  async rgbConnect(): Promise<RgbStatus> {
    this.rgb?.close();
    this.rgb = this.opts.rgbFactory();
    try {
      await this.rgb.connect();
      this.rgbDevices = await this.rgb.devices();
      this.rgbError = this.rgbDevices.length ? null : 'OpenRGB is running but reports no devices.';
      if (!this.state.rgbAuto) {
        this.state.rgbAuto = true; // reconnect automatically next time
        this.saveSoon();
      }
    } catch (e) {
      this.rgbError = e instanceof Error ? e.message : String(e);
      this.rgbDevices = [];
      this.rgb.close();
    }
    return this.rgbStatus();
  }

  /** Set every LED on every OpenRGB device to one colour (current colours saved for restore). */
  rgbSetAll(hex: string, persist = false): void {
    this.requireAllow();
    if (!this.rgb?.connected) throw new AppError('VALIDATION', 'Not connected to OpenRGB.');
    if (persist) {
      this.state.rgbColor = hex;
      this.saveSoon();
    }
    if (!this.savedRgb) this.savedRgb = new Map(this.rgbDevices.map((d) => [d.index, d.colors]));
    const c = hexToRgb(hex);
    for (const d of this.rgbDevices) if (d.leds > 0) this.rgb.setColors(d.index, Array.from({ length: d.leds }, () => c));
  }

  /** "Restore previous colours": put back what OpenRGB had and stop re-applying a saved colour. */
  rgbRestore(): void {
    if (this.state.rgbColor) {
      this.state.rgbColor = null;
      this.saveSoon();
    }
    if (!this.rgb?.connected || !this.savedRgb) return;
    for (const [i, colors] of this.savedRgb) if (colors.length) this.rgb.setColors(i, colors);
    this.savedRgb = null;
  }

  /** After a game profile ends: back to the saved RGB colour, or the original colours. */
  rgbRestoreBase(): void {
    if (this.state.rgbColor && this.rgb?.connected && this.opts.allow()) this.rgbSetAll(this.state.rgbColor);
    else if (this.rgb?.connected && this.savedRgb) {
      for (const [i, colors] of this.savedRgb) if (colors.length) this.rgb.setColors(i, colors);
      this.savedRgb = null;
    }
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

  async snapshot(): Promise<SystemSnapshot> {
    const [tweaks, vendors] = await Promise.all([this.tweaks(), this.vendors()]);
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
    try {
      this.rgb?.close();
    } catch {
      /* best effort */
    }
  }
}
