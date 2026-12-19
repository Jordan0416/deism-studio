import type { SearchEngine } from './browser-url';
import type { DiffLine } from './config-block';
import type { EqCurve } from './eq';
import { DEFAULT_OVERLAY_ITEMS, type OverlayCorner, type OverlayItem } from './overlay';
import type { Preset } from './presets';

export type Accent = 'cyan' | 'violet' | 'mint' | 'amber';
export const ACCENTS: readonly Accent[] = ['cyan', 'violet', 'mint', 'amber'];

export interface Settings {
  /** Lower the preamp by the largest positive band gain. */
  autoHeadroom: boolean;
  /** While connected, write changes to the generated file automatically. */
  liveApply: boolean;
  /** Include the effective preamp in the drawn response curve. */
  curveIncludesPreamp: boolean;
  /** Ctrl+Alt+B toggles bypass and Ctrl+Alt+P cycles presets, system-wide. */
  globalHotkeys: boolean;
  /** Closing the window keeps the app running in the system tray. */
  closeToTray: boolean;
  accent: Accent;
  searchEngine: SearchEngine;
  /** Master switch: Deism Studio may change Windows settings, display colour, RGB and power plan. */
  allowSystemChanges: boolean;
  /** Apply game profiles automatically when a game starts. */
  autoProfiles: boolean;
  /** Animated background style. */
  background: BackgroundStyle;
  /** Play the opening animation on launch. */
  introAnimation: boolean;
  /** 'full' animations, or 'reduced' (also forced by Windows "show animations" off). */
  motion: 'full' | 'reduced';
  /** First-run setup completed. */
  onboarded: boolean;
  /** Gaming Boost: every recommended Windows gaming setting on (re-checked at start). */
  gamingBoost: boolean;
  /** Headphones/speakers chosen in setup (Core Audio endpoint id). */
  preferredOutput: string | null;
  /** Microphone chosen in setup (Core Audio endpoint id). */
  preferredInput: string | null;
  /** Name shown on the home screen ("Welcome, <name>"). */
  userName: string;
  /** Home-screen widgets, in order. Unknown ids are dropped on load. */
  dashWidgets: WidgetId[];
  /** Home-screen widgets shown full width. */
  wideWidgets: WidgetId[];
  /** Picture behind the home greeting: none, a game picked automatically, or one game ("game:<profile id>"). */
  homeBackdrop: HomeBackdrop;
  /** 24-hour clock on the home screen. */
  clock24: boolean;
  /** Notes widget text. */
  notes: string;
  /** Skip the confirmation before changing a Windows security setting. */
  skipSecurityConfirm: boolean;
  /** Re-apply the user's security choices (e.g. real-time protection off) when the app starts. */
  keepSecurityChoices: boolean;
  /** Let an AI assistant control the built-in browser (local MCP server). */
  aiBridge: boolean;
  /** Show the "press any key" start screen after the intro. */
  titleScreen: boolean;
  /** Check GitHub when the app opens and install a newer version right away. */
  updateOnLaunch: boolean;
  /** Show a Windows notification for crashes, threats and other urgent alerts while the app is in the background. */
  desktopAlerts: boolean;
  /** In-game overlay (FPS, load, temperatures) over the game being played. */
  overlay: boolean;
  overlayCorner: OverlayCorner;
  /** What the overlay shows, in display order. */
  overlayItems: OverlayItem[];
}

export const WIDGETS = ['health', 'music', 'usage', 'boost', 'sound', 'apo', 'storage', 'links', 'notes', 'security', 'fans', 'network', 'game', 'check', 'info', 'games', 'perf', 'temps'] as const;
export type WidgetId = (typeof WIDGETS)[number];
export const DEFAULT_WIDGETS: readonly WidgetId[] = ['games', 'perf', 'health', 'usage', 'temps', 'boost', 'music', 'security', 'sound', 'storage', 'links', 'notes', 'apo'];
export const DEFAULT_WIDE: readonly WidgetId[] = ['games', 'check'];
export type HomeBackdrop = 'none' | 'game' | `game:${string}`;
/** 'none', 'game' (the game being played, else the last one played) or 'game:<profile id>'. */
export const isHomeBackdrop = (v: unknown): v is HomeBackdrop => v === 'none' || v === 'game' || (typeof v === 'string' && /^game:game:[a-f0-9]{8,32}$/.test(v));

export type BackgroundStyle = 'topo' | 'dots' | 'ridges' | 'grain' | 'static';
export const BACKGROUNDS: readonly BackgroundStyle[] = ['topo', 'dots', 'ridges', 'grain', 'static'];

export const BOOLEAN_SETTINGS = ['autoHeadroom', 'liveApply', 'curveIncludesPreamp', 'globalHotkeys', 'closeToTray', 'allowSystemChanges', 'autoProfiles', 'introAnimation', 'onboarded', 'gamingBoost', 'clock24', 'skipSecurityConfirm', 'keepSecurityChoices', 'aiBridge', 'titleScreen', 'updateOnLaunch', 'desktopAlerts', 'overlay'] as const;

export const DEFAULT_SETTINGS: Settings = Object.freeze({
  autoHeadroom: true,
  liveApply: true,
  curveIncludesPreamp: false,
  globalHotkeys: false,
  closeToTray: false,
  accent: 'cyan',
  searchEngine: 'duckduckgo',
  allowSystemChanges: false,
  autoProfiles: true,
  background: 'static',
  introAnimation: true,
  motion: 'full',
  onboarded: false,
  gamingBoost: false,
  preferredOutput: null,
  preferredInput: null,
  userName: '',
  dashWidgets: [...DEFAULT_WIDGETS],
  wideWidgets: [...DEFAULT_WIDE],
  homeBackdrop: 'game',
  clock24: false,
  notes: '',
  skipSecurityConfirm: false,
  keepSecurityChoices: false,
  aiBridge: false,
  titleScreen: true,
  updateOnLaunch: true,
  desktopAlerts: true,
  overlay: true,
  overlayCorner: 'top-left',
  overlayItems: [...DEFAULT_OVERLAY_ITEMS],
});

export interface UpdateStatus {
  /** 'available' = a newer version was found and waits for the user (copies not installed with the setup). */
  state: 'disabled' | 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'error';
  currentVersion: string;
  /** Why updates are disabled. */
  reason: string | null;
  version: string | null;
  progress: number | null;
  error: string | null;
  checkedAt: string | null;
  /** This update was found when the app opened and installs (then reopens the app) as soon as it's downloaded. */
  atLaunch: boolean;
}

// ----- system -----------------------------------------------------------

export interface PcSpecs {
  cpu: { name: string; cores: number; threads: number; maxMhz: number; microcode: string | null } | null;
  gpus: { name: string; driverVersion: string; driverDate: string | null; vramGb: number | null }[];
  memory: { totalGb: number; modules: { capacityGb: number; ratedMhz: number; configuredMhz: number; part: string }[] };
  board: { maker: string; model: string; bios: string; biosDate: string | null } | null;
  os: { name: string; version: string; build: string } | null;
  disks: { name: string; type: string; sizeGb: number }[];
  systemDrive: { letter: string; freeGb: number; sizeGb: number } | null;
  displays: DisplayInfo[];
  /** Windows hardware-error (WHEA) events in the last 30 days, null if unreadable. */
  wheaLast30Days: number | null;
  hags: boolean | null;
  collectedAt: string;
}

export interface DisplayInfo {
  device: string;
  name: string;
  primary: boolean;
  width: number;
  height: number;
  refreshHz: number;
  maxRefreshHz: number;
}

export const TWEAK_IDS = [
  'gameMode',
  'gameDvr',
  'mouseAccel',
  'highPerformance',
  'fullscreenOptim',
  'accessibilityKeys',
  'gameBarButton',
  'fileExtensions',
  'tipsAds',
  'webSearch',
  'backgroundApps',
  'transparency',
  'startupDelay',
] as const;
export type TweakId = (typeof TWEAK_IDS)[number];

export interface TweakState {
  id: TweakId;
  title: string;
  description: string;
  group: 'gaming' | 'windows';
  /** When the change takes effect. */
  applies: 'now' | 'signin';
  /** What we recommend for gaming; null = depends / optional. */
  recommended: boolean | null;
  recommendNote: string;
  /** Current state read from Windows; null if unknown/unavailable. */
  on: boolean | null;
  available: boolean;
  /** Value before Deism Studio first changed it, if it did. */
  original: boolean | null;
}

export interface Recommendation {
  id: string;
  level: 'good' | 'suggest' | 'warn' | 'info';
  title: string;
  detail: string;
  action: { kind: 'tweak'; tweak: TweakId; on: boolean } | { kind: 'openSettings'; uri: string; label: string } | null;
}

export interface DisplayColor {
  /** -50..50 */
  brightness: number;
  /** -50..50 */
  contrast: number;
  /** 50..200 (percent; 100 = neutral) */
  gamma: number;
  /** -50 (warmer) .. 50 (cooler) */
  temperature: number;
  /** NVIDIA digital vibrance 50..100 (%), null = leave unchanged */
  vibrance: number | null;
  /** NVIDIA hue 0..359 (degrees), null = leave unchanged */
  hue: number | null;
}

export const NEUTRAL_COLOR: DisplayColor = Object.freeze({ brightness: 0, contrast: 0, gamma: 100, temperature: 0, vibrance: null, hue: null });

export interface RgbDevice {
  index: number;
  /** Stable across restarts (name + serial or location, hashed); keys the device's lighting settings. */
  key: string;
  name: string;
  type: string;
  leds: number;
  /** Zones in LED order (zones with no LEDs left out). */
  zones: { name: string; leds: number }[];
}

/** OpenRGB on this PC: found, running, being installed or started. */
export interface OpenRgbApp {
  installed: boolean;
  running: boolean;
  busy: 'installing' | 'starting' | null;
  /** Last install/start problem. */
  error: string | null;
  /** Test mode: install and start are simulated. */
  dryRun: boolean;
}

export interface RgbStatus {
  connected: boolean;
  error: string | null;
  devices: RgbDevice[];
  serverVersion: number | null;
  lighting: import('./lighting').LightingConfig;
  app: OpenRgbApp;
  /** A game profile's colour is showing (the lighting comes back when the game closes). */
  gameColor: string | null;
}

/** A Windows playback or recording device (Core Audio endpoint). */
export interface AudioEndpoint {
  id: string;
  flow: 'output' | 'input';
  name: string;
  adapter: string;
  isDefault: boolean;
  /** 0..100, null if unreadable */
  volume: number | null;
  muted: boolean | null;
  /** Equalizer APO is registered on this endpoint (outputs). */
  apoEnabled: boolean;
  /** active = usable; disabled = turned off in Windows; unplugged = not connected right now. */
  state: 'active' | 'disabled' | 'unplugged';
}

export interface AudioSnapshot {
  endpoints: AudioEndpoint[];
  dryRun: boolean;
  /** Mixer/audio apps found (GoXLR App, Voicemeeter, Wave Link, ...). */
  mixerApps: VendorApp[];
  error: string | null;
}

/** Fan/RGB control software found on this PC. */
export interface VendorApp {
  id: string;
  name: string;
  kind: 'fans' | 'RGB' | 'fans + RGB';
  running: boolean;
  canOpen: boolean;
}

export interface NetworkInfo {
  adapters: { name: string; description: string; kind: 'ethernet' | 'wifi'; linkMbps: number | null; ipv4: string | null; gateway: string | null; dns: string[] }[];
  wifi: { ssid: string | null; signalPct: number | null; radio: string | null; channel: string | null; rxMbps: number | null } | null;
  collectedAt: string;
}

export interface FanSnapshot {
  source: 'LibreHardwareMonitor' | null;
  connected: boolean;
  error: string | null;
  checkedAt: string;
  /** Each fan with its speed and, if adjustable, its control percentage. */
  fans: { id: string; name: string; hardware: string; rpm: number | null; controlId: string | null; percent: number | null }[];
  temps: { id: string; name: string; hardware: string; celsius: number | null }[];
  /** Speeds the user chose (control id → percent); re-applied after restarts. */
  saved: Record<string, number>;
  /** Fans following a temperature curve (control id → curve). */
  curves?: Record<string, import('./fancurve').FanCurve>;
  /** LibreHardwareMonitor set up by Deism Studio (installed, starts with Windows). */
  helper?: FanHelperState;
}

export interface FanHelperState {
  /** LibreHardwareMonitor is on this PC. */
  installed: boolean;
  /** Deism Studio's sign-in task exists, so LHM starts on its own (no prompt). */
  autoStart: boolean;
  /** 'setting-up' = waiting for the permission prompt / installing; 'starting' = LHM was just started. */
  phase: 'idle' | 'setting-up' | 'starting';
  error: string | null;
  dryRun: boolean;
  /** The current or last setup was started by Deism Studio on its own (not by a click). */
  auto: boolean;
  /** The port LibreHardwareMonitor's web server uses. */
  port: number;
}

// ----- BIOS / firmware --------------------------------------------------

export type FirmwareVendor = 'msi' | 'asus' | 'gigabyte' | 'asrock' | 'other';

/** What Windows can read about the BIOS (read-only, no admin). */
export interface FirmwareInfo {
  biosVendor: string;
  biosVersion: string;
  biosDate: string | null;
  boardMaker: string;
  boardModel: string;
  mode: 'UEFI' | 'Legacy' | null;
  secureBoot: boolean | null;
  virtualization: boolean | null;
  cpuVendor: 'intel' | 'amd' | null;
  cpuName: string;
  memory: { runningMts: number; kitMts: number | null; ddr: 4 | 5 | null; part: string } | null;
  tpm: { present: boolean; version: string | null; ready: boolean | null } | null;
  /** NVIDIA only (read from nvidia-smi): BAR1 the size of the VRAM means Resizable BAR is on. */
  rebar: { on: boolean; gpu: string; bar1Mb: number; vramMb: number } | null;
}

export type FirmwareCheckId = 'memory' | 'rebar' | 'secureBoot' | 'tpm' | 'virtualization' | 'biosAge' | 'mode';

export interface FirmwareCheck {
  id: FirmwareCheckId;
  title: string;
  /** good = set well; change = worth changing in the BIOS; info = optional; unknown = Windows can't tell. */
  status: 'good' | 'change' | 'info' | 'unknown';
  reading: string;
  why: string;
  /** Where to find it in this board's BIOS. */
  steps: string[];
}

export interface FirmwareSnapshot {
  info: FirmwareInfo | null;
  vendor: FirmwareVendor;
  vendorName: string;
  /** Key to press while the PC starts to open the BIOS. */
  bootKey: string;
  checks: FirmwareCheck[];
  /** What changed since the last check (e.g. after a visit to the BIOS). */
  changes: string[];
  dryRun: boolean;
  checkedAt: string | null;
  error: string | null;
}

export interface NetworkSnapshot {
  info: NetworkInfo | null;
  pings: PingResult[];
  recommendations: Recommendation[];
}

export interface PingResult {
  host: string;
  label: string;
  sent: number;
  received: number;
  lossPct: number;
  avgMs: number | null;
  minMs: number | null;
  maxMs: number | null;
  jitterMs: number | null;
}

export interface SystemSnapshot {
  allowChanges: boolean;
  dryRun: boolean;
  specs: PcSpecs | null;
  tweaks: TweakState[];
  recommendations: Recommendation[];
  color: DisplayColor;
  vibranceSupported: boolean;
  rgb: RgbStatus;
  vendors: VendorApp[];
}

// ----- games ------------------------------------------------------------

export type PowerPlanChoice = 'unchanged' | 'high' | 'balanced';

export interface GameProfile {
  id: string;
  name: string;
  /** Process image names that activate this profile, e.g. "VALORANT-Win64-Shipping.exe". */
  exes: string[];
  enabled: boolean;
  /** EQ preset to apply, or null to leave the EQ alone. */
  eqPresetId: string | null;
  rgb: { enabled: boolean; color: string };
  display: { enabled: boolean } & DisplayColor;
  powerPlan: PowerPlanChoice;
  /** Main-screen resolution while the game runs (e.g. stretched 1440×1080), put back when it closes. */
  resolution: ProfileResolution;
  /** Steam app id, used for the profile picture. */
  steamAppId: number | null;
}

export interface ProfileResolution {
  enabled: boolean;
  width: number;
  height: number;
  /** Ask the graphics driver to stretch the picture to fill the screen (no black bars). */
  stretch: boolean;
}

/** The main screen's resolutions, for the profile's Resolution tab. */
export interface ScreenModes {
  /** Name of the main screen, or null when none was found. */
  display: string | null;
  current: { width: number; height: number; hz: number } | null;
  /** Every resolution the screen offers, largest first, with its highest refresh rate. */
  modes: { width: number; height: number; maxHz: number }[];
  dryRun: boolean;
}

/** What Gaming Boost is doing right now (beyond the Windows switches). */
export interface BoostStatus {
  on: boolean;
  /** Program name of the game Boost is looking after, if one is running. */
  game: string | null;
  /** The game was given High CPU priority. */
  gamePriority: boolean;
  /** Background programs lowered to Below normal while the game runs. */
  lowered: string[];
  nvidia: 'off' | 'set' | 'needs-admin' | 'unavailable';
  dryRun: boolean;
}

export interface DetectedGame {
  id: string;
  name: string;
  source: 'Steam' | 'Epic' | 'Ubisoft' | 'Riot' | 'Known';
  exes: string[];
  steamAppId?: number;
}

export interface GamesSnapshot {
  profiles: GameProfile[];
  autoSwitch: boolean;
  /** Profile currently applied (by auto-switch or "Test"), if any. */
  activeProfileId: string | null;
  activeReason: 'game' | 'manual' | null;
  runningGame: string | null;
}

export interface BrowserTab {
  id: number;
  title: string;
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface BrowserState {
  tabs: BrowserTab[];
  activeId: number | null;
}

export type ApoStatusKind = 'not-installed' | 'disconnected' | 'connected' | 'conflict' | 'error';

export interface Problem {
  code: string;
  message: string;
}

export interface ApoStatus {
  kind: ApoStatusKind;
  /** Where the install location came from. */
  source: 'registry' | 'default-path' | 'override' | null;
  configDir: string | null;
  configFile: string | null;
  generatedFile: string | null;
  /** Generated file currently contains the bypass (no filters) content. */
  bypassActive: boolean;
  /** Generated file on disk matches what the current settings would write. */
  inSync: boolean;
  connectedAt: string | null;
  lastAppliedAt: string | null;
  problems: Problem[];
  checkedAt: string;
}

/** A Windows playback endpoint, read from the MMDevices registry (read-only). */
export interface AudioDevice {
  guid: string;
  /** Endpoint name, e.g. "Speakers". Equalizer APO calls this the connection name. */
  name: string;
  /** Adapter name, e.g. "Realtek USB2.0 Audio". Equalizer APO calls this the device name. */
  adapter: string;
  state: 'active' | 'disabled' | 'not present' | 'unplugged' | 'unknown';
  /** Equalizer APO's Configurator has registered its APO on this endpoint. */
  apoEnabled: boolean;
}

export interface MeasuredBand {
  freq: number;
  /** Measured magnitude of the whole Equalizer APO chain (dB). */
  measuredDb: number;
  /** What Deism Studio's file should contribute (dB, incl. effective preamp; 0 when bypassed). */
  expectedDb: number;
}

export interface Measurement {
  at: string;
  device: { guid: string; name: string; adapter: string } | null;
  sampleRate: number;
  bypass: boolean;
  bands: MeasuredBand[];
  /** Config files Equalizer APO's engine loaded, in order. */
  loadedFiles: string[];
  /** True if the engine loaded Deism Studio's generated file. */
  ourFileLoaded: boolean;
  /** Engine trace lines produced while loading Deism Studio's file. */
  ourFileTrace: string[];
  /** Error/warning lines from the engine. */
  engineErrors: string[];
  /** Comparison with the previous measurement, if one exists for the same device. */
  comparison: {
    previousAt: string;
    /** Per band: measured change vs. expected change (dB). */
    bands: { freq: number; measuredDelta: number; expectedDelta: number }[];
    maxErrorDb: number;
    /** False when the expected change is too small to judge (< 1 dB everywhere). */
    meaningful: boolean;
  } | null;
}

export interface Notice {
  level: 'info' | 'warning' | 'error';
  message: string;
}

/** Notification center item. The action takes you to a page (and section) in the app. */
export interface AlertAction {
  label: string;
  page: string;
  section?: string;
}

export interface AlertDraft {
  id: string;
  level: 'bad' | 'warn' | 'info';
  source: 'crash' | 'security' | 'updates' | 'system' | 'app' | 'todo';
  title: string;
  detail: string;
  at?: string;
  action: AlertAction | null;
}

export interface AppAlert extends AlertDraft {
  at: string;
  read: boolean;
  /** How many times it happened (app errors). */
  count: number;
  /** Which check produced it (internal). */
  origin: string;
}

export interface AlertsState {
  items: AppAlert[];
  unread: number;
  checkedAt: string | null;
}

export interface AppSnapshot {
  appVersion: string;
  curve: EqCurve;
  bypass: boolean;
  activePresetId: string | null;
  activePresetModified: boolean;
  presets: Preset[];
  settings: Settings;
  derived: {
    headroomDb: number;
    effectivePreampDb: number;
    peakGainDb: number;
  };
  apo: ApoStatus;
  /** Playback devices, or null if they could not be read. */
  devices: AudioDevice[] | null;
  lastMeasurement: Measurement | null;
  /** Measuring and the administrator test act on the real install, so they are off in test mode. */
  liveToolsAvailable: boolean;
  backupDir: string;
  dataDir: string;
  /** Set when DEISM_STUDIO_APO_CONFIG_DIR redirects integration to a test folder. */
  testOverrideDir: string | null;
  notices: Notice[];
}

export interface ConnectPreview {
  token: string;
  action: 'connect' | 'disconnect';
  configFile: string;
  generatedFile: string;
  configChanges: boolean;
  configDiff: DiffLine[];
  generatedContent: string | null;
  generatedAction: 'create' | 'update' | 'unchanged' | 'delete' | 'none';
  backupPlanned: boolean;
  backupDir: string;
  existingIncludes: string[];
  warnings: string[];
}

export interface ErrorInfo {
  code: string;
  message: string;
  canElevate?: boolean;
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: ErrorInfo };

export type FolderKind = 'data' | 'backups' | 'apoConfig';

// ------------------------------------------------------------- security ---

export type ProtectionId = 'realtime' | 'firewall' | 'smartscreen' | 'uac';

export interface SecuritySnapshot {
  dryRun: boolean;
  checkedAt: string;
  error: string | null;
  defender: {
    available: boolean;
    realtime: boolean | null;
    tamperProtected: boolean | null;
    signatureUpdated: string | null;
    signatureAgeDays: number | null;
    quickScanAgeDays: number | null;
    fullScanAgeDays: number | null;
    /** Third-party antivirus registered with Windows Security Center, if any. */
    otherAv: string[];
  };
  firewall: { domain: boolean | null; private: boolean | null; public: boolean | null };
  /** 'default' = asks before admin changes, 'never' = elevates without asking, 'off' = UAC disabled entirely. */
  uac: 'default' | 'always' | 'never' | 'off' | 'custom' | null;
  smartscreen: boolean | null;
  secureBoot: boolean | null;
  rdp: boolean | null;
  smb1: boolean | null;
  lastUpdate: { id: string; date: string | null; ageDays: number | null } | null;
  threats: { name: string; severity: string; detected: string | null; status: string; path: string | null }[];
  /** What the user chose in Deism Studio (re-applied at start when "keep my choices" is on). */
  choices: Partial<Record<ProtectionId, boolean>>;
}

export interface ScanState {
  kind: 'quick' | 'full' | 'custom' | 'deep' | null;
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  target: string | null;
  result: string | null;
  ok: boolean | null;
  threatsFound: number | null;
}

export interface DeepFinding {
  id: string;
  severity: 'high' | 'medium' | 'low' | 'info';
  title: string;
  detail: string;
  /** Something Deism Studio can fix for you. */
  fix: FixId | null;
}

export type FixId = 'firewall-on' | 'realtime-on' | 'rdp-off' | 'smb1-off' | 'uac-default' | 'smartscreen-on' | 'update-signatures' | 'proxy-off' | 'remove-threats' | 'offline-scan';

/** Threat hunt: a file or scheduled task that looks like malware hiding. */
/** Something the hunt looked at and knows is safe (Deism Studio's own parts), with why. */
export interface HuntTrusted {
  name: string;
  path: string;
  why: string;
}

export interface HuntFinding {
  id: string;
  /** file; scheduled task; registry startup entry; image hijack (debugger redirect or a replaced accessibility tool). */
  kind: 'file' | 'task' | 'startup' | 'hijack';
  /** Files: the website it was downloaded from (host name only, from Windows' "downloaded from the internet" mark). */
  source?: string | null;
  name: string;
  path: string;
  /** Where it was found, e.g. "AppData (Roaming)" or "Scheduled task". */
  where: string;
  severity: 'high' | 'medium' | 'low';
  reasons: string[];
  signature: 'valid' | 'unsigned' | 'invalid' | 'unknown';
  signer: string | null;
  sizeBytes: number | null;
  modified: string | null;
  /** Scheduled tasks: the command it runs. */
  command: string | null;
}

export interface HuntState {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  phase: string;
  filesChecked: number;
  tasksChecked: number;
  findings: HuntFinding[];
  /** Deism Studio's own parts that were looked at and are known to be safe. */
  trusted: HuntTrusted[];
  /** What the last hunt covered, e.g. { label: 'Scheduled tasks', count: 212 }. */
  areas: { label: string; count: number }[];
  error: string | null;
  dryRun: boolean;
}

export interface BigFile {
  id: string;
  name: string;
  path: string;
  folder: string;
  sizeBytes: number;
  modified: string;
}

export interface AppUpdate {
  id: string;
  name: string;
  current: string;
  available: string;
  source: string;
}

export interface QuarantineItem {
  id: string;
  name: string;
  originalPath: string;
  quarantinedAt: string;
  sizeBytes: number;
}

export interface DeepCheck {
  checkedAt: string;
  findings: DeepFinding[];
  processesChecked: number;
  startupChecked: number;
}

// ------------------------------------------------------------- optimize ---

export interface CleanCategory {
  id: string;
  title: string;
  detail: string;
  /** Needs the Windows administrator prompt. */
  admin: boolean;
  /** Ticked by default and included in one-click Optimize. */
  safe: boolean;
  bytes: number | null;
  files: number | null;
}

export interface CleanResult {
  dryRun: boolean;
  freedBytes: number;
  removedFiles: number;
  skippedFiles: number;
  perCategory: { id: string; freedBytes: number; removedFiles: number; skippedFiles: number }[];
  /** Stopped early with Cancel: what was deleted up to then is counted. */
  cancelled?: boolean;
}

export interface StartupItem {
  id: string;
  name: string;
  command: string;
  location: 'user-run' | 'user-folder' | 'machine-run' | 'machine-folder';
  enabled: boolean;
  /** Only per-user entries can be switched without an administrator prompt. */
  canToggle: boolean;
}

export interface OptimizeSnapshot {
  dryRun: boolean;
  categories: CleanCategory[];
  analyzedAt: string | null;
  startup: StartupItem[];
  drives: { letter: string; label: string; sizeBytes: number; freeBytes: number }[];
  lastClean: (CleanResult & { at: string }) | null;
}

export interface UsageSample {
  cpu: number;
  ramUsedBytes: number;
  ramTotalBytes: number;
  uptimeSec: number;
}
export interface SecurityView {
  status: SecuritySnapshot;
  /** Settings Windows turned back since the user chose otherwise. */
  drift: ProtectionId[];
  scan: ScanState;
}

// ---------------------------------------------------------------- network ---

export interface SpeedProgress {
  phase: 'latency' | 'download' | 'upload' | 'done';
  progress: number;
  mbps?: number | null;
  pingMs?: number | null;
}

export interface SpeedResult {
  startedAt: string;
  finishedAt: string;
  downMbps: number;
  upMbps: number;
  pingMs: number;
  jitterMs: number;
  /** Latency while downloading (bufferbloat). */
  loadedPingMs: number | null;
  server: { isp: string | null; city: string | null; colo: string | null; country: string | null } | null;
  score: number;
  grade: string;
  goodFor: string[];
}

export interface PingSummary {
  avgMs: number | null;
  lossPct: number;
  jitterMs: number | null;
  minMs?: number | null;
  maxMs?: number | null;
  /** Each ping in order: milliseconds, or null when it got no reply. */
  series?: (number | null)[];
}

export type LinkCheck = { level: 'good' | 'warn' | 'bad' | 'info'; title: string; detail: string };

export interface LinkDiag {
  name: string;
  description: string;
  kind: 'ethernet' | 'wifi';
  linkMbps: number | null;
  fullDuplex: boolean | null;
  driver: string | null;
  gateway: string | null;
  gatewayPing: PingSummary | null;
  wifi: { ssid: string | null; signalPct: number | null; band: string | null; rxMbps: number | null; txMbps?: number | null; channel?: number | null; radio?: string | null; security?: string | null } | null;
  checks: LinkCheck[];
  /** 0–100 from the checks (a problem costs 25, a "could be better" 8). */
  score?: number;
  details?: {
    driverDate: string | null;
    driverProvider: string | null;
    mtu: number | null;
    dhcp: boolean | null;
    /** "Allow the computer to turn off this device to save power". */
    powerSaving: boolean | null;
    dns: { ip: string; name: string }[];
    /** Adapter settings that matter for games (Interrupt Moderation, Flow Control, …). */
    settings: { name: string; value: string }[];
    packets: number;
    errors: number;
    discarded: number;
  };
}

/** Ethernet & Wi-Fi check: every connected adapter, plus the internet and DNS beyond the router. */
export interface LinkReport {
  checkedAt: string;
  adapters: LinkDiag[];
  /** Pings to a public server (Cloudflare 1.1.1.1), to tell home-network problems from provider ones. */
  internet: (PingSummary & { target: string; name: string }) | null;
  /** How long name lookups (DNS) take, median of a few well-known names. */
  dns: { ms: number | null; lookups: number; failed: number } | null;
  checks: LinkCheck[];
  score: number;
  /** Why parts were left out (test mode). */
  skipped: string | null;
}

/** Live progress while the check runs (about 20 seconds). */
export interface LinkProgress {
  phase: 'adapters' | 'pings' | 'dns' | 'done';
  /** Sent with the first 'pings' progress: whether the internet is pinged too. */
  internet?: boolean;
  target?: 'router' | 'internet';
  index?: number;
  total?: number;
  ms?: number | null;
}

export interface SpeedState {
  running: boolean;
  last: SpeedResult | null;
  history: SpeedResult[];
  error: string | null;
}
// --------------------------------------------------------------- AI bridge ---

export interface AiActivity {
  at: string;
  tool: string;
  detail: string;
  ok: boolean;
}

export interface AiState {
  running: boolean;
  url: string;
  tokenHint: string;
  error: string | null;
  /** An AI did something in the last few seconds. */
  active: boolean;
  recent: AiActivity[];
}
// ------------------------------------------------------------------ media ---

export interface MediaState {
  found: boolean;
  app: string | null;
  isSpotify: boolean;
  spotifyRunning: boolean;
  title: string;
  artist: string;
  album: string;
  playing: boolean;
  canNext: boolean;
  canPrev: boolean;
  position: number | null;
  duration: number | null;
  /** Spotify's app volume 0–100, null when it has no audio session. */
  volume: number | null;
  /** Album art (data URL), only sent when asked for. */
  thumb: string | null;
}