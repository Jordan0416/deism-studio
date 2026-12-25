/**
 * Renderer UI. Runs sandboxed with no Node access; talks to the main
 * process only through window.deism (see preload). All dynamic text is set
 * with textContent - never innerHTML - so preset names etc. cannot inject
 * markup.
 */
import {
  BAND_FREQUENCIES,
  type EqCurve,
  GAIN_MAX,
  GAIN_MIN,
  GAIN_STEP,
  HPF_MAX,
  HPF_MIN,
  PREAMP_MAX,
  PREAMP_MIN,
  clamp,
  cloneCurve,
  curvesEqual,
  effectivePreamp,
  formatDb,
  formatFreq,
  peakGain,
  requiredHeadroom,
  responseDb,
  round1,
} from '../shared/eq';
import type { Preset } from '../shared/presets';
import { DEFAULT_RESOLUTION, aspectLabel } from '../shared/system';
import { QUICK_LINKS, displayHost, resolveAddress } from '../shared/browser-url';
import type { AccessStatus } from '../shared/access';
import { type BackgroundControl, playIntro, startBackground } from './fx';
import { LOGI_SCRIPTS } from './logitech';
import { WATCH_SERVICES, type WatchService, whereToWatchUrl } from '../shared/watch';
import {
  ACCENTS,
  type Accent,
  type AppSnapshot,
  type AudioEndpoint,
  type AudioSnapshot,
  type BrowserState,
  type ConnectPreview,
  type DetectedGame,
  type DisplayColor,
  type ErrorInfo,
  type GameProfile,
  type GamesSnapshot,
  type ProfileResolution,
  type ScreenModes,
  type IpcResult,
  BACKGROUNDS,
  type BackgroundStyle,
  NEUTRAL_COLOR,
  type NetworkSnapshot,
  type SystemSnapshot,
  type RgbDevice,
  type TweakId,
  type UpdateStatus,
  type FanSnapshot,
  type FirmwareSnapshot,
  type HuntState,
  type HuntFinding,
  type QuarantineItem,
  type BigFile,
  type AppUpdate,
  type SecurityView,
  type SecuritySnapshot,
  type OptimizeSnapshot,
  type DeepCheck,
  type ScanState,
  type CleanResult,
  type UsageSample,
  type ProtectionId,
  type FixId,
  type WidgetId,
  type SpeedState,
  type SpeedResult,
  type SpeedProgress,
  type LinkDiag,
  type LinkProgress,
  type LinkReport,
  type AiState,
  type AiActivity,
  type MediaState,
  WIDGETS,
  DEFAULT_WIDGETS,
  DEFAULT_WIDE,
  type HomeBackdrop,
  type AlertsState,
  type AppAlert,
  type TweakState,
  type BoostStatus,
} from '../shared/types';
import { type CrashReport, type CrashKind, isCpuTempSensor } from '../shared/crash';
import type { DmaPageState, DmaScanResult, PcCheckState, PcDma, PcFinding, PcReport, PcReportSummary, PcReportView } from '../shared/pccheck';
import { deviceId } from '../shared/pccheck';
import { GUIDES, GUIDE_CATEGORIES, type Guide, type GuideCategory, guideText, searchGuides } from '../shared/guides';
import { NV_SETTINGS, type NvChange, type NvKey, type NvValue, type NvidiaState, type GameTuneView, type CpuPriority, nvDef, nvValueLabel } from '../shared/nvidia';
import type { GameLibraryView, ResolvedSetup, SharePreview } from '../shared/gamelib';
import { OVERLAY_ITEMS, OVERLAY_ITEM_LABELS, type OverlayItem, isOverlayCorner } from '../shared/overlay';
import { type Bottleneck, type PerfSample, type PerfSession, type PerfState, compareSetups, perfTips } from '../shared/perf';
import { CURVE_LIMITS, CURVE_PRESETS, type CurvePoint, type CurvePreset, type FanCurve, curvePercent } from '../shared/fancurve';
import { EFFECT_INFO, LIGHT_EFFECTS, type LightDevice, type LightTarget, type LightingConfig, TEMP_RANGE, frameFor } from '../shared/lighting';

type R<T> = Promise<IpcResult<T>>;
interface Api {
  getState(): R<AppSnapshot>;
  updateCurve(c: EqCurve): R<AppSnapshot>;
  setBypass(on: boolean): R<AppSnapshot>;
  resetCurve(): R<AppSnapshot>;
  applyPreset(id: string): R<AppSnapshot>;
  savePreset(name: string): R<AppSnapshot>;
  overwritePreset(id: string): R<AppSnapshot>;
  renamePreset(id: string, name: string): R<AppSnapshot>;
  deletePreset(id: string): R<AppSnapshot>;
  importPresets(): R<{ cancelled: true } | { cancelled: false; imported: number; warnings: string[]; snapshot: AppSnapshot }>;
  exportPresets(ids: string[]): R<{ cancelled: true } | { cancelled: false; file: string; count: number }>;
  updateSettings(p: Partial<AppSnapshot['settings']>): R<AppSnapshot>;
  refreshStatus(): R<AppSnapshot>;
  previewConnect(): R<ConnectPreview>;
  connect(token: string, elevate: boolean): R<AppSnapshot>;
  previewDisconnect(): R<ConnectPreview>;
  disconnect(token: string, elevate: boolean): R<AppSnapshot>;
  applyNow(force: boolean): R<AppSnapshot>;
  openFolder(which: 'data' | 'backups' | 'apoConfig'): R<boolean>;
  measure(deviceGuid: string | null): R<AppSnapshot>;
  probeElevation(): R<{ ok: true }>;
  cyclePreset(): R<AppSnapshot>;
  onShortcut(cb: (name: string) => void): () => void;
  access: {
    status(): R<AccessStatus>;
    unlock(key: string): R<{ ok: boolean; status: AccessStatus; message?: string }>;
    forget(): R<AccessStatus>;
  };
  win: { action(a: 'minimize' | 'maximize' | 'close'): R<boolean>; onChanged(cb: (s: { maximized: boolean }) => void): () => void };
  updates: { status(): R<UpdateStatus>; check(): R<UpdateStatus>; install(): R<boolean>; skip(): R<UpdateStatus>; onChanged(cb: (s: UpdateStatus) => void): () => void };
  system: {
    state(): R<SystemSnapshot>;
    refreshSpecs(): R<SystemSnapshot>;
    setTweak(id: TweakId, on: boolean): R<SystemSnapshot>;
    restoreTweaks(): R<SystemSnapshot>;
    setColor(c: DisplayColor): R<{ snapshot: SystemSnapshot; refused: string[] }>;
    resetColor(): R<SystemSnapshot>;
    rgbConnect(): R<SystemSnapshot>;
    rgbSet(color: string): R<SystemSnapshot>;
    rgbRestore(): R<SystemSnapshot>;
    rgbLighting(cfg: LightingConfig): R<SystemSnapshot>;
    rgbInstall(): R<SystemSnapshot>;
    rgbStart(): R<SystemSnapshot>;
    open(target: string): R<boolean>;
    network(refresh: boolean): R<NetworkSnapshot>;
    boost(on: boolean): R<{ system: SystemSnapshot; state: AppSnapshot }>;
    latency(host: string | null): R<NetworkSnapshot>;
    usage(): R<UsageSample>;
  };
  security: {
    state(): R<SecurityView>;
    set(id: ProtectionId, on: boolean): R<SecurityView>;
    fix(id: FixId): R<SecurityView>;
    scan(kind: 'quick' | 'full' | 'custom'): R<ScanState>;
    scanState(): R<ScanState>;
    cancelScan(): R<ScanState>;
    deep(force: boolean): R<DeepCheck>;
    open(page: 'threats' | 'virus' | 'firewall' | 'apps' | 'update'): R<boolean>;
  };
  speed: { state(): R<SpeedState>; start(): R<SpeedState>; cancel(): R<SpeedState>; link(): R<LinkReport>; onProgress(cb: (p: SpeedProgress) => void): () => void; onLink(cb: (p: LinkProgress) => void): () => void };
  copy(text: string): R<boolean>;
  pc: {
    state(): R<PcCheckState>;
    setRelay(url: string): R<PcCheckState>;
    testRelay(): R<PcCheckState>;
    create(label: string): R<PcCheckState>;
    deleteCheck(id: string): R<PcCheckState>;
    copy(what: 'secret' | 'relay' | 'link', id?: string): R<boolean>;
    saveFile(id: string): R<string | null>;
    importFile(): R<{ state: PcCheckState; id: string } | null>;
    sync(): R<{ state: PcCheckState; added: number; failed: number; fresh: PcReportSummary[] }>;
    onChanged(cb: (s: PcCheckState & { open?: string }) => void): () => void;
    report(id: string): R<PcReportView>;
    deleteReport(id: string): R<PcCheckState>;
    open(link: 'cloudflare' | 'githubRepo' | 'githubToken'): R<boolean>;
    dmaPage(): R<DmaPageState>;
    dmaStart(): R<DmaPageState>;
    dmaScan(): R<DmaScanResult>;
  };
  media: { state(thumb: boolean): R<MediaState>; command(op: string): R<MediaState>; volume(v: number): R<boolean>; search(q: string): R<boolean> };
  ai: { state(): R<AiState>; reveal(): R<string>; regenerate(): R<AiState>; copy(kind: string): R<boolean>; onActivity(cb: (a: unknown) => void): () => void };
  optimize: {
    state(): R<OptimizeSnapshot>;
    analyze(): R<OptimizeSnapshot>;
    clean(ids: string[]): R<{ snapshot: OptimizeSnapshot; result: CleanResult }>;
    cancel(): R<boolean>;
    flushDns(): R<boolean>;
    startup(id: string, enabled: boolean): R<OptimizeSnapshot>;
  };
  audio: {
    state(rescan?: boolean): R<AudioSnapshot>;
    quick(): R<AudioSnapshot>;
    setEnabled(id: string, on: boolean): R<AudioSnapshot>;
    setVolume(id: string, value: number): R<boolean>;
    setMute(id: string, muted: boolean): R<AudioSnapshot>;
    setDefault(id: string): R<AudioSnapshot>;
  };
  fans: { state(): R<FanSnapshot>; set(id: string, percent: number | null): R<FanSnapshot>; curve(id: string, curve: FanCurve | null): R<FanSnapshot>; preset(name: string): R<FanSnapshot>; setup(): R<FanSnapshot>; onHelper(cb: (s: NonNullable<FanSnapshot['helper']>) => void): () => void };
  firmware: { state(refresh: boolean): R<FirmwareSnapshot>; restart(target: 'firmware' | 'advanced'): R<'restarting' | 'cancelled'> };
  hunt: {
    state(): R<HuntState>;
    start(): R<HuntState>;
    cancel(): R<HuntState>;
    dismiss(id: string): R<HuntState>;
    scan(id: string): R<ScanState>;
    reveal(id: string): R<boolean>;
    quarantine(id: string): R<{ hunt: HuntState; quarantine: QuarantineItem[] }>;
    quarantined(): R<QuarantineItem[]>;
    restore(id: string): R<QuarantineItem[]>;
    purge(id: string): R<QuarantineItem[]>;
    onChanged(cb: (s: HuntState) => void): () => void;
  };
  files: { big(): R<{ files: BigFile[]; scanned: number }>; reveal(id: string): R<boolean>; trash(id: string): R<{ files: BigFile[]; scanned: number }> };
  apps: { updates(): R<{ dryRun: boolean; apps: AppUpdate[] }>; upgrade(id: string): R<{ dryRun: boolean; apps: AppUpdate[] }> };
  games: {
    state(): R<GamesSnapshot>;
    detect(): R<DetectedGame[]>;
    screenModes(): R<ScreenModes>;
    save(p: unknown): R<GamesSnapshot>;
    remove(id: string): R<GamesSnapshot>;
    test(id: string): R<GamesSnapshot>;
    stop(): R<GamesSnapshot>;
    onChanged(cb: (s: GamesSnapshot) => void): () => void;
    art(q: { profileId: string | null; steamAppId: number | null; name: string }): R<GameArtView | null>;
    pickArt(profileId: string): R<string | null>;
    library(profileId: string): R<GameLibraryView>;
    applySetup(profileId: string, setup: string): R<{ profile: GameProfile; tune: GameTuneView }>;
    share(profileId: string): R<string>;
    codePreview(code: string): R<SharePreview>;
    codeApply(code: string): R<{ profile: GameProfile; tune: GameTuneView; created: boolean }>;
  };
  boost: { status(): R<BoostStatus>; onChanged(cb: (s: BoostStatus) => void): () => void };
  icon(key: string): R<string | null>;
  browser: {
    state(): R<BrowserState>;
    newTab(input?: string): R<BrowserState>;
    closeTab(id: number): R<BrowserState>;
    activate(id: number): R<BrowserState>;
    navigate(id: number, input: string): R<BrowserState>;
    action(id: number, action: 'back' | 'forward' | 'reload' | 'stop'): R<BrowserState>;
    setBounds(b: { x: number; y: number; width: number; height: number; visible: boolean }): R<boolean>;
    clearData(): R<BrowserState>;
    onChanged(cb: (s: BrowserState) => void): () => void;
  };
  crashes: { report(refresh: boolean): R<CrashReport> };
  graphics: {
    state(): R<NvidiaState>;
    applyGlobal(change: NvChange): R<NvidiaState>;
    game(profileId: string): R<GameTuneView>;
    applyGame(req: { id: string; nvidia: NvChange; cpu?: CpuPriority }): R<GameTuneView>;
  };
  perf: {
    state(): R<PerfState>;
    enableFps(): R<PerfState>;
    remove(q: { id: string; profileId?: string }): R<PerfState>;
    /** sessions is null when only the live numbers changed. */
    onChanged(cb: (s: Omit<PerfState, 'sessions'> & { sessions: PerfSession[] | null }) => void): () => void;
    overlayPreview(): R<void>;
  };
  alerts: {
    state(): R<AlertsState>;
    refresh(): R<AlertsState>;
    read(ids: string[] | 'all'): R<AlertsState>;
    dismiss(id: string): R<AlertsState>;
    clear(): R<AlertsState>;
    report(where: string, message: string): R<boolean>;
    onChanged(cb: (s: AlertsState) => void): () => void;
    onOpen(cb: (id: unknown) => void): () => void;
  };
  onStateChanged(cb: (s: AppSnapshot) => void): () => void;
}

declare global {
  interface Window {
    deism: Api;
  }
}

// Every settings change goes through here, so the Settings page can say whether it was saved.
const api: Api = {
  ...window.deism,
  updateSettings: async (p) => {
    const r = await window.deism.updateSettings(p);
    showSaved(r.ok ? 'saved' : 'failed');
    return r;
  },
};
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let savedTimer: number | undefined;
/** "Saved" chip in the Settings header (and the sidebar footer) after each settings write. */
function showSaved(state: 'saved' | 'failed'): void {
  const chip = document.getElementById('set-saved');
  if (!chip) return;
  chip.hidden = false;
  chip.className = `badge ${state === 'saved' ? 'ok' : 'bad'}`;
  chip.textContent = state === 'saved' ? 'Saved' : 'Not saved';
  chip.title = state === 'saved' ? 'Written to disk. It stays this way after you close the app or restart the PC.' : 'This change could not be saved. Nothing was changed.';
  window.clearTimeout(savedTimer);
  if (state === 'saved') savedTimer = window.setTimeout(() => (chip.textContent = 'All changes saved'), 2500);
}
const SVGNS = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, string | boolean | number | undefined> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k === 'text') e.textContent = String(v);
    else if (k === 'class') e.className = String(v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

// ---------------------------------------------------------------- state ---

let snap: AppSnapshot | null = null;
let curve: EqCurve | null = null; // local, immediately-updated editing copy
let sendTimer: number | undefined;
let sendSeq = 0;
let ackSeq = 0;
let page = 'dashboard';
const selectedForExport = new Set<string>();
/** Number of modal overlays open (dialogs, palette). Native browser views hide while > 0. */
let overlayOpen = 0;
/** Device chosen in the processing check ('' = no specific device; undefined = not chosen yet). */
let chosenDevice: string | undefined;

const TOAST_ICONS: Record<string, string> = {
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>',
  success: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.2 2.4 2.4 4.6-4.9"/>',
  error: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.5M12 16.2h.01"/>',
  warning: '<path d="M12 4 21 19.5H3Z"/><path d="M12 10v4.2M12 16.8h.01"/>',
};

/** Small message in the corner. Its text is exactly `message` (plus the action's label), so tests and screen readers read it as-is. */
function toast(message: string, kind: 'info' | 'success' | 'error' | 'warning' = 'info', ms = 4500, action?: { label: string; run: () => void }): void {
  const icon = el('span', { class: 'toast-icon', 'aria-hidden': 'true' });
  icon.innerHTML = `<svg viewBox="0 0 24 24">${TOAST_ICONS[kind]}</svg>`; // fixed markup, no user text
  const t = el('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, icon, el('span', { class: 'toast-msg', text: message }));
  const close = () => {
    t.classList.add('leaving');
    window.setTimeout(() => t.remove(), 160);
  };
  if (action) {
    const b = el('button', { type: 'button', class: 'toast-act', text: action.label });
    b.addEventListener('click', (e) => {
      e.stopPropagation(); // a document click closes popovers such as the notification panel this may open
      action.run();
      close();
    });
    t.append(b);
  }
  const x = el('button', { type: 'button', class: 'toast-x', 'aria-label': 'Dismiss' });
  x.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="m3 3 6 6m0-6-6 6"/></svg>';
  x.addEventListener('click', close);
  t.append(x);
  const host = $('toasts');
  host.append(t);
  while (host.children.length > 3) host.firstElementChild?.remove();
  const life = kind === 'error' ? Math.max(ms, 7000) : ms;
  let timer = window.setTimeout(close, life);
  // Hovering keeps it open so it can be read.
  t.addEventListener('mouseenter', () => window.clearTimeout(timer));
  t.addEventListener('mouseleave', () => (timer = window.setTimeout(close, 2000)));
}

// Undo/redo history of committed curves (renderer-side, this session only).
const undoStack: EqCurve[] = [];
const redoStack: EqCurve[] = [];
let committed: EqCurve | null = null;
const HISTORY_MAX = 100;

/** Record a change from `committed` to `next` in the history. */
function commit(next: EqCurve): void {
  if (committed && !curvesEqual(committed, next)) {
    undoStack.push(committed);
    if (undoStack.length > HISTORY_MAX) undoStack.shift();
    redoStack.length = 0;
  }
  committed = cloneCurve(next);
}

function applySnapshot(s: AppSnapshot, opts: { keepLocalCurve?: boolean } = {}): void {
  snap = s;
  // Changes made elsewhere (presets, reset, tray, hotkeys) become undoable too.
  if (!opts.keepLocalCurve) commit(s.curve);
  if (!opts.keepLocalCurve || !curve) curve = cloneCurve(s.curve);
  applyLook(s.settings.accent, s.settings.background, s.settings.motion === 'reduced', s.settings.introAnimation);
  render();
  if (page === 'dashboard') renderWidgets();
  if (page === 'security' && secView) renderSecurity();
  if (page === 'browser' && aiState) renderAi();
}

// ---------------------------------------------------------------- look ---

let bg: BackgroundControl | null = null;
const osReduced = window.matchMedia('(prefers-reduced-motion: reduce)');

/** Apply accent/background/motion and cache them so the intro and lock screen match before unlock. */
function applyLook(accent: Accent, background: BackgroundStyle, reduced: boolean, intro: boolean): void {
  const accentChanged = document.body.dataset.accent !== accent;
  document.body.dataset.accent = accent;
  const r = reduced || osReduced.matches;
  document.body.classList.toggle('reduced', r);
  bg?.setStyle(background);
  bg?.setReduced(r);
  if (accentChanged) bg?.refreshColors();
  try {
    localStorage.setItem('ds-look', JSON.stringify({ accent, background, reduced, intro, title: snap?.settings.titleScreen !== false }));
  } catch {
    /* storage unavailable */
  }
}

function cachedLook(): { accent: Accent; background: BackgroundStyle; reduced: boolean; intro: boolean; title: boolean } {
  try {
    const o = JSON.parse(localStorage.getItem('ds-look') ?? '{}');
    return {
      accent: ACCENTS.includes(o.accent) ? o.accent : 'cyan',
      background: BACKGROUNDS.includes(o.background) ? o.background : 'static',
      reduced: o.reduced === true,
      intro: o.intro !== false,
      title: o.title !== false,
    };
  } catch {
    return { accent: 'cyan', background: 'static', reduced: false, intro: true, title: true };
  }
}

async function run<T>(p: R<T>, okMsg?: string): Promise<T | null> {
  const r = await p;
  if (r.ok) {
    if (okMsg) toast(okMsg, 'success');
    return r.data;
  }
  toast(r.error.message, 'error');
  return null;
}

/** Run an action that returns a snapshot; apply it. */
async function act(p: R<AppSnapshot>, okMsg?: string): Promise<boolean> {
  const s = await run(p, okMsg);
  if (s) applySnapshot(s);
  // Failed: put switches and pickers back to what is really saved, so nothing looks applied that isn't.
  else if (snap) applySnapshot(snap);
  return Boolean(s);
}

// ------------------------------------------------------------ navigation ---

function navigate(to: string): void {
  page = to;
  document.querySelectorAll<HTMLElement>('.page').forEach((p) => p.classList.toggle('active', p.dataset.page === to));
  document.querySelectorAll<HTMLElement>('.nav-item').forEach((b) => {
    if (b.dataset.nav === to) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  if (to === 'equalizer') {
    // Draw the curve in once per visit, not on every slider move.
    const host = $('eq-curve');
    host.classList.remove('static-draw');
    drawMainCurve();
    window.clearTimeout(drawTimer);
    drawTimer = window.setTimeout(() => host.classList.add('static-draw'), 1200);
  }
  if (to === 'browser') {
    renderBrowser();
    startBrowserClock();
    if (!$('ai-panel').hidden) void loadAi();
  }
  if (to === 'system') {
    void loadSystem();
    void loadFans();
    void loadBios(false);
    void loadCrashes(false);
    void loadNvidia();
  }
  if (to === 'network') {
    void loadNetwork(false);
    void loadSpeed();
  }
  if (to === 'lighting') {
    void loadLightingPage();
    startLightPreview();
  }
  if (to === 'pccheck') void loadPcCheck(true);
  if (to === 'dma') void loadDmaPage();
  if (to === 'watch') renderWatch();
  if (to === 'guides') renderGuides();
  if (to === 'games') {
    renderGames();
    if (!sysSnap) void loadSystem().then(renderLogi);
    else renderLogi();
  }
  if (to === 'audio') {
    void loadAudio();
    startMediaPolling();
  }
  if (to === 'dashboard') {
    void loadHome();
    if (widgetOrder().includes('music')) startMediaPolling();
  }
  if (to === 'optimize') void loadOptimizePage();
  if (to === 'security') void loadSecurityPage();
  // Sections stay folded unless you open them with the arrow: a short, calm sidebar.
  document.querySelectorAll('.nav-group').forEach((g) => g.classList.toggle('open', g.classList.contains('pinned')));
  $('content').scrollTop = 0;
  reportBrowserBounds();
}
let drawTimer: number | undefined;

/** Sidebar dropdowns: sections inside each page. */
const NAV_SECTIONS: Record<string, [string, string][]> = {
  dashboard: [['Widgets', 'home-widgets'], ['Current sound', 'h-sound'], ['Equalizer APO', 'h-conn'], ['Processing check', 'h-check']],
  optimize: [['PC health', 'opt-overview'], ['Junk files', 'opt-clean'], ['Startup apps', 'opt-startup'], ['Storage', 'opt-storage'], ['App updates', 'opt-apps'], ['Big files', 'opt-big']],
  security: [['Status', 'sec-title'], ['Scans', 'sec-scans'], ['Threat hunt', 'sec-hunt'], ['Findings', 'sec-findings'], ['Threat history', 'sec-threats'], ['Protection settings', 'sec-protection']],
  audio: [['Music', 'aud-music-h'], ['Devices', 'aud-devices'], ['Mixer', 'aud-mixer'], ['Off & unplugged', 'aud-other'], ['Mixer apps', 'aud-apps']],
  games: [['Profiles', 'games-list'], ['Find my games', 'games-detect']],
  system: [['Gaming Boost', 'sys-boost'], ['Performance', 'sys-performance'], ['PC tweaks', 'sys-tweaks-h'], ['Crashes & blue screens', 'sys-crash'], ['Overview', 'sys-overview'], ['BIOS', 'sys-bios'], ['Display', 'sys-display'], ['Lighting', 'sys-lighting'], ['NVIDIA', 'sys-nvidia'], ['Fans', 'sys-fans'], ['Fan & RGB apps', 'sys-apps']],
  lighting: [['OpenRGB', 'light-connect-h'], ['Effect', 'light-effect-h'], ['Devices', 'light-devices-h']],
  pccheck: [['Checks', 'pc-checks-h'], ['Reports', 'pc-reports-h'], ['Relay', 'pc-relay-h']],
  network: [['Speed test', 'net-speed'], ['Ethernet & Wi-Fi', 'net-link'], ['History', 'net-history'], ['Game servers', 'sys-network']],
  settings: [['Sound', 'sec-sound'], ['Appearance', 'sec-appearance'], ['Integration', 'sec-integration'], ['Browser', 'sec-browser'], ['Updates', 'sec-updates'], ['About', 'sec-about']],
};

function goToSection(pageName: string, id: string): void {
  const switching = page !== pageName;
  if (switching) navigate(pageName);
  const target = document.getElementById(id);
  const box = (target?.closest('.card') as HTMLElement | null) ?? target;
  if (!box) return;
  const scroll = (smooth: boolean) => box.scrollIntoView({ behavior: smooth && !document.body.classList.contains('reduced') ? 'smooth' : 'auto', block: 'start' });
  window.setTimeout(() => {
    scroll(true);
    box.classList.remove('flash');
    void box.offsetWidth;
    box.classList.add('flash');
  }, switching ? 80 : 0);
  // Pages that load data (System) grow after the first scroll; re-align once they settle.
  if (switching) window.setTimeout(() => scroll(false), 900);
  if (pageName === 'network' && id === 'sys-network') void loadNetwork(false);
}

function buildNavGroups(): void {
  for (const [pageName, sections] of Object.entries(NAV_SECTIONS)) {
    const item = document.querySelector<HTMLElement>(`.nav-item[data-nav="${pageName}"]`);
    if (!item) continue;
    const group = el('div', { class: 'nav-group', 'data-group': pageName });
    const row = el('div', { class: 'nav-row' });
    const chev = el('button', { type: 'button', class: 'nav-chev', 'aria-label': `Show ${pageName} sections`, 'aria-expanded': 'false' });
    chev.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="m4 2 4 4-4 4"/></svg>';
    chev.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = !group.classList.contains('open');
      group.classList.toggle('open', open);
      group.classList.toggle('pinned', open);
      chev.setAttribute('aria-expanded', String(open));
    });
    item.replaceWith(group);
    row.append(item, chev);
    const inner = el('div', { class: 'sub-inner' }, ...sections.map(([label, id]) => {
      const b = el('button', { type: 'button', class: 'sub-item', 'data-section': id, text: label });
      b.addEventListener('click', () => goToSection(pageName, id));
      return b;
    }));
    group.append(row, el('div', { class: 'sub' }, inner));
  }
  // Highlight the section in view.
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const id = (e.target as HTMLElement).dataset.anchor;
        document.querySelectorAll('.sub-item').forEach((s) => s.classList.toggle('current', (s as HTMLElement).dataset.section === id));
      }
    },
    { root: $('content'), rootMargin: '-10% 0px -70% 0px' },
  );
  for (const sections of Object.values(NAV_SECTIONS)) {
    for (const [, id] of sections) {
      const t = document.getElementById(id);
      const box = (t?.closest('.card') as HTMLElement | null) ?? t;
      if (box) {
        box.dataset.anchor = id;
        io.observe(box);
      }
    }
  }
}

// ------------------------------------------------------------ curve draw ---

const F_MIN = 20;
const F_MAX = 20000;

interface CurveOpts {
  width: number;
  height: number;
  includePreamp: boolean;
  autoHeadroom: boolean;
  bypassed: boolean;
  axes: boolean;
  idSuffix: string;
  /** Fixed dB range (main chart) so dragging maps consistently. */
  range?: [number, number];
  measured?: { freq: number; db: number }[];
}

interface CurveGeometry {
  padL: number;
  padR: number;
  padT: number;
  padB: number;
  yMin: number;
  yMax: number;
  width: number;
  height: number;
  offset: number;
}

/** Geometry of the last main-chart render, used to map pointer drags to dB. */
let mainGeometry: CurveGeometry | null = null;
let dragBand: number | null = null;

function cssColor(name: string): string {
  return getComputedStyle(document.body).getPropertyValue(name).trim();
}

function buildCurveSvg(c: EqCurve, o: CurveOpts): { root: SVGSVGElement; geo: CurveGeometry } {
  const { width: W, height: H } = o;
  const padL = o.axes ? 36 : 4;
  const padR = o.axes ? 12 : 4;
  const padT = o.axes ? 12 : 8;
  const padB = o.axes ? 22 : 8;
  const offset = o.includePreamp ? effectivePreamp(c, o.autoHeadroom) : 0;
  const pts: [number, number][] = [];
  const N = Math.max(60, Math.floor(W / 3));
  let lo = 0;
  let hi = 0;
  for (let i = 0; i <= N; i++) {
    const f = F_MIN * Math.pow(F_MAX / F_MIN, i / N);
    const db = o.bypassed ? 0 : responseDb(f, c) + offset;
    lo = Math.min(lo, db);
    hi = Math.max(hi, db);
    pts.push([f, db]);
  }
  const yMax = o.range ? o.range[1] : Math.max(12, Math.ceil((hi + 3) / 6) * 6);
  const yMin = o.range ? o.range[0] : Math.min(-12, Math.floor((lo - 3) / 6) * 6);
  const x = (f: number) => padL + (Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN)) * (W - padL - padR);
  const y = (db: number) => padT + ((yMax - clamp(db, yMin, yMax)) / (yMax - yMin)) * (H - padT - padB);

  const accent = `rgb(${cssColor('--accent-rgb')})`;
  const accent2 = `rgb(${cssColor('--accent2-rgb')})`;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, 'aria-hidden': 'true' });
  if (o.bypassed) root.classList.add('bypassed');
  const defs = svg('defs');
  const stroke = svg('linearGradient', { id: `curveStroke${o.idSuffix}`, x1: 0, y1: 0, x2: 1, y2: 0 });
  stroke.append(svg('stop', { offset: 0, 'stop-color': accent2 }), svg('stop', { offset: 1, 'stop-color': accent }));
  const fill = svg('linearGradient', { id: `curveFill${o.idSuffix}`, x1: 0, y1: 0, x2: 0, y2: 1 });
  fill.append(
    svg('stop', { offset: 0, 'stop-color': accent, 'stop-opacity': 0.22 }),
    svg('stop', { offset: 1, 'stop-color': accent, 'stop-opacity': 0 }),
  );
  defs.append(stroke, fill);
  root.append(defs);

  if (o.axes) {
    const step = yMax - yMin > 36 ? 12 : 6;
    for (let db = Math.ceil(yMin / step) * step; db <= yMax; db += step) {
      root.append(svg('line', { x1: padL, x2: W - padR, y1: y(db), y2: y(db), class: db === 0 ? 'grid-zero' : 'grid-line' }));
      const t = svg('text', { x: padL - 8, y: y(db) + 4, 'text-anchor': 'end', class: 'axis-label' });
      t.textContent = db > 0 ? `+${db}` : `${db}`;
      root.append(t);
    }
    for (const f of BAND_FREQUENCIES) {
      root.append(svg('line', { x1: x(f), x2: x(f), y1: padT, y2: H - padB, class: 'grid-line' }));
      const t = svg('text', { x: x(f), y: H - 6, 'text-anchor': 'middle', class: 'axis-label' });
      t.textContent = formatFreq(f);
      root.append(t);
    }
  } else {
    root.append(svg('line', { x1: padL, x2: W - padR, y1: y(0), y2: y(0), class: 'grid-zero' }));
  }

  const d = pts.map(([f, db], i) => `${i ? 'L' : 'M'}${x(f).toFixed(1)},${y(db).toFixed(1)}`).join('');
  const area = `${d}L${x(F_MAX).toFixed(1)},${y(yMin).toFixed(1)}L${x(F_MIN).toFixed(1)},${y(yMin).toFixed(1)}Z`;
  root.append(svg('path', { d: area, class: 'curve-fill', fill: `url(#curveFill${o.idSuffix})` }));
  if (o.measured?.length) {
    const md = o.measured.map((m, i) => `${i ? 'L' : 'M'}${x(m.freq).toFixed(1)},${y(m.db).toFixed(1)}`).join('');
    root.append(svg('path', { d: md, class: 'measured-line' }));
    for (const m of o.measured) root.append(svg('rect', { x: x(m.freq) - 3, y: y(m.db) - 3, width: 6, height: 6, class: 'measured-point', transform: `rotate(45 ${x(m.freq)} ${y(m.db)})` }));
  }
  root.append(svg('path', { d, class: 'curve-line', stroke: `url(#curveStroke${o.idSuffix})` }));
  if (o.axes && !o.bypassed) {
    BAND_FREQUENCIES.forEach((f, i) => {
      const cy = y(responseDb(f, c) + offset);
      const pt = svg('circle', { cx: x(f), cy, r: 4.5, class: 'curve-point', 'data-band': i });
      if (dragBand === i) pt.classList.add('dragging');
      root.append(pt, svg('circle', { cx: x(f), cy, r: 14, class: 'curve-hit', 'data-band': i }));
    });
  }
  if (o.bypassed) {
    const t = svg('text', { x: W - padR - 6, y: padT + 16, 'text-anchor': 'end', class: 'curve-tag' });
    t.textContent = 'BYPASSED';
    root.append(t);
  }
  return { root, geo: { padL, padR, padT, padB, yMin, yMax, width: W, height: H, offset } };
}

function drawCurveInto(host: HTMLElement, c: EqCurve, axes: boolean, idSuffix: string, bypassed: boolean, extra: Partial<CurveOpts> = {}): CurveGeometry | null {
  if (!snap) return null;
  const w = Math.max(200, Math.floor(host.clientWidth));
  const h = Math.max(60, Math.floor(host.clientHeight));
  const { root, geo } = buildCurveSvg(c, {
    width: w,
    height: h,
    includePreamp: snap.settings.curveIncludesPreamp,
    autoHeadroom: snap.settings.autoHeadroom,
    bypassed,
    axes,
    idSuffix,
    ...extra,
  });
  host.replaceChildren(root);
  return geo;
}

function drawMainCurve(): void {
  if (!curve || !snap || page !== 'equalizer') return;
  const m = snap.lastMeasurement;
  const range: [number, number] = snap.settings.curveIncludesPreamp ? [-48, 24] : [-24, 24];
  mainGeometry = drawCurveInto($('eq-curve'), curve, true, 'main', snap.bypass, {
    range,
    measured: m ? m.bands.map((b) => ({ freq: b.freq, db: b.measuredDb })) : undefined,
  });
  const legend = $('eq-legend');
  const keys: HTMLElement[] = [el('span', { class: 'key' }, el('span', { class: 'swatch' }), 'Deism Studio response')];
  if (m) {
    keys.push(el('span', { class: 'key' }, el('span', { class: 'swatch measured' }), `Measured whole Equalizer APO chain (${fmtTime(m.at)})`));
  }
  legend.replaceChildren(...keys);
}

/** Drag curve points vertically to set band gains. */
function wireCurveDrag(): void {
  const host = $('eq-curve');
  const toGain = (ev: PointerEvent, band: number): number | null => {
    const g = mainGeometry;
    if (!g || !curve) return null;
    const rect = host.getBoundingClientRect();
    const py = ev.clientY - rect.top;
    const displayed = g.yMax - ((py - g.padT) / (g.height - g.padT - g.padB)) * (g.yMax - g.yMin);
    const f = BAND_FREQUENCIES[band]!;
    // Remove the parts of the displayed value that are not this band's gain.
    const other = responseDb(f, curve) + g.offset - curve.bands[band]!;
    return Math.round(clamp(displayed - other, GAIN_MIN, GAIN_MAX) * 2) / 2;
  };
  host.addEventListener('pointerdown', (ev) => {
    const t = ev.target as Element;
    const b = t.getAttribute?.('data-band');
    if (b === null || b === undefined || snap?.bypass) return;
    dragBand = Number(b);
    host.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  });
  host.addEventListener('pointermove', (ev) => {
    if (dragBand === null) return;
    const band = dragBand;
    const v = toGain(ev, band);
    if (v !== null && curve && v !== curve.bands[band]) editCurve((c) => (c.bands[band] = v));
  });
  const end = (ev: PointerEvent) => {
    if (dragBand === null) return;
    dragBand = null;
    if (host.hasPointerCapture(ev.pointerId)) host.releasePointerCapture(ev.pointerId);
    drawMainCurve();
  };
  host.addEventListener('pointerup', end);
  host.addEventListener('pointercancel', end);
}

// ----------------------------------------------------------- equalizer ---

interface SliderRefs {
  range: HTMLInputElement;
  num: HTMLInputElement;
}
const bandRefs: SliderRefs[] = [];
let preampRefs: SliderRefs;

function makeSlider(
  label: string,
  aria: string,
  min: number,
  max: number,
  extraClass: string,
  onSet: (v: number) => void,
  get: () => number,
): [HTMLElement, SliderRefs] {
  const range = el('input', {
    type: 'range',
    class: 'vslider',
    min,
    max,
    step: GAIN_STEP,
    'aria-label': `${aria} in decibels`,
  });
  const num = el('input', { type: 'number', min, max, step: 0.1, 'aria-label': `${aria} in decibels (number)` });
  range.addEventListener('input', () => onSet(Number(range.value)));
  range.addEventListener('dblclick', () => onSet(0));
  num.addEventListener('change', () => {
    const v = Number(num.value);
    if (num.value.trim() === '' || !Number.isFinite(v)) {
      toast(`${aria}: enter a number between ${min} and ${max}`, 'warning');
      num.value = formatDb(get());
      return;
    }
    onSet(v);
    // Show the clamped/rounded value even though the box still has focus.
    num.value = formatDb(get());
  });
  const col = el(
    'div',
    { class: `band ${extraClass}` },
    el('div', { class: 'band-label' }, el('strong', { text: label })),
    range,
    el('label', { class: 'num' }, num, el('span', { text: 'dB' })),
  );
  return [col, { range, num }];
}

function buildEqualizer(): void {
  const host = $('eq-sliders');
  const [pcol, pref] = makeSlider(
    'Preamp',
    'Preamp',
    PREAMP_MIN,
    PREAMP_MAX,
    'preamp',
    (v) =>
      editCurve((c) => {
        c.preamp = round1(clamp(v, PREAMP_MIN, PREAMP_MAX));
      }),
    () => curve?.preamp ?? 0,
  );
  preampRefs = pref;
  host.append(pcol);
  BAND_FREQUENCIES.forEach((f, i) => {
    const label = f >= 1000 ? `${f / 1000} kHz` : `${f} Hz`;
    const [col, refs] = makeSlider(
      label,
      `${label} band gain`,
      GAIN_MIN,
      GAIN_MAX,
      '',
      (v) =>
        editCurve((c) => {
          c.bands[i] = round1(clamp(v, GAIN_MIN, GAIN_MAX));
        }),
      () => curve?.bands[i] ?? 0,
    );
    bandRefs.push(refs);
    host.append(col);
  });

  const hpOn = $<HTMLInputElement>('hp-enabled');
  const hpRange = $<HTMLInputElement>('hp-freq-range');
  const hpNum = $<HTMLInputElement>('hp-freq');
  hpOn.addEventListener('change', () => editCurve((c) => (c.highPass.enabled = hpOn.checked)));
  const setHp = (v: number) => editCurve((c) => (c.highPass.frequency = Math.round(clamp(v, HPF_MIN, HPF_MAX))));
  hpRange.addEventListener('input', () => setHp(Number(hpRange.value)));
  hpNum.addEventListener('change', () => {
    const v = Number(hpNum.value);
    if (hpNum.value.trim() === '' || !Number.isFinite(v)) {
      toast(`High-pass: enter a number between ${HPF_MIN} and ${HPF_MAX}`, 'warning');
      hpNum.value = String(curve?.highPass.frequency ?? HPF_MIN);
      return;
    }
    setHp(v);
    hpNum.value = String(curve?.highPass.frequency ?? HPF_MIN);
  });

  $('eq-preset').addEventListener('change', (e) => {
    const id = (e.target as HTMLSelectElement).value;
    if (id) void act(api.applyPreset(id));
  });
  $('eq-reset').addEventListener('click', () => void act(api.resetCurve(), 'Reset to flat'));
  $('eq-save').addEventListener('click', () => void promptSavePreset());
  for (const id of ['eq-bypass', 'sidebar-bypass']) {
    $<HTMLInputElement>(id).addEventListener('change', (e) => void act(api.setBypass((e.target as HTMLInputElement).checked)));
  }
}

/** Update the local curve immediately; send to main debounced. */
function editCurve(mutator: (c: EqCurve) => void): void {
  if (!curve) return;
  mutator(curve);
  renderEqualizerValues();
  drawMainCurve();
  renderReadout();
  scheduleSend();
}

function scheduleSend(delay = 120): void {
  const seq = ++sendSeq;
  window.clearTimeout(sendTimer);
  sendTimer = window.setTimeout(async () => {
    commit(curve!);
    const r = await api.updateCurve(cloneCurve(curve!));
    if (seq < ackSeq) return;
    ackSeq = seq;
    if (!r.ok) {
      toast(r.error.message, 'error');
      const s = await api.getState();
      if (s.ok) applySnapshot(s.data);
      return;
    }
    // Keep local edits made while the request was in flight.
    applySnapshot(r.data, { keepLocalCurve: seq !== sendSeq });
  }, delay);
}

/** Replace the whole curve locally (undo/redo, A/B) and send it. */
function setWholeCurve(next: EqCurve): void {
  curve = cloneCurve(next);
  committed = cloneCurve(next); // history already updated by the caller
  renderEqualizerValues();
  drawMainCurve();
  renderReadout();
  scheduleSend(0);
}

function undo(): void {
  if (!curve) return;
  window.clearTimeout(sendTimer);
  // An edit still waiting for its debounced send is the step being undone.
  commit(curve);
  if (!undoStack.length) return;
  redoStack.push(cloneCurve(committed ?? curve));
  setWholeCurve(undoStack.pop()!);
  renderHistoryButtons();
}

function redo(): void {
  if (!curve) return;
  window.clearTimeout(sendTimer);
  commit(curve); // a pending new edit discards the redo branch, as in any editor
  if (!redoStack.length) {
    scheduleSend(0);
    return;
  }
  undoStack.push(cloneCurve(committed ?? curve));
  setWholeCurve(redoStack.pop()!);
  renderHistoryButtons();
}

function renderHistoryButtons(): void {
  const pending = Boolean(curve && committed && !curvesEqual(curve, committed));
  ($('eq-undo') as HTMLButtonElement).disabled = undoStack.length === 0 && !pending;
  ($('eq-redo') as HTMLButtonElement).disabled = redoStack.length === 0;
}

// A/B compare: two curves to flip between while listening.
const ab: { active: 'A' | 'B'; slots: { A: EqCurve | null; B: EqCurve | null } } = { active: 'A', slots: { A: null, B: null } };

function switchAb(to: 'A' | 'B'): void {
  if (!curve || ab.active === to) return;
  ab.slots[ab.active] = cloneCurve(curve);
  const target = ab.slots[to] ?? cloneCurve(curve);
  ab.active = to;
  commit(target);
  setWholeCurve(target);
  renderAb();
  renderHistoryButtons();
  toast(`Comparing slot ${to}${ab.slots[to] ? '' : ' (copied from the other slot; edit it to compare)'}`, 'info', 2500);
}

function renderAb(): void {
  $('ab-a').setAttribute('aria-pressed', String(ab.active === 'A'));
  $('ab-b').setAttribute('aria-pressed', String(ab.active === 'B'));
}

function renderEqualizerValues(): void {
  if (!curve) return;
  const set = (r: SliderRefs, v: number, min: number, max: number) => {
    r.range.value = String(v);
    if (document.activeElement !== r.num) r.num.value = formatDb(v);
    // Track fill from 0 dB to the current value.
    const pct = (x: number) => `${(((clamp(x, min, max) - min) / (max - min)) * 100).toFixed(2)}%`;
    const zero = clamp(0, min, max);
    r.range.style.setProperty('--lo', pct(Math.min(zero, v)));
    r.range.style.setProperty('--hi', pct(Math.max(zero, v)));
  };
  set(preampRefs, curve.preamp, PREAMP_MIN, PREAMP_MAX);
  curve.bands.forEach((v, i) => set(bandRefs[i]!, v, GAIN_MIN, GAIN_MAX));
  renderHistoryButtons();
  const hpOn = $<HTMLInputElement>('hp-enabled');
  hpOn.checked = curve.highPass.enabled;
  $<HTMLInputElement>('hp-freq-range').value = String(curve.highPass.frequency);
  const hpNum = $<HTMLInputElement>('hp-freq');
  if (document.activeElement !== hpNum) hpNum.value = String(curve.highPass.frequency);
  $('hp-freq-range').classList.toggle('dim', !curve.highPass.enabled);
}

function renderReadout(): void {
  if (!curve || !snap) return;
  const auto = snap.settings.autoHeadroom;
  const head = requiredHeadroom(curve);
  const eff = effectivePreamp(curve, auto);
  const peak = peakGain(curve, auto);
  const host = $('eq-readout');
  const item = (label: string, value: string, cls = '') =>
    el('span', { class: cls }, `${label} `, el('strong', { text: value }));
  host.replaceChildren(
    item('Effective preamp', `${formatDb(eff)} dB`),
    item('Preamp setting', `${formatDb(curve.preamp)} dB`),
    item('Auto headroom', auto ? `${formatDb(-head)} dB` : 'off'),
    item('Peak gain', `${peak > 0 ? '+' : ''}${formatDb(peak)} dB`, peak > 0 ? 'warn' : ''),
    item('High-pass', curve.highPass.enabled ? `${curve.highPass.frequency} Hz` : 'off'),
  );
  if (peak > 0) {
    host.append(
      el('span', {
        class: 'warn',
        text: 'Peak gain is above 0 dB and may clip. Preamp compensation is static gain, not a limiter.',
      }),
    );
  }
  if (snap.bypass) host.append(el('span', { class: 'warn', text: 'Bypass is on: Deism Studio writes no filters.' }));
}

function applyLine(): string {
  if (!snap) return '';
  const a = snap.apo;
  if (a.kind === 'connected') {
    if (snap.bypass) return 'Connected. Bypass is on, so Deism Studio adds no processing.';
    if (snap.settings.liveApply) return 'Connected. Changes are written to Equalizer APO as you adjust.';
    return a.inSync ? 'Connected. Equalizer APO has the current settings.' : 'Connected. Changes are pending; use "Apply now" on the Dashboard.';
  }
  if (a.kind === 'not-installed') return 'Equalizer APO was not found. Settings are saved in the app only.';
  if (a.kind === 'conflict' || a.kind === 'error') return 'The Equalizer APO integration needs attention. See the Dashboard.';
  return 'Not connected. Changes are saved in the app but not sent to Equalizer APO.';
}

// ------------------------------------------------------------ rendering ---

function presetName(id: string | null): string {
  return snap?.presets.find((p) => p.id === id)?.name ?? 'Custom';
}

function statusPresentation(): { label: string; cls: string; text: string } {
  const a = snap!.apo;
  switch (a.kind) {
    case 'connected':
      if (a.bypassActive) return { label: 'Connected · Bypassed', cls: 'warn', text: 'config.txt includes Deism Studio\'s file, which currently contains no filters (bypass).' };
      if (!a.inSync) return { label: 'Connected · Changes pending', cls: 'warn', text: 'config.txt includes Deism Studio\'s file, but it does not match the current settings yet.' };
      return {
        label: 'Connected',
        cls: 'ok',
        text: 'config.txt includes Deism Studio\'s file and the file matches the current settings. Equalizer APO applies it to the playback devices enabled in its Configurator (not verified by this app).',
      };
    case 'disconnected':
      return { label: 'Not connected', cls: '', text: 'Equalizer APO is installed. Deism Studio has not changed its configuration. Connect to preview exactly what would change.' };
    case 'not-installed':
      return { label: 'Not installed', cls: 'bad', text: 'Equalizer APO was not found (registry and default install folder checked). Install it, enable it for your playback device in its Configurator, then click Re-check.' };
    case 'conflict':
      return { label: 'Needs attention', cls: 'bad', text: 'Something changed Deism Studio\'s files or block outside the app. Nothing is changed automatically.' };
    default:
      return { label: 'Error', cls: 'bad', text: 'Equalizer APO\'s configuration could not be read.' };
  }
}

function render(): void {
  if (!snap || !curve) return;
  const st = statusPresentation();

  // Sidebar
  const pill = $('sidebar-status');
  pill.className = `status-pill ${st.cls}`;
  pill.textContent = st.label;
  $<HTMLInputElement>('sidebar-bypass').checked = snap.bypass;
  $<HTMLInputElement>('eq-bypass').checked = snap.bypass;

  renderBanners();
  renderDashboard(st);
  renderCheck();
  renderEqualizerValues();
  renderReadout();
  $('eq-apply-line').textContent = applyLine();
  renderPresetSelect();
  drawMainCurve();
  renderPresets();
  renderSettings();
  renderBoost();
}

function renderBanners(): void {
  const host = $('banners');
  const items: HTMLElement[] = [];
  if (snap!.testOverrideDir) {
    items.push(
      el('div', { class: 'banner info' }, el('span', { class: 'grow', text: `Test mode: Equalizer APO integration is redirected to ${snap!.testOverrideDir} (DEISM_STUDIO_APO_CONFIG_DIR).` })),
    );
  }
  for (const n of snap!.notices) items.push(el('div', { class: `banner ${n.level}`, role: n.level === 'error' ? 'alert' : undefined }, el('span', { class: 'grow', text: n.message })));
  host.replaceChildren(...items);
}

function kv(host: HTMLElement, rows: [string, string][]): void {
  host.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]));
}

function fmtTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
}

function renderDashboard(st: { label: string; cls: string; text: string }): void {
  const a = snap!.apo;
  const badge = $('dash-badge');
  badge.className = `badge ${st.cls}`;
  badge.textContent = st.label;
  $('dash-conn-text').textContent = st.text;
  $('dash-problems').replaceChildren(
    ...a.problems.map((p) => el('li', { class: a.kind === 'error' || a.kind === 'conflict' ? 'error' : '', text: p.message })),
  );
  const rows: [string, string][] = [];
  if (a.configFile) rows.push(['config.txt', a.configFile]);
  if (a.generatedFile) rows.push(['Generated file', a.generatedFile]);
  if (a.source) rows.push(['Found via', a.source === 'registry' ? 'Windows registry' : a.source === 'override' ? 'Test override' : 'Default install folder']);
  rows.push(['Connected since', fmtTime(a.connectedAt)], ['Last applied', fmtTime(a.lastAppliedAt)], ['Last checked', fmtTime(a.checkedAt)]);
  kv($('dash-paths'), rows);

  const actions = $('dash-actions');
  const btns: HTMLElement[] = [];
  const codes = new Set(a.problems.map((p) => p.code));
  if (a.kind === 'disconnected') btns.push(button('Connect…', 'primary', () => void startConnect(), 'btn-connect'));
  if (a.kind === 'connected' && !a.inSync) btns.push(button('Apply now', 'primary', () => void act(api.applyNow(false), 'Applied'), 'btn-apply'));
  if (a.kind === 'conflict' && (codes.has('GENERATED_MODIFIED') || codes.has('GENERATED_MISSING') || codes.has('GENERATED_FOREIGN'))) {
    btns.push(button('Overwrite with current settings…', 'primary', () => void confirmOverwrite(), 'btn-overwrite'));
  }
  if (a.kind === 'connected' || a.kind === 'conflict' || (a.kind === 'disconnected' && codes.has('LEFTOVER_FILE'))) {
    btns.push(button('Disconnect…', '', () => void startDisconnect(), 'btn-disconnect'));
  }
  btns.push(button('Re-check', '', () => void act(api.refreshStatus(), 'Status refreshed'), 'btn-recheck'));
  actions.replaceChildren(...btns);

  const active = snap!.activePresetId;
  const pb = $('dash-preset-badge');
  pb.className = 'badge accent';
  pb.textContent = active ? `${presetName(active)}${snap!.activePresetModified ? ' (modified)' : ''}` : 'Custom';
  const host = $('dash-curve');
  requestAnimationFrame(() => drawCurveInto(host, snap!.curve, false, 'dash', snap!.bypass));
  kv($('dash-sound'), [
    ['Bypass', snap!.bypass ? 'On (no Deism Studio filters)' : 'Off'],
    ['Effective preamp', `${formatDb(snap!.derived.effectivePreampDb)} dB`],
    ['Auto headroom', snap!.settings.autoHeadroom ? `${formatDb(-snap!.derived.headroomDb)} dB` : 'Off'],
    ['High-pass', snap!.curve.highPass.enabled ? `${snap!.curve.highPass.frequency} Hz` : 'Off'],
    ['Bands', snap!.curve.bands.map((b) => (b > 0 ? `+${formatDb(b)}` : formatDb(b))).join('  ')],
  ]);
}

function deviceLabel(d: { name: string; adapter: string }): string {
  return d.adapter ? `${d.name} (${d.adapter})` : d.name;
}

function renderCheck(): void {
  const s = snap!;
  // Devices.
  const list = $('check-devices');
  const items: HTMLElement[] = [];
  if (!s.devices) {
    items.push(el('li', { text: 'Playback devices could not be read on this PC.' }));
  } else {
    const enabled = s.devices.filter((d) => d.apoEnabled);
    const activeOff = s.devices.filter((d) => !d.apoEnabled && d.state === 'active');
    for (const d of enabled) {
      items.push(el('li', { class: 'on', text: `✓ ${deviceLabel(d)}${d.state === 'active' ? '' : ` · ${d.state}`}` }));
    }
    for (const d of activeOff) items.push(el('li', { class: 'off-active', text: `– ${deviceLabel(d)} · not enabled` }));
    if (!enabled.some((d) => d.state === 'active')) {
      items.unshift(el('li', { class: 'off-active', text: 'Equalizer APO is not enabled on any active playback device. Enable one in its Configurator.' }));
    }
  }
  list.replaceChildren(...items);

  // Device selector: only active devices with Equalizer APO.
  const sel = $<HTMLSelectElement>('check-device');
  const opts = (s.devices ?? []).filter((d) => d.apoEnabled && d.state === 'active');
  sel.replaceChildren(
    ...opts.map((d) => el('option', { value: d.guid, text: deviceLabel(d) })),
    el('option', { value: '', text: 'No specific device' }),
  );
  const valid = chosenDevice === '' || opts.some((d) => d.guid === chosenDevice);
  const pref = s.settings.preferredOutput ? s.settings.preferredOutput.slice(s.settings.preferredOutput.indexOf('}.') + 2).toLowerCase() : null;
  const prefOpt = opts.find((d) => d.guid === pref);
  sel.value = chosenDevice !== undefined && valid ? chosenDevice : (prefOpt?.guid ?? opts[0]?.guid ?? '');

  const btn = $<HTMLButtonElement>('btn-measure');
  btn.disabled = measuring || !s.liveToolsAvailable || s.apo.kind === 'not-installed';
  btn.title = !s.liveToolsAvailable ? 'Disabled in test mode (it measures the real Equalizer APO configuration).' : '';
  ($('btn-probe-elevation') as HTMLButtonElement).disabled = !s.liveToolsAvailable || s.apo.kind === 'not-installed';

  // Result.
  const badge = $('check-badge');
  const host = $('check-result');
  const m = s.lastMeasurement;
  if (!m) {
    badge.className = 'badge';
    badge.textContent = 'Not measured';
    host.replaceChildren();
    return;
  }
  let verdict: { cls: string; text: string };
  if (m.engineErrors.length) verdict = { cls: 'bad', text: 'Equalizer APO reported problems while loading the configuration.' };
  else if (!m.ourFileLoaded) {
    verdict = {
      cls: 'warn',
      text: "Equalizer APO's engine did not load Deism Studio's file, so it adds nothing. Connect first (or check for a Device: section that excludes this device).",
    };
  } else if (m.bypass) verdict = { cls: 'warn', text: "Equalizer APO loaded Deism Studio's file. Bypass is on, so the file contains no filters." };
  else verdict = { cls: 'ok', text: "Equalizer APO loaded Deism Studio's file and applied its filters." };
  badge.className = `badge ${verdict.cls}`;
  badge.textContent = !m.ourFileLoaded ? 'File not loaded' : m.bypass ? 'Loaded · bypassed' : 'Loaded by Equalizer APO';

  const nodes: HTMLElement[] = [el('div', { class: `verdict ${verdict.cls}`, text: verdict.text })];
  const c = m.comparison;
  if (c) {
    if (c.meaningful) {
      const ok = c.maxErrorDb <= 1.5;
      nodes.push(
        el('div', {
          class: `verdict ${ok ? 'ok' : 'warn'}`,
          text: ok
            ? `The change since the previous measurement matches Deism Studio's settings within ${c.maxErrorDb.toFixed(1)} dB at every band.`
            : `The change since the previous measurement differs from Deism Studio's settings by up to ${c.maxErrorDb.toFixed(1)} dB.`,
        }),
      );
    } else {
      nodes.push(el('div', { class: 'muted small', text: 'Settings changed by less than 1 dB since the previous measurement, so there is no change to compare. Toggle Bypass and measure again.' }));
    }
  }
  const head = ['Band', 'Whole chain (measured)', 'Deism Studio part'];
  if (c) head.push('Measured change', 'Expected change');
  const fmt = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
  const table = el(
    'table',
    { class: 'bands' },
    el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { text: h })))),
    el(
      'tbody',
      {},
      ...m.bands.map((b, i) =>
        el(
          'tr',
          {},
          el('td', { text: b.freq >= 1000 ? `${b.freq / 1000} kHz` : `${b.freq} Hz` }),
          el('td', { text: fmt(b.measuredDb) }),
          el('td', { text: fmt(b.expectedDb) }),
          ...(c ? [el('td', { text: fmt(c.bands[i]!.measuredDelta) }), el('td', { text: fmt(c.bands[i]!.expectedDelta) })] : []),
        ),
      ),
    ),
  );
  nodes.push(table);
  nodes.push(
    el('div', {
      class: 'muted small',
      text: `Measured ${fmtTime(m.at)} at ${m.sampleRate} Hz${m.device ? ` as ${deviceLabel(m.device)}` : ''}. "Whole chain" includes every line in config.txt (for example its own Preamp and other includes), not just Deism Studio.`,
    }),
  );
  nodes.push(el('div', { class: 'muted small', text: `Files loaded by the engine: ${m.loadedFiles.join(' → ') || 'none'}` }));
  if (m.ourFileTrace.length) nodes.push(el('ul', { class: 'trace' }, ...m.ourFileTrace.map((t) => el('li', { text: t }))));
  if (m.engineErrors.length) nodes.push(el('ul', { class: 'warn-list' }, ...m.engineErrors.map((t) => el('li', { text: t }))));
  host.replaceChildren(...nodes);
}

function button(label: string, kind: string, onClick: () => void, id?: string): HTMLButtonElement {
  const b = el('button', { type: 'button', class: `btn ${kind}`, text: label, id });
  b.addEventListener('click', onClick);
  return b;
}

function renderPresetSelect(): void {
  const sel = $<HTMLSelectElement>('eq-preset');
  const opts: HTMLOptionElement[] = [];
  if (!snap!.activePresetId) opts.push(el('option', { value: '', text: 'Custom' }));
  const builtin = el('optgroup', { label: 'Starting presets' });
  const mine = el('optgroup', { label: 'My presets' });
  for (const p of snap!.presets) {
    const o = el('option', { value: p.id, text: p.id === snap!.activePresetId && snap!.activePresetModified ? `${p.name} (modified)` : p.name });
    (p.builtIn ? builtin : mine).append(o);
  }
  sel.replaceChildren(...opts, builtin, ...(mine.children.length ? [mine] : []));
  sel.value = snap!.activePresetId ?? '';
}

function renderPresets(): void {
  const host = $('pr-list');
  const focusKey = (document.activeElement as HTMLElement | null)?.dataset?.focusKey;
  for (const id of [...selectedForExport]) if (!snap!.presets.some((p) => p.id === id)) selectedForExport.delete(id);
  const cards = snap!.presets.map((p) => presetCard(p));
  host.replaceChildren(...cards);
  cards.forEach((c, i) => {
    const mc = c.querySelector<HTMLElement>('.mini-curve');
    if (mc) requestAnimationFrame(() => drawCurveInto(mc, snap!.presets[i]!.curve, false, `p${i}`, false));
  });
  if (focusKey) host.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(focusKey)}"]`)?.focus();
  ($('pr-export-sel') as HTMLButtonElement).disabled = selectedForExport.size === 0;
  ($('pr-export-all') as HTMLButtonElement).disabled = !snap!.presets.some((p) => !p.builtIn);
}

function presetCard(p: Preset): HTMLElement {
  const active = p.id === snap!.activePresetId;
  const check = el('input', { type: 'checkbox', 'aria-label': `Select ${p.name} for export`, 'data-focus-key': `${p.id}:sel` });
  check.checked = selectedForExport.has(p.id);
  check.addEventListener('change', () => {
    if (check.checked) selectedForExport.add(p.id);
    else selectedForExport.delete(p.id);
    ($('pr-export-sel') as HTMLButtonElement).disabled = selectedForExport.size === 0;
  });
  const actions = el('div', { class: 'actions' });
  const applyBtn = button(active ? (snap!.activePresetModified ? 'Revert to preset' : 'Active') : 'Apply', active ? '' : 'primary', () =>
    void act(api.applyPreset(p.id), `Applied "${p.name}"`),
  );
  applyBtn.classList.add('small');
  applyBtn.dataset.focusKey = `${p.id}:apply`;
  if (active && !snap!.activePresetModified) applyBtn.disabled = true;
  actions.append(applyBtn);
  if (!p.builtIn) {
    const upd = button('Update from current', 'small', () => void act(api.overwritePreset(p.id), `Updated "${p.name}"`));
    upd.dataset.focusKey = `${p.id}:upd`;
    const ren = button('Rename…', 'small', () => void promptRename(p));
    ren.dataset.focusKey = `${p.id}:ren`;
    const del = button('Delete…', 'small danger', () => void confirmDelete(p));
    del.dataset.focusKey = `${p.id}:del`;
    actions.append(upd, ren, del);
  }
  return el(
    'article',
    { class: `card preset${active ? ' active' : ''}`, 'data-preset-id': p.id, 'aria-label': `Preset ${p.name}` },
    el(
      'div',
      { class: 'preset-top' },
      check,
      el('h3', { text: p.name, title: p.name }),
      el('span', { class: `badge ${p.builtIn ? '' : 'accent'}`, text: p.builtIn ? 'Starting preset' : 'Mine' }),
    ),
    el('div', { class: 'mini-curve' }),
    el('p', { text: p.description || describeCurve(p.curve) }),
    actions,
  );
}

function describeCurve(c: EqCurve): string {
  const parts = [`Preamp ${formatDb(c.preamp)} dB`];
  parts.push(c.highPass.enabled ? `high-pass ${c.highPass.frequency} Hz` : 'high-pass off');
  const max = Math.max(...c.bands);
  const min = Math.min(...c.bands);
  parts.push(`bands ${formatDb(min)} to ${max > 0 ? '+' : ''}${formatDb(max)} dB`);
  return parts.join(', ');
}

function renderSettings(): void {
  const s = snap!.settings;
  for (const k of BOOL_SETTINGS) {
    $<HTMLInputElement>(`set-${k}`).checked = s[k];
  }
  $<HTMLSelectElement>('overlay-corner').value = s.overlayCorner;
  $<HTMLSelectElement>('overlay-corner').disabled = !s.overlay;
  document.querySelectorAll<HTMLInputElement>('#overlay-items input[data-item]').forEach((x) => {
    x.checked = s.overlayItems.includes(x.dataset.item as OverlayItem);
    x.disabled = !s.overlay;
  });
  $('overlay-badge').textContent = s.overlay ? 'On' : 'Off';
  $('overlay-badge').className = s.overlay ? 'badge accent' : 'badge';
  $<HTMLSelectElement>('set-searchEngine').value = s.searchEngine;
  const nameBox = $<HTMLInputElement>('set-userName');
  if (document.activeElement !== nameBox) nameBox.value = s.userName;
  $<HTMLInputElement>('set-motion').checked = s.motion === 'reduced';
  document.querySelectorAll<HTMLButtonElement>('#set-background .bg-opt').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.bg === s.background));
    b.tabIndex = b.dataset.bg === s.background ? 0 : -1;
  });
  document.querySelectorAll<HTMLButtonElement>('#set-accent .swatch-btn').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.accent === s.accent));
    b.tabIndex = b.dataset.accent === s.accent ? 0 : -1;
  });
  const a = snap!.apo;
  kv($('set-paths'), [
    ['APO config folder', a.configDir ?? 'Not found'],
    ['Generated file', a.generatedFile ?? '—'],
    ['Backups', snap!.backupDir],
    ['App data', snap!.dataDir],
  ]);
  (document.querySelector('[data-open="apoConfig"]') as HTMLButtonElement).disabled = !a.configDir;
  $('set-about').textContent = `Deism Studio ${snap!.appVersion}. A personal project with original code and artwork; it is not affiliated with Equalizer APO or the original Deism app.`;
}

// ------------------------------------------------------------- dialogs ---

interface DialogAction {
  label: string;
  kind?: string;
  value: string;
  id?: string;
}

/** The shared #dialog is showing (set until its "close" event has run). */
let dialogActive = false;

/** True while the shared dialog is in use, so a second request (e.g. a double-click) can bail out. */
const dialogBusy = (): boolean => dialogActive || $<HTMLDialogElement>('dialog').open;

function openDialog(title: string, body: Node[], actions: DialogAction[], initialFocus?: HTMLElement): Promise<string> {
  const dlg = $<HTMLDialogElement>('dialog');
  // One dialog at a time: a second request (double-click on a trigger that awaits IPC first)
  // must not replace the open dialog's content and then resolve with its answer too.
  if (dialogBusy()) return Promise.resolve('cancel');
  dialogActive = true;
  $('dialog-title').textContent = title;
  $('dialog-body').replaceChildren(...body);
  $('dialog-actions').replaceChildren(
    ...actions.map((a) => el('button', { type: 'submit', class: `btn ${a.kind ?? ''}`, value: a.value, text: a.label, id: a.id })),
  );
  dlg.returnValue = '';
  dlg.showModal();
  overlayOpen++;
  reportBrowserBounds(); // native browser views would cover the dialog
  initialFocus?.focus();
  return new Promise((resolve) => {
    dlg.addEventListener(
      'close',
      () => {
        dialogActive = false;
        overlayOpen = Math.max(0, overlayOpen - 1);
        reportBrowserBounds();
        resolve(dlg.returnValue || 'cancel');
      },
      { once: true },
    );
  });
}

async function promptText(title: string, label: string, initial: string, okLabel: string): Promise<string | null> {
  const input = el('input', { type: 'text', maxlength: 40, value: initial, 'aria-label': label, id: 'dialog-input', autocomplete: 'off' });
  input.value = initial;
  // Enter submits the form with the first button; make OK first in DOM order.
  const r = await openDialog(title, [el('label', { text: label, for: 'dialog-input' }), input], [
    { label: okLabel, kind: 'primary', value: 'ok', id: 'dialog-ok' },
    { label: 'Cancel', value: 'cancel' },
  ], input);
  return r === 'ok' ? input.value : null;
}

async function promptSavePreset(): Promise<void> {
  const name = await promptText('Save preset', 'Preset name', '', 'Save');
  if (name !== null) await act(api.savePreset(name), 'Preset saved');
}

async function promptRename(p: Preset): Promise<void> {
  const name = await promptText(`Rename "${p.name}"`, 'New name', p.name, 'Rename');
  if (name !== null && name !== p.name) await act(api.renamePreset(p.id, name), 'Preset renamed');
}

async function confirmDelete(p: Preset): Promise<void> {
  const r = await openDialog('Delete preset', [el('p', { text: `Delete "${p.name}"? This cannot be undone (export it first if you want a copy).` })], [
    { label: 'Delete', kind: 'danger', value: 'ok', id: 'dialog-ok' },
    { label: 'Cancel', value: 'cancel' },
  ]);
  if (r === 'ok') await act(api.deletePreset(p.id), 'Preset deleted');
}

async function confirmOverwrite(): Promise<void> {
  const r = await openDialog('Overwrite generated file', [
    el('p', { text: 'The Deism Studio generated file is missing or was edited outside the app. Overwrite it with the current settings? External edits to that file will be lost. config.txt is not changed.' }),
    el('p', { class: 'path', text: snap!.apo.generatedFile ?? '' }),
  ], [
    { label: 'Overwrite', kind: 'primary', value: 'ok', id: 'dialog-ok' },
    { label: 'Cancel', value: 'cancel' },
  ]);
  if (r === 'ok') await act(api.applyNow(true), 'Generated file rewritten');
}

function previewBody(pv: ConnectPreview): Node[] {
  const out: Node[] = [];
  const diff = el('div', { class: 'diff', role: 'region', 'aria-label': 'config.txt changes' });
  const changed = pv.configDiff.some((d) => d.kind !== 'same');
  for (const d of pv.configDiff) {
    const prefix = d.kind === 'add' ? '+ ' : d.kind === 'remove' ? '- ' : '  ';
    diff.append(el('div', { class: d.kind, text: prefix + d.text }));
  }
  out.push(
    el(
      'section',
      { class: 'dialog-section' },
      el('h3', {}, 'config.txt', el('span', { class: `badge ${changed ? 'accent' : ''}`, text: changed ? (pv.action === 'connect' ? 'block will be appended' : 'our block will be removed') : 'no change' })),
      el('p', { class: 'path muted', text: pv.configFile }),
      diff,
      el('p', { class: 'muted small', text: 'All other lines and bytes are preserved exactly. Lines marked + are added, - are removed.' }),
    ),
  );
  const genLabel = { create: 'will be created', update: 'will be updated', unchanged: 'already up to date', delete: 'will be deleted', none: 'not present' }[pv.generatedAction];
  const gen = el(
    'section',
    { class: 'dialog-section' },
    el('h3', {}, 'Deism Studio file', el('span', { class: 'badge', text: genLabel })),
    el('p', { class: 'path muted', text: pv.generatedFile }),
  );
  if (pv.generatedContent) gen.append(el('pre', { class: 'codebox', text: pv.generatedContent }));
  out.push(gen);
  if (pv.action === 'connect') {
    out.push(
      el('p', {
        class: 'muted small',
        text: pv.backupPlanned
          ? `config.txt will be backed up to ${pv.backupDir} before it is changed.`
          : pv.configChanges
            ? `A backup of this exact config.txt already exists in ${pv.backupDir}.`
            : 'config.txt already contains the Deism Studio block; it will not be rewritten.',
      }),
    );
  }
  if (pv.existingIncludes.length) {
    out.push(el('p', { class: 'muted small', text: `Existing includes are kept as they are: ${pv.existingIncludes.join(', ')}` }));
  }
  if (pv.warnings.length) out.push(el('ul', { class: 'warn-list' }, ...pv.warnings.map((w) => el('li', { text: w }))));
  return out;
}

async function performWithElevation(
  fn: (elevate: boolean) => R<AppSnapshot>,
  okMsg: string,
): Promise<void> {
  const r = await fn(false);
  if (r.ok) {
    applySnapshot(r.data);
    toast(okMsg, 'success', 6000);
    return;
  }
  if (r.error.code === 'PERMISSION_DENIED' && r.error.canElevate) {
    const choice = await openDialog('Administrator permission needed', [
      el('p', { text: r.error.message }),
      el('p', {
        class: 'muted',
        text: 'Deism Studio can run a small helper with administrator rights for this one operation. It may only change config.txt and the DeismStudio folder inside the registered Equalizer APO config folder, and it applies exactly the change you just reviewed. The app itself keeps running without administrator rights.',
      }),
    ], [
      { label: 'Retry with administrator permission', kind: 'primary', value: 'ok', id: 'dialog-ok' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (choice !== 'ok') return;
    const r2 = await fn(true);
    if (r2.ok) {
      applySnapshot(r2.data);
      toast(okMsg, 'success', 6000);
    } else showError(r2.error);
    return;
  }
  showError(r.error);
}

function showError(e: ErrorInfo): void {
  toast(e.message, 'error');
  void api.getState().then((s) => s.ok && applySnapshot(s.data));
}

async function startConnect(): Promise<void> {
  const pv = await run(api.previewConnect());
  if (!pv) return;
  const r = await openDialog('Review changes before connecting', previewBody(pv), [
    { label: 'Apply to Equalizer APO', kind: 'primary', value: 'ok', id: 'dialog-ok' },
    { label: 'Cancel', value: 'cancel' },
  ]);
  if (r !== 'ok') return;
  await performWithElevation(
    (elevate) => api.connect(pv.token, elevate),
    'Connected. config.txt now includes Deism Studio\'s file.',
  );
}

async function startDisconnect(): Promise<void> {
  const pv = await run(api.previewDisconnect());
  if (!pv) return;
  const r = await openDialog('Review changes before disconnecting', previewBody(pv), [
    { label: 'Disconnect', kind: 'primary', value: 'ok', id: 'dialog-ok' },
    { label: 'Cancel', value: 'cancel' },
  ]);
  if (r !== 'ok') return;
  await performWithElevation(
    (elevate) => api.disconnect(pv.token, elevate),
    'Disconnected. Deism Studio\'s block and file were removed.',
  );
}

// -------------------------------------------------------------- presets ---

function wirePresets(): void {
  $<HTMLFormElement>('pr-save-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>('pr-save-name');
    if (await act(api.savePreset(input.value), 'Preset saved')) input.value = '';
  });
  $('pr-import').addEventListener('click', async () => {
    const r = await run(api.importPresets());
    if (!r || r.cancelled) return;
    applySnapshot(r.snapshot);
    toast(`Imported ${r.imported} preset${r.imported === 1 ? '' : 's'}`, 'success');
    for (const w of r.warnings) toast(w, 'warning');
  });
  const doExport = async (ids: string[]) => {
    const r = await run(api.exportPresets(ids));
    if (r && !r.cancelled) toast(`Exported ${r.count} preset${r.count === 1 ? '' : 's'} to ${r.file}`, 'success');
  };
  $('pr-export-sel').addEventListener('click', () => void doExport([...selectedForExport]));
  $('pr-export-all').addEventListener('click', () => void doExport(snap!.presets.filter((p) => !p.builtIn).map((p) => p.id)));
}

const BOOL_SETTINGS = ['autoHeadroom', 'liveApply', 'curveIncludesPreamp', 'globalHotkeys', 'closeToTray', 'allowSystemChanges', 'introAnimation', 'titleScreen', 'updateOnLaunch', 'desktopAlerts', 'overlay'] as const;
const BG_NAMES: Record<BackgroundStyle, string> = { topo: 'Topographic', dots: 'Dot matrix', ridges: 'Ridgelines', grain: 'Grain', static: 'Still' };
const ACCENT_NAMES: Record<Accent, string> = { cyan: 'Blue', violet: 'Violet', mint: 'Mint', amber: 'Amber' };

function setAccent(a: Accent): void {
  document.body.dataset.accent = a; // instant feedback, then persist
  bg?.refreshColors();
  drawMainCurve();
  void act(api.updateSettings({ accent: a }));
}

function wireSettings(): void {
  for (const k of BOOL_SETTINGS) {
    $<HTMLInputElement>(`set-${k}`).addEventListener('change', (e) =>
      void act(api.updateSettings({ [k]: (e.target as HTMLInputElement).checked })),
    );
  }
  // In-game overlay card (Games page): corner and what it shows.
  $<HTMLSelectElement>('overlay-corner').addEventListener('change', (e) => {
    const v = (e.target as HTMLSelectElement).value;
    if (isOverlayCorner(v)) void act(api.updateSettings({ overlayCorner: v }));
  });
  const itemBox = $('overlay-items');
  for (const it of OVERLAY_ITEMS) {
    const cb = el('input', { type: 'checkbox', 'data-item': it });
    cb.addEventListener('change', () => {
      const on = [...itemBox.querySelectorAll<HTMLInputElement>('input[data-item]')].filter((x) => x.checked).map((x) => x.dataset.item as OverlayItem);
      void act(api.updateSettings({ overlayItems: on }));
    });
    itemBox.append(el('label', { class: 'check-row' }, cb, el('span', { text: OVERLAY_ITEM_LABELS[it] })));
  }
  $('overlay-preview').addEventListener('click', () => {
    void run(api.perf.overlayPreview()).then(() => toast('The overlay shows for a few seconds in the corner you picked.', 'info', 3500));
  });
  const bgPicker = $('set-background');
  for (const b of BACKGROUNDS) {
    const opt = el('button', { type: 'button', class: 'bg-opt', role: 'radio', 'aria-label': `${BG_NAMES[b]} background`, 'data-bg': b, text: BG_NAMES[b] });
    opt.addEventListener('click', () => {
      bg?.setStyle(b);
      void act(api.updateSettings({ background: b }));
    });
    bgPicker.append(opt);
  }
  $('set-motion').addEventListener('change', (e) => void act(api.updateSettings({ motion: (e.target as HTMLInputElement).checked ? 'reduced' : 'full' })));
  const picker = $('set-accent');
  for (const a of ACCENTS) {
    const b = el('button', { type: 'button', class: 'swatch-btn', role: 'radio', 'aria-label': ACCENT_NAMES[a], title: ACCENT_NAMES[a], 'data-accent': a });
    b.addEventListener('click', () => setAccent(a));
    picker.append(b);
  }
  picker.addEventListener('keydown', (e) => {
    if (!snap || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const i = ACCENTS.indexOf(snap.settings.accent);
    const next = ACCENTS[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? ACCENTS.length - 1 : 1)) % ACCENTS.length]!;
    setAccent(next);
    window.setTimeout(() => picker.querySelector<HTMLElement>(`[data-accent="${next}"]`)?.focus(), 50);
  });
  $<HTMLSelectElement>('set-searchEngine').addEventListener('change', (e) =>
    void act(api.updateSettings({ searchEngine: (e.target as HTMLSelectElement).value as AppSnapshot['settings']['searchEngine'] })),
  );
  $('btn-clear-browser').addEventListener('click', async () => {
    const r = await openDialog('Clear browsing data', [el('p', { text: 'Remove cookies, site storage, cache and tab history from the built-in browser? You will be signed out of sites. Deism Studio settings and presets are not affected.' })], [
      { label: 'Clear', kind: 'danger', value: 'ok', id: 'dialog-ok' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (r !== 'ok') return;
    const s = await run(api.browser.clearData(), 'Browsing data cleared');
    if (s) applyBrowserState(s);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-open]').forEach((b) =>
    b.addEventListener('click', () => void run(api.openFolder(b.dataset.open as 'data' | 'backups' | 'apoConfig'))),
  );
  $('btn-probe-elevation').addEventListener('click', async () => {
    const r = await openDialog('Test administrator permission', [
      el('p', { text: 'Windows will ask for administrator permission. If you allow it, the helper checks the registered Equalizer APO folder and exits without changing any file.' }),
    ], [
      { label: 'Continue', kind: 'primary', value: 'ok', id: 'dialog-ok' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (r !== 'ok') return;
    await run(api.probeElevation(), 'The administrator helper ran successfully. No files were changed.');
  });
}

/** A measurement is running: renderCheck keeps the Measure button disabled. */
let measuring = false;

function wireCheck(): void {
  $('check-device').addEventListener('change', (e) => {
    chosenDevice = (e.target as HTMLSelectElement).value;
  });
  $('btn-measure').addEventListener('click', async () => {
    if (measuring) return;
    measuring = true;
    const b = $<HTMLButtonElement>('btn-measure');
    b.disabled = true;
    b.textContent = 'Measuring…';
    try {
      await act(api.measure($<HTMLSelectElement>('check-device').value || null), 'Measurement complete');
    } finally {
      measuring = false;
      b.textContent = 'Measure through Equalizer APO';
      b.disabled = false;
      if (snap) renderCheck();
    }
  });
}

// -------------------------------------------------------------- browser ---

let br: BrowserState = { tabs: [], activeId: null };
let boundsRaf = 0;

function activeTab() {
  return br.tabs.find((t) => t.id === br.activeId) ?? null;
}

/** Tell main where the page area is; hide the native view when it would cover UI. */
function reportBrowserBounds(): void {
  cancelAnimationFrame(boundsRaf);
  boundsRaf = requestAnimationFrame(() => {
    const r = $('br-viewport').getBoundingClientRect();
    const t = activeTab();
    const visible = page === 'browser' && overlayOpen === 0 && Boolean(t?.url) && r.width > 0 && r.height > 0;
    void api.browser.setBounds({ x: r.left, y: r.top, width: r.width, height: r.height, visible });
  });
}

function applyBrowserState(s: BrowserState): void {
  br = s;
  renderBrowser();
}

async function brCall(p: R<BrowserState>): Promise<BrowserState | null> {
  const s = await run(p);
  if (s) applyBrowserState(s);
  return s;
}

function newTab(input?: string): Promise<BrowserState | null> {
  navigate('browser');
  return brCall(api.browser.newTab(input));
}

/** Open text from the address bar, start page, palette or a quick link. */
function openInBrowser(input: string): void {
  const text = input.trim();
  if (!text) return;
  if (!resolveAddress(text, snap?.settings.searchEngine)) {
    toast('Only http and https pages can be opened.', 'warning');
    return;
  }
  const t = activeTab();
  navigate('browser');
  if (t && !t.url) void brCall(api.browser.navigate(t.id, text));
  else void newTab(text);
}

function renderBrowser(): void {
  const strip = $('br-tabs');
  const nodes = br.tabs.map((t) => {
    const title = t.title || (t.url ? displayHost(t.url) : 'New tab');
    const selected = t.id === br.activeId;
    const tab = el(
      'div',
      { class: 'tab', role: 'tab', 'aria-selected': String(selected), tabindex: selected ? 0 : -1, title: t.url || 'New tab', 'data-tab-id': t.id },
      t.loading ? el('span', { class: 'spinner', 'aria-hidden': 'true' }) : null,
      el('span', { class: 'tab-title', text: title }),
    );
    const close = el('button', { type: 'button', class: 'tab-close', 'aria-label': `Close ${title}`, text: '×' });
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      void brCall(api.browser.closeTab(t.id));
    });
    tab.append(close);
    tab.addEventListener('click', () => void brCall(api.browser.activate(t.id)));
    tab.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        void brCall(api.browser.activate(t.id));
      }
    });
    return tab;
  });
  const plus = el('button', { type: 'button', class: 'tab-new', 'aria-label': 'New tab', title: 'New tab (Ctrl+T)', text: '+' });
  plus.addEventListener('click', () => void newTab());
  strip.replaceChildren(...nodes, plus);
  const t = activeTab();
  const addr = $<HTMLInputElement>('br-address');
  if (document.activeElement !== addr) addr.value = t?.url ?? '';
  addr.closest('.address')!.classList.toggle('secure', Boolean(t?.url.startsWith('https://')));
  ($('br-back') as HTMLButtonElement).disabled = !t?.canGoBack;
  ($('br-forward') as HTMLButtonElement).disabled = !t?.canGoForward;
  ($('br-reload') as HTMLButtonElement).disabled = !t?.url;
  $('br-start').hidden = Boolean(t?.url);
  reportBrowserBounds();
}

function wireBrowser(): void {
  $<HTMLFormElement>('br-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const addr = $<HTMLInputElement>('br-address');
    const t = activeTab();
    if (t) void brCall(api.browser.navigate(t.id, addr.value));
    else openInBrowser(addr.value);
    addr.blur();
  });
  $<HTMLFormElement>('br-start-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>('br-start-input');
    openInBrowser(input.value);
    input.value = '';
  });
  const act2 = (a: 'back' | 'forward' | 'reload') => () => {
    const t = activeTab();
    if (t) void brCall(api.browser.action(t.id, a));
  };
  $('br-back').addEventListener('click', act2('back'));
  $('br-forward').addEventListener('click', act2('forward'));
  $('br-reload').addEventListener('click', act2('reload'));
  $('br-quick').replaceChildren(
    ...QUICK_LINKS.map((q, i) => {
      const b = el('button', { type: 'button', class: 'quick-link' }, linkIcon(i, q.title), el('strong', { text: q.title }), el('span', { text: q.note }));
      b.addEventListener('click', () => openInBrowser(q.url));
      return b;
    }),
  );
  new ResizeObserver(() => reportBrowserBounds()).observe($('br-viewport'));
  window.addEventListener('resize', reportBrowserBounds);
  api.browser.onChanged(applyBrowserState);
}

// ------------------------------------------------------ command palette ---

interface Command {
  cat: string;
  label: string;
  hint?: string;
  run: () => void;
}

const PAGES = ['dashboard', 'equalizer', 'presets', 'audio', 'games', 'optimize', 'security', 'network', 'system', 'lighting', 'pccheck', 'watch', 'browser', 'guides', 'settings'] as const;
let paletteItems: Command[] = [];
let paletteIndex = 0;

function toggleBypass(): void {
  if (snap) void act(api.setBypass(!snap.bypass), snap.bypass ? 'Bypass off' : 'Bypass on');
}

function paletteCommands(q: string): Command[] {
  const s = snap;
  const list: Command[] = PAGES.map((p, i) => ({
    cat: 'Go to',
    label: p[0]!.toUpperCase() + p.slice(1),
    hint: i < 8 ? `Ctrl ${i + 1}` : undefined,
    run: () => navigate(p),
  }));
  list.push(
    { cat: 'Sound', label: s?.bypass ? 'Turn bypass off' : 'Turn bypass on', hint: 'Ctrl B', run: toggleBypass },
    { cat: 'Sound', label: 'Reset to flat', run: () => void act(api.resetCurve(), 'Reset to flat') },
    { cat: 'Sound', label: 'Undo', hint: 'Ctrl Z', run: undo },
    { cat: 'Sound', label: 'Redo', hint: 'Ctrl Shift Z', run: redo },
    { cat: 'Sound', label: `Compare slot ${ab.active === 'A' ? 'B' : 'A'}`, run: () => switchAb(ab.active === 'A' ? 'B' : 'A') },
    { cat: 'Sound', label: 'Next preset', run: () => void act(api.cyclePreset()) },
    { cat: 'System', label: s?.settings.gamingBoost ? 'Turn Gaming Boost off' : 'Turn Gaming Boost on', run: () => void setBoost(!s?.settings.gamingBoost) },
  );
  for (const g of GUIDES) list.push({ cat: 'Guide', label: g.title, run: () => openGuide(g.id) });
  for (const p of s?.presets ?? []) list.push({ cat: 'Preset', label: p.name, run: () => void act(api.applyPreset(p.id), `Applied "${p.name}"`) });
  if (s?.apo.kind === 'disconnected') list.push({ cat: 'APO', label: 'Connect to Equalizer APO…', run: () => void startConnect() });
  if (s && (s.apo.kind === 'connected' || s.apo.kind === 'conflict')) list.push({ cat: 'APO', label: 'Disconnect from Equalizer APO…', run: () => void startDisconnect() });
  if (s?.liveToolsAvailable) {
    list.push({
      cat: 'APO',
      label: 'Measure through Equalizer APO',
      run: () => {
        navigate('dashboard');
        $('btn-measure').click();
      },
    });
  }
  list.push({ cat: 'Browser', label: 'New tab', hint: 'Ctrl T', run: () => void newTab() });
  for (const a of ACCENTS) list.push({ cat: 'Theme', label: `Accent: ${ACCENT_NAMES[a]}`, run: () => setAccent(a) });

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const out = words.length ? list.filter((c) => words.every((w) => `${c.cat} ${c.label}`.toLowerCase().includes(w))) : list;
  if (q.trim()) {
    const looksLikeUrl = !/\s/.test(q.trim()) && /[.:]/.test(q);
    out.push({
      cat: 'Web',
      label: looksLikeUrl ? `Open ${q.trim()}` : `Search the web for "${q.trim()}"`,
      run: () => openInBrowser(q),
    });
  }
  return out.slice(0, 14);
}

function renderPalette(): void {
  const q = $<HTMLInputElement>('palette-input').value;
  paletteItems = paletteCommands(q);
  paletteIndex = Math.min(paletteIndex, Math.max(0, paletteItems.length - 1));
  const list = $('palette-list');
  if (!paletteItems.length) {
    list.replaceChildren(el('li', { class: 'empty', text: 'No matching commands' }));
    return;
  }
  list.replaceChildren(
    ...paletteItems.map((c, i) => {
      const li = el(
        'li',
        { role: 'option', id: `pal-${i}`, 'aria-selected': String(i === paletteIndex) },
        el('span', { class: 'cat', text: c.cat }),
        el('span', { class: 'label', text: c.label }),
        c.hint ? el('span', { class: 'hint', text: c.hint }) : null,
      );
      li.addEventListener('mousemove', () => {
        if (paletteIndex !== i) {
          paletteIndex = i;
          renderPalette();
        }
      });
      li.addEventListener('click', () => runPaletteItem(i));
      return li;
    }),
  );
  $('palette-input').setAttribute('aria-activedescendant', `pal-${paletteIndex}`);
  list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
}

function runPaletteItem(i: number): void {
  const c = paletteItems[i];
  if (!c) return;
  $<HTMLDialogElement>('palette').close();
  c.run();
}

/** The lock screen or first-run setup is covering the app. */
const blockingOverlay = (): boolean => !$('lock').hidden || !$('onboard').hidden;

/** Make the app and titlebar tools behind the lock/setup overlay unusable; the window buttons stay usable. */
function syncBackdropInert(): void {
  const on = blockingOverlay();
  for (const e of document.querySelectorAll<HTMLElement>('.app, .titlebar-brand, #open-palette, .alerts-wrap')) e.inert = on;
  document.body.classList.toggle('overlay-blocking', on); // lifts the window buttons above the overlay
}

function openPalette(): void {
  const d = $<HTMLDialogElement>('palette');
  if (d.open || $<HTMLDialogElement>('dialog').open || blockingOverlay()) return;
  const input = $<HTMLInputElement>('palette-input');
  input.value = '';
  paletteIndex = 0;
  renderPalette();
  d.showModal();
  overlayOpen++;
  reportBrowserBounds();
  input.focus();
}

function wirePalette(): void {
  const d = $<HTMLDialogElement>('palette');
  const input = $<HTMLInputElement>('palette-input');
  input.addEventListener('input', () => {
    paletteIndex = 0;
    renderPalette();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = paletteItems.length || 1;
      paletteIndex = (paletteIndex + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      renderPalette();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runPaletteItem(paletteIndex);
    }
  });
  d.addEventListener('close', () => {
    overlayOpen = Math.max(0, overlayOpen - 1);
    reportBrowserBounds();
  });
  // Click on the backdrop closes it.
  d.addEventListener('click', (e) => {
    if (e.target === d) d.close();
  });
  $('open-palette').addEventListener('click', openPalette);
}

// ------------------------------------------------------------ shortcuts ---

function isTextEntry(elm: Element | null): boolean {
  if (!elm) return false;
  if (elm instanceof HTMLTextAreaElement || elm instanceof HTMLSelectElement) return true;
  return elm instanceof HTMLInputElement && ['text', 'number', 'search', 'url', 'email'].includes(elm.type);
}

function handleShortcut(name: string): void {
  if (blockingOverlay()) return;
  if (name === 'showBrowser') {
    if (page !== 'browser') navigate('browser');
    return;
  }
  if (name === 'palette') openPalette();
  else if (name === 'newTab') void newTab();
  else if (name === 'focusAddress') {
    navigate('browser');
    const a = $<HTMLInputElement>('br-address');
    a.focus();
    a.select();
  }
}

function wireShortcuts(): void {
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'k') {
      e.preventDefault();
      openPalette();
      return;
    }
    if ($<HTMLDialogElement>('dialog').open || $<HTMLDialogElement>('palette').open || blockingOverlay()) return;
    const typing = isTextEntry(document.activeElement);
    if (k === 't') {
      e.preventDefault();
      handleShortcut('newTab');
    } else if (k === 'l' && page === 'browser') {
      e.preventDefault();
      handleShortcut('focusAddress');
    } else if (k === 'b' && !typing) {
      e.preventDefault();
      toggleBypass();
    } else if (/^[1-8]$/.test(k) && !e.shiftKey) {
      e.preventDefault();
      navigate(PAGES[Number(k) - 1]!);
    } else if (!typing && k === 'z' && !e.shiftKey) {
      e.preventDefault();
      undo();
    } else if (!typing && ((k === 'z' && e.shiftKey) || k === 'y')) {
      e.preventDefault();
      redo();
    }
  });
  api.onShortcut(handleShortcut);
}

// ------------------------------------------------- lock screen & window ---

let accessStatus: AccessStatus | null = null;

/** Format typed/pasted text as DS-XXXXX-XXXXX-XXXXX-XXXXX and return how many symbols are filled. */
function formatKeyInput(raw: string): { text: string; filled: number } {
  let s = raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (s.startsWith('DS')) s = s.slice(2);
  s = s.replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9ABCDEFGHJKMNPQRSTVWXYZ]/g, '').slice(0, 20);
  const groups = s.match(/.{1,5}/g) ?? [];
  return { text: s ? `DS-${groups.join('-')}` : '', filled: s.length };
}

/** Name typed on the lock screen, saved once settings are loaded. */
let pendingName = '';
let lockShown = false;

function showLock(): Promise<void> {
  const lock = $('lock');
  const card = $('lock-form');
  const form = $<HTMLFormElement>('lock-form');
  const input = $<HTMLInputElement>('lock-input');
  const err = $('lock-error');
  const bar = $('lock-progress');
  lock.hidden = false;
  syncBackdropInert();
  overlayOpen++;
  window.setTimeout(() => input.focus(), 60);
  input.addEventListener('input', () => {
    const f = formatKeyInput(input.value);
    input.value = f.text;
    bar.style.width = `${(f.filled / 20) * 100}%`;
    err.textContent = '';
  });
  return new Promise((resolve) => {
    form.addEventListener('submit', async function onSubmit(e) {
      e.preventDefault();
      err.textContent = '';
      const submit = $<HTMLButtonElement>('lock-submit');
      submit.disabled = true;
      const r = await api.access.unlock(input.value);
      submit.disabled = false;
      if (r.ok && r.data.ok) {
        accessStatus = r.data.status;
        pendingName = $<HTMLInputElement>('lock-name').value;
        lockShown = true;
        form.removeEventListener('submit', onSubmit);
        lock.classList.add('success');
        window.setTimeout(() => {
          lock.hidden = true;
          syncBackdropInert();
          lock.classList.remove('success');
          overlayOpen = Math.max(0, overlayOpen - 1);
          resolve();
        }, document.body.classList.contains('reduced') ? 0 : 900);
      } else {
        err.textContent = r.ok ? (r.data.message ?? 'That key is not valid.') : r.error.message;
        card.classList.remove('shake');
        void card.offsetWidth;
        card.classList.add('shake');
        input.select();
      }
    });
  });
}

// ------------------------------------------------------------ first run ---

async function runOnboarding(): Promise<void> {
  if (!snap || snap.settings.onboarded) return;
  const ov = $('onboard');
  const body = $('onb-body');
  const next = $<HTMLButtonElement>('onb-next');
  const skip = $<HTMLButtonElement>('onb-skip');
  const dots = [...$('onb-steps').children] as HTMLElement[];
  ov.hidden = false;
  syncBackdropInert();
  overlayOpen++;
  reportBrowserBounds();
  let found: DetectedGame[] = [];
  let sys: SystemSnapshot | null = null;
  let deviceNote = '';
  const show = (i: number, nodes: Node[]) => {
    dots.forEach((d, k) => d.classList.toggle('on', k <= i));
    body.style.animation = 'none';
    void body.offsetWidth;
    body.style.animation = '';
    body.replaceChildren(...nodes);
  };
  await new Promise<void>((resolve) => {
    const finish = async () => {
      skip.disabled = next.disabled = true;
      await act(api.updateSettings({ onboarded: true }));
      ov.hidden = true;
      syncBackdropInert();
      overlayOpen = Math.max(0, overlayOpen - 1);
      reportBrowserBounds();
      resolve();
    };
    skip.onclick = () => void finish();

    const nameInput = el('input', { type: 'text', id: 'onb-name', maxlength: 24, placeholder: 'Your name (optional)', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Your name' });
    nameInput.value = snap?.settings.userName ?? '';
    const step0 = () => {
      show(0, [
        el('p', { class: 'eyebrow', text: 'First-time setup' }),
        el('h1', { id: 'onb-title', text: snap?.settings.userName ? `Welcome, ${snap.settings.userName}` : 'Welcome to Deism Studio' }),
        el('p', { class: 'muted', text: "Let's scan this PC and set things up for you. It takes a few seconds and nothing changes until you choose." }),
        el('label', { class: 'onb-field' }, el('span', { text: 'What should we call you?' }), nameInput),
        el('div', { class: 'chips' }, ...['Equalizer', 'Optimizer', 'Security', 'Game profiles', 'RGB & fans', 'Browser'].map((t) => el('span', { class: 'chip', text: t }))),
      ]);
      nameInput.addEventListener('input', () => {
        const v = nameInput.value.trim();
        $('onb-title').textContent = v ? `Welcome, ${v}` : 'Welcome to Deism Studio';
      });
      next.textContent = 'Get started';
      next.onclick = () => {
        if (nameInput.value.trim() !== (snap?.settings.userName ?? '')) void act(api.updateSettings({ userName: nameInput.value }));
        void stepDevices();
      };
    };

    const stepDevices = async () => {
      show(1, [el('h1', { id: 'onb-title', text: 'Your headphones and mic' }), el('p', { class: 'muted', text: 'Reading your audio devices…' })]);
      next.disabled = true;
      const ar = await api.audio.state();
      const eps = ar.ok ? ar.data.endpoints : [];
      const label = (e: AudioEndpoint) => `${e.name}${e.adapter ? ` (${e.adapter})` : ''}${e.flow === 'output' && e.apoEnabled ? ' · EQ ready' : ''}`;
      const select = (flow: 'output' | 'input', id: string) => {
        const list = eps.filter((e) => e.flow === flow && e.state === 'active');
        const s = el('select', { id, 'aria-label': flow === 'output' ? 'Headphones or speakers' : 'Microphone' }, ...list.map((e) => el('option', { value: e.id, text: label(e) })));
        s.value = list.find((e) => e.isDefault)?.id ?? list[0]?.id ?? '';
        s.disabled = list.length === 0;
        return s;
      };
      const outSel = select('output', 'onb-output');
      const inSel = select('input', 'onb-input');
      show(1, [
        el('h1', { id: 'onb-title', text: 'Your headphones and mic' }),
        el('p', { class: 'muted', text: 'Pick what you listen and talk through. Deism Studio makes them your Windows defaults; change them any time on the Audio page.' }),
        el('label', { class: 'field onb-field' }, el('strong', { text: 'Headphones / speakers (output)' }), outSel),
        el('label', { class: 'field onb-field' }, el('strong', { text: 'Microphone (input)' }), inSel),
        el('p', { class: 'muted small', text: eps.length ? 'Devices marked "EQ ready" have Equalizer APO enabled, so the equalizer applies to them.' : ar.ok ? 'No audio devices were found.' : `Could not read audio devices: ${ar.error.message}` }),
      ]);
      next.disabled = false;
      next.textContent = 'Continue';
      next.onclick = async () => {
        next.disabled = true;
        const chosen = { out: outSel.value || null, in: inSel.value || null };
        for (const id of [chosen.out, chosen.in]) {
          const e = eps.find((x) => x.id === id);
          if (e && !e.isDefault) await api.audio.setDefault(e.id);
        }
        await api.updateSettings({ preferredOutput: chosen.out, preferredInput: chosen.in });
        const outEp = eps.find((x) => x.id === chosen.out);
        deviceNote = outEp ? `${outEp.name} is your output${outEp.apoEnabled ? '' : ' (enable Equalizer APO for it in the APO Configurator to use the EQ)'}` : '';
        next.disabled = false;
        void step1();
      };
    };

    const step1 = async () => {
      const list = el('ul', { class: 'onb-checklist' });
      show(2, [el('h1', { id: 'onb-title', text: 'Scanning your PC' }), el('p', { class: 'muted', text: 'Reading what is installed. Nothing is changed.' }), list]);
      next.disabled = true;
      next.textContent = 'Scanning…';
      const item = (title: string) => {
        const detail = el('span', { text: 'Checking…' });
        const li = el('li', { class: 'pending' }, el('span', { class: 'ic', 'aria-hidden': 'true' }), el('div', { class: 't' }, el('strong', { text: title }), detail));
        list.append(li);
        return (state: 'ok' | 'warn', text: string) => {
          li.className = state;
          li.querySelector('.ic')!.textContent = state === 'ok' ? '✓' : '!';
          detail.textContent = text;
        };
      };
      const apo = item('Equalizer APO');
      apo(snap!.apo.kind === 'not-installed' ? 'warn' : 'ok', snap!.apo.kind === 'not-installed' ? 'Not installed. The equalizer needs it (free); everything else works without it.' : 'Found. Connect it from the Dashboard when you are ready.');
      const hw = item('Graphics and displays');
      const sr = await api.system.refreshSpecs();
      sys = sr.ok ? sr.data : null;
      const sp = sys?.specs;
      const mainGpu = sp ? [...sp.gpus].sort((a, b) => (b.vramGb ?? 0) - (a.vramGb ?? 0))[0] : undefined;
      hw(sp ? 'ok' : 'warn', sp ? `${mainGpu?.name ?? 'GPU'} · ${sp.displays.length} display${sp.displays.length === 1 ? '' : 's'}${sys?.vibranceSupported ? ' · digital vibrance available' : ''}` : 'Could not read the hardware.');
      const checks = item('Gaming checks');
      const todo = (sys?.recommendations ?? []).filter((r) => r.level === 'warn' || r.level === 'suggest');
      checks(todo.length ? 'warn' : 'ok', todo.length ? `${todo.length} thing${todo.length === 1 ? '' : 's'} worth a look, e.g. "${todo[0]!.title}"` : 'Everything we can check looks good.');
      const g = item('Games');
      const gr = await api.games.detect();
      found = gr.ok ? gr.data : [];
      g(found.length ? 'ok' : 'warn', found.length ? `${found.length} found: ${found.slice(0, 4).map((x) => x.name).join(', ')}${found.length > 4 ? '…' : ''}` : 'None found in Steam, Epic, Ubisoft or Riot. You can add games by hand.');
      const fans = item('Fan and RGB software');
      const v = sys?.vendors ?? [];
      fans(v.length ? 'ok' : 'warn', v.length ? v.map((x) => x.name).join(', ') : 'None found. RGB can be controlled through OpenRGB.');
      next.disabled = false;
      next.textContent = 'Continue';
      next.onclick = () => step2();
    };

    const step2 = () => {
      const existing = new Set((gamesSnap?.profiles ?? []).map((p) => p.name.toLowerCase()));
      const newGames = found.filter((x) => !existing.has(x.name.toLowerCase()));
      const tweaks = (sys?.tweaks ?? []).filter((t) => t.available && t.recommended !== null && t.on !== null && t.on !== t.recommended);
      const opt = (id: string, title: string, detail: string, checked: boolean) => {
        const cb = el('input', { type: 'checkbox', role: 'switch', class: 'switch', id });
        cb.checked = checked;
        return el('label', { class: 'onb-option' }, cb, el('span', {}, el('strong', { text: title }), el('br'), el('span', { class: 'muted small', text: detail })));
      };
      const nodes: Node[] = [el('h1', { id: 'onb-title', text: 'Quick setup' }), el('p', { class: 'muted', text: 'Pick what you want. You can change all of it later.' })];
      if (newGames.length) nodes.push(opt('onb-profiles', `Create profiles for ${newGames.length} game${newGames.length === 1 ? '' : 's'}`, 'Each starts with your current sound; edit them on the Games page to add EQ, screen colour or RGB.', true));
      nodes.push(opt('onb-boost', 'Turn on Gaming Boost', `${tweaks.length ? `${tweaks.length} setting${tweaks.length === 1 ? '' : 's'} would change (${tweaks.map((t) => t.title).join(', ')}).` : 'Your Windows gaming settings already match.'} Kept on every start; switching Boost off puts everything back. This allows Deism Studio to change Windows settings.`, false));
      const pick = el('div', { class: 'bg-picker' }, ...BACKGROUNDS.map((b) => {
        const o = el('button', { type: 'button', class: 'bg-opt', role: 'radio', 'data-bg': b, 'aria-checked': String(b === snap!.settings.background), text: BG_NAMES[b] });
        o.addEventListener('click', () => {
          pick.querySelectorAll('.bg-opt').forEach((x) => x.setAttribute('aria-checked', String(x === o)));
          bg?.setStyle(b);
          void api.updateSettings({ background: b });
        });
        return o;
      }));
      nodes.push(el('div', { class: 'setting-block' }, el('strong', { text: 'Pick a background' }), pick));
      show(3, nodes);
      next.textContent = 'Finish setup';
      next.onclick = async () => {
        next.disabled = true;
        let made = 0;
        let changed = 0;
        if ((document.getElementById('onb-profiles') as HTMLInputElement | null)?.checked) {
          for (const gm of newGames) {
            const r = await api.games.save({ name: gm.name, exes: gm.exes, steamAppId: gm.steamAppId ?? null, enabled: true, eqPresetId: null, rgb: { enabled: false, color: '#5ee1ff' }, display: { enabled: false, ...NEUTRAL_COLOR }, powerPlan: 'unchanged' });
            if (r.ok) {
              made++;
              gamesSnap = r.data;
            }
          }
        }
        if ((document.getElementById('onb-boost') as HTMLInputElement | null)?.checked) {
          const b = await api.system.boost(true);
          if (b.ok) {
            changed = tweaks.length || 1;
            sysSnap = b.data.system;
          }
        }
        next.disabled = false;
        step3(made, changed);
      };
    };

    const step3 = (made: number, changed: number) => {
      const items: string[] = [];
      if (made) items.push(`Created ${made} game profile${made === 1 ? '' : 's'}`);
      if (changed) items.push('Gaming Boost is on');
      if (deviceNote) items.push(deviceNote);
      const nodes: Node[] = [el('h1', { id: 'onb-title', text: "You're all set" }), el('p', { class: 'muted', text: items.length ? `${items.join(' · ')}.` : 'Nothing was changed. Explore at your own pace.' })];
      if (snap!.apo.kind === 'not-installed') {
        nodes.push(el('div', { class: 'actions' }, button('Get Equalizer APO (free)', '', () => void run(api.system.open('equalizerapo-site')))));
      }
      nodes.push(el('p', { class: 'muted small', text: 'Tip: press Ctrl+K anywhere to search for any setting or action.' }));
      show(4, nodes);
      skip.hidden = true;
      next.textContent = 'Open Deism Studio';
      next.onclick = () => void finish();
    };

    step0();
  });
  skip.hidden = false;
  if (gamesSnap) renderGames();
}

function wireWindowControls(): void {
  $('wc-min').addEventListener('click', () => void api.win.action('minimize'));
  $('wc-max').addEventListener('click', () => void api.win.action('maximize'));
  $('wc-close').addEventListener('click', () => void api.win.action('close'));
  document.querySelector('.titlebar')!.addEventListener('dblclick', (e) => {
    if (!(e.target as Element).closest('button')) void api.win.action('maximize');
  });
  api.win.onChanged((s) => {
    document.body.classList.toggle('maximized', s.maximized);
    reportBrowserBounds();
  });
}

// --------------------------------------------------------------- system ---

let sysSnap: SystemSnapshot | null = null;
let sysLoading = false;
let colorDraft: DisplayColor = { ...NEUTRAL_COLOR };
let colorTimer: number | undefined;

async function loadSystem(refreshSpecs = false): Promise<void> {
  if (sysLoading) return;
  sysLoading = true;
  if (!sysSnap?.specs) $('sys-specs').replaceChildren(el('p', { class: 'muted', text: 'Scanning your PC… (this takes a few seconds the first time)' }));
  try {
    const r = await (refreshSpecs || !sysSnap?.specs ? api.system.refreshSpecs() : api.system.state());
    if (r.ok) {
      sysSnap = r.data;
      colorDraft = { ...r.data.color };
      renderSystem();
    } else toast(r.error.message, 'error');
  } finally {
    sysLoading = false;
  }
}

function applySys(s: SystemSnapshot | null): void {
  if (!s) return;
  sysSnap = s;
  renderSystem();
}

function renderSystem(): void {
  const s = sysSnap;
  if (!s) return;
  const allow = s.allowChanges;
  document.querySelector('.allow-card')!.classList.toggle('on', allow);
  $<HTMLInputElement>('set-allowSystemChanges').checked = allow;

  // Recommendations
  const recs = s.recommendations;
  const todo = recs.filter((r) => r.level === 'warn' || r.level === 'suggest').length;
  const badge = $('sys-rec-count');
  badge.className = `badge ${todo ? 'warn' : 'ok'}`;
  badge.textContent = todo ? `${todo} to look at` : 'All good';
  $('sys-recs').replaceChildren(
    ...(recs.length ? recs : [{ id: 'none', level: 'info' as const, title: s.specs ? 'Nothing to recommend right now.' : 'Scanning…', detail: '', action: null }]).map((r) => {
      const li = el('li', { class: `rec ${r.level}` }, el('span', { class: 'lvl', 'aria-hidden': 'true' }), el('div', { class: 'body' }, el('strong', { text: r.title }), r.detail ? el('span', { text: r.detail }) : null));
      if (r.action?.kind === 'tweak') {
        const a = r.action;
        const b = button(a.on ? 'Turn on' : 'Turn off', 'small primary', () => void run(api.system.setTweak(a.tweak, a.on), 'Done').then(applySys));
        b.disabled = !allow;
        b.title = allow ? '' : 'Turn on "Allow changes" first';
        li.append(b);
      } else if (r.action?.kind === 'openSettings') {
        const a = r.action;
        li.append(button(a.label, 'small', () => void run(api.system.open(a.uri))));
      }
      return li;
    }),
  );

  // Tweaks, in two groups
  const tweakRow = (t: TweakState) => {
    const sw = el('input', { type: 'checkbox', role: 'switch', class: 'switch', 'aria-label': t.title, 'data-tweak': t.id });
    sw.checked = t.on === true;
    sw.disabled = !allow || !t.available || t.on === null;
    const later = t.applies === 'signin' ? ' Takes effect after you sign out and back in.' : '';
    sw.addEventListener('change', () => void run(api.system.setTweak(t.id, sw.checked), `${t.title}: ${sw.checked ? 'on' : 'off'}${later ? ' (after you sign in again)' : ''}`).then((r) => (r ? applySys(r) : renderSystem())));
    const rec = t.recommended === null ? el('span', { class: 'badge', text: 'Optional' }) : el('span', { class: `badge ${t.on === t.recommended ? 'ok' : 'accent'}`, text: `Recommended ${t.recommended ? 'on' : 'off'}` });
    const note = t.original !== null && t.original !== t.on ? ` · Changed by Deism Studio (was ${t.original ? 'on' : 'off'})` : '';
    return el('div', { class: 'tweak' }, el('div', { class: 'body' }, el('strong', { text: t.title }), el('span', { text: `${t.description}${t.available ? '' : ' Not available on this PC.'}${later}${note}` })), rec, sw);
  };
  const groups: [TweakState['group'], string][] = [['gaming', 'Gaming'], ['windows', 'Windows']];
  $('sys-tweaks').replaceChildren(
    ...groups.map(([g, label]) => {
      const items = s.tweaks.filter((t) => t.group === g);
      return el('section', { class: 'tweak-group', 'data-group': g }, el('h3', { text: label }), el('div', { class: 'tweak-list' }, ...items.map(tweakRow)));
    }),
  );
  const off = s.tweaks.filter((t) => t.available && t.recommended !== null && t.on !== null && t.on !== t.recommended).length;
  const tc = $('sys-tweak-count');
  tc.className = `badge ${off ? 'accent' : 'ok'}`;
  tc.textContent = off ? `${off} not as recommended` : 'All as recommended';
  ($('sys-restore') as HTMLButtonElement).disabled = !allow || !s.tweaks.some((t) => t.original !== null);

  // Specs
  renderSpecs(s);
  renderColorControls(s);
  renderRgb(s);
  renderFans(s);
  renderBoost();
  if (nvSt) renderNvidia();
  if (s.dryRun) {
    const host = $('sys-tweaks');
    if (!host.querySelector('.dry-note')) host.prepend(el('p', { class: 'dry-note', text: 'Test mode: changes are simulated and not applied to Windows.' }));
  }
}

function renderSpecs(s: SystemSnapshot): void {
  const sp = s.specs;
  if (!sp) return;
  $('sys-specs-time').textContent = `Scanned ${fmtTime(sp.collectedAt)}`;
  const card = (k: string, v: string, sub = '') => el('div', { class: 'spec' }, el('span', { class: 'k', text: k }), el('span', { class: 'v', text: v || '—' }), sub ? el('span', { class: 's', text: sub }) : null);
  const items: HTMLElement[] = [];
  if (sp.cpu) items.push(card('Processor', sp.cpu.name, `${sp.cpu.cores} cores / ${sp.cpu.threads} threads${sp.cpu.microcode ? ` · microcode 0x${sp.cpu.microcode}` : ''}`));
  for (const g of sp.gpus) items.push(card('Graphics', g.name, [g.vramGb ? `${g.vramGb} GB VRAM` : '', g.driverVersion ? `driver ${g.driverVersion}` : '', g.driverDate ? fmtTime(g.driverDate).split(',')[0]! : ''].filter(Boolean).join(' · ')));
  const m = sp.memory;
  if (m.modules.length) {
    const sp0 = m.modules[0]!;
    items.push(card('Memory', `${m.totalGb} GB`, `${m.modules.length} × ${sp0.capacityGb} GB · running ${sp0.configuredMhz} MT/s (rated ${sp0.ratedMhz})${sp0.part ? ` · ${sp0.part}` : ''}`));
  }
  if (sp.board) items.push(card('Motherboard', `${sp.board.maker} ${sp.board.model}`.trim(), `BIOS ${sp.board.bios}${sp.board.biosDate ? ` · ${fmtTime(sp.board.biosDate).split(',')[0]}` : ''}`));
  for (const d of sp.displays) items.push(card(d.primary ? 'Main display' : 'Display', `${d.width}×${d.height} @ ${d.refreshHz} Hz`, `${d.name} · supports up to ${d.maxRefreshHz} Hz`));
  if (sp.disks.length) items.push(card('Storage', sp.disks.map((d) => `${d.sizeGb} GB ${d.type}`).join(', '), sp.systemDrive ? `${sp.systemDrive.letter} ${sp.systemDrive.freeGb.toFixed(0)} GB free of ${sp.systemDrive.sizeGb.toFixed(0)} GB` : ''));
  if (sp.os) items.push(card('Windows', sp.os.name.replace(/^Microsoft /, ''), `build ${sp.os.build}`));
  items.push(card('Hardware errors (30 days)', sp.wheaLast30Days === null ? 'Unknown' : String(sp.wheaLast30Days), 'Windows WHEA-Logger events'));
  $('sys-specs').replaceChildren(...items);
}

/** "5 min ago", "3 d ago", or a date. */
function ago(iso: string | null): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString();
}

// ------------------------------------------------------------ PC check ---

let pcState: PcCheckState | null = null;
let pcOpenId: string | null = null;
let pcBusy: 'sync' | 'relay' | null = null;
let pcBound = false;

const PC_VERDICT: Record<PcReportSummary['verdict'], { text: string; cls: string }> = {
  suspicious: { text: 'Suspicious', cls: 'bad' },
  review: { text: 'Needs a look', cls: 'warn' },
  clean: { text: 'Nothing found', cls: 'ok' },
};
const pcWhen = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');

async function loadPcCheck(autoSync: boolean): Promise<void> {
  bindPcCheck();
  const r = await api.pc.state();
  if (!r.ok) return toast(r.error.message, 'error');
  renderPcCheck(r.data);
  if (autoSync && r.data.relay && r.data.relayOk) void pcSync(true);
}

function bindPcCheck(): void {
  if (pcBound) return;
  pcBound = true;
  $('pc-new').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>('pc-label');
    void run(api.pc.create(input.value), 'Check link made').then((s) => {
      if (!s) return;
      input.value = '';
      renderPcCheck(s);
    });
  });
  $('pc-sync').addEventListener('click', () => void pcSync(false));
  $('pc-import').addEventListener('click', () => void (async () => {
    const r = await run(api.pc.importFile());
    if (!r) return;
    renderPcCheck(r.state);
    void openPcReport(r.id);
  })());
  $('pc-view-close').addEventListener('click', () => {
    pcOpenId = null;
    $('pc-view-card').hidden = true;
  });
}

async function pcSync(quiet: boolean): Promise<void> {
  if (pcBusy) return;
  pcBusy = 'sync';
  if (pcState) renderPcCheck(pcState);
  const r = await api.pc.sync();
  pcBusy = null;
  if (!r.ok) {
    if (pcState) renderPcCheck(pcState);
    if (!quiet) toast(r.error.message, 'error');
    return;
  }
  renderPcCheck(r.data.state);
  if (r.data.added) toast(`${r.data.added} new report${r.data.added === 1 ? '' : 's'}`, 'success');
  else if (!quiet) toast('No new reports', 'info');
  if (r.data.failed && !quiet) toast(`${r.data.failed} report${r.data.failed === 1 ? '' : 's'} couldn't be opened (made for another PC's key, or damaged).`, 'warning');
}

function renderPcCheck(s: PcCheckState): void {
  pcState = s;
  const sync = $<HTMLButtonElement>('pc-sync');
  sync.textContent = pcBusy === 'sync' ? 'Getting reports…' : 'Get new reports';
  sync.disabled = pcBusy !== null || !s.relay;
  sync.title = s.relay ? '' : 'Set up the relay first (below), or open a report file.';
  $('pc-sync-badge').textContent = s.lastSync ? `Checked ${ago(s.lastSync)}` : '';
  $('pc-checks-count').textContent = s.checks.length ? String(s.checks.length) : '';

  // Checks
  const checks = $('pc-checks');
  if (!s.checks.length) {
    checks.replaceChildren(el('p', { class: 'muted small pc-empty', text: 'No checks yet. Make one for each person you want to check; their reports show up under Reports.' }));
  } else {
    checks.replaceChildren(
      el('ul', { class: 'pc-list' }, ...s.checks.map((c) => {
        const copy = button('Copy link', 'small primary', () => void run(api.pc.copy('link', c.id), 'Link copied. Send it to them.'));
        copy.disabled = !c.link;
        if (!c.link) copy.title = 'Set up the relay first, or save the check as a file.';
        const save = button('Save as file', 'small', () => void run(api.pc.saveFile(c.id)).then((p) => p && toast('Saved. Send the file to them; they send back the report file it makes.', 'success', 7000)));
        const del = button('Delete', 'small ghost', () => void (async () => {
          const ok = await openDialog('Delete check', [el('p', { text: `Delete "${c.label}"? Its link stops being listed here. Reports already received stay.` })], [
            { label: 'Delete', kind: 'danger', value: 'ok', id: 'dialog-ok' },
            { label: 'Cancel', value: 'cancel' },
          ]);
          if (ok === 'ok') { const n = await run(api.pc.deleteCheck(c.id)); if (n) renderPcCheck(n); }
        })());
        return el(
          'li',
          { class: 'pc-check', 'data-check': c.id },
          el('div', { class: 'pc-check-main' }, el('strong', { text: c.label }), el('span', { class: 'muted small', text: `Made ${ago(c.createdAt)} · ${c.reports ? `${c.reports} report${c.reports === 1 ? '' : 's'}` : 'no reports yet'}` })),
          c.link ? el('code', { class: 'pc-link', text: c.link.replace(/^https?:\/\//, '').replace(/\.[A-Za-z0-9_-]{87}$/, '…') }) : null,
          el('div', { class: 'row-actions' }, copy, save, del),
        );
      })),
    );
  }

  // Reports
  const reports = $('pc-reports');
  if (!s.reports.length) {
    reports.replaceChildren(el('p', { class: 'muted small pc-empty', text: s.relay ? 'No reports yet. When someone runs a check, press Get new reports.' : 'No reports yet. Reports come in through the relay, or open a report file someone sent you.' }));
  } else {
    reports.replaceChildren(
      el('ul', { class: 'pc-list' }, ...s.reports.map((r) => {
        const v = PC_VERDICT[r.verdict];
        const counts = [r.high ? `${r.high} serious` : '', r.medium ? `${r.medium} to review` : '', `${r.files} files listed`].filter(Boolean).join(' · ');
        const open = button('Open', 'small primary', () => void openPcReport(r.id));
        const del = button('Delete', 'small ghost', () => void (async () => {
          const ok = await openDialog('Delete report', [el('p', { text: r.source === 'relay' ? 'Delete this report here and from your GitHub repository?' : 'Delete this report?' })], [
            { label: 'Delete', kind: 'danger', value: 'ok', id: 'dialog-ok' },
            { label: 'Cancel', value: 'cancel' },
          ]);
          if (ok !== 'ok') return;
          const n = await run(api.pc.deleteReport(r.id), 'Report deleted');
          if (!n) return;
          if (pcOpenId === r.id) { pcOpenId = null; $('pc-view-card').hidden = true; }
          renderPcCheck(n);
        })());
        return el(
          'li',
          { class: `pc-report${pcOpenId === r.id ? ' open' : ''}`, 'data-report': r.id },
          el('span', { class: `pc-verdict ${v.cls}`, text: v.text }),
          el('div', { class: 'pc-check-main' }, el('strong', { text: r.label }), el('span', { class: 'muted small', text: `Ran ${pcWhen(r.createdAt)} · ${counts}${r.admin ? '' : ' · not as admin'}` })),
          el('div', { class: 'row-actions' }, open, del),
        );
      })),
    );
  }
  renderPcRelay(s);
}

function renderPcRelay(s: PcCheckState): void {
  const badge = $('pc-relay-badge');
  badge.className = `badge ${s.relayOk && s.relayOld ? 'warn' : s.relayOk ? 'ok' : s.relay && s.relayOk === false ? 'bad' : ''}`;
  badge.textContent = s.relayOk && s.relayOld ? 'Update needed' : s.relayOk ? 'Connected' : s.relay ? (s.relayOk === false ? 'Not working' : 'Not tested') : 'Not set up';
  const host = $('pc-relay');
  if (host.contains(document.activeElement) && document.activeElement?.id === 'pc-relay-url') {
    // Don't rebuild under the user's typing; just update the status line.
    const st = document.getElementById('pc-relay-status');
    if (st) st.textContent = s.relayMsg;
    return;
  }
  const step = (n: number, title: string, text: string, ...actions: HTMLElement[]) =>
    el('li', { class: 'light-step' }, el('span', { class: 'light-step-n', text: String(n) }), el('div', {}, el('strong', { text: title }), el('span', { class: 'muted small', text })), actions.length ? el('div', { class: 'row-actions' }, ...actions) : null);
  const url = el('input', { type: 'text', id: 'pc-relay-url', spellcheck: 'false', autocomplete: 'off', maxlength: 200, placeholder: 'https://deism-check.yourname.workers.dev', 'aria-label': 'Relay address' }) as HTMLInputElement;
  url.value = s.relay;
  const save = button(pcBusy === 'relay' ? 'Testing…' : 'Save and test', 'primary', () => void (async () => {
    pcBusy = 'relay';
    renderPcRelay(s);
    const r = await api.pc.setRelay(url.value);
    pcBusy = null;
    if (!r.ok) { toast(r.error.message, 'error'); renderPcRelay(s); return; }
    renderPcCheck(r.data);
    toast(r.data.relayOk ? 'Relay connected' : r.data.relay ? r.data.relayMsg : 'Relay removed', r.data.relayOk || !r.data.relay ? 'success' : 'warning', 7000);
  })(), 'pc-relay-save');
  save.disabled = pcBusy !== null;
  const form = el('div', { class: 'pc-relay-form' }, url, save);
  const status = el('p', { class: `pc-relay-status ${s.relayOk && s.relayOld ? 'warn' : s.relayOk ? 'ok' : s.relayOk === false ? 'bad' : 'muted'} small`, id: 'pc-relay-status', text: s.relay ? s.relayMsg || 'Not tested yet.' : '' });
  const linkBtn = (label: string, to: 'cloudflare' | 'githubRepo' | 'githubToken') => button(label, 'small', () => void run(api.pc.open(to)));
  host.replaceChildren(
    el('p', { class: 'muted small', text: 'Links work through a small relay you own: a free Cloudflare Worker that saves the encrypted reports to a private GitHub repository. The GitHub token stays in Cloudflare, never in the download. Set it up once (about 10 minutes).' }),
    el(
      'ol',
      { class: 'light-steps pc-steps' },
      step(1, 'Make a private GitHub repository', 'Tick "Add a README file" so it isn\'t empty. Reports are saved in it, encrypted.', linkBtn('Open GitHub', 'githubRepo')),
      step(2, 'Make a token for that repository only', 'Fine-grained token → Only select repositories → that repository → Permissions → Contents: Read and write.', linkBtn('Open token page', 'githubToken')),
      step(3, 'Create a Cloudflare Worker', 'Free plan. Create → Worker → Deploy, then Edit code: replace everything with the relay code and Deploy.', linkBtn('Open Cloudflare', 'cloudflare'), button('Copy relay code', 'small', () => void run(api.pc.copy('relay'), 'Relay code copied'), 'pc-copy-relay')),
      step(4, 'Add three secrets to the Worker', 'Settings → Variables and secrets → add as Secret: GITHUB_TOKEN (the token), REPO (yourname/repository), OWNER_SECRET (from here).', button('Copy owner secret', 'small', () => void run(api.pc.copy('secret'), 'Owner secret copied. Paste it as OWNER_SECRET.'), 'pc-copy-secret')),
      step(5, 'Paste the Worker\'s address', 'Shown at the top of the Worker, ending in workers.dev.'),
    ),
    form,
    status,
    s.keyNote ? el('p', { class: 'dry-note', text: s.keyNote }) : '',
    el('p', { class: 'muted small', text: s.keySaved ? 'Your report key and owner secret are kept on this PC, protected by Windows. Reports can only be opened here.' : 'Windows couldn\'t protect the report key, so it lasts until Deism Studio closes.' }),
  );
}

async function openPcReport(id: string): Promise<void> {
  const r = await api.pc.report(id);
  if (!r.ok) return toast(r.error.message, 'error');
  pcOpenId = id;
  renderPcReport(r.data);
  if (pcState) renderPcCheck(pcState);
  const card = $('pc-view-card');
  card.hidden = false;
  card.scrollIntoView({ behavior: document.body.classList.contains('reduced') ? 'auto' : 'smooth', block: 'start' });
}

const PC_WHERE: Record<PcFinding['where'], string> = {
  file: 'File', recycle: 'Recycle Bin', recent: 'Opened', process: 'Running', driver: 'Driver', prefetch: 'Ran', bam: 'Ran', browser: 'Browser', deleted: 'Deleted', system: 'PC', dma: 'DMA',
};

/** The DMA check section: what was found, how the PC is protected, and every PCI device. */
function pcDmaSection(r: PcReport, findings: PcFinding[], findingRow: (f: PcFinding) => HTMLElement, day: (iso: string | null) => string): HTMLElement {
  const { status, body } = pcDmaBody(r.dma, findings, findingRow, day);
  return el('details', { class: 'pc-section pc-dma-section', open: true },
    el('summary', {}, el('span', { text: 'DMA check' }), el('span', { class: `badge ${status.cls}`, text: status.text })),
    body);
}

/** The DMA findings (from all findings), status and device table, for a report or a scan of this PC. */
function pcDmaBody(dma: PcDma | null, findings: PcFinding[], findingRow: (f: PcFinding) => HTMLElement, day: (iso: string | null) => string): { status: { cls: string; text: string }; body: HTMLElement } {
  const hits = findings.filter((f) => f.where === 'dma' || /\bDMA\b/.test(f.detail));
  const serious = hits.filter((f) => f.level !== 'info');
  const status = !dma
    ? { cls: '', text: 'Not checked' }
    : serious.some((f) => f.level === 'high') ? { cls: 'bad', text: 'DMA signs found' } : serious.length ? { cls: 'warn', text: 'To review' } : { cls: 'ok', text: 'Nothing found' };
  const body = el('div', { class: 'pc-dma' });
  if (!dma) {
    body.append(el('p', { class: 'muted small', text: 'This report is from an older check without the DMA check, or the hardware list couldn\'t be read. Send a new link.' }));
  } else {
    const pci = dma.devices.filter((d) => d.bus === 'pci');
    const now = pci.filter((d) => d.present);
    const before = pci.filter((d) => !d.present);
    const yesNo = (v: boolean | null, yes: string, no: string) => (v === null ? 'Unknown' : v ? yes : no);
    body.append(
      el('dl', { class: 'pc-facts' }, ...[
        ['PCI devices now', String(now.length)],
        ['Remembered from before', String(before.length)],
        ['DMA protection', yesNo(dma.dmaProtection, 'Supported', 'Off or not supported')],
        ['Virtualization security', yesNo(dma.vbsRunning, 'Running', 'Off')],
      ].map(([k, val]) => el('div', {}, el('dt', { text: k! }), el('dd', { text: val! })))),
      hits.length
        ? el('ul', { class: 'pc-findings' }, ...hits.map(findingRow))
        : el('p', { class: 'pc-clean', text: 'No FPGA boards, DMA software, DMA card USB parts, unknown PCI devices or recently removed cards.' }),
      el('p', { class: 'muted small', text: 'Software can only go so far: a DMA card with good custom firmware copies a real device (often a network or sound card) and looks like it. This finds default and careless firmware, DMA programs, the USB parts these cards use, and cards taken out just before the check. To be sure, look at the PCIe and M.2 slots, or ask for a photo.' }),
      pci.length
        ? pcTable(['Device', 'Ids', 'Class', 'Driver', 'Connected', 'Removed'], pci.map((d) => [
            d.name || 'PCI device',
            deviceId(d),
            d.cls || '—',
            d.problem && d.present ? `None (problem ${d.problem})` : d.driver || '—',
            d.present ? 'Now' : `Before${d.lastArrival ? `, last ${day(d.lastArrival)}` : ''}`,
            day(d.lastRemoval),
          ]))
        : el('p', { class: 'muted small', text: 'No PCI devices were listed.' }),
    );
  }
  return { status, body };
}

const pcFindingRow = (f: PcFinding) =>
  el('li', { class: `pc-finding ${f.level}` }, el('span', { class: 'pc-where', text: PC_WHERE[f.where] }), el('div', {}, el('strong', { text: f.title }), el('span', { class: 'muted small', text: f.detail })));
const pcDay = (iso: string | null) => (iso ? pcWhen(iso) : '—');

// ------------------------------------------------------------ DMA check page ---
// Its own page for 3 hours from when it's first opened; then the sidebar item goes away.

let dmaState: DmaPageState | null = null;
let dmaResult: DmaScanResult | null = null;
let dmaScanning = false;
let dmaReportId: string | null = null;

function dmaLeft(s: DmaPageState): string {
  if (!s.endsAt) return '3 h';
  const ms = Math.max(0, Date.parse(s.endsAt) - Date.now());
  const h = Math.floor(ms / 3600_000);
  const m = Math.ceil((ms % 3600_000) / 60_000);
  return m === 60 ? `${h + 1} h` : h ? `${h} h ${m} min` : `${m} min`;
}

function applyDmaState(s: DmaPageState): void {
  dmaState = s;
  $('nav-dma').hidden = s.expired;
  const t = $('dma-time');
  t.textContent = s.expired ? 'Time\'s up' : s.startedAt ? `${dmaLeft(s)} left` : 'Open for 3 hours';
  t.className = `badge ${s.expired ? 'bad' : 'warn'}`;
  if (s.expired && page === 'dma') {
    navigate('pccheck');
    toast('The DMA check page\'s 3 hours are over. DMA results stay in each PC check report.', 'info');
  }
}

function renderDmaThis(): void {
  const badge = $('dma-this-badge');
  const box = $('dma-this');
  const btn = $<HTMLButtonElement>('dma-scan');
  btn.disabled = dmaScanning || !!dmaState?.expired;
  btn.textContent = dmaScanning ? 'Scanning…' : dmaResult ? 'Scan again' : 'Scan this PC';
  if (!dmaResult) {
    badge.className = 'badge';
    badge.textContent = dmaScanning ? 'Scanning' : 'Not scanned';
    box.replaceChildren(el('p', { class: 'muted small', text: dmaScanning ? 'Reading the PCI devices, DMA-related USB parts and DMA protection…' : 'Scan this PC\'s hardware for DMA cards. It takes a second or two and needs no administrator.' }));
    return;
  }
  const { status, body } = pcDmaBody(dmaResult.dma, dmaResult.findings, pcFindingRow, pcDay);
  badge.className = `badge ${status.cls}`;
  badge.textContent = status.text;
  box.replaceChildren(el('p', { class: 'muted small', text: `Scanned ${pcWhen(dmaResult.scannedAt)} in ${Math.max(1, Math.round(dmaResult.durationMs / 100) / 10)} s.` }), body);
}

async function renderDmaReports(): Promise<void> {
  const box = $('dma-reports');
  const s = await api.pc.state();
  if (!s.ok) return void box.replaceChildren(el('p', { class: 'muted small', text: s.error.message }));
  const reps = s.data.reports;
  $('dma-reports-count').textContent = String(reps.length);
  if (!reps.length) return void box.replaceChildren(el('p', { class: 'muted small', text: 'No PC check reports yet. Make a check link on the PC check page; each report has its own DMA check.' }));
  const list = el('div', { class: 'dma-report-list' });
  for (const r of reps.slice(0, 50)) {
    const open = dmaReportId === r.id;
    const row = el('div', { class: `dma-report${open ? ' open' : ''}` },
      el('div', {}, el('strong', { text: r.label }), el('span', { class: 'muted small', text: ` · ${pcWhen(r.createdAt)}` })),
      button(open ? 'Hide' : 'Show DMA results', 'small', () => { dmaReportId = open ? null : r.id; void renderDmaReports(); }));
    list.append(row);
    if (open) {
      const holder = el('div', { class: 'dma-report-body' }, el('p', { class: 'muted small', text: 'Opening…' }));
      list.append(holder);
      void api.pc.report(r.id).then((v) => {
        if (!v.ok) return void holder.replaceChildren(el('p', { class: 'muted small', text: v.error.message }));
        const { status, body } = pcDmaBody(v.data.report.dma, v.data.findings, pcFindingRow, pcDay);
        holder.replaceChildren(el('p', {}, el('span', { class: `badge ${status.cls}`, text: status.text })), body);
      });
    }
  }
  box.replaceChildren(list);
}

async function loadDmaPage(): Promise<void> {
  const r = await api.pc.dmaStart();
  if (!r.ok) return toast(r.error.message, 'error');
  applyDmaState(r.data);
  if (r.data.expired) return;
  renderDmaThis();
  void renderDmaReports();
}

function wireDma(): void {
  $('dma-scan').addEventListener('click', async () => {
    if (dmaScanning) return;
    dmaScanning = true;
    renderDmaThis();
    const r = await api.pc.dmaScan();
    dmaScanning = false;
    if (r.ok) {
      dmaResult = r.data;
      const high = r.data.findings.filter((f) => f.level === 'high').length;
      toast(high ? `DMA check: ${high} serious sign${high === 1 ? '' : 's'} on this PC` : 'DMA check: nothing serious on this PC', high ? 'warning' : 'success');
    } else toast(r.error.message, 'error');
    renderDmaThis();
  });
  void api.pc.dmaPage().then((r) => r.ok && applyDmaState(r.data));
  // Keep the time left up to date, and take the page away when the 3 hours are over.
  window.setInterval(() => {
    if (!dmaState || dmaState.expired || !dmaState.endsAt) return;
    if (Date.now() >= Date.parse(dmaState.endsAt)) void api.pc.dmaPage().then((r) => r.ok && applyDmaState(r.data));
    else applyDmaState(dmaState);
  }, 30_000);
}

function pcTable(head: string[], rows: (string | HTMLElement)[][], max = 300): HTMLElement {
  const t = el('table', { class: 'pc-table' }, el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { text: h })))));
  const body = el('tbody');
  for (const row of rows.slice(0, max)) body.append(el('tr', {}, ...row.map((c) => el('td', {}, c))));
  t.append(body);
  const wrap = el('div', { class: 'pc-table-wrap' }, t);
  if (rows.length > max) wrap.append(el('p', { class: 'muted small', text: `First ${max} of ${rows.length} shown.` }));
  return wrap;
}

function renderPcReport(v: PcReportView): void {
  const { summary: s, report: r, findings } = v;
  const verdict = PC_VERDICT[s.verdict];
  $('pc-view-h').textContent = `Report · ${s.label}`;
  const sig = (x: PcReport['files'][number]['signed'], pub: string | null) =>
    el('span', { class: `pc-sig ${x === 'valid' ? 'ok' : x === 'invalid' ? 'bad' : x === 'unsigned' ? 'warn' : ''}`, text: x === 'valid' ? pub ?? 'Signed' : x === 'invalid' ? 'Broken signature' : x === 'unsigned' ? 'Not signed' : '—' });
  const day = (iso: string | null) => (iso ? pcWhen(iso) : '—');
  const section = (title: string, count: number, body: HTMLElement, open = false) =>
    el('details', { class: 'pc-section', open }, el('summary', {}, el('span', { text: title }), el('span', { class: 'badge', text: String(count) })), body);
  const empty = (t: string) => el('p', { class: 'muted small', text: t });

  const head = el(
    'div',
    { class: `pc-head ${verdict.cls}` },
    el('div', { class: 'pc-head-verdict' }, el('span', { class: 'pc-head-label', text: 'Verdict' }), el('strong', { text: verdict.text })),
    el(
      'dl',
      { class: 'pc-facts' },
      ...[
        ['Serious', String(s.high)],
        ['To review', String(s.medium)],
        ['Ran', pcWhen(r.createdAt)],
        ['Took', `${Math.max(1, Math.round(r.durationMs / 1000))} s`],
        ['As admin', r.admin ? 'Yes' : 'No'],
        ['Windows', [r.system.os.replace(/^Microsoft /, ''), r.system.build && `build ${r.system.build}`].filter(Boolean).join(', ') || '—'],
        ['Started', day(r.system.bootTime)],
        ['Installed', day(r.system.installDate)],
      ].map(([k, val]) => el('div', {}, el('dt', { text: k! }), el('dd', { text: val! }))),
    ),
  );

  const flagged = findings.filter((f) => f.level !== 'info');
  const info = findings.filter((f) => f.level === 'info');
  const findingRow = (f: PcFinding) =>
    el('li', { class: `pc-finding ${f.level}` }, el('span', { class: 'pc-where', text: PC_WHERE[f.where] }), el('div', {}, el('strong', { text: f.title }), el('span', { class: 'muted small', text: f.detail })));
  const flaggedBox = flagged.length
    ? el('ul', { class: 'pc-findings' }, ...flagged.map(findingRow))
    : el('p', { class: 'pc-clean', text: 'Nothing matched known cheats, loaders, spoofers, injectors or risky drivers.' });

  const downloads = r.files.filter((f) => f.area === 'downloads');
  const other = r.files.filter((f) => f.area !== 'downloads');
  const AREA: Record<string, string> = { desktop: 'Desktop', documents: 'Documents', temp: 'Temp', appdata: 'AppData', localappdata: 'Local AppData', programdata: 'ProgramData' };
  const ran = [
    ...(r.prefetch ?? []).map((p) => [p.name.replace(/-[0-9A-F]{8}\.pf$/i, ''), 'Prefetch', day(p.lastRun)]),
    ...(r.bam ?? []).map((b) => [b.path, b.exists ? 'BAM' : 'BAM · since deleted', day(b.lastRun)]),
  ];
  const parts: (HTMLElement | null)[] = [
    head,
    el('h3', { class: 'pc-sub', text: flagged.length ? `Flagged (${flagged.length})` : 'Flagged' }),
    flaggedBox,
    info.length ? section('Worth knowing', info.length, el('ul', { class: 'pc-findings' }, ...info.map(findingRow))) : null,
    pcDmaSection(r, findings, findingRow, day),
    section('Downloads', downloads.length, downloads.length ? pcTable(['Name', 'From', 'Size', 'Changed', 'Signature'], downloads.map((f) => [f.name, f.from ?? '—', fmtBytes(f.size), day(f.modified), sig(f.signed, f.publisher)])) : empty('Nothing in Downloads.'), true),
    section('Programs in other folders', other.length, other.length ? pcTable(['Name', 'Folder', 'Changed', 'Signature', 'Path'], other.map((f) => [f.name, AREA[f.area] ?? f.area, day(f.modified), sig(f.signed, f.publisher), f.path])) : empty('None found.')),
    section('Recycle Bin', r.recycle.length, r.recycle.length ? pcTable(['Name', 'Deleted', 'Size', 'Was in'], r.recycle.map((x) => [x.name, day(x.deleted), fmtBytes(x.size), x.from])) : empty('Empty.')),
    section('Browsers: cheat sites and searches', r.browser.length, r.browser.length ? pcTable(['Address', 'Browser'], r.browser.map((x) => [x.url, x.browser])) : empty(r.browsers.length ? `Nothing cheat-related in ${r.browsers.join(', ')}.` : 'No browser history was found (or this report is from an older check).'), r.browser.length > 0),
    section('Deleted recently', r.deleted?.length ?? 0, r.deleted === null ? empty('Not available: the check wasn\'t run as administrator (or this report is from an older check).') : r.deleted.length ? pcTable(['Name', 'Deleted'], r.deleted.map((x) => [x.name, day(x.deleted)])) : empty('No program, script or archive files deleted in the drive\'s recent log.')),
    section('Recently opened', r.recent.length, r.recent.length ? pcTable(['Name', 'Opened', 'Still there', 'Target'], r.recent.map((x) => [x.name, day(x.opened), x.exists ? 'Yes' : 'Deleted', x.target])) : empty('None.')),
    section('Programs that ran', ran.length, r.prefetch === null && r.bam === null ? empty('Not available: the check wasn\'t run as administrator.') : ran.length ? pcTable(['Program', 'Record', 'Last run'], ran) : empty('None recorded.')),
    section('Running programs', r.processes.length, r.processes.length ? pcTable(['Name', 'Signature', 'Path'], r.processes.map((p) => [p.name, sig(p.signed, p.publisher), p.path || '—'])) : empty('Not listed.')),
    section('Drivers', r.drivers.length, r.drivers.length ? pcTable(['Name', 'Signature', 'Path'], r.drivers.map((d) => [d.name, sig(d.signed, d.publisher), d.path])) : empty('Not listed.')),
    r.notes.length ? el('p', { class: 'muted small pc-notes', text: r.notes.join(' ') }) : null,
  ];
  $('pc-view').replaceChildren(...parts.filter((x): x is HTMLElement => x !== null));
}

// ------------------------------------------------------- crash analyzer ---

let crashRep: CrashReport | null = null;
let crashLoading = false;
let crashShowAll = false;

const CRASH_KIND: Record<CrashKind, string> = {
  bluescreen: 'Blue screen',
  'sudden-restart': 'Restarted without warning',
  'forced-off': 'Turned off with the power button',
  'gpu-reset': 'Graphics driver reset',
  'hardware-error': 'Hardware error',
  disk: 'Drive error',
};

async function loadCrashes(refresh: boolean): Promise<void> {
  if (crashLoading || (crashRep && !refresh)) {
    if (crashRep) renderCrashes();
    return;
  }
  crashLoading = true;
  const b = $<HTMLButtonElement>('crash-refresh');
  b.disabled = true;
  b.textContent = 'Checking…';
  try {
    const r = await api.crashes.report(refresh);
    if (r.ok) {
      crashRep = r.data;
      renderCrashes();
    } else toast(r.error.message, 'error');
  } finally {
    crashLoading = false;
    b.disabled = false;
    b.textContent = 'Check again';
  }
}

function renderCrashes(): void {
  const r = crashRep;
  if (!r) return;
  const badge = $('crash-badge');
  const bad = r.counts.bluescreens + r.counts.suddenRestarts;
  badge.className = `badge ${r.verdict.level === 'ok' ? 'ok' : r.verdict.level === 'bad' ? 'bad' : 'warn'}`;
  badge.textContent = r.error ? 'Could not read' : bad ? `${bad} crash${bad === 1 ? '' : 'es'} in ${r.days} days` : `No crashes in ${r.days} days`;

  const parts: (HTMLElement | null)[] = [];
  if (r.dryRun) parts.push(el('p', { class: 'dry-note', text: 'Test mode: these are sample records, not your PC\'s.' }));
  parts.push(el('div', { class: `crash-verdict ${r.verdict.level}` }, el('strong', { text: r.verdict.title }), el('p', { text: r.verdict.detail })));

  const c = r.counts;
  const chip = (n: number, label: string, tone: string, hint: string) => el('div', { class: `crash-count ${n ? tone : 'zero'}`, title: hint }, el('b', { text: String(n) }), el('span', { text: label }));
  parts.push(
    el(
      'div',
      { class: 'crash-counts' },
      chip(c.bluescreens, 'Blue screens', 'bad', 'Windows stopped with a stop code (BSOD).'),
      chip(c.suddenRestarts, 'Restarted without warning', 'bad', 'The PC lost power or reset with no blue screen. Usually hardware: CPU, power supply or overheating.'),
      chip(c.forcedOff, 'Power button held', 'warn', 'Someone held the power button, usually because the PC froze.'),
      chip(c.gpuResets, 'Graphics driver resets', 'warn', 'The screen went black and came back: Windows reset the graphics driver.'),
      chip(c.hardwareErrors, 'Hardware errors', 'warn', 'Errors reported by the CPU, memory or PCIe devices (WHEA).'),
      chip(c.diskErrors, 'Drive errors', 'warn', 'Read or write errors from a drive or its controller.'),
      chip(c.appCrashes, 'App crashes', 'warn', 'Programs and games that closed because of an error.'),
      chip(c.cleanShutdowns, 'Normal shutdowns', 'ok', 'Shutdowns and restarts that went normally.'),
    ),
  );

  if (r.causes.length) {
    parts.push(
      el('h3', { class: 'crash-h', text: 'Most likely causes' }),
      el(
        'ol',
        { class: 'crash-causes' },
        ...r.causes.map((k, i) =>
          el(
            'li',
            { class: `crash-cause${i === 0 ? ' top' : ''}`, 'data-cause': k.cause },
            el('div', { class: 'cause-head' }, el('strong', { text: k.label }), i === 0 ? el('span', { class: 'badge accent', text: 'Start here' }) : null),
            el('p', { class: 'muted', text: k.why }),
            k.steps.length ? el('ul', { class: 'cause-steps' }, ...k.steps.map((s) => el('li', { text: s }))) : null,
          ),
        ),
      ),
    );
  }

  if (r.events.length) {
    const shown = crashShowAll ? r.events : r.events.slice(0, 8);
    parts.push(
      el('h3', { class: 'crash-h', text: 'What happened' }),
      el(
        'ul',
        { class: 'crash-timeline' },
        ...shown.map((e) =>
          el(
            'li',
            { class: `ev ${e.kind}` },
            el('span', { class: 'ev-dot', 'aria-hidden': 'true' }),
            el('div', { class: 'ev-body' }, el('div', { class: 'ev-top' }, el('strong', { text: e.title }), e.code ? el('code', { text: e.code }) : null, el('span', { class: 'ev-time', text: fmtTime(e.at), title: ago(e.at) })), el('span', { class: 'muted', text: e.detail })),
          ),
        ),
      ),
    );
    if (r.events.length > 8) {
      parts.push(button(crashShowAll ? 'Show fewer' : `Show all ${r.events.length}`, 'small ghost', () => {
        crashShowAll = !crashShowAll;
        renderCrashes();
      }));
    }
  }

  if (r.apps.length) {
    parts.push(
      el('h3', { class: 'crash-h', text: 'Apps and games that crash' }),
      el(
        'ul',
        { class: 'crash-apps' },
        ...r.apps.map((a) =>
          el(
            'li',
            {},
            el('div', { class: 'app-top' }, el('strong', { text: a.name }), el('span', { class: 'muted small', text: [a.crashes ? `${a.crashes} crash${a.crashes === 1 ? '' : 'es'}` : '', a.hangs ? `${a.hangs} freeze${a.hangs === 1 ? '' : 's'}` : '', `last ${ago(a.last)}`].filter(Boolean).join(' · ') })),
            a.modules.length
              ? el('div', { class: 'app-mods' }, ...a.modules.slice(0, 3).map((m) => el('span', { class: 'mod' }, el('code', { text: m.name }), m.hint ? ` ${m.hint}` : '', m.count > 1 ? el('span', { class: 'muted', text: ` ×${m.count}` }) : null)))
              : null,
          ),
        ),
      ),
    );
  }

  const d = r.dumps;
  const onOff = (v: boolean | null) => (v === null ? 'unknown' : v ? 'on' : 'off');
  parts.push(
    el(
      'p',
      { class: 'muted small crash-dumps' },
      `Crash dumps: ${onOff(d.enabled)}. Restart automatically after a blue screen: ${onOff(d.autoReboot)}.`,
      d.enabled === false ? ' Without crash dumps Windows cannot record which driver caused a blue screen; turn them on in System Properties → Advanced → Startup and Recovery.' : '',
      ` Checked ${ago(r.collectedAt)}.`,
    ),
  );
  if (r.error) parts.push(el('p', { class: 'muted small', text: `Details: ${r.error}` }));
  $('crash-body').replaceChildren(...parts.filter((p): p is HTMLElement => p !== null));
}

function wireCrashes(): void {
  $('crash-refresh').addEventListener('click', () => void loadCrashes(true));
  document.querySelectorAll<HTMLButtonElement>('[data-open-target]').forEach((b) =>
    b.addEventListener('click', async () => {
      const target = b.dataset.openTarget!;
      if (target === 'mdsched') {
        const ok = await openDialog('Test your memory', [el('p', { text: 'Windows Memory Diagnostic asks to restart the PC and checks your RAM before Windows starts (about 15–30 minutes). Save your work first. The result appears after you sign in again.' })], [
          { label: 'Open Memory Diagnostic', kind: 'primary', value: 'ok', id: 'dialog-ok' },
          { label: 'Cancel', value: 'cancel' },
        ]);
        if (ok !== 'ok') return;
      }
      await run(api.system.open(target));
    }),
  );
}

// -------------------------------------------------------- NVIDIA (global) ---

let nvSt: NvidiaState | null = null;
const nvDraft = new Map<NvKey, number | null>();

async function loadNvidia(): Promise<void> {
  const r = await api.graphics.state();
  if (!r.ok) {
    toast(r.error.message, 'error');
    return;
  }
  nvSt = r.data;
  nvDraft.clear();
  renderNvidia();
}

const valueOf = (list: NvValue[], k: NvKey): number | null => list.find((v) => v.key === k)?.value ?? null;

/** A select (plus a fps box for the frame cap) for one NVIDIA setting. `first` is the "not set here" choice. */
function nvControl(key: NvKey, current: number | null, first: string, idPrefix: string, onChange: (v: number | null) => void, disabled: boolean): HTMLElement {
  const def = NV_SETTINGS.find((s) => s.key === key)!;
  const sel = el('select', { id: `${idPrefix}-${key}`, 'aria-label': def.label });
  sel.append(el('option', { value: '', text: first }));
  if (def.kind === 'fps') {
    sel.append(el('option', { value: '0', text: 'Off' }), el('option', { value: 'custom', text: 'Cap at…' }));
    const num = el('input', { type: 'number', min: 20, max: 1000, step: 1, class: 'fps-input', 'aria-label': `${def.label} (fps)`, id: `${idPrefix}-${key}-fps` });
    num.value = current && current > 0 ? String(current) : '141';
    sel.value = current === null ? '' : current === 0 ? '0' : 'custom';
    num.hidden = sel.value !== 'custom';
    const emit = () => {
      num.hidden = sel.value !== 'custom';
      if (sel.value === '') onChange(null);
      else if (sel.value === '0') onChange(0);
      else {
        const n = Math.round(Number(num.value));
        onChange(Number.isFinite(n) ? clamp(n, 20, 1000) : 141);
      }
    };
    sel.addEventListener('change', emit);
    num.addEventListener('change', () => {
      num.value = String(clamp(Math.round(Number(num.value)) || 141, 20, 1000));
      emit();
    });
    sel.disabled = num.disabled = disabled;
    return el('div', { class: 'nv-ctl' }, sel, num);
  }
  for (const o of def.options) sel.append(el('option', { value: String(o.value >>> 0), text: o.label }));
  // A value we don't list (set by another tool) stays visible rather than being silently replaced.
  if (current !== null && !def.options.some((o) => o.value >>> 0 === current >>> 0)) sel.append(el('option', { value: String(current >>> 0), text: nvValueLabel(key, current) }));
  sel.value = current === null ? '' : String(current >>> 0);
  sel.addEventListener('change', () => onChange(sel.value === '' ? null : Number(sel.value)));
  sel.disabled = disabled;
  return el('div', { class: 'nv-ctl' }, sel);
}

// What each choice does, in plain words. Shown under the setting and updated as you pick.
const NV_CHOICE_HELP: Partial<Record<NvKey, Record<string, string>>> = {
  lowLatency: {
    '0': 'The driver may line up a few frames ahead. Can feel smoother, adds a little input lag.',
    '1': 'At most one frame waits for the graphics card. Less input lag when the card is the bottleneck.',
  },
  power: {
    '0': 'The card slows down whenever it can, to save power and heat.',
    '1': 'The card stays at full speed. Steadier frame times, a bit more power and heat.',
  },
  vsync: {
    [String(0x60925292)]: 'The game\'s own V-Sync option decides.',
    [String(0x08416747)]: 'Lowest input lag. The picture can tear when the frame rate and screen disagree.',
    [String(0x47814940)]: 'No tearing. Adds input lag above your refresh rate, so pair it with a frame cap (works best with G-SYNC).',
    [String(0x18888888)]: 'No tearing at very high frame rates, with less lag than On. Can stutter below your refresh rate.',
  },
  textureQuality: {
    [String(0xfffffff6 >>> 0)]: 'Sharpest textures. Costs a frame or two.',
    '0': 'The normal balance of sharpness and speed.',
    '10': 'Slightly softer textures for a few more fps.',
    '20': 'Softest textures, most fps. Hard to spot on modern cards.',
  },
  gsync: {
    '0': 'The screen follows the frame rate: no tearing and little lag, when your monitor supports G-SYNC or FreeSync.',
    '1': 'A normal fixed refresh for this game. Use it if the game flickers or stutters with G-SYNC.',
    '4': 'Fixed refresh, but G-SYNC stays available to other games.',
  },
  dlssPreset: {
    [String(0x00ffffff)]: 'Always the newest DLSS model the driver has. Turn on DLSS in the game\'s own settings.',
    '11': 'The transformer model: sharper and steadier in motion than the older ones.',
    '10': 'An earlier transformer model. Try it if K looks off in one game.',
    '5': 'The last CNN model: a little faster on older RTX cards.',
  },
  aniso: {
    '1': 'The game\'s textures get softer at an angle (fastest).',
    '16': 'Floors and walls stay sharp at any angle. Costs about 1 fps on modern cards.',
  },
  threaded: {
    '1': 'The driver spreads its work over more CPU cores. Helps most modern games.',
    '2': 'One driver thread. Only for old OpenGL games that stutter with it on.',
  },
  refresh: {
    '0': 'The game picks the refresh rate.',
    '1': 'Always runs at your monitor\'s highest refresh rate, even if the game asks for less.',
  },
};

/** One line saying what the current choice does. */
function nvChoiceText(key: NvKey, v: number | null, inherit: string): string {
  if (v === null) return ''; // the control already says what applies instead
  if (key === 'maxFps') return v === 0 ? 'No cap: the game runs as fast as it can.' : `Never above ${v} fps. Steadier frame times and less heat; a cap 3 below your refresh rate suits G-SYNC.`;
  return NV_CHOICE_HELP[key]?.[String(v >>> 0)] ?? `${nvValueLabel(key, v)} (set by another tool).`;
}

const nvShort = (key: NvKey, v: number | null, inherit: string) => (v === null ? inherit : nvValueLabel(key, v));

const NV_GROUPS: [string, NvKey[]][] = [
  ['Frame rate and input lag', ['maxFps', 'lowLatency', 'vsync', 'gsync', 'refresh']],
  ['Performance', ['power', 'threaded']],
  ['DLSS', ['dlssPreset']],
  ['Picture', ['textureQuality', 'aniso', 'anisoOpt', 'negLod', 'fxaa']],
];

interface PendingChange {
  label: string;
  from: string;
  to: string;
}

/** "Your changes": everything you've adjusted, shown before anything is applied. */
function changeList(id: string): { el: HTMLElement; set(list: PendingChange[]): void } {
  const box = el('section', { class: 'changes', id, 'aria-live': 'polite' });
  return {
    el: box,
    set(list) {
      box.classList.toggle('has', list.length > 0);
      box.replaceChildren(
        el('strong', { text: list.length ? `Your changes (${list.length})` : 'Your changes' }),
        list.length
          ? el('ul', {}, ...list.map((c) => el('li', {}, el('span', { class: 'chg-label', text: c.label }), el('span', { class: 'chg-from', text: c.from }), el('span', { class: 'chg-arrow', 'aria-hidden': 'true', text: '→' }), el('span', { class: 'chg-to', text: c.to }))))
          : el('p', { class: 'muted small', text: 'Nothing yet. Anything you adjust shows up here, and nothing changes on your PC until you press Apply.' }),
      );
    },
  };
}

/** A setting row: name, what it is, what the current choice does, and the control. */
function nvSettingRow(key: NvKey, shown: number | null, original: number | null, inherit: string, idPrefix: string, disabled: boolean, onChange: (v: number | null) => void, badge: HTMLElement | null = null): HTMLElement {
  const def = nvDef(key);
  const choice = el('span', { class: 'nv-choice', text: nvChoiceText(key, shown, inherit) });
  const tag = el('span', { class: 'chg-tag', text: 'Changed' });
  const row = el('div', { class: `nv-row${shown !== original ? ' changed' : ''}`, 'data-nv': key });
  const ctl = nvControl(key, shown, inherit, idPrefix, (v) => {
    choice.textContent = nvChoiceText(key, v, inherit);
    row.classList.toggle('changed', v !== original);
    onChange(v);
  }, disabled);
  row.append(el('div', { class: 'nv-label' }, el('strong', { text: def.label }, badge, tag), el('span', { class: 'nv-help', text: def.help }), choice), ctl);
  return row;
}

function nvGrouped(rows: Map<NvKey, HTMLElement>): HTMLElement[] {
  return NV_GROUPS.map(([title, keys]) => el('section', { class: 'nv-group' }, el('h3', { text: title }), ...keys.map((k) => rows.get(k)!).filter(Boolean)));
}

function setApplyLabel(btn: HTMLElement | null, n: number): void {
  if (btn) btn.textContent = n ? `Apply ${n} change${n === 1 ? '' : 's'}` : 'Apply';
}
function renderNvidia(): void {
  const s = nvSt;
  if (!s) return;
  const badge = $('nv-badge');
  const apply = $<HTMLButtonElement>('nv-apply');
  const allow = sysSnap?.allowChanges ?? snap?.settings.allowSystemChanges ?? false;
  if (!s.available) {
    badge.className = 'badge';
    badge.textContent = 'Not available';
    apply.hidden = true;
    $('nv-body').replaceChildren(el('p', { class: 'muted', text: s.reason ?? 'No NVIDIA graphics driver was found on this PC.' }));
    return;
  }
  apply.hidden = false;
  badge.className = 'badge ok';
  badge.textContent = s.dryRun ? 'Test mode' : 'NVIDIA driver found';
  const changes = changeList('nv-changes');
  const update = () => {
    changes.set([...nvDraft].map(([k, v]) => ({ label: nvDef(k).label, from: nvShort(k, valueOf(s.global, k), 'Driver default'), to: nvShort(k, v, 'Driver default') })));
    apply.disabled = !allow || nvDraft.size === 0;
    setApplyLabel(apply, nvDraft.size);
  };
  const rows = new Map<NvKey, HTMLElement>();
  for (const def of NV_SETTINGS) {
    const cur = valueOf(s.global, def.key);
    const shown = nvDraft.has(def.key) ? nvDraft.get(def.key)! : cur;
    rows.set(def.key, nvSettingRow(def.key, shown, cur, 'Driver default', 'nv', !allow, (v) => {
      if (v === cur) nvDraft.delete(def.key);
      else nvDraft.set(def.key, v);
      update();
    }));
  }
  $('nv-body').replaceChildren(...(allow ? [] : [el('p', { class: 'muted small', text: 'Turn on "Allow Deism Studio to make changes to this PC" above to change these.' })]), ...nvGrouped(rows), changes.el);
  update();
}
function wireNvidia(): void {
  $('nv-apply').addEventListener('click', async () => {
    if (!nvDraft.size) return;
    const change: NvChange = Object.fromEntries(nvDraft);
    const b = $<HTMLButtonElement>('nv-apply');
    b.disabled = true;
    b.textContent = 'Applying…';
    const r = await run(api.graphics.applyGlobal(change), `NVIDIA settings saved${nvSt?.dryRun ? ' (test mode: simulated)' : ''}`);
    setApplyLabel(b, 0);
    if (r) {
      nvSt = r;
      nvDraft.clear();
    }
    renderNvidia();
  });
}

// --------------------------------------------------- per-game graphics ---

const CPU_OPTIONS: [string, string][] = [['', 'Normal (Windows default)'], ['above', 'Above normal'], ['high', 'High']];

const PLAN_OPTIONS: [GameProfile['powerPlan'], string][] = [['unchanged', 'Leave as it is'], ['high', 'High performance'], ['balanced', 'Balanced']];

/** The game's own settings, read from its settings file, with advice for this PC. */
function inGameSection(lib: GameLibraryView): HTMLElement | null {
  const g = lib.inGame;
  if (!g) {
    if (!lib.connected || !lib.game) return null;
    return el('section', { class: 'ingame', id: 'nvg-ingame' }, el('strong', { text: 'Your in-game settings' }), el('p', { class: 'muted small', text: `${lib.game.name}'s settings file wasn't found on this PC. Start the game once and change any setting, then open this again.` }));
  }
  const rows = g.items.map((it) =>
    el(
      'li',
      { class: `ingame-item ${it.level}` },
      el('span', { class: 'ingame-label', text: it.label }),
      el('span', { class: 'ingame-value', text: it.value }),
      it.advice ? el('span', { class: 'ingame-advice small', text: it.advice }) : null,
    ),
  );
  const tips = g.items.filter((i) => i.level !== 'ok').length;
  return el(
    'section',
    { class: 'ingame', id: 'nvg-ingame' },
    el('div', { class: 'nv-label' }, el('strong', { text: 'Your in-game settings' }), el('span', { class: 'muted small', text: `Read from ${g.game}'s settings file${g.modifiedAt ? ` (last changed ${new Date(g.modifiedAt).toLocaleDateString()})` : ''}. Deism Studio only reads it; change these in the game. ${tips ? `${tips} suggestion${tips === 1 ? '' : 's'} for your PC.` : 'Everything looks right for your PC.'}` })),
    el('ul', { class: 'ingame-list' }, ...rows),
  );
}

function setupChips(lib: GameLibraryView, active: string | null, dlg: HTMLDialogElement): HTMLElement {
  const TAGLINE: Record<string, string> = { recommended: 'Worked out for this PC', competitive: 'Lowest input lag', smooth: 'Even, capped frame rate', quality: 'Sharpest picture' };
  const chip = (s: ResolvedSetup, extra = '') => {
    const b = el('button', { type: 'button', class: `setup-chip${active === s.id ? ' on' : ''}${extra}`, 'data-setup': s.id, title: s.summary }, el('strong', { text: s.name }), TAGLINE[s.id] ? el('span', { class: 'setup-tag', text: TAGLINE[s.id] }) : null);
    b.addEventListener('click', () => dlg.close(`setup:${s.id}`));
    return b;
  };
  return el(
    'section',
    { class: 'setups', id: 'nvg-setups' },
    el('div', { class: 'nv-label' }, el('strong', { text: 'Setups' }), el('span', { class: 'muted small', text: `Ready-made settings${lib.game ? ` for ${lib.game.name}` : ''}. Pick one to fill in everything below, check it, then press Apply.` })),
    el('div', { class: 'setup-chips' }, chip(lib.recommended, ' rec'), ...lib.setups.map((s) => chip(s))),
  );
}

type GsTab = 'graphics' | 'colour' | 'screen' | 'performance' | 'stats' | 'sound' | 'profile' | 'ingame';

/** Profile fields edited in the Settings dialog, kept when a setup is picked (the dialog reopens). */
interface GsDraft {
  name: string;
  exes: string;
  enabled: boolean;
  eqPresetId: string | null;
  rgb: { enabled: boolean; color: string };
}

/** Footer summary of what you've changed: "3 changes", opens to the full list. Nothing applies until Apply. */
function changeSummary(id: string): { el: HTMLElement; set(list: (PendingChange & { tab?: GsTab })[]): void } {
  const box = el('details', { class: 'changes-pop', id });
  const sum = el('summary', {});
  const body = el('div', { class: 'changes-list' });
  box.append(sum, body);
  return {
    el: box,
    set(list) {
      box.classList.toggle('has', list.length > 0);
      sum.textContent = list.length ? `${list.length} change${list.length === 1 ? '' : 's'}` : 'No changes yet';
      if (!list.length) box.open = false;
      body.replaceChildren(
        el('strong', { text: 'Your changes' }),
        list.length
          ? el('ul', {}, ...list.map((c) => el('li', {}, el('span', { class: 'chg-label', text: c.label }), el('span', { class: 'chg-from', text: c.from }), el('span', { class: 'chg-arrow', 'aria-hidden': 'true', text: '→' }), el('span', { class: 'chg-to', text: c.to }))))
          : el('p', { class: 'muted small', text: 'Anything you adjust shows up here. Nothing changes on your PC until you press Apply.' }),
      );
    },
  };
}

/**
 * One place for everything about a game: a ready-made setup at the top, then tabs for
 * graphics, colour, performance, sound & lighting, the profile itself and the game's own settings.
 * Nothing changes until Apply; if changing this PC isn't allowed yet, Apply is the consent.
 */
async function openGameSettings(p: GameProfile, opts: { preset?: ResolvedSetup; tab?: GsTab; draft?: GsDraft } = {}): Promise<void> {
  const { preset } = opts;
  const [r, libR, modesR] = await Promise.all([p.exes.length ? api.graphics.game(p.id) : Promise.resolve(null), p.exes.length ? api.games.library(p.id) : Promise.resolve(null), api.games.screenModes()]);
  // A second click while this was loading: the dialog is already up, don't restyle or append to it.
  if (dialogBusy()) return;
  if (r && !r.ok) toast(r.error.message, 'error');
  const v = r && r.ok ? r.data : null;
  const lib = libR && libR.ok ? libR.data : null;
  const allow = sysSnap?.allowChanges ?? snap?.settings.allowSystemChanges ?? false;
  const draft = new Map<NvKey, number | null>();
  const savedCpu: CpuPriority = v?.cpuPriority ?? null;
  let cpu: CpuPriority = preset ? preset.cpu : savedCpu;
  let plan: GameProfile['powerPlan'] = preset ? preset.powerPlan : p.powerPlan;
  const d: GsDraft = opts.draft ?? { name: p.name, exes: p.exes.join(', '), enabled: p.enabled, eqPresetId: p.eqPresetId, rgb: { ...p.rgb } };
  const dlg = $<HTMLDialogElement>('dialog');
  const changes = changeSummary('nvg-changes');
  let refresh = () => {};

  // --- header: picture, what this is, and notes
  const body: HTMLElement[] = [];
  body.push(
    el(
      'div',
      { class: 'gs-head' },
      artBox({ profileId: p.id, steamAppId: p.steamAppId, name: p.name }, 'gs-pic'),
      el(
        'div',
        { class: 'gs-head-text' },
        el('span', { class: 'muted small', text: p.exes.length ? `Starts when ${p.exes.join(', ')} runs` : 'No program set yet' }),
        el('span', { class: 'small', text: p.exes.length ? 'Pick a setup, adjust anything below, then press Apply. Settings stay in place every time you play, even with Deism Studio closed.' : 'Add the game\'s program name under Profile so these settings know when to switch on.' }),
      ),
    ),
  );
  const notes: string[] = [];
  if (v?.dryRun) notes.push('Test mode: changes are simulated.');
  if (!allow) notes.push('Applying also turns on "Allow changes to this PC" (System page), which these settings need.');
  if (notes.length) body.push(el('p', { class: 'gs-note small', text: notes.join(' ') }));
  if (lib) body.push(setupChips(lib, preset?.id ?? null, dlg));
  if (preset) {
    body.push(
      el(
        'div',
        { class: 'setup-note', id: 'nvg-preset' },
        el('strong', { text: `${preset.name} is filled in below. Nothing changes until you press Apply.` }),
        ...(preset.reasons.length ? [el('ul', { class: 'setup-reasons' }, ...preset.reasons.map((x) => el('li', { text: x })))] : [el('p', { class: 'muted small', text: preset.summary })]),
      ),
    );
  }

  // --- Graphics (NVIDIA, for this game only)
  const gfx = el('div', { class: 'gs-pane-inner' });
  const n = v?.nvidia ?? null;
  if (!v) {
    gfx.append(el('p', { class: 'muted', text: p.exes.length ? 'Graphics settings could not be read for this game.' : 'Add the game\'s program name under Profile first.' }));
  } else if (n && n.available) {
    gfx.append(el('div', { class: 'nv-prof' }, el('span', { class: 'muted small', text: 'NVIDIA profile' }), el('strong', { text: n.profileName ?? 'None yet — one is created when you apply' })));
    const rows = new Map<NvKey, HTMLElement>();
    for (const def of NV_SETTINGS) {
      const here = n.values.find((x) => x.key === def.key);
      const cur = here?.value ?? null;
      // A setup's "use global" leaves values NVIDIA ships for the game alone; it only clears ones set here before.
      const shown = preset && (preset.nvidia[def.key] !== null || !here?.nvidiaDefault) ? preset.nvidia[def.key] : cur;
      if (shown !== cur) draft.set(def.key, shown);
      const g = valueOf(n.global, def.key);
      const badge = here?.nvidiaDefault ? el('span', { class: 'badge', text: 'Set by NVIDIA', title: 'NVIDIA\'s driver ships this value for the game. Choosing "Use global setting" removes it.' }) : null;
      rows.set(def.key, nvSettingRow(def.key, shown, cur, `Use global setting (${g === null ? 'driver default' : nvValueLabel(def.key, g)})`, 'nvg', false, (val) => {
        if (val === cur) draft.delete(def.key);
        else draft.set(def.key, val);
        refresh();
      }, badge));
    }
    gfx.append(el('div', { class: 'nv-grid in-dialog' }, ...nvGrouped(rows)));
  } else {
    gfx.append(el('p', { class: 'muted', text: `NVIDIA settings: ${n?.reason ?? 'not available on this PC'}.` }));
  }

  // --- Colour, like the NVIDIA Control Panel's "Adjust desktop color settings", but only while this game runs.
  const color: DisplayColor = preset?.color
    ? { ...preset.color }
    : { brightness: p.display.brightness, contrast: p.display.contrast, gamma: p.display.gamma, temperature: p.display.temperature, vibrance: p.display.vibrance, hue: p.display.hue };
  const colorOn = el('input', { type: 'checkbox', role: 'switch', class: 'switch', id: 'nvg-color-on', 'aria-label': `Use these colours while ${p.name} runs` });
  colorOn.checked = preset ? preset.color !== null : p.display.enabled;
  const nvColor = sysSnap?.vibranceSupported ?? Boolean(n?.available);
  const colourPane = el(
    'section',
    { class: 'nv-color' },
    el('div', { class: 'nv-color-head' }, el('div', { class: 'nv-label' }, el('strong', { text: 'Colour while playing' }), el('span', { class: 'muted small', text: `Applied to every screen when ${p.name} starts and put back the moment it closes.${nvColor ? ' Digital vibrance and hue are NVIDIA settings.' : ''}` })), colorOn),
    el('div', { class: 'color-controls' }, ...colorSliders(color, nvColor, false, () => {
      colorOn.checked = true;
      refresh();
    })),
  );
  colorOn.addEventListener('change', () => refresh());

  // --- Resolution while playing (stretched resolution), on the main screen
  const sm: ScreenModes | null = modesR.ok ? modesR.data : null;
  const modes = sm?.modes ?? [];
  const offered = (w: number, h: number) => modes.some((m) => m.width === w && m.height === h);
  const res: ProfileResolution = { ...p.resolution };
  if (!res.enabled && !offered(res.width, res.height)) {
    // Not set up yet and 1440×1080 isn't offered: start from the 4:3 mode closest to the screen's height.
    const h = sm?.current?.height ?? 1080;
    const fourThree = modes.filter((m) => aspectLabel(m.width, m.height) === '4:3').sort((a, b) => Math.abs(a.height - h) - Math.abs(b.height - h))[0];
    if (fourThree) Object.assign(res, { width: fourThree.width, height: fourThree.height });
  }
  const resOn = el('input', { type: 'checkbox', role: 'switch', class: 'switch', id: 'nvg-res-on', 'aria-label': `Change the resolution while ${p.name} runs` });
  resOn.checked = res.enabled;
  const resSel = el('select', { id: 'nvg-res', 'aria-label': 'Resolution while playing' });
  const modeText = (w: number, h: number, hz: number | null, now: boolean) => `${w} × ${h} (${aspectLabel(w, h)})${hz ? ` · up to ${hz} Hz` : ''}${now ? ' · your screen now' : ''}`;
  for (const m of modes) resSel.append(el('option', { value: `${m.width}x${m.height}`, text: modeText(m.width, m.height, m.maxHz, sm?.current?.width === m.width && sm?.current?.height === m.height) }));
  // A saved resolution this screen doesn't list stays visible, marked.
  if (!offered(res.width, res.height)) resSel.prepend(el('option', { value: `${res.width}x${res.height}`, text: `${modeText(res.width, res.height, null, false)} · not offered by this screen` }));
  resSel.value = `${res.width}x${res.height}`;
  const resStretch = el('input', { type: 'checkbox', role: 'switch', class: 'switch', id: 'nvg-res-stretch', 'aria-label': 'Stretch to fill the screen' });
  resStretch.checked = res.stretch;
  const resNote = el('p', { class: 'gs-note small', id: 'nvg-res-note' });
  const showResNote = () => {
    resNote.textContent = offered(res.width, res.height)
      ? ''
      : `${sm?.display ?? 'Your screen'} doesn't offer ${res.width} × ${res.height}. Add it as a custom resolution in NVIDIA Control Panel (Change resolution → Customize) or AMD Software (Display → Custom Resolutions), then open this again.`;
    resNote.hidden = !resNote.textContent;
  };
  const updRes = () => {
    const [w, h] = resSel.value.split('x').map(Number);
    res.width = w!;
    res.height = h!;
    res.enabled = resOn.checked;
    res.stretch = resStretch.checked;
    showResNote();
    refresh();
  };
  resSel.addEventListener('change', () => {
    resOn.checked = true;
    updRes();
  });
  resOn.addEventListener('change', updRes);
  resStretch.addEventListener('change', updRes);
  showResNote();
  const resPane = el(
    'section',
    { class: 'nv-res' },
    el(
      'div',
      { class: 'nv-color-head' },
      el('div', { class: 'nv-label' }, el('strong', { text: 'Resolution while playing' }), el('span', { class: 'muted small', text: `${sm?.display ?? 'Your main screen'} switches to this when ${p.name} starts and goes back the moment it closes. Restarting the PC always puts it back too.` })),
      resOn,
    ),
    modes.length
      ? el('div', { class: 'nv-row' }, el('div', { class: 'nv-label' }, el('strong', { text: 'Resolution' }), el('span', { class: 'nv-help', text: 'Only resolutions your screen offers. It runs at the highest refresh rate available at that resolution.' })), el('div', { class: 'nv-ctl' }, resSel))
      : el('p', { class: 'muted', text: "Your screen's resolutions couldn't be read." }),
    el('label', { class: 'switch-row' }, resStretch, 'Stretch to fill the screen (no black bars)'),
    resNote,
    el('p', { class: 'muted small', text: 'In the game, pick Borderless (or Windowed fullscreen) so it uses this resolution, or Fullscreen at the same resolution. Still black bars? Set scaling to Full-screen with "Perform scaling on: GPU" in NVIDIA Control Panel (Adjust desktop size and position), or turn on GPU Scaling with Full panel in AMD Software.' }),
  );

  // --- Performance: CPU priority and power plan
  const cpuSel = el('select', { id: 'nvg-cpu', 'aria-label': 'CPU priority' });
  for (const [val, label] of CPU_OPTIONS) cpuSel.append(el('option', { value: val, text: label }));
  cpuSel.value = cpu ?? '';
  cpuSel.disabled = !v;
  cpuSel.addEventListener('change', () => {
    cpu = cpuSel.value === '' ? null : (cpuSel.value as CpuPriority);
    refresh();
  });
  const planSel = el('select', { id: 'nvg-plan', 'aria-label': 'Power plan while playing' });
  for (const [val, label] of PLAN_OPTIONS) planSel.append(el('option', { value: val, text: label }));
  planSel.value = plan;
  planSel.addEventListener('change', () => {
    plan = planSel.value as GameProfile['powerPlan'];
    refresh();
  });
  const perfPane = el(
    'div',
    { class: 'gs-pane-inner' },
    el(
      'div',
      { class: 'nv-row' },
      el('div', { class: 'nv-label' }, el('strong', { text: 'CPU priority' }), el('span', { class: 'nv-help', text: 'How much CPU time Windows gives the game compared with background apps. High helps when the CPU is busy (streaming, many tabs). Set by Windows each time the game starts; asks for administrator permission once.' })),
      el('div', { class: 'nv-ctl' }, cpuSel),
    ),
    el(
      'div',
      { class: 'nv-row' },
      el('div', { class: 'nv-label' }, el('strong', { text: 'Power plan while playing' }), el('span', { class: 'nv-help', text: 'High performance stops Windows from slowing the CPU down between frames. Switched when the game starts and put back when it closes.' })),
      el('div', { class: 'nv-ctl' }, planSel),
    ),
  );

  // --- Sound & lighting
  const eqSel = el('select', { id: 'gs-eq', 'aria-label': 'EQ preset' }, el('option', { value: '', text: "Don't change" }), ...(snap?.presets ?? []).map((x) => el('option', { value: x.id, text: x.name })));
  eqSel.value = d.eqPresetId ?? '';
  eqSel.addEventListener('change', () => {
    d.eqPresetId = eqSel.value || null;
    refresh();
  });
  const rgbOn = el('input', { type: 'checkbox', role: 'switch', class: 'switch', id: 'gs-rgb-on', 'aria-label': 'Set RGB colour while playing' });
  rgbOn.checked = d.rgb.enabled;
  const rgbColor = el('input', { type: 'color', id: 'gs-rgb', 'aria-label': 'RGB colour' });
  rgbColor.value = d.rgb.color;
  rgbOn.addEventListener('change', () => {
    d.rgb.enabled = rgbOn.checked;
    refresh();
  });
  rgbColor.addEventListener('input', () => {
    d.rgb.color = rgbColor.value;
    rgbOn.checked = d.rgb.enabled = true;
    refresh();
  });
  const soundPane = el(
    'div',
    { class: 'gs-pane-inner' },
    el('div', { class: 'nv-row' }, el('div', { class: 'nv-label' }, el('strong', { text: 'EQ preset' }), el('span', { class: 'nv-help', text: 'Switched on when the game starts, and your normal EQ comes back when it closes.' })), el('div', { class: 'nv-ctl' }, eqSel)),
    el(
      'div',
      { class: 'nv-row' },
      el('div', { class: 'nv-label' }, el('strong', { text: 'RGB lighting' }), el('span', { class: 'nv-help', text: 'Sets every OpenRGB device to one colour while you play. Needs OpenRGB running with its SDK server on.' })),
      el('div', { class: 'nv-ctl gs-rgb' }, rgbColor, rgbOn),
    ),
  );

  // --- Profile: name, programs, picture, on/off
  const nameIn = el('input', { type: 'text', maxlength: 40, id: 'gs-name', 'aria-label': 'Profile name' });
  nameIn.value = d.name;
  nameIn.addEventListener('input', () => {
    d.name = nameIn.value;
    refresh();
  });
  const exesIn = el('input', { type: 'text', id: 'gs-exes', placeholder: 'Game.exe, Game-Win64-Shipping.exe', 'aria-label': 'Programs that switch this profile on' });
  exesIn.value = d.exes;
  exesIn.addEventListener('input', () => {
    d.exes = exesIn.value;
    refresh();
  });
  const enabledIn = el('input', { type: 'checkbox', role: 'switch', class: 'switch', id: 'gs-enabled', 'aria-label': 'Profile on' });
  enabledIn.checked = d.enabled;
  enabledIn.addEventListener('change', () => {
    d.enabled = enabledIn.checked;
    refresh();
  });
  const pic = artBox({ profileId: p.id, steamAppId: p.steamAppId, name: p.name }, 'thumb');
  const changePic = button('Change picture…', 'small', async () => {
    const url = await run(api.games.pickArt(p.id));
    if (!url) return;
    artCache.clear();
    backdropShown = ''; // the greeting backdrop shows the new picture next time
    for (const box of document.querySelectorAll<HTMLElement>('#dialog .gs-pic, #dialog .pic-row .game-art')) {
      box.querySelector('img')?.remove();
      box.classList.remove('logo-art', 'fit-whole', 'has-art');
      box.append(el('img', { src: url, alt: '', draggable: 'false' }));
      box.classList.add('has-art', 'fit-whole');
    }
    renderGames();
  });
  const profilePane = el(
    'div',
    { class: 'gs-pane-inner gs-form' },
    el('label', { class: 'field' }, 'Name', nameIn),
    el('label', { class: 'field' }, 'Switches on when any of these programs runs (comma-separated)', exesIn),
    el('div', { class: 'field pic-row' }, pic, el('div', {}, el('strong', { text: 'Picture' }), el('span', { class: 'muted small', text: p.steamAppId ? 'From Steam. You can use your own instead.' : "From Steam or Epic when the game is there, otherwise the game's own logo. You can use your own instead." })), changePic),
    el('label', { class: 'switch-row' }, enabledIn, 'Profile on (switches automatically when the game starts)'),
  );

  // --- the game's own settings, read from its settings file
  const ig = lib ? inGameSection(lib) : null;

  // --- tabs
  const TABS: [GsTab, string, HTMLElement | null][] = [
    ['graphics', 'Graphics', gfx],
    ['colour', 'Colour', colourPane],
    ['screen', 'Resolution', resPane],
    ['performance', 'CPU & power', perfPane],
    ['stats', 'FPS & stats', perfPaneFor(p)],
    ['sound', 'Sound & lighting', soundPane],
    ['profile', 'Profile', profilePane],
    ['ingame', 'In-game', ig],
  ];
  let tab: GsTab = opts.tab ?? (p.exes.length ? 'graphics' : 'profile');
  const tabBtns = new Map<GsTab, HTMLButtonElement>();
  const panes = new Map<GsTab, HTMLElement>();
  const tabBar = el('div', { class: 'gs-tabs', role: 'tablist', 'aria-label': `${p.name} settings` });
  const show = (t: GsTab) => {
    tab = t;
    for (const [k, b] of tabBtns) {
      b.setAttribute('aria-selected', String(k === t));
      b.tabIndex = k === t ? 0 : -1;
      panes.get(k)!.hidden = k !== t;
    }
  };
  for (const [k, label, content] of TABS) {
    if (!content) continue;
    const b = el('button', { type: 'button', role: 'tab', class: 'gs-tab', id: `gs-tab-${k}`, 'aria-controls': `gs-pane-${k}`, 'data-tab': k }, el('span', { text: label }), el('span', { class: 'gs-count', 'aria-hidden': 'true' }));
    b.addEventListener('click', () => show(k));
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const keys = [...tabBtns.keys()];
      const next = keys[(keys.indexOf(k) + (e.key === 'ArrowRight' ? 1 : keys.length - 1)) % keys.length]!;
      show(next);
      tabBtns.get(next)!.focus();
    });
    tabBtns.set(k, b);
    tabBar.append(b);
    panes.set(k, el('section', { class: 'gs-pane', role: 'tabpanel', id: `gs-pane-${k}`, 'aria-labelledby': `gs-tab-${k}` }, content));
  }
  if (!tabBtns.has(tab)) tab = 'graphics';
  body.push(tabBar, ...panes.values());
  show(tab);

  const label = (o: [string | null, string][], val: string | null) => o.find(([k]) => (k ?? '') === (val ?? ''))?.[1] ?? String(val);
  const exeList = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
  const presetLabel = (id: string | null) => (id ? presetName(id) : "Don't change");
  const resText = (x: ProfileResolution) => (x.enabled ? `${x.width} × ${x.height}${x.stretch ? ', stretched' : ''}` : 'Off');
  refresh = () => {
    const list: (PendingChange & { tab: GsTab })[] = [];
    for (const [k, val] of draft) {
      const g = valueOf(n!.global, k);
      const inherit = `Global (${g === null ? 'driver default' : nvValueLabel(k, g)})`;
      list.push({ tab: 'graphics', label: nvDef(k).label, from: nvShort(k, n!.values.find((x) => x.key === k)?.value ?? null, inherit), to: nvShort(k, val, inherit) });
    }
    if (colorOn.checked !== p.display.enabled) list.push({ tab: 'colour', label: 'Colour while playing', from: p.display.enabled ? 'On' : 'Off', to: colorOn.checked ? 'On' : 'Off' });
    if (colorOn.checked) {
      for (const f of COLOR_FIELDS) if (color[f.key] !== p.display[f.key]) list.push({ tab: 'colour', label: f.label, from: f.fmt(p.display[f.key]), to: f.fmt(color[f.key]) });
      if (color.vibrance !== p.display.vibrance) list.push({ tab: 'colour', label: 'Digital vibrance', from: p.display.vibrance === null ? 'Unchanged' : `${p.display.vibrance}%`, to: color.vibrance === null ? 'Unchanged' : `${color.vibrance}%` });
      if (color.hue !== p.display.hue) list.push({ tab: 'colour', label: 'Hue', from: `${p.display.hue ?? 0}°`, to: `${color.hue ?? 0}°` });
    }
    if (cpu !== savedCpu) list.push({ tab: 'performance', label: 'CPU priority', from: label(CPU_OPTIONS, savedCpu), to: label(CPU_OPTIONS, cpu) });
    if (resText(res) !== resText(p.resolution)) list.push({ tab: 'screen', label: 'Resolution while playing', from: resText(p.resolution), to: resText(res) });
    if (plan !== p.powerPlan) list.push({ tab: 'performance', label: 'Power plan while playing', from: label(PLAN_OPTIONS, p.powerPlan), to: label(PLAN_OPTIONS, plan) });
    if (d.eqPresetId !== p.eqPresetId) list.push({ tab: 'sound', label: 'EQ preset', from: presetLabel(p.eqPresetId), to: presetLabel(d.eqPresetId) });
    if (d.rgb.enabled !== p.rgb.enabled || (d.rgb.enabled && d.rgb.color !== p.rgb.color)) list.push({ tab: 'sound', label: 'RGB lighting', from: p.rgb.enabled ? p.rgb.color : 'Off', to: d.rgb.enabled ? d.rgb.color : 'Off' });
    if (d.name.trim() !== p.name) list.push({ tab: 'profile', label: 'Name', from: p.name, to: d.name.trim() || '(empty)' });
    if (exeList(d.exes).join(', ') !== p.exes.join(', ')) list.push({ tab: 'profile', label: 'Programs', from: p.exes.join(', ') || 'None', to: exeList(d.exes).join(', ') || 'None' });
    if (d.enabled !== p.enabled) list.push({ tab: 'profile', label: 'Profile on', from: p.enabled ? 'On' : 'Off', to: d.enabled ? 'On' : 'Off' });
    changes.set(list);
    for (const [k, b] of tabBtns) {
      const c = list.filter((x) => x.tab === k).length;
      b.querySelector('.gs-count')!.textContent = c ? String(c) : '';
    }
    setApplyLabel(document.getElementById('dialog-ok'), list.length);
  };

  dlg.classList.add('nv-dialog', 'gs-dialog');
  const opened = openDialog(
    `${p.name} settings`,
    body,
    [
      { label: 'Apply', kind: 'primary', value: 'apply', id: 'dialog-ok' },
      ...(p.exes.length ? [{ label: 'Share…', value: 'share', id: 'nvg-share' }, { label: 'Restore defaults', value: 'reset', id: 'nvg-reset' }] : []),
      { label: 'Cancel', value: 'cancel' },
    ],
  );
  // The changes summary sits in the footer, left of the buttons, always in view.
  $('dialog-actions').prepend(changes.el);
  refresh();
  const choice = await opened;
  perfPaneRefresh = null;
  dlg.classList.remove('nv-dialog', 'gs-dialog');
  if (choice.startsWith('setup:') && lib) {
    const id = choice.slice(6);
    const s = id === 'recommended' ? lib.recommended : lib.setups.find((x) => x.id === id);
    if (s) void openGameSettings(p, { preset: s, tab: tab === 'profile' || tab === 'sound' || tab === 'ingame' || tab === 'stats' ? 'graphics' : tab, draft: d });
    return;
  }
  if (choice === 'share') {
    void shareGame(p);
    return;
  }
  if (choice !== 'apply' && choice !== 'reset') return;
  const reset = choice === 'reset';
  const req: { id: string; nvidia: NvChange; cpu?: CpuPriority } = { id: p.id, nvidia: {} };
  if (reset) {
    if (n?.available) for (const x of n.values) if (x.value !== null) req.nvidia[x.key] = null;
    if (savedCpu !== null) req.cpu = null;
  } else {
    req.nvidia = Object.fromEntries(draft);
    if (cpu !== savedCpu) req.cpu = cpu;
  }
  const display: GameProfile['display'] = reset ? { enabled: false, ...NEUTRAL_COLOR } : { enabled: colorOn.checked, ...color };
  const powerPlan: GameProfile['powerPlan'] = reset ? 'unchanged' : plan;
  const resolution: ProfileResolution = reset ? { ...p.resolution, enabled: false } : { ...res };
  const resChanged = resText(resolution) !== resText(p.resolution);
  // "Restore defaults" is about graphics; the profile's name, programs, EQ and RGB stay as saved.
  const fields = reset ? { name: p.name, exes: p.exes, enabled: p.enabled, eqPresetId: p.eqPresetId, rgb: p.rgb } : { name: d.name.trim() || p.name, exes: exeList(d.exes), enabled: d.enabled, eqPresetId: d.eqPresetId, rgb: { ...d.rgb } };
  const colorKeys = ['enabled', 'brightness', 'contrast', 'gamma', 'temperature', 'vibrance', 'hue'] as const;
  const colorChanged = colorKeys.some((k) => display[k] !== p.display[k]) || powerPlan !== p.powerPlan;
  const rgbChanged = fields.rgb.enabled !== p.rgb.enabled || fields.rgb.color !== p.rgb.color;
  const profileChanged = colorChanged || rgbChanged || resChanged || fields.name !== p.name || fields.exes.join(',') !== p.exes.join(',') || fields.enabled !== p.enabled || fields.eqPresetId !== p.eqPresetId;
  const nvChanged = Object.keys(req.nvidia).length > 0 || 'cpu' in req;
  if (!nvChanged && !profileChanged) {
    toast('Nothing to change.', 'info', 2500);
    return;
  }
  // Pressing Apply is the consent to change this PC when the change needs it.
  const needsPc = nvChanged || (colorChanged && (display.enabled || powerPlan !== 'unchanged' || p.display.enabled || p.powerPlan !== 'unchanged')) || (rgbChanged && fields.rgb.enabled) || (resChanged && resolution.enabled);
  if (needsPc && !allow && !(await act(api.updateSettings({ allowSystemChanges: true })))) return;
  // Profile fields, colour and power plan live in the game profile (applied at launch, undone at exit); the rest goes to the driver.
  if (profileChanged) {
    const g = await run(api.games.save({ ...p, ...fields, display, powerPlan, resolution }));
    if (!g) return;
    applyGames(g);
  }
  if (nvChanged && !(await run(api.graphics.applyGame(req)))) return;
  toast(`${fields.name}: settings ${reset ? 'restored' : 'saved'}${v?.dryRun ? ' (test mode: simulated)' : ''}`, 'success');
}

/** Show a game's share code with a Copy button. */
async function shareGame(p: GameProfile): Promise<void> {
  const code = await run(api.games.share(p.id));
  if (!code) return;
  const box = el('textarea', { id: 'share-code', class: 'share-code', readonly: true, rows: 3, 'aria-label': 'Share code', spellcheck: 'false' });
  box.value = code;
  const choice = await openDialog(
    `Share ${p.name} settings`,
    [
      el('p', { class: 'muted small', text: 'Send this code to a friend. In Deism Studio they press "Use a code…" on the Games page and get the same NVIDIA settings, colours, CPU priority and power plan for this game.' }),
      box,
      el('p', { class: 'muted small', text: 'The code holds only these game settings: no account, name or anything else about your PC.' }),
    ],
    [
      { label: 'Copy code', kind: 'primary', value: 'copy', id: 'share-copy' },
      { label: 'Close', value: 'cancel' },
    ],
    box,
  );
  if (choice === 'copy') await run(api.copy(code), 'Share code copied');
}

/** Describe what a shared setup sets, in plain words. */
function describeShared(s: SharePreview['setup']): string[] {
  const out: string[] = [];
  for (const def of NV_SETTINGS) {
    const val = s.nvidia[def.key];
    if (val !== undefined && val !== null) out.push(`${def.label}: ${nvValueLabel(def.key, val)}`);
  }
  if (s.color) out.push(`Colour while playing${s.color.vibrance !== null ? `: digital vibrance ${s.color.vibrance}%` : ''}${s.color.hue !== null ? `, hue ${s.color.hue}°` : ''}`);
  if (s.cpu) out.push(`CPU priority: ${s.cpu === 'high' ? 'High' : 'Above normal'}`);
  if (s.powerPlan !== 'unchanged') out.push(`Power plan while playing: ${s.powerPlan === 'high' ? 'High performance' : 'Balanced'}`);
  if (s.eqPresetId) out.push('An EQ preset');
  if (!out.length) out.push('Everything back to the driver defaults');
  return out;
}

async function useShareCode(): Promise<void> {
  const box = el('textarea', { id: 'code-input', class: 'share-code', rows: 3, 'aria-label': 'Share code', placeholder: 'DSG1-…', spellcheck: 'false' });
  const c1 = await openDialog(
    'Use a code',
    [el('p', { class: 'muted small', text: 'Paste a game settings code someone shared with you. You see what it changes before anything is applied.' }), box],
    [
      { label: 'Check code', kind: 'primary', value: 'check', id: 'code-check' },
      { label: 'Cancel', value: 'cancel' },
    ],
    box,
  );
  if (c1 !== 'check') return;
  const code = box.value.trim();
  const pv = await run(api.games.codePreview(code));
  if (!pv) return;
  const allow = sysSnap?.allowChanges ?? snap?.settings.allowSystemChanges ?? false;
  const c2 = await openDialog(
    `Settings for ${pv.setup.name}`,
    [
      el('p', { class: 'muted small', text: pv.matchName ? `Updates your "${pv.matchName}" profile.` : `Creates a new game profile for ${pv.setup.exes.join(', ')}.` }),
      el('ul', { class: 'setup-reasons', id: 'code-summary' }, ...describeShared(pv.setup).map((x) => el('li', { text: x }))),
      el('p', { class: 'muted small', text: `Settings the code doesn't mention go back to the driver default for this game.${allow ? '' : ' Applying turns on "Allow changes to this PC".'}` }),
    ],
    [
      { label: 'Apply', kind: 'primary', value: 'apply', id: 'code-apply' },
      { label: 'Cancel', value: 'cancel' },
    ],
  );
  if (c2 !== 'apply') return;
  // Pressing Apply here is the explicit consent to change this PC.
  if (!allow && !(await act(api.updateSettings({ allowSystemChanges: true })))) return;
  const r = await run(api.games.codeApply(code));
  if (!r) return;
  const g = await run(api.games.state());
  if (g) applyGames(g);
  toast(`${r.profile.name}: shared settings ${r.created ? 'added' : 'applied'}${r.tune.dryRun ? ' (test mode: simulated)' : ''}`, 'success');
}

/** After adding a game: offer the recommended setup for this PC. */
async function askRecommended(p: GameProfile): Promise<void> {
  if (!p.exes.length) return;
  const lib = await run(api.games.library(p.id));
  if (!lib) return;
  const rec = lib.recommended;
  const allow = sysSnap?.allowChanges ?? snap?.settings.allowSystemChanges ?? false;
  const pcBits = [lib.pc.gpuName, lib.pc.refreshHz ? `${Math.round(lib.pc.refreshHz)} Hz screen` : null].filter(Boolean).join(', ');
  const choice = await openDialog(
    `Use recommended settings for ${p.name}?`,
    [
      el('p', { class: 'muted small', text: `Worked out for this PC${pcBits ? ` (${pcBits})` : ''}. They apply only while ${p.name} runs and you can change or undo them any time in its Settings.` }),
      el('ul', { class: 'setup-reasons', id: 'rec-reasons' }, ...rec.reasons.map((x) => el('li', { text: x }))),
      lib.inGame && lib.inGame.items.some((i) => i.level !== 'ok')
        ? el('p', { class: 'muted small', text: `There ${lib.inGame.items.filter((i) => i.level !== 'ok').length === 1 ? 'is also a suggestion' : 'are also suggestions'} for ${p.name}'s own settings under Settings → In-game.` })
        : null,
      allow ? null : el('p', { class: 'muted small', text: 'Using them turns on "Allow changes to this PC".' }),
    ].filter((x): x is HTMLParagraphElement | HTMLUListElement => x !== null),
    [
      { label: 'Use recommended', kind: 'primary', value: 'yes', id: 'rec-yes' },
      { label: 'Not now', value: 'cancel', id: 'rec-no' },
    ],
  );
  if (choice !== 'yes') return;
  if (!allow && !(await act(api.updateSettings({ allowSystemChanges: true })))) return;
  const r = await run(api.games.applySetup(p.id, 'recommended'));
  if (!r) return;
  const g = await run(api.games.state());
  if (g) applyGames(g);
  toast(`${p.name}: recommended settings applied${r.tune.dryRun ? ' (test mode: simulated)' : ''}`, 'success');
}

// ------------------------------------------------------- notifications ---

let alertsSt: AlertsState | null = null;
const alertsSeen = new Set<string>();
let alertsReadTimer: number | undefined;

const ALERT_SOURCE: Record<AppAlert['source'], string> = { crash: 'Crash', security: 'Security', updates: 'Updates', system: 'PC', app: 'App error', todo: 'To do' };

/** Alerts that already popped up as a toast (kept across launches so each one pops up once). */
function toastedAlerts(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem('ds-alerts-toasted') ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function applyAlerts(s: AlertsState | null): void {
  if (!s) return;
  alertsSt = s;
  renderAlerts();
  const done = toastedAlerts();
  // App errors already showed their own message where they happened.
  const fresh = s.items.filter((a) => !a.read && a.source !== 'app' && a.level !== 'info' && !done.has(a.id) && !alertsSeen.has(a.id));
  for (const a of s.items) alertsSeen.add(a.id);
  if (!fresh.length || alertsPanelOpen()) return;
  if (fresh.length > 2) toast(`${fresh.length} things need your attention`, fresh.some((a) => a.level === 'bad') ? 'error' : 'warning', 7000, { label: 'View', run: openAlerts });
  else for (const a of fresh) toast(a.title, a.level === 'bad' ? 'error' : 'warning', 7000, { label: 'View', run: openAlerts });
  try {
    localStorage.setItem('ds-alerts-toasted', JSON.stringify([...done, ...fresh.map((a) => a.id)].slice(-300)));
  } catch {
    /* storage unavailable */
  }
}

function alertsPanelOpen(): boolean {
  return !$('alerts-panel').hidden;
}

function renderAlerts(): void {
  const s = alertsSt;
  if (!s) return;
  const count = $('alerts-count');
  count.hidden = s.unread === 0;
  count.textContent = s.unread > 9 ? '9+' : String(s.unread);
  const btn = $('alerts-btn');
  btn.setAttribute('aria-label', s.unread ? `Notifications, ${s.unread} unread` : 'Notifications');
  btn.classList.toggle('has-bad', s.items.some((a) => !a.read && a.level === 'bad'));
  $('alerts-checked').textContent = s.checkedAt ? `Checked ${ago(s.checkedAt)}` : '';
  const list = $('alerts-list');
  if (!s.items.length) {
    list.replaceChildren(el('li', { class: 'alerts-empty' }, el('strong', { text: 'All clear' }), el('span', { class: 'muted', text: 'Crashes, threats, updates and things to fix show up here.' })));
    return;
  }
  list.replaceChildren(
    ...s.items.map((a) => {
      const li = el('li', { class: `alert ${a.level}${a.read ? '' : ' unread'}`, 'data-alert-id': a.id });
      const x = el('button', { type: 'button', class: 'alert-x', 'aria-label': `Dismiss "${a.title}"` });
      x.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="m3 3 6 6m0-6-6 6"/></svg>';
      x.addEventListener('click', () => void run(api.alerts.dismiss(a.id)).then(applyAlerts));
      const meta = el('div', { class: 'alert-meta' }, el('span', { class: 'alert-src', text: ALERT_SOURCE[a.source] ?? a.source }), el('span', { text: ago(a.at) }), a.count > 1 ? el('span', { text: `×${a.count}` }) : null);
      const bodyEl = el('div', { class: 'alert-body' }, meta, el('strong', { text: a.title }), a.detail ? el('p', { text: a.detail }) : null);
      if (a.action) {
        const act = a.action;
        bodyEl.append(button(act.label, 'small', () => {
          closeAlerts();
          if (act.section) goToSection(act.page, act.section);
          else navigate(act.page);
        }));
      }
      li.append(bodyEl, x);
      return li;
    }),
  );
}

function openAlerts(): void {
  const panel = $('alerts-panel');
  if (!panel.hidden) return;
  panel.hidden = false;
  $('alerts-btn').setAttribute('aria-expanded', 'true');
  overlayOpen++;
  reportBrowserBounds();
  renderAlerts();
  // Opening the list counts as reading it; unread items keep their marker while it's open.
  window.clearTimeout(alertsReadTimer);
  alertsReadTimer = window.setTimeout(() => {
    if (alertsSt?.unread) void api.alerts.read('all').then((r) => {
      if (!r.ok) return;
      const keep = new Set(alertsSt?.items.filter((a) => !a.read).map((a) => a.id));
      alertsSt = r.data;
      for (const a of r.data.items) alertsSeen.add(a.id);
      renderAlerts();
      // Keep the "new" look on what was unread until the panel closes.
      document.querySelectorAll<HTMLElement>('#alerts-list .alert').forEach((li) => li.classList.toggle('unread', keep.has(li.dataset.alertId!)));
    });
  }, 1200);
}

function closeAlerts(): void {
  const panel = $('alerts-panel');
  if (panel.hidden) return;
  panel.hidden = true;
  $('alerts-btn').setAttribute('aria-expanded', 'false');
  window.clearTimeout(alertsReadTimer);
  overlayOpen = Math.max(0, overlayOpen - 1);
  reportBrowserBounds();
}

function wireAlerts(): void {
  $('alerts-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    if (alertsPanelOpen()) closeAlerts();
    else openAlerts();
  });
  $('alerts-panel').addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => closeAlerts());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && alertsPanelOpen()) closeAlerts();
  });
  $('alerts-check').addEventListener('click', async () => {
    const b = $<HTMLButtonElement>('alerts-check');
    b.disabled = true;
    b.textContent = 'Checking…';
    applyAlerts(await run(api.alerts.refresh()));
    b.disabled = false;
    b.textContent = 'Check now';
  });
  $('alerts-readall').addEventListener('click', () => void run(api.alerts.read('all')).then(applyAlerts));
  $('alerts-clear').addEventListener('click', () => void run(api.alerts.clear()).then(applyAlerts));
  api.alerts.onChanged(applyAlerts);
  api.alerts.onOpen(() => openAlerts());
  void api.alerts.state().then((r) => r.ok && applyAlerts(r.data));

  // Errors in this window go to the list too, so bugs don't vanish silently. At most a few a minute.
  let sent = 0;
  window.setInterval(() => (sent = 0), 60_000);
  const report = (msg: string) => {
    if (sent++ >= 5 || !msg) return;
    void api.alerts.report('screen', msg);
    toast('Something went wrong on this screen. It was added to your notifications.', 'error', 7000, { label: 'View', run: openAlerts });
  };
  window.addEventListener('error', (e) => report(e.message || String(e.error ?? '')));
  window.addEventListener('unhandledrejection', (e) => report(e.reason instanceof Error ? e.reason.message : String(e.reason ?? '')));
}

const COLOR_FIELDS: { key: keyof Omit<DisplayColor, 'vibrance' | 'hue'>; label: string; min: number; max: number; fmt: (v: number) => string }[] = [
  { key: 'brightness', label: 'Brightness', min: -50, max: 50, fmt: (v) => `${v > 0 ? '+' : ''}${v}` },
  { key: 'contrast', label: 'Contrast', min: -50, max: 50, fmt: (v) => `${v > 0 ? '+' : ''}${v}` },
  { key: 'gamma', label: 'Gamma', min: 50, max: 200, fmt: (v) => (v / 100).toFixed(2) },
  { key: 'temperature', label: 'Warm ↔ Cool', min: -50, max: 50, fmt: (v) => (v === 0 ? '0' : v < 0 ? `warm ${-v}` : `cool ${v}`) },
];

/** Screen colour sliders. With an NVIDIA GPU (`nvidia`) they include digital vibrance and hue, as in the NVIDIA Control Panel. */
function colorSliders(c: DisplayColor, nvidia: boolean, disabled: boolean, onInput: (c: DisplayColor) => void): HTMLElement[] {
  const rows = COLOR_FIELDS.map((f) => {
    const out = el('output', { text: f.fmt(c[f.key]) });
    const r = el('input', { type: 'range', min: f.min, max: f.max, step: 1, value: c[f.key], 'aria-label': f.label, 'data-color': f.key });
    r.value = String(c[f.key]);
    r.disabled = disabled;
    r.addEventListener('input', () => {
      c[f.key] = Number(r.value);
      out.textContent = f.fmt(c[f.key]);
      onInput(c);
    });
    return el('div', { class: 'color-row' }, el('span', { text: f.label }), r, out);
  });
  if (nvidia) {
    const on = c.vibrance !== null;
    const out = el('output', { text: on ? `${c.vibrance}%` : 'off' });
    const r = el('input', { type: 'range', min: 50, max: 100, step: 1, 'aria-label': 'Digital vibrance', 'data-color': 'vibrance' });
    r.value = String(c.vibrance ?? 50);
    r.disabled = disabled;
    r.addEventListener('input', () => {
      c.vibrance = Number(r.value);
      out.textContent = `${c.vibrance}%`;
      onInput(c);
    });
    rows.push(el('div', { class: 'color-row' }, el('span', { text: 'Digital vibrance' }), r, out));
    const hOut = el('output', { text: `${c.hue ?? 0}°` });
    const h = el('input', { type: 'range', min: 0, max: 359, step: 1, 'aria-label': 'Hue', 'data-color': 'hue' });
    h.value = String(c.hue ?? 0);
    h.disabled = disabled;
    h.addEventListener('input', () => {
      c.hue = Number(h.value);
      hOut.textContent = `${c.hue}°`;
      onInput(c);
    });
    rows.push(el('div', { class: 'color-row' }, el('span', { text: 'Hue' }), h, hOut));
  }
  return rows;
}

function renderColorControls(s: SystemSnapshot): void {
  const host = $('color-controls');
  if (host.contains(document.activeElement)) return; // don't disturb an active drag
  host.replaceChildren(
    ...colorSliders(colorDraft, s.vibranceSupported, !s.allowChanges, (c) => {
      window.clearTimeout(colorTimer);
      colorTimer = window.setTimeout(async () => {
        const r = await api.system.setColor({ ...c });
        if (!r.ok) toast(r.error.message, 'error');
        else if (r.data.refused.length) toast(`Windows refused this adjustment on ${r.data.refused.join(', ')} (too extreme).`, 'warning');
      }, 120);
    }),
  );
  ($('color-reset') as HTMLButtonElement).disabled = !s.allowChanges;
}

const RGB_SWATCHES = ['#ff2d55', '#ff9f0a', '#ffd60a', '#30d158', '#5ee1ff', '#0a84ff', '#bf5af2', '#ffffff'];

/** System page: a short summary; the controls are on the Lighting page. */
function renderRgb(s: SystemSnapshot): void {
  const rgb = s.rgb;
  const badge = $('rgb-badge');
  badge.className = `badge ${rgb.connected ? 'ok' : ''}`;
  badge.textContent = rgb.connected ? `OpenRGB · ${rgb.devices.length} device${rgb.devices.length === 1 ? '' : 's'}` : 'Not connected';
  const l = rgb.lighting;
  const what = !rgb.connected
    ? 'Set the colours and effects of every RGB device in your PC, through OpenRGB (free and open source).'
    : l.active
      ? `${EFFECT_INFO[l.effect].name} on ${rgb.devices.length} device${rgb.devices.length === 1 ? '' : 's'}, ${l.brightness}% brightness.`
      : 'Connected. OpenRGB\'s own colours are showing.';
  $('rgb-body').replaceChildren(el('p', { class: 'muted small', text: what }), el('div', { class: 'actions' }, button('Open Lighting', 'primary', () => navigate('lighting'), 'rgb-open')));
  renderLighting(s);
}

// ----- Lighting page ------------------------------------------------------------------

let lightDraft: LightingConfig | null = null;
let lightSaveTimer: number | undefined;
let lightRaf = 0;
let lightTempTimer: number | undefined;
let lightTemp: number | null = null;
let lightBusy: 'install' | 'start' | 'connect' | null = null;
let lightShape = '';
/** LED previews on the page: each dot shows one LED (or a sample of them on big devices). */
const lightStrips: { target: LightTarget; dots: HTMLElement[] }[] = [];
const PREVIEW_TARGET: LightTarget = { key: '__preview', leds: 40, zones: [{ name: 'Preview', leds: 40 }] };
const MAX_DOTS = 48;

async function loadLightingPage(): Promise<void> {
  const r = await api.system.state();
  if (r.ok) applySys(r.data);
  else toast(r.error.message, 'error');
}

function lightDevConf(key: string): LightDevice {
  const d = lightDraft!;
  return (d.devices[key] ??= { on: true, color: null, zones: {} });
}

/** Something changed: send it (debounced). `rebuild` redraws the controls, for changes that alter them. */
function lightChanged(rebuild: boolean): void {
  const s = sysSnap;
  if (!s || !lightDraft) return;
  lightDraft.active = true;
  if (rebuild) renderLightControls(s);
  window.clearTimeout(lightSaveTimer);
  const seq = ++lightSeq;
  lightSaveTimer = window.setTimeout(async () => {
    if (!lightDraft) return;
    const r = await api.system.rgbLighting(structuredClone(lightDraft));
    if (seq === lightSeq) lightSeq = 0; // nothing newer: the saved lighting is the page's again
    if (!r.ok) toast(r.error.message, 'error');
    else {
      sysSnap = r.data;
      renderRgb(r.data); // only the lighting parts: this runs many times while dragging
    }
  }, 140);
}
/** Non-zero while edits are on their way: the saved lighting mustn't overwrite them. */
let lightSeq = 0;
/** Lighting turned off or restored: drop an edit still waiting to be sent, or it would turn it back on. */
function cancelLightSave(): void {
  window.clearTimeout(lightSaveTimer);
  lightSeq = 0;
}

function renderLighting(s: SystemSnapshot): void {
  const rgb = s.rgb;
  // One settings object for the page's whole life (the controls hold on to it); refreshed from
  // the saved lighting unless edits are still on their way.
  if (!lightDraft) lightDraft = structuredClone(rgb.lighting);
  else if (!lightSeq) Object.assign(lightDraft, structuredClone(rgb.lighting));
  const shape = `${rgb.connected}|${rgb.devices.map((d) => `${d.key}:${d.leds}:${d.zones.length}`).join(',')}|${s.allowChanges}|${rgb.app.busy}|${lightBusy}|${rgb.lighting.active}|${rgb.gameColor}`;
  const changedShape = shape !== lightShape;
  lightShape = shape;
  const badge = $('light-badge');
  badge.className = `badge ${rgb.connected ? 'ok' : rgb.app.busy || lightBusy ? 'accent' : ''}`;
  badge.textContent = rgb.connected ? `Connected · ${rgb.devices.length} device${rgb.devices.length === 1 ? '' : 's'}` : rgb.app.busy === 'installing' || lightBusy === 'install' ? 'Installing…' : rgb.app.busy === 'starting' || lightBusy === 'start' ? 'Starting…' : 'Not connected';
  renderLightConnect(s);
  if (changedShape || !$('light-effects').childElementCount) renderLightControls(s);
}

function renderLightConnect(s: SystemSnapshot): void {
  const rgb = s.rgb;
  const app = rgb.app;
  const host = $('light-connect');
  const busy = lightBusy !== null || app.busy !== null;
  const nodes: (HTMLElement | null)[] = [];
  if (!s.allowChanges) {
    const allowBtn = button('Allow changes', 'small primary', () => void act(api.updateSettings({ allowSystemChanges: true })).then(loadLightingPage), 'light-allow');
    nodes.push(el('div', { class: 'light-allow' }, el('span', { text: 'Lighting needs "Allow Deism Studio to make changes to this PC" (on the System page).' }), allowBtn));
  }
  const connect = async () => {
    lightBusy = 'connect';
    renderLighting(s);
    const r = await api.system.rgbConnect();
    lightBusy = null;
    if (r.ok) applySys(r.data);
    else toast(r.error.message, 'error');
  };
  if (rgb.connected) {
    const leds = rgb.devices.reduce((n, d) => n + d.leds, 0);
    const restore = button('Restore OpenRGB colours', 'small', () => {
      cancelLightSave();
      void run(api.system.rgbRestore(), 'OpenRGB\'s own colours are back').then(applySys);
    }, 'light-restore');
    restore.disabled = !rgb.lighting.active && !rgb.gameColor;
    nodes.push(
      el(
        'div',
        { class: 'light-conn-row' },
        el('span', { class: 'ok-mark light-ok', 'aria-hidden': 'true', text: '✓' }),
        el('div', { class: 'light-conn-text' }, el('strong', { text: 'Connected to OpenRGB' }), el('span', { class: 'muted small', text: `${rgb.devices.length} device${rgb.devices.length === 1 ? '' : 's'} · ${leds} LEDs` })),
        el('div', { class: 'row-actions' }, restore, button('Reconnect', 'small', () => void connect(), 'light-reconnect')),
      ),
    );
    if (rgb.gameColor) nodes.push(el('p', { class: 'muted small', text: `A game profile's colour is showing while the game runs. Your lighting comes back when it closes.` }));
    if (rgb.error) nodes.push(el('p', { class: 'dry-note', text: rgb.error }));
  } else {
    const installBtn = button(app.busy === 'installing' || lightBusy === 'install' ? 'Installing…' : 'Install OpenRGB', app.installed ? '' : 'primary', () => void (async () => {
      lightBusy = 'install';
      renderLighting(s);
      const r = await api.system.rgbInstall();
      lightBusy = null;
      if (r.ok) applySys(r.data);
      else toast(r.error.message, 'error');
    })(), 'light-install');
    const startBtn = button(app.busy === 'starting' || lightBusy === 'start' ? 'Starting…' : app.running ? 'Connect to it' : 'Start OpenRGB', app.installed ? 'primary' : '', () => void (async () => {
      lightBusy = 'start';
      renderLighting(s);
      const r = await api.system.rgbStart();
      lightBusy = null;
      if (r.ok) applySys(r.data);
      else toast(r.error.message, 'error');
    })(), 'light-start');
    const connectBtn = button(lightBusy === 'connect' ? 'Connecting…' : 'Connect', '', () => void connect(), 'light-connect-btn');
    for (const b of [installBtn, startBtn, connectBtn]) b.disabled = busy;
    installBtn.hidden = app.installed;
    startBtn.disabled ||= !app.installed;
    const step = (n: number, title: string, text: string, done: boolean, current: boolean, ...actions: HTMLElement[]) =>
      el('li', { class: `light-step${done ? ' done' : ''}${current ? ' current' : ''}` }, el('span', { class: 'light-step-n', text: done ? '✓' : String(n) }), el('div', {}, el('strong', { text: title }), el('span', { class: 'muted small', text })), actions.length ? el('div', { class: 'row-actions' }, ...actions) : null);
    nodes.push(
      el('p', { class: 'muted', text: 'Deism Studio talks to your RGB through OpenRGB, a free, open-source program that supports most RGB hardware (ASUS, MSI, Gigabyte, Corsair, Lian Li, NZXT, Razer, Logitech and more). It runs in the tray; Deism Studio starts it for you.' }),
      el(
        'ol',
        { class: 'light-steps' },
        step(1, 'Install OpenRGB', app.installed ? 'Installed.' : 'Installs the official OpenRGB with winget. Windows asks for permission once.', app.installed, !app.installed, installBtn, button('openrgb.org', 'small', () => void run(api.system.open('openrgb-site')))),
        step(2, 'Start it', app.running ? 'OpenRGB is running.' : 'Starts OpenRGB in the tray with its SDK server on, so Deism Studio can reach it. It takes a few seconds to find your devices.', app.running, app.installed && !app.running, startBtn),
        step(3, 'Connect', 'Already running OpenRGB yourself? Turn on its SDK server (SDK Server tab, Start Server) and press Connect.', false, app.running, connectBtn),
      ),
      el('p', { class: 'muted small', text: 'Close other RGB apps (L-Connect, iCUE, Armoury Crate lighting, Mystic Light) while OpenRGB runs: two programs talking to the same hardware fight over it.' }),
    );
    const err = app.error ?? rgb.error;
    if (err && !busy) nodes.push(el('p', { class: 'dry-note', text: err }));
    if (app.dryRun) nodes.push(el('p', { class: 'muted small', text: 'Test mode: installing and starting OpenRGB are simulated.' }));
  }
  host.replaceChildren(...nodes.filter((n): n is HTMLElement => n !== null));
}

function lightDots(target: LightTarget, cls = ''): HTMLElement {
  const n = Math.min(MAX_DOTS, Math.max(1, target.leds));
  const dots = Array.from({ length: n }, () => el('span', { class: 'light-dot' }));
  lightStrips.push({ target, dots });
  return el('div', { class: `light-strip ${cls}`, 'aria-hidden': 'true' }, ...dots);
}

function colorInput(value: string, label: string, onInput: (v: string) => void, disabled: boolean): HTMLInputElement {
  const i = el('input', { type: 'color', 'aria-label': label });
  i.value = value;
  i.disabled = disabled;
  i.addEventListener('input', () => onInput(i.value));
  return i;
}

function renderLightControls(s: SystemSnapshot): void {
  const d = lightDraft;
  if (!d) return;
  const rgb = s.rgb;
  const can = s.allowChanges;
  lightStrips.length = 0;
  const master = $<HTMLInputElement>('light-active');
  master.checked = rgb.lighting.active;
  master.disabled = !can;
  master.onchange = () => {
    if (master.checked) lightChanged(false);
    else {
      cancelLightSave();
      void run(api.system.rgbRestore(), 'OpenRGB\'s own colours are back').then(applySys);
    }
  };

  // Effect picker
  const effBtns = LIGHT_EFFECTS.map((k) => {
    const b = el('button', { type: 'button', class: 'light-eff', 'data-effect': k, 'aria-pressed': String(d.effect === k) }, el('span', { class: `light-eff-sw fx-${k}`, 'aria-hidden': 'true' }), el('span', { text: EFFECT_INFO[k].name }));
    b.disabled = !can;
    b.addEventListener('click', () => {
      d.effect = k;
      lightChanged(true);
    });
    return b;
  });
  const rows: (HTMLElement | null)[] = [el('div', { class: 'light-effs', role: 'group', 'aria-label': 'Effect' }, ...effBtns), el('p', { class: 'muted small light-help', text: EFFECT_INFO[d.effect].help })];

  if (d.effect === 'static' || d.effect === 'breathing') {
    const main = colorInput(d.color, 'Main colour', (v) => {
      d.color = v;
      lightChanged(false);
    }, !can);
    main.id = 'light-color';
    const sw = el('div', { class: 'swatches' }, ...RGB_SWATCHES.map((hex) => {
      const b = el('button', { type: 'button', 'aria-label': `Main colour ${hex}`, title: hex });
      b.style.background = hex;
      b.disabled = !can;
      b.addEventListener('click', () => {
        d.color = hex;
        main.value = hex;
        lightChanged(false);
      });
      return b;
    }));
    rows.push(el('div', { class: 'light-row' }, el('span', { class: 'light-label', text: 'Colour' }), main, sw));
  }
  if (d.effect === 'temperature') {
    const cool = colorInput(d.color, 'Cool colour', (v) => {
      d.color = v;
      lightChanged(false);
    }, !can);
    const hot = colorInput(d.color2, 'Hot colour', (v) => {
      d.color2 = v;
      lightChanged(false);
    }, !can);
    rows.push(
      el('div', { class: 'light-row' }, el('span', { class: 'light-label', text: 'Cool' }), cool, el('span', { class: 'muted small', text: `${TEMP_RANGE.cool}°C and below` }), el('span', { class: 'light-label', text: 'Hot' }), hot, el('span', { class: 'muted small', text: `${TEMP_RANGE.hot}°C and up` })),
      el('p', { class: 'muted small', id: 'light-temp-now', text: lightTemp === null ? 'CPU temperature: waiting for the fan helper (System > Fans).' : `CPU now: ${Math.round(lightTemp)}°C` }),
    );
  }
  const slider = (label: string, id: string, min: number, max: number, value: number, unit: string, set: (v: number) => void) => {
    const r = el('input', { type: 'range', min, max, step: 1, id, 'aria-label': label });
    r.value = String(value);
    r.disabled = !can;
    const out = el('output', { class: 'light-val', text: `${value}${unit}` });
    r.style.setProperty('--hi', `${((value - min) / (max - min)) * 100}%`);
    r.addEventListener('input', () => {
      const v = Number(r.value);
      out.textContent = `${v}${unit}`;
      r.style.setProperty('--hi', `${((v - min) / (max - min)) * 100}%`);
      set(v);
      lightChanged(false);
    });
    return el('div', { class: 'light-row' }, el('span', { class: 'light-label', text: label }), r, out);
  };
  if (d.effect === 'breathing' || d.effect === 'spectrum' || d.effect === 'wave') rows.push(slider('Speed', 'light-speed', 1, 10, d.speed, '', (v) => (d.speed = v)));
  if (d.effect !== 'off') rows.push(slider('Brightness', 'light-bright', 0, 100, d.brightness, '%', (v) => (d.brightness = v)));
  rows.push(lightDots(PREVIEW_TARGET, 'light-bar'));
  rows.push(el('p', { class: 'muted small', text: 'Effects are run by Deism Studio, so they keep going while it is open or in the tray. If it quits, the lights keep their last colour; OpenRGB\'s own colours come back with "Restore OpenRGB colours".' }));
  $('light-effects').replaceChildren(...rows.filter((n): n is HTMLElement => n !== null));

  // Devices
  const cnt = $('light-dev-count');
  cnt.textContent = rgb.connected ? `${rgb.devices.length} found` : '';
  cnt.hidden = !rgb.connected;
  if (!rgb.connected) {
    $('light-devices').replaceChildren(el('p', { class: 'muted', text: 'Your devices show up here once OpenRGB is connected, each with a live preview, its own on/off switch, and a colour for every zone.' }));
  } else if (!rgb.devices.length) {
    $('light-devices').replaceChildren(el('p', { class: 'muted', text: 'OpenRGB is running but hasn\'t found any devices yet. It can take a few seconds after it starts; press Reconnect. If it never finds one, your hardware may need OpenRGB to run as administrator once.' }));
  } else {
    $('light-devices').replaceChildren(el('div', { class: 'light-devs' }, ...rgb.devices.map((dev) => lightDeviceCard(dev, d, can))));
  }
  startLightPreview();
}

const DEVICE_GLYPH: Record<string, string> = {
  Cooler: '<circle cx="12" cy="12" r="2"/><path d="M12 10c0-3 1-6 4-6 2 0 2 3 0 4.5M14 12c3 0 6 1 6 4 0 2-3 2-4.5 0M12 14c0 3-1 6-4 6-2 0-2-3 0-4.5M10 12c-3 0-6-1-6-4 0-2 3-2 4.5 0"/>',
  RAM: '<rect x="3" y="7" width="18" height="9" rx="1"/><path d="M7 16v3M11 16v3M15 16v3M7 10v3M11 10v3M15 10v3"/>',
  GPU: '<rect x="3" y="6" width="18" height="11" rx="2"/><circle cx="9" cy="11.5" r="3"/><path d="M15 9h3M15 12h3M6 17v2"/>',
  'LED strip': '<path d="M3 15c3-6 6-6 9 0s6 6 9 0"/><circle cx="6" cy="11.6" r=".9"/><circle cx="12" cy="15" r=".9"/><circle cx="18" cy="18.4" r=".9"/>',
  Keyboard: '<rect x="2.5" y="7" width="19" height="10" rx="2"/><path d="M6 10.5h.01M9 10.5h.01M12 10.5h.01M15 10.5h.01M18 10.5h.01M7 14h10"/>',
  Mouse: '<rect x="7" y="3.5" width="10" height="17" rx="5"/><path d="M12 7v3"/>',
  Motherboard: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="8" y="8" width="5" height="5"/><path d="M16 8v8M8 16h5"/>',
};

function lightDeviceCard(dev: RgbDevice, d: LightingConfig, can: boolean): HTMLElement {
  const conf = d.devices[dev.key] ?? { on: true, color: null, zones: {} };
  const icon = el('span', { class: 'light-dev-icon', 'aria-hidden': 'true' });
  icon.innerHTML = `<svg viewBox="0 0 24 24">${DEVICE_GLYPH[dev.type] ?? '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/>'}</svg>`; // fixed markup
  const on = el('input', { type: 'checkbox', role: 'switch', class: 'switch', 'aria-label': `Deism Studio controls ${dev.name}` });
  on.checked = conf.on;
  on.disabled = !can;
  on.addEventListener('change', () => {
    lightDevConf(dev.key).on = on.checked;
    lightChanged(true);
  });
  const parts: (HTMLElement | null)[] = [
    el('div', { class: 'light-dev-head' }, icon, el('div', { class: 'light-dev-name' }, el('strong', { text: dev.name }), el('span', { class: 'muted small', text: `${dev.type} · ${dev.leds} LED${dev.leds === 1 ? '' : 's'}${dev.zones.length > 1 ? ` · ${dev.zones.length} zones` : ''}` })), on),
    lightDots({ key: dev.key, leds: dev.leds, zones: dev.zones }),
  ];
  if (!conf.on) parts.push(el('p', { class: 'muted small', text: 'Left as it is: Deism Studio doesn\'t change this device.' }));
  else if (d.effect === 'static' || d.effect === 'breathing') {
    const devColor = colorInput(conf.color ?? d.color, `${dev.name} colour`, (v) => {
      lightDevConf(dev.key).color = v;
      lightChanged(false);
    }, !can);
    devColor.classList.add('light-dev-color');
    const reset = conf.color ? button('Use main colour', 'small', () => {
      lightDevConf(dev.key).color = null;
      lightChanged(true);
    }) : null;
    parts.push(el('div', { class: 'light-row' }, el('span', { class: 'light-label', text: 'Colour' }), devColor, reset ?? el('span', { class: 'muted small', text: 'Main colour' })));
    if (dev.zones.length > 1) {
      parts.push(
        el(
          'details',
          { class: 'light-zones' },
          el('summary', { text: `Zones (${dev.zones.length})` }),
          ...dev.zones.map((z) => {
            const zc = colorInput(conf.zones[z.name] ?? conf.color ?? d.color, `${dev.name}: ${z.name} colour`, (v) => {
              lightDevConf(dev.key).zones[z.name] = v;
              lightChanged(false);
            }, !can);
            const zr = conf.zones[z.name] ? button('Reset', 'small', () => {
              delete lightDevConf(dev.key).zones[z.name];
              lightChanged(true);
            }) : null;
            return el('div', { class: 'light-zone' }, el('span', { class: 'light-zone-name', text: z.name }), el('span', { class: 'muted small', text: `${z.leds} LED${z.leds === 1 ? '' : 's'}` }), zc, zr);
          }),
        ),
      );
    }
  } else parts.push(el('p', { class: 'muted small', text: d.effect === 'off' ? 'Off.' : `Follows the ${EFFECT_INFO[d.effect].name.toLowerCase()} effect.` }));
  return el('article', { class: `light-dev${conf.on ? '' : ' off'}`, 'data-dev': dev.key }, ...parts.filter((n): n is HTMLElement => n !== null));
}

/** Animate the LED previews with the same maths the real LEDs use, about 30 times a second, while the page is open. */
function startLightPreview(): void {
  if (lightRaf) return;
  let last = 0;
  const step = (now: number) => {
    if (page !== 'lighting' || document.hidden) {
      lightRaf = 0;
      return;
    }
    lightRaf = requestAnimationFrame(step);
    if (now - last < 33) return;
    last = now;
    const d = lightDraft;
    if (!d) return;
    const t = Date.now();
    for (const st of lightStrips) {
      const cols = frameFor(d, st.target, t, lightTemp ?? 50);
      const n = st.dots.length;
      st.dots.forEach((dot, i) => {
        const c = cols?.[Math.floor((i * st.target.leds) / n)];
        dot.style.backgroundColor = c ? `rgb(${c[0]} ${c[1]} ${c[2]})` : '';
        dot.classList.toggle('idle', !c);
      });
    }
  };
  lightRaf = requestAnimationFrame(step);
  window.clearInterval(lightTempTimer);
  const readTemp = async () => {
    if (page !== 'lighting') return window.clearInterval(lightTempTimer);
    if (lightDraft?.effect !== 'temperature') return;
    const r = await api.fans.state();
    if (!r.ok) return;
    const cpu = r.data.temps.filter((x) => x.celsius !== null && isCpuTempSensor(x));
    lightTemp = cpu.length ? Math.max(...cpu.map((x) => x.celsius!)) : null;
    const line = document.getElementById('light-temp-now');
    if (line) line.textContent = lightTemp === null ? 'CPU temperature: waiting for the fan helper (System > Fans).' : `CPU now: ${Math.round(lightTemp)}°C`;
  };
  void readTemp();
  lightTempTimer = window.setInterval(() => void readTemp(), 4000);
}

function renderFans(s: SystemSnapshot): void {
  const v = s.vendors;
  const badge = $('fan-badge');
  badge.className = `badge ${v.some((x) => x.running) ? 'ok' : ''}`;
  badge.textContent = v.length ? `${v.length} found` : 'None found';
  const rows = v.map((x) => {
    const b = button('Open', 'small', () => void run(api.system.open(`vendor:${x.id}`)));
    b.disabled = !x.canOpen;
    return el(
      'li',
      { class: `rec ${x.running ? 'good' : 'info'}` },
      appIcon(`vendor:${x.id}`, x.name),
      el('div', { class: 'body' }, el('strong', { text: x.name }), el('span', { text: `${x.kind} · ${x.running ? 'running' : 'installed'}` })),
      b,
    );
  });
  $('fan-body').replaceChildren(
    v.length ? el('ul', { class: 'rec-list' }, ...rows) : el('p', { class: 'muted', text: 'No fan or RGB control software was found. Fans are then usually controlled by the motherboard BIOS (Q-Fan / Smart Fan settings).' }),
    el('p', { class: 'muted small', text: 'Motherboard fan headers can be read and set in the Fans card above (through LibreHardwareMonitor). Fans on a USB hub or AIO controller are set by the app for that hardware, listed here. RGB colours can be set from the Lighting card via OpenRGB.' }),
  );
}

// ------------------------------------------------------------------ fans ---
// Live fans + temperatures from LibreHardwareMonitor. Updates in place every
// 2 s while the System page is open, without disturbing a slider you're on.

let fanSnap: FanSnapshot | null = null;
let fanPoll: number | undefined;
let fanBusyUntil = 0;
const fanTimers = new Map<string, number>();
let fanIds = '';

const FAN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="2"/><path d="M12 10c0-4 1-7 4-7 2.5 0 3 3 0 5l-2.2 2.2M14 12c4 0 7 1 7 4 0 2.5-3 3-5 0l-2.2-2.2M12 14c0 4-1 7-4 7-2.5 0-3-3 0-5l2.2-2.2M10 12c-4 0-7-1-7-4 0-2.5 3-3 5 0l2.2 2.2"/></svg>';

async function loadFans(): Promise<void> {
  const r = await api.fans.state();
  if (r.ok) renderFanLive(r.data);
  window.clearInterval(fanPoll);
  fanPoll = window.setInterval(async () => {
    if (page !== 'system') return window.clearInterval(fanPoll);
    if (document.hidden || Date.now() < fanBusyUntil) return;
    const s = await api.fans.state();
    if (s.ok && Date.now() >= fanBusyUntil) renderFanLive(s.data);
  }, 2000);
}

function fanStatus(f: FanSnapshot['fans'][number]): { text: string; cls: string } {
  if (f.rpm === null) return f.controlId ? { text: 'No speed reading', cls: 'idle' } : { text: 'No reading', cls: 'idle' };
  if (f.rpm < 1) return { text: f.percent !== null && f.percent > 0 ? 'Stopped: check the fan' : 'Stopped', cls: f.percent !== null && f.percent > 0 ? 'bad' : 'idle' };
  if (f.rpm > 2600 && !/pump/i.test(f.name)) return { text: 'Running fast', cls: 'warn' };
  return { text: 'Running', cls: 'ok' };
}

function spinFor(rpm: number | null): string {
  if (!rpm || rpm < 1) return '0s';
  return `${Math.max(0.18, Math.min(2.5, 400 / rpm)).toFixed(2)}s`;
}

function setFan(id: string, percent: number | null): void {
  fanBusyUntil = Date.now() + 2500;
  curveCancel.get(id)?.();
  window.clearTimeout(fanTimers.get(id));
  fanTimers.set(
    id,
    window.setTimeout(async () => {
      const r = await api.fans.set(id, percent);
      if (r.ok) {
        fanBusyUntil = Date.now() + 800; // let the fan settle before the next reading
        renderFanLive(r.data);
      } else toast(r.error.message, 'error');
    }, 120),
  );
}

type FanMode = 'auto' | 'fixed' | 'curve';
const fanModeOf = (f: FanSnapshot['fans'][number], s: FanSnapshot | null): FanMode => (f.controlId && s?.curves?.[f.controlId] ? 'curve' : f.percent === null ? 'auto' : 'fixed');
/** Live parts of open curve editors (current temperature marker), keyed by control id. */
const curveLive = new Map<string, (s: FanSnapshot) => void>();
/** Cancels a curve edit still waiting to be sent (a new mode or speed replaces the curve). */
const curveCancel = new Map<string, () => void>();

/** The temperature a new curve follows: the CPU package if there is one, else the hottest sensor. */
function defaultCurveSensor(s: FanSnapshot): string | null {
  // ("Distance to TjMax" counts down as the CPU heats up: never a curve's default.)
  const t = s.temps.filter((x) => x.celsius !== null && /\/temperature\/\d+$/.test(x.id) && !/distance|tjmax/i.test(x.name));
  return (t.find((x) => /cpu package|package|tctl|tdie/i.test(x.name)) ?? t.find((x) => /cpu/i.test(`${x.hardware} ${x.name}`)) ?? [...t].sort((a, b) => b.celsius! - a.celsius!)[0])?.id ?? null;
}

async function setFanMode(f: FanSnapshot['fans'][number], mode: FanMode): Promise<void> {
  const ctl = f.controlId!;
  curveCancel.get(ctl)?.();
  fanBusyUntil = Date.now() + 2500;
  let r: Awaited<ReturnType<typeof api.fans.set>>;
  if (mode === 'curve') {
    const sensorId = fanSnap ? defaultCurveSensor(fanSnap) : null;
    if (!sensorId) return toast('No temperature sensor to follow: LibreHardwareMonitor reports none.', 'error');
    r = await api.fans.curve(ctl, { sensorId, points: CURVE_PRESETS.balanced.map((p) => [p[0], p[1]] as CurvePoint) });
  } else {
    r = await api.fans.set(ctl, mode === 'auto' ? null : Math.round(f.percent ?? 50));
  }
  fanBusyUntil = Date.now() + 800;
  if (!r.ok) return toast(r.error.message, 'error');
  fanIds = '';
  renderFanLive(r.data);
}

/** Drag the points to shape the curve. The dashed line and dot show the temperature now. */
function curveEditor(f: FanSnapshot['fans'][number], curve: FanCurve, allow: boolean): HTMLElement {
  const ctl = f.controlId!;
  const W = 320;
  const H = 170;
  const pad = { l: 34, r: 10, t: 10, b: 24 };
  const T0 = CURVE_LIMITS.minTemp;
  const T1 = CURVE_LIMITS.maxTemp;
  const X = (t: number) => pad.l + ((t - T0) / (T1 - T0)) * (W - pad.l - pad.r);
  const Y = (p: number) => pad.t + (1 - p / 100) * (H - pad.t - pad.b);
  const fromX = (x: number) => Math.round(T0 + ((x - pad.l) / (W - pad.l - pad.r)) * (T1 - T0));
  const fromY = (y: number) => Math.round((1 - (y - pad.t) / (H - pad.t - pad.b)) * 100);
  let pts: CurvePoint[] = curve.points.map((p) => [p[0], p[1]]);
  let sensorId = curve.sensorId;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'curve-svg', role: 'group', 'aria-label': `${f.name || 'Fan'} curve: fan speed by temperature` });
  for (let i = 0; i <= 4; i++) {
    const y = Y(i * 25);
    svg.append(svgEl('line', { x1: pad.l, x2: W - pad.r, y1: y, y2: y, class: 'grid' }));
    const tx = svgEl('text', { x: pad.l - 6, y: y + 4, class: 'axis', 'text-anchor': 'end' });
    tx.textContent = `${i * 25}%`;
    svg.append(tx);
  }
  for (let t = 20; t <= 100; t += 20) {
    const tx = svgEl('text', { x: X(t), y: H - 6, class: 'axis', 'text-anchor': 'middle' });
    tx.textContent = `${t}°`;
    svg.append(tx);
  }
  const area = svgEl('polygon', { class: 'curve-area' });
  const line = svgEl('polyline', { class: 'curve-line', fill: 'none' });
  const nowLine = svgEl('line', { class: 'curve-now', y1: pad.t, y2: H - pad.b });
  const nowDot = svgEl('circle', { class: 'curve-now-dot', r: 4 });
  svg.append(area, line, nowLine, nowDot);
  const handles = svgEl('g', {});
  svg.append(handles);
  const readout = el('span', { class: 'curve-readout muted small' });
  let saveTimer: number | undefined;
  curveCancel.set(ctl, () => window.clearTimeout(saveTimer));
  const save = () => {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(async () => {
      const r = await api.fans.curve(ctl, { sensorId, points: pts });
      if (!r.ok) toast(r.error.message, 'error');
      else renderFanLive(r.data); // same mode, so this updates the card in place (RPM, readout)
    }, 350);
  };
  const live = (s: FanSnapshot) => {
    const t = s.temps.find((x) => x.id === sensorId)?.celsius ?? null;
    const fan = s.fans.find((x) => x.controlId === ctl);
    if (t === null) {
      nowLine.setAttribute('visibility', 'hidden');
      nowDot.setAttribute('visibility', 'hidden');
      readout.textContent = 'The chosen temperature sensor has no reading.';
      return;
    }
    const tc = Math.min(T1, Math.max(T0, t));
    const pc = curvePercent(pts, t);
    nowLine.setAttribute('visibility', 'visible');
    nowDot.setAttribute('visibility', 'visible');
    nowLine.setAttribute('x1', String(X(tc)));
    nowLine.setAttribute('x2', String(X(tc)));
    nowDot.setAttribute('cx', String(X(tc)));
    nowDot.setAttribute('cy', String(Y(pc)));
    readout.textContent = `Now ${Math.round(t)}°C → ${pc}%${fan?.rpm ? ` · ${Math.round(fan.rpm)} RPM` : ''}`;
  };
  /** The line and area only (handles stay: one may be holding the pointer or the focus). */
  const shape = () => {
    const xy = pts.map(([t, p]) => `${X(t).toFixed(1)},${Y(p).toFixed(1)}`);
    const full = [`${X(T0)},${Y(pts[0]![1])}`, ...xy, `${X(T1)},${Y(pts[pts.length - 1]![1])}`];
    line.setAttribute('points', full.join(' '));
    area.setAttribute('points', [...full, `${X(T1)},${Y(0)}`, `${X(T0)},${Y(0)}`].join(' '));
    if (fanSnap) live(fanSnap);
  };
  /** Move one handle to its point, in place. */
  const place = (c: SVGElement, i: number) => {
    const [t, p] = pts[i]!;
    c.setAttribute('cx', String(X(t)));
    c.setAttribute('cy', String(Y(p)));
    c.setAttribute('aria-label', `Point ${i + 1}: ${t}°C at ${p}%`);
    c.setAttribute('aria-valuenow', String(p));
    c.setAttribute('aria-valuetext', `${t}°C, ${p}%`);
  };
  const draw = () => {
    shape();
    handles.replaceChildren(
      ...pts.map(([t, p], i) => {
        const c = svgEl('circle', { cx: X(t), cy: Y(p), r: 7, class: 'curve-pt', tabindex: allow ? 0 : -1, role: 'slider', 'aria-label': `Point ${i + 1}: ${t}°C at ${p}%`, 'aria-valuenow': p, 'aria-valuetext': `${t}°C, ${p}%`, 'aria-valuemin': 0, 'aria-valuemax': 100, 'data-pt': i });
        if (allow) wirePoint(c, i);
        return c;
      }),
    );
  };
  const clampPoint = (i: number, t: number, p: number): CurvePoint => {
    const lo = i > 0 ? pts[i - 1]![0] + 1 : T0;
    const hi = i < pts.length - 1 ? pts[i + 1]![0] - 1 : T1;
    return [Math.min(hi, Math.max(lo, t)), Math.min(100, Math.max(0, p))];
  };
  const toSvg = (e: PointerEvent) => {
    const r = svg.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  };
  function wirePoint(c: SVGElement, i: number): void {
    c.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      (c as unknown as Element).setPointerCapture((e as PointerEvent).pointerId);
      fanBusyUntil = Date.now() + 60_000;
      const move = (ev: Event) => {
        const q = toSvg(ev as PointerEvent);
        pts[i] = clampPoint(i, fromX(q.x), fromY(q.y));
        // Not draw(): replacing this circle would drop the pointer capture after one step.
        shape();
        place(c, i);
        c.classList.add('drag');
      };
      const up = () => {
        c.removeEventListener('pointermove', move);
        c.classList.remove('drag');
        fanBusyUntil = Date.now() + 1500;
        save();
        draw();
      };
      c.addEventListener('pointermove', move);
      c.addEventListener('pointerup', up, { once: true });
      c.addEventListener('pointercancel', up, { once: true });
    });
    c.addEventListener('keydown', (e) => {
      const k = (e as KeyboardEvent).key;
      const d: Record<string, [number, number]> = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
      if (k === 'Delete' || k === 'Backspace') {
        if (pts.length > CURVE_LIMITS.minPoints) {
          pts.splice(i, 1);
          draw();
          (handles.children[Math.min(i, pts.length - 1)] as SVGElement | undefined)?.focus();
          save();
        }
        return;
      }
      const m = d[k];
      if (!m) return;
      e.preventDefault();
      const step = (e as KeyboardEvent).shiftKey ? 5 : 1;
      pts[i] = clampPoint(i, pts[i]![0] + m[0] * step, pts[i]![1] + m[1] * step);
      shape();
      place(c, i);
      save();
    });
    c.addEventListener('dblclick', () => {
      if (pts.length <= CURVE_LIMITS.minPoints) return;
      pts.splice(i, 1);
      draw();
      save();
    });
  }
  // Double-click on empty space adds a point there.
  svg.addEventListener('dblclick', (e) => {
    if (!allow || (e.target as Element).classList.contains('curve-pt') || pts.length >= CURVE_LIMITS.maxPoints) return;
    const q = toSvg(e as PointerEvent);
    const t = fromX(q.x);
    if (t <= T0 || t >= T1 || pts.some((p) => p[0] === t)) return;
    pts.push([t, Math.min(100, Math.max(0, fromY(q.y)))]);
    pts.sort((a, b) => a[0] - b[0]);
    draw();
    save();
  });
  const src = el('select', { 'aria-label': `Temperature ${f.name || 'the fan'} follows`, class: 'curve-src' });
  for (const t of fanSnap?.temps ?? []) {
    if (!/\/temperature\/\d+$/.test(t.id)) continue;
    src.append(el('option', { value: t.id, text: `${t.hardware ? `${t.hardware}: ` : ''}${t.name}` }));
  }
  src.value = sensorId;
  src.disabled = !allow;
  src.addEventListener('change', () => {
    sensorId = src.value;
    draw();
    save();
  });
  const presetBtns = (Object.keys(CURVE_PRESETS) as CurvePreset[]).map((k) => {
    const b = button(k[0]!.toUpperCase() + k.slice(1), 'small', () => {
      pts = CURVE_PRESETS[k].map((p) => [p[0], p[1]]);
      draw();
      save();
    });
    b.disabled = !allow;
    return b;
  });
  draw();
  curveLive.set(ctl, live);
  return el(
    'div',
    { class: 'curve-box' },
    el('label', { class: 'curve-src-row' }, el('span', { class: 'muted small', text: 'Follows' }), src),
    svg,
    el('div', { class: 'curve-foot' }, readout, el('div', { class: 'curve-presets' }, ...presetBtns)),
    el('p', { class: 'muted small curve-help', text: 'Drag a point, or select it and use the arrow keys (Shift for 5 at a time). Double-click to add a point; double-click a point or press Delete to remove it.' }),
  );
}

function fanCard(f: FanSnapshot['fans'][number], allow: boolean): HTMLElement {
  const icon = el('span', { class: 'fan-icon', 'aria-hidden': 'true' });
  icon.innerHTML = FAN_ICON;
  const st = fanStatus(f);
  const kids: (Node | null)[] = [
    el('div', { class: 'fan-head' }, icon, el('div', { class: 'body' }, el('strong', { class: 'fan-name', text: f.name || 'Fan' }), el('span', { class: 'muted small', text: f.hardware })), el('span', { class: `fan-status ${st.cls}`, text: st.text })),
    el('div', { class: 'fan-rpm' }, el('b', { text: f.rpm === null ? '—' : `${Math.round(f.rpm)}` }), el('span', { text: 'RPM' })),
  ];
  const mode = fanModeOf(f, fanSnap);
  if (f.controlId) {
    const modes = el('div', { class: 'fan-modes', role: 'group', 'aria-label': `${f.name || 'Fan'} control` });
    for (const [m, label, tip] of [['auto', 'Auto', 'The motherboard / BIOS decides'], ['fixed', 'Fixed', 'One speed you choose'], ['curve', 'Curve', 'Speed follows a temperature']] as const) {
      const b = button(label, 'small', () => {
        if (m !== mode) void setFanMode(f, m);
      });
      b.setAttribute('aria-pressed', String(m === mode));
      b.setAttribute('data-mode', m);
      b.title = tip;
      b.disabled = !allow;
      modes.append(b);
    }
    kids.push(modes);
  }
  if (f.controlId && mode === 'curve' && fanSnap?.curves?.[f.controlId]) {
    kids.push(curveEditor(f, fanSnap.curves[f.controlId]!, allow));
  } else if (f.controlId) {
    const ctl = f.controlId;
    const out = el('output', { class: 'fan-pct', text: f.percent === null ? 'Auto' : `${Math.round(f.percent)}%` });
    const range = el('input', { type: 'range', min: 0, max: 100, step: 1, 'aria-label': `${f.name || 'Fan'} speed`, 'data-fan-range': ctl });
    range.value = String(Math.round(f.percent ?? 50));
    range.disabled = !allow;
    range.style.setProperty('--hi', `${range.value}%`);
    range.addEventListener('input', () => {
      out.textContent = `${range.value}%`;
      range.style.setProperty('--hi', `${range.value}%`);
      range.parentElement?.classList.remove('auto');
      setFan(ctl, Number(range.value));
    });
    kids.push(el('div', { class: `fan-ctl${f.percent === null ? ' auto' : ''}` }, range, out));
  } else {
    kids.push(el('p', { class: 'muted small', text: 'Speed shown only: this fan has no controllable header (it may be on a hub or the PSU).' }));
  }
  const card = el('div', { class: `fan-card ${st.cls}${mode === 'curve' ? ' has-curve' : ''}`, 'data-fan': f.id }, ...kids);
  card.style.setProperty('--spin', spinFor(f.rpm));
  return card;
}

/** Update numbers in place when the same fans are present; full render otherwise. */
function renderFanLive(s: FanSnapshot): void {
  fanSnap = s;
  const allow = snap?.settings.allowSystemChanges === true;
  const badge = $('fan-live-badge');
  const presets = $('fan-presets');
  const body = $('fan-live');
  presets.hidden = !s.connected || !s.fans.some((f) => f.controlId);
  presets.querySelectorAll('button').forEach((b) => ((b as HTMLButtonElement).disabled = !allow));
  if (!s.connected) {
    badge.className = 'badge';
    badge.textContent = 'Not connected';
    fanIds = '';
    const h = s.helper;
    const busy = h?.phase === 'setting-up' || h?.phase === 'starting';
    badge.textContent = h?.phase === 'setting-up' ? 'Setting up…' : h?.phase === 'starting' ? 'Connecting…' : 'Not connected';
    const setup = button(h?.autoStart ? 'Set up again' : 'Set up fans', h?.autoStart ? '' : 'primary', () => void setupFans(setup));
    setup.disabled = busy;
    const retry = button('Check again', h?.autoStart ? 'primary' : '', () => void loadFans());
    const lead = h?.phase === 'setting-up'
      ? 'Setting up fan control. Windows asks for permission once; installing can take a minute.'
      : h?.phase === 'starting'
        ? 'Starting LibreHardwareMonitor… your fans appear here in a few seconds.'
        : h?.autoStart
          ? 'LibreHardwareMonitor is set up and Deism Studio restarts it whenever it stops answering, but it isn\'t answering yet. Give it a few seconds, or press Set up again.'
          : 'Deism Studio connects to your fans through LibreHardwareMonitor, a free open-source hardware monitor, and sets it up by itself the first time it starts. If that didn\'t happen (for example, you said No to the Windows prompt), press Set up fans:';
    body.replaceChildren(...[
      el('p', { text: lead }),
      h?.autoStart
        ? null
        : el(
            'ul',
            { class: 'steps' },
            el('li', { text: h?.installed ? 'Uses the LibreHardwareMonitor already on this PC.' : 'Installs LibreHardwareMonitor with winget, or downloads it from its official GitHub release if winget can\'t (each file is checked against its known fingerprint), plus the PawnIO driver it needs.' }),
            el('li', { text: 'Turns on its local connection (this PC only, no password) and keeps it hidden in the tray.' }),
            el('li', { text: 'Starts it with Windows and restarts it whenever it stops answering, so fans connect on their own from now on.' }),
          ),
      el('div', { class: 'row-actions' }, setup, retry),
      h?.autoStart ? null : el('p', { class: 'muted small', text: 'Windows asks for permission once, because reading the fan chip needs administrator access. After that there are no more prompts.' }),
      el('p', { class: 'muted small', text: 'Fans on a USB fan hub (Lian Li UNI FAN / L-Connect, Corsair iCUE, NZXT CAM) are driven by the hub, not the motherboard, so only their own app can set them. Some kernel anti-cheats (e.g. Riot Vanguard) block hardware monitors while they run.' }),
      h?.error ? el('p', { class: 'muted small warn-text', text: `Last setup: ${h.error}` }) : s.error && !busy ? el('p', { class: 'muted small', text: `Status: ${s.error}` }) : null,
      h?.dryRun ? el('p', { class: 'muted small', text: 'Test mode: setup is simulated. Nothing is installed and no task is created.' }) : null,
    ].filter((n) => n !== null));
    return;
  }
  const controllable = s.fans.filter((f) => f.controlId).length;
  const spinning = s.fans.filter((f) => (f.rpm ?? 0) > 0).length;
  badge.className = `badge ${s.fans.length ? 'ok' : 'warn'}`;
  badge.textContent = s.fans.length ? `${spinning}/${s.fans.length} spinning · ${controllable} adjustable` : 'No fans reported';
  const ids = s.fans.map((f) => `${f.id}:${fanModeOf(f, s)}`).join('|') + `#${allow}`;
  if (ids === fanIds && body.querySelector('.fan-grid')) {
    for (const f of s.fans) {
      const card = body.querySelector<HTMLElement>(`.fan-card[data-fan="${CSS.escape(f.id)}"]`);
      if (!card) continue;
      const st = fanStatus(f);
      card.className = `fan-card ${st.cls}${fanModeOf(f, s) === 'curve' ? ' has-curve' : ''}`;
      if (f.controlId) curveLive.get(f.controlId)?.(s);
      card.style.setProperty('--spin', spinFor(f.rpm));
      card.querySelector('.fan-rpm b')!.textContent = f.rpm === null ? '—' : `${Math.round(f.rpm)}`;
      const stEl = card.querySelector('.fan-status')!;
      stEl.className = `fan-status ${st.cls}`;
      stEl.textContent = st.text;
      const range = card.querySelector<HTMLInputElement>('input[type=range]');
      if (range && document.activeElement !== range && f.percent !== null) {
        range.value = String(Math.round(f.percent));
        range.style.setProperty('--hi', `${range.value}%`);
      }
      const out = card.querySelector('.fan-pct');
      if (out && document.activeElement !== range) out.textContent = f.percent === null ? 'Auto' : `${Math.round(f.percent)}%`;
      card.querySelector('.fan-ctl')?.classList.toggle('auto', f.percent === null);
      card.querySelector('.fan-modes [data-mode="auto"]')?.setAttribute('aria-pressed', String(fanModeOf(f, s) === 'auto'));
      card.querySelector('.fan-modes [data-mode="fixed"]')?.setAttribute('aria-pressed', String(fanModeOf(f, s) === 'fixed'));
    }
  } else {
    fanIds = ids;
    curveLive.clear();
    body.replaceChildren(...[
      s.fans.length
        ? el('div', { class: 'fan-grid' }, ...s.fans.map((f) => fanCard(f, allow)))
        : el('p', { class: 'muted', text: 'LibreHardwareMonitor is running but reports no fans. Run it as administrator, or your fans may be on a USB hub (see Fan & RGB apps below).' }),
      allow ? null : el('p', { class: 'muted small', text: 'Turn on "Allow changes to this PC" above to adjust fan speeds.' }),
      el('div', { class: 'temp-row', id: 'fan-temps' }),
      el('p', { class: 'fan-saved', id: 'fan-saved' }),
    ].filter((n) => n !== null));
  }
  const nSaved = Object.keys(s.saved ?? {}).length;
  const savedEl = document.getElementById('fan-saved');
  if (savedEl) {
    savedEl.textContent = nSaved
      ? `${nSaved} fan speed${nSaved === 1 ? '' : 's'} saved. Deism Studio puts ${nSaved === 1 ? 'it' : 'them'} back automatically after the app, LibreHardwareMonitor or the PC restarts. Press Auto to hand a fan back to the BIOS.`
      : 'Speeds you set here are saved and put back automatically after a restart.';
  }
  const hot = (c: number | null) => (c === null ? '' : c >= 85 ? 'bad' : c >= 70 ? 'warn' : 'ok');
  const temps = [...s.temps].filter((t) => t.celsius !== null).sort((a, b) => (b.celsius ?? 0) - (a.celsius ?? 0)).slice(0, 12);
  document.getElementById('fan-temps')?.replaceChildren(
    ...temps.map((t) => el('span', { class: `temp-chip ${hot(t.celsius)}`, title: t.hardware }, el('span', { text: t.name }), el('b', { text: `${Math.round(t.celsius!)}°C` }))),
  );
}

async function setupFans(btn: HTMLButtonElement): Promise<void> {
  btn.disabled = true;
  btn.textContent = 'Waiting for Windows…';
  fanBusyUntil = Date.now() + 60_000;
  toast('Windows will ask for permission once. Setting up can take a minute if LibreHardwareMonitor needs installing.', 'info', 6000);
  const r = await run(api.fans.setup());
  fanBusyUntil = 0;
  if (r) {
    renderFanLive(r);
    toast(r.connected ? 'Fans connected. They connect on their own from now on.' : 'LibreHardwareMonitor is set up. Fans appear here as soon as it has started.', 'success');
  } else void loadFans();
}
let fanHelperSeen: NonNullable<FanSnapshot['helper']> | null = null;
function wireFans(): void {
  // Automatic setup: say what's happening before Windows shows its prompt, and how it ended.
  api.fans.onHelper((h) => {
    const prev = fanHelperSeen;
    fanHelperSeen = h;
    if (h.auto && h.phase === 'setting-up' && prev?.phase !== 'setting-up') {
      toast('Setting up fan control. Windows will ask for permission once; after that, fans connect on their own.', 'info', 10_000);
    } else if (h.auto && prev?.phase === 'setting-up' && h.phase !== 'setting-up') {
      if (h.error) toast(`Fan setup didn't finish: ${h.error}`, 'warning', 10_000, { label: 'Open Fans', run: () => goToSection('system', 'sys-fans') });
      else toast('Fan control is set up. Fans connect on their own from now on.', 'success');
    }
    if (page === 'system') void loadFans();
  });
  $('fan-presets').addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-preset]');
    if (!b) return;
    fanBusyUntil = Date.now() + 2500;
    for (const cancel of curveCancel.values()) cancel();
    const r = await run(api.fans.preset(b.dataset.preset!), `Fans set to ${b.textContent}`);
    if (r) renderFanLive(r);
  });
}

// ------------------------------------------------------------------- BIOS ---

let biosSnap: FirmwareSnapshot | null = null;

async function loadBios(refresh: boolean): Promise<void> {
  if (biosSnap && !refresh) return renderBios();
  const b = $<HTMLButtonElement>('bios-recheck');
  b.disabled = true;
  if (refresh) $('bios-badge').textContent = 'Checking…';
  const r = await api.firmware.state(refresh);
  b.disabled = false;
  if (r.ok) biosSnap = r.data;
  else toast(r.error.message, 'error');
  renderBios();
}

const BIOS_STATUS: Record<FirmwareSnapshot['checks'][number]['status'], { text: string; cls: string }> = {
  good: { text: 'Good', cls: 'ok' },
  change: { text: 'Worth changing', cls: 'warn' },
  info: { text: 'Optional', cls: '' },
  unknown: { text: 'Unknown', cls: '' },
};

function renderBios(): void {
  const s = biosSnap;
  const badge = $('bios-badge');
  const list = $('bios-list');
  if (!s) return;
  if (!s.info) {
    badge.className = 'badge';
    badge.textContent = 'Not readable';
    $('bios-lede').textContent = s.error ?? 'Windows did not report firmware information.';
    list.replaceChildren();
    return;
  }
  const i = s.info;
  const todo = s.checks.filter((c) => c.status === 'change').length;
  badge.className = `badge ${todo ? 'warn' : 'ok'}`;
  badge.textContent = todo ? `${todo} worth changing` : 'All set';
  const maker = i.boardMaker.replace(/Micro-Star International Co\., Ltd\./i, 'MSI').replace(/,? (Inc|Ltd|Co)\.?$/i, '');
  $('bios-lede').textContent =
    `${maker} ${i.boardModel} · BIOS ${i.biosVersion}${i.mode ? ` · ${i.mode} mode` : ''}. ` +
    `Motherboards like this don't let Windows apps change BIOS settings, so Deism Studio checks them, shows where each one is, and restarts you straight into the BIOS (or press ${s.bootKey} while the PC starts). When you're back, it checks again.`;
  $('bios-changes').replaceChildren(
    ...(s.changes.length ? [el('div', { class: 'bios-changed' }, el('strong', { text: 'Since your last visit to the BIOS' }), el('ul', {}, ...s.changes.map((c) => el('li', { text: c }))))] : []),
  );
  list.replaceChildren(
    ...s.checks.map((c) => {
      const st = BIOS_STATUS[c.status];
      const body = el('div', { class: 'body' }, el('div', { class: 'bios-title' }, el('strong', { text: c.title }), el('span', { class: `badge ${st.cls}`, text: st.text })), el('span', { class: 'bios-reading', text: c.reading }));
      if (c.why) body.append(el('span', { class: 'muted small', text: c.why }));
      if (c.steps.length) {
        const det = el('details', { class: 'bios-how' }, el('summary', { text: `How to change it in the ${s.vendorName}` }), el('ol', { class: 'steps' }, ...c.steps.map((t) => el('li', { text: t }))));
        if (c.status === 'change') (det as HTMLDetailsElement).open = true;
        body.append(det);
      }
      return el('li', { class: `bios-row ${c.status}`, 'data-check': c.id }, el('span', { class: 'lvl', 'aria-hidden': 'true' }), body);
    }),
  );
}

async function restartIntoBios(): Promise<void> {
  const s = biosSnap;
  const todo = s?.checks.filter((c) => c.status === 'change') ?? [];
  const body: Node[] = [
    el('p', { text: `Save anything you have open first. Windows asks for permission, then the PC restarts in 5 seconds and opens the ${s?.vendorName ?? 'BIOS'}.` }),
  ];
  if (todo.length) {
    body.push(el('p', { text: 'While you are there:' }), el('ul', { class: 'steps' }, ...todo.map((c) => el('li', { text: `${c.title}: ${c.steps.filter((t) => !/^Press F\d+ (if|and)/.test(t))[0] ?? ''}` }))));
  }
  body.push(el('p', { class: 'muted small', text: 'When you are done, press F10 and choose Yes to save. Back in Windows, open System → BIOS to see your changes. If restarting straight into the BIOS doesn\'t work on this PC, "Advanced startup" opens Windows\' recovery menu: Troubleshoot → Advanced options → UEFI Firmware Settings.' }));
  const r = await openDialog('Restart into the BIOS?', body, [
    { label: 'Restart now', kind: 'primary', value: 'firmware', id: 'dialog-ok' },
    { label: 'Advanced startup', value: 'advanced' },
    { label: 'Cancel', value: 'cancel' },
  ]);
  if (r !== 'firmware' && r !== 'advanced') return;
  const res = await run(api.firmware.restart(r));
  if (res === 'cancelled') toast('Restart cancelled', 'info');
  else if (res === 'restarting') toast(biosSnap?.dryRun ? 'Test mode: the restart was simulated' : 'Restarting in 5 seconds…', 'success');
}

function wireBios(): void {
  $('bios-recheck').addEventListener('click', () => void loadBios(true));
  $('bios-restart').addEventListener('click', () => void restartIntoBios());
}

// ---------------------------------------------------------------- network ---

let netSnap: NetworkSnapshot | null = null;

async function loadNetwork(refresh: boolean): Promise<void> {
  if (netSnap && !refresh) return renderNetwork();
  const badge = $('net-badge');
  badge.textContent = 'Scanning…';
  const r = await run(api.system.network(refresh));
  if (r) netSnap = r;
  if (netSnap?.info) renderNetwork();
  else {
    // Failed (run() already showed the error) or nothing readable: don't leave "Scanning…" up.
    badge.className = 'badge';
    badge.textContent = 'Not scanned';
  }
}

function renderNetwork(): void {
  const n = netSnap;
  if (!n?.info) return;
  const main = n.info.adapters.find((a) => a.gateway) ?? n.info.adapters[0];
  const badge = $('net-badge');
  if (!main) {
    badge.className = 'badge bad';
    badge.textContent = 'Offline';
  } else {
    badge.className = `badge ${main.kind === 'ethernet' ? 'ok' : 'accent'}`;
    const speed = main.linkMbps ? (main.linkMbps >= 1000 ? `${main.linkMbps / 1000} Gbps` : `${main.linkMbps} Mbps`) : '';
    badge.textContent = main.kind === 'ethernet' ? `Wired ${speed}`.trim() : `Wi-Fi${n.info.wifi?.signalPct ? ` ${n.info.wifi.signalPct}%` : ''}`;
  }
  const card = (k: string, v: string, sub = '') => el('div', { class: 'spec' }, el('span', { class: 'k', text: k }), el('span', { class: 'v', text: v || '—' }), sub ? el('span', { class: 's', text: sub }) : null);
  const cards = n.info.adapters.map((a) =>
    card(a.kind === 'wifi' ? 'Wi-Fi adapter' : 'Ethernet adapter', a.description || a.name, [a.linkMbps ? `${a.linkMbps >= 1000 ? `${a.linkMbps / 1000} Gbps` : `${a.linkMbps} Mbps`} link` : '', a.ipv4 ? `IP ${a.ipv4}` : '', a.gateway ? `router ${a.gateway}` : '', a.dns.length ? `DNS ${a.dns.join(', ')}` : ''].filter(Boolean).join(' · ')),
  );
  const w = n.info.wifi;
  if (w) cards.push(card('Wi-Fi signal', w.signalPct !== null ? `${w.signalPct}%` : 'Unknown', [w.radio, w.channel ? `channel ${w.channel}` : '', w.rxMbps ? `${w.rxMbps} Mbps` : ''].filter(Boolean).join(' · ')));
  if (!cards.length) cards.push(card('Network', 'No connected adapter found'));
  $('net-adapters').replaceChildren(...cards);
  const maxAvg = Math.max(30, ...n.pings.map((p) => p.avgMs ?? 0));
  $('net-results').replaceChildren(
    ...n.pings.map((p, i) => {
      const bar = el('span', {});
      bar.style.width = `${p.avgMs === null ? 100 : Math.max(4, (p.avgMs / maxAvg) * 100)}%`;
      bar.style.animationDelay = `${i * 90}ms`;
      if (p.avgMs === null || p.avgMs > 60 || p.lossPct > 2) bar.classList.add('slow');
      const row = el(
        'div',
        { class: 'net-row' },
        el('span', { text: p.label }),
        el('div', { class: 'bar' }, bar),
        el('span', { class: 'nums' }, p.avgMs === null ? 'no reply' : el('strong', { text: `${p.avgMs} ms` }), p.avgMs === null ? '' : ` · jitter ${p.jitterMs ?? 0} · loss ${p.lossPct}%`),
      );
      row.style.animationDelay = `${i * 90}ms`;
      return row;
    }),
  );
  $('net-recs').replaceChildren(
    ...n.recommendations.map((r) => el('li', { class: `rec ${r.level}` }, el('span', { class: 'lvl', 'aria-hidden': 'true' }), el('div', { class: 'body' }, el('strong', { text: r.title }), r.detail ? el('span', { text: r.detail }) : null))),
  );
}

function wireNetwork(): void {
  $('net-run').addEventListener('click', async () => {
    const b = $<HTMLButtonElement>('net-run');
    b.disabled = true;
    b.textContent = 'Testing…';
    try {
      const host = $<HTMLInputElement>('net-host').value.trim();
      const r = await run(api.system.latency(host || null));
      if (r) {
        netSnap = r;
        renderNetwork();
      }
    } finally {
      b.disabled = false;
      b.textContent = 'Run latency test';
    }
  });
}

function wireSystem(): void {
  $('sys-refresh').addEventListener('click', () => void loadSystem(true));
  $('set-allowSystemChanges').addEventListener('change', () => window.setTimeout(() => void loadSystem(), 150));
  $('sys-restore').addEventListener('click', async () => {
    const r = await openDialog('Restore originals', [el('p', { text: 'Put every Windows setting Deism Studio changed back to how it was before?' })], [
      { label: 'Restore', kind: 'primary', value: 'ok', id: 'dialog-ok' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (r === 'ok') applySys(await run(api.system.restoreTweaks(), 'Original settings restored'));
  });
  $('color-reset').addEventListener('click', async () => {
    const s = await run(api.system.resetColor(), 'Screen colour reset');
    if (s) {
      colorDraft = { ...s.color };
      $('color-controls').replaceChildren();
      applySys(s);
    }
  });
}

// ----------------------------------------------------------- performance ---
// Frame rate, 1% lows, CPU/GPU load and temperatures per play session, what held the
// game back, and whether a settings change helped. Numbers are measured, never guessed.

let perfSt: PerfState | null = null;
/** Re-renders the open game Settings dialog's "FPS & stats" tab, if any. */
let perfPaneRefresh: (() => void) | null = null;

function applyPerf(s: PerfState | null): void {
  if (!s) return;
  const liveBefore = perfSt?.live?.profileId ?? null;
  const countBefore = perfSt?.sessions.length ?? -1;
  perfSt = s;
  renderPerf();
  perfPaneRefresh?.();
  if (page === 'dashboard') {
    renderPerfWidget();
    renderHeroLive();
    // The game tiles and backdrop only change when a game starts or stops.
    if ((s.live?.profileId ?? null) !== liveBefore || s.sessions.length !== countBefore) {
      renderGamesWidget();
      renderBackdrop();
    }
  }
}

const fps0 = (v: number | null) => (v === null ? '–' : String(Math.round(v)));
/** Play time: "45 s", "12 min", "1 h 5 min". */
const playTime = (sec: number) => (sec < 60 ? `${Math.round(sec)} s` : sec < 3600 ? `${Math.round(sec / 60)} min` : `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min`);
const BOTTLENECK: Record<Bottleneck, { label: string; cls: string; help: string }> = {
  gpu: { label: 'Graphics card limited', cls: 'warn', help: 'The graphics card was busy nearly all the time.' },
  cpu: { label: 'CPU limited', cls: 'warn', help: 'The graphics card waited on the CPU or the game engine.' },
  capped: { label: 'At your frame cap', cls: 'ok', help: 'The PC had headroom left.' },
  balanced: { label: 'Balanced', cls: 'ok', help: 'Neither part held the other back for long.' },
};

const svgNs = 'http://www.w3.org/2000/svg';
function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const e = document.createElementNS(svgNs, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

/** A small line of values (no axes), for tiles. */
function sparkline(values: (number | null)[], cls = 'spark'): SVGElement {
  const w = 120;
  const h = 32;
  const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, class: cls, 'aria-hidden': 'true', preserveAspectRatio: 'none' });
  const v = values.map((x) => (x === null ? null : x));
  const nums = v.filter((x): x is number => x !== null);
  if (nums.length < 2) return svg;
  const lo = Math.min(...nums) * 0.9;
  const hi = Math.max(...nums) * 1.05 || 1;
  const pts = v.map((x, i) => (x === null ? null : `${((i / (v.length - 1)) * w).toFixed(1)},${(h - ((x - lo) / (hi - lo || 1)) * (h - 4) - 2).toFixed(1)}`)).filter(Boolean);
  svg.append(svgEl('polyline', { points: pts.join(' '), fill: 'none', 'stroke-width': 1.5, 'vector-effect': 'non-scaling-stroke' }));
  return svg;
}

/** Session chart: fps (left scale) with GPU and CPU use (0-100%, right scale). */
function perfChart(timeline: PerfSample[], refreshHz: number | null): HTMLElement {
  const w = 720;
  const h = 200;
  const pad = { l: 40, r: 40, t: 10, b: 22 };
  const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, class: 'perf-chart', role: 'img', 'aria-label': 'Frame rate, GPU and CPU use over the session' });
  const fpsVals = timeline.map((s) => s.fps).filter((x): x is number => x !== null);
  const fpsMax = Math.max(60, ...fpsVals, refreshHz ?? 0) * 1.08;
  const dur = Math.max(1, timeline[timeline.length - 1]?.t ?? 1);
  const X = (t: number) => pad.l + (t / dur) * (w - pad.l - pad.r);
  const Yf = (f: number) => pad.t + (1 - f / fpsMax) * (h - pad.t - pad.b);
  const Yp = (p: number) => pad.t + (1 - p / 100) * (h - pad.t - pad.b);
  // grid + labels
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + (i / 4) * (h - pad.t - pad.b);
    svg.append(svgEl('line', { x1: pad.l, x2: w - pad.r, y1: y, y2: y, class: 'grid' }));
    const fl = svgEl('text', { x: pad.l - 6, y: y + 4, class: 'axis', 'text-anchor': 'end' });
    fl.textContent = String(Math.round(fpsMax * (1 - i / 4)));
    const pl = svgEl('text', { x: w - pad.r + 6, y: y + 4, class: 'axis' });
    pl.textContent = `${100 - i * 25}%`;
    svg.append(fl, pl);
  }
  const mins = Math.round(dur / 60000);
  const tl = svgEl('text', { x: w - pad.r, y: h - 4, class: 'axis', 'text-anchor': 'end' });
  tl.textContent = mins >= 1 ? `${mins} min` : `${Math.round(dur / 1000)} s`;
  svg.append(tl);
  if (refreshHz) svg.append(svgEl('line', { x1: pad.l, x2: w - pad.r, y1: Yf(refreshHz), y2: Yf(refreshHz), class: 'hz' }));
  const line = (f: (s: PerfSample) => number | null, Y: (v: number) => number, cls: string) => {
    const pts = timeline.map((s) => {
      const v = f(s);
      return v === null ? null : `${X(s.t).toFixed(1)},${Y(v).toFixed(1)}`;
    }).filter(Boolean);
    if (pts.length > 1) svg.append(svgEl('polyline', { points: pts.join(' '), class: cls, fill: 'none' }));
  };
  line((s) => s.cpu, Yp, 'cpu');
  line((s) => s.gpu, Yp, 'gpu');
  line((s) => s.fps, Yf, 'fps');
  const legend = el(
    'div',
    { class: 'perf-legend' },
    el('span', { class: 'k fps', text: 'Frame rate (fps)' }),
    el('span', { class: 'k gpu', text: 'GPU use' }),
    el('span', { class: 'k cpu', text: 'CPU use' }),
    refreshHz ? el('span', { class: 'k hz', text: `Your screen: ${Math.round(refreshHz)} Hz` }) : null,
  );
  return el('div', { class: 'perf-chart-wrap' }, svg, legend);
}

function perfStat(label: string, value: string, sub?: string): HTMLElement {
  return el('div', { class: 'perf-stat' }, el('span', { class: 'k', text: label }), el('b', { text: value }), sub ? el('span', { class: 'muted small', text: sub }) : null);
}

/** "Did my change help?" for one game. */
function perfCompareEl(profileId: string): HTMLElement | null {
  const c = perfSt ? compareSetups(perfSt.sessions, profileId) : null;
  if (!c || !c.fpsAvg) return null;
  const sign = (n: number) => (n > 0 ? `+${n}` : String(n));
  const good = c.fpsAvg.pct >= 0;
  return el(
    'div',
    { class: `perf-compare ${good ? 'up' : 'down'}`, 'data-perf-compare': '' },
    el('strong', { text: `${sign(c.fpsAvg.pct)}% average fps since your last settings change` }),
    el('span', { class: 'small', text: `${c.fpsAvg.before} → ${c.fpsAvg.now} fps${c.fps1Low ? ` · 1% lows ${c.fps1Low.before} → ${c.fps1Low.now} (${sign(c.fps1Low.pct)}%)` : ''}` }),
    el('span', { class: 'muted small', text: `Now: ${c.nowLabel}. Before: ${c.beforeLabel}.` }),
  );
}

function perfTipsEl(s: PerfSession): HTMLElement | null {
  const tips = perfTips(s.summary, { refreshHz: perfSt?.refreshHz ?? null, capFps: s.summary.capFps ?? null, fpsTracked: s.fpsTracked });
  return tips.length ? el('ul', { class: 'perf-tips' }, ...tips.map((t) => el('li', { text: t }))) : null;
}

function perfStatsGrid(s: PerfSession): HTMLElement {
  const m = s.summary;
  return el(
    'div',
    { class: 'perf-stats' },
    perfStat('Average', s.fpsTracked ? `${fps0(m.fpsAvg)} fps` : '–', m.frameTimeMs ? `${m.frameTimeMs} ms a frame` : undefined),
    perfStat('1% low', s.fpsTracked ? `${fps0(m.fps1Low)} fps` : '–', 'The slowest 1% of frames'),
    perfStat('Highest', s.fpsTracked ? `${fps0(m.fpsMax)} fps` : '–', perfSt?.refreshHz ? `Screen: ${Math.round(perfSt.refreshHz)} Hz` : undefined),
    perfStat('GPU use', m.gpuAvg === null ? '–' : `${m.gpuAvg}%`, m.gpuMax === null ? undefined : `Peak ${m.gpuMax}%`),
    perfStat('CPU use', `${m.cpuAvg}%`, `Peak ${m.cpuMax}%`),
    perfStat('GPU temp', m.gpuTempMax === null ? '–' : `${Math.round(m.gpuTempMax)}°C`, 'Hottest'),
    perfStat('CPU temp', m.cpuTempMax === null ? '–' : `${Math.round(m.cpuTempMax)}°C`, m.cpuTempMax === null ? 'Needs the fan helper' : 'Hottest'),
    perfStat('Played', playTime(m.seconds), new Date(s.startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })),
  );
}

async function openPerfSession(s: PerfSession): Promise<void> {
  const b = s.summary.bottleneck ? BOTTLENECK[s.summary.bottleneck] : null;
  const body: HTMLElement[] = [
    el('div', { class: 'perf-head' }, b ? el('span', { class: `badge ${b.cls}`, text: b.label, title: b.help }) : null, el('span', { class: 'muted small', text: `Settings: ${s.setupLabel}` })),
    perfStatsGrid(s),
    perfChart(s.timeline, perfSt?.refreshHz ?? null),
  ];
  const newest = perfSt?.sessions.find((x) => x.profileId === s.profileId);
  const cmp = newest?.id === s.id ? perfCompareEl(s.profileId) : null;
  if (cmp) body.push(cmp);
  const tips = perfTipsEl(s);
  if (tips) body.push(el('div', {}, el('strong', { text: 'What would help' }), tips));
  if (!s.fpsTracked) body.push(el('p', { class: 'muted small', text: 'Frame rates weren\'t counted in this session. Turn on FPS counting on the Games page to get them next time.' }));
  dlgClass('perf-dialog');
  const r = await openDialog(`${s.game}: ${new Date(s.startedAt).toLocaleDateString([], { dateStyle: 'medium' })}`, body, [
    { label: 'Close', kind: 'primary', value: 'cancel' },
    { label: 'Delete session', value: 'delete', id: 'perf-del' },
  ]);
  dlgClass(null);
  if (r === 'delete') applyPerf(await run(api.perf.remove({ id: s.id }), 'Session deleted'));
}

/** Adds one extra class to the shared dialog while it's open (removed with null). */
function dlgClass(cls: string | null): void {
  const d = $('dialog');
  d.classList.remove('perf-dialog');
  if (cls) d.classList.add(cls);
}

function fpsSetupEl(): HTMLElement | null {
  const f = perfSt?.fps;
  if (!f || f.state === 'ready') return null;
  const row = el('div', { class: 'perf-setup' }, el('div', { class: 'grow' }, el('strong', { text: f.state === 'needs-signin' ? 'FPS counting: one step left' : 'Count frames per second' }), el('span', { class: 'muted small', text: f.detail })));
  if (f.state === 'off') {
    row.append(
      button('Turn on FPS counting', 'small primary', async () => {
        const ok = await openDialog('Turn on FPS counting?', [
          el('p', { text: 'Deism Studio downloads Intel PresentMon (free, open source) from its official GitHub release and checks its fingerprint. Windows then asks once for administrator permission to add your account to the "Performance Log Users" group, which lets PresentMon read frame times without running as administrator.' }),
          el('p', { class: 'muted small', text: 'It only counts frames of games with a profile, while they run. Takes effect after you sign out of Windows and back in once.' }),
        ], [
          { label: 'Turn on', kind: 'primary', value: 'ok', id: 'dialog-ok' },
          { label: 'Cancel', value: 'cancel' },
        ]);
        if (ok === 'ok') applyPerf(await run(api.perf.enableFps()));
      }, 'perf-fps-on'),
    );
  } else if (f.state === 'needs-signin') {
    row.append(button('Check again', 'small', async () => applyPerf(await run(api.perf.state()))));
  }
  return row;
}

function perfLiveEl(live: NonNullable<PerfState['live']>): HTMLElement {
  const l = live.last;
  return el(
    'div',
    { class: 'perf-live', id: 'perf-live' },
    el('span', { class: 'dot', 'aria-hidden': 'true' }),
    el('strong', { text: `Playing ${live.game}` }),
    el('span', { class: 'perf-live-fps', text: live.fpsTracked && l?.fps ? `${Math.round(l.fps)} fps` : '' }),
    el('span', { class: 'muted', text: [l?.gpu !== null && l?.gpu !== undefined ? `GPU ${Math.round(l.gpu)}%` : null, l?.gpuTemp ? `${Math.round(l.gpuTemp)}°C` : null, l ? `CPU ${Math.round(l.cpu)}%` : null].filter(Boolean).join(' · ') }),
  );
}

/** A live tick while a game runs: only the live numbers change, so only they are redrawn
 *  (rebuilding the lists every 2 s cost CPU during the game and moved keyboard focus). */
function applyPerfLive(s: PerfState): void {
  const prev = perfSt;
  if (!prev || (prev.live?.profileId ?? null) !== (s.live?.profileId ?? null) || prev.fps.state !== s.fps.state || prev.live?.fpsTracked !== s.live?.fpsTracked) return applyPerf(s);
  perfSt = s;
  const box = document.getElementById('perf-live');
  if (box && s.live) box.replaceWith(perfLiveEl(s.live));
  if (page === 'dashboard') {
    renderPerfWidget();
    renderHeroLive();
  }
}

function renderPerf(): void {
  const box = document.getElementById('games-perf');
  if (!box || !perfSt) return;
  const s = perfSt;
  const live = s.live;
  const head = el('div', { class: 'card-head' }, el('h2', { id: 'games-perf-h', text: 'Performance' }), el('span', { class: `badge${s.fps.state === 'ready' ? ' ok' : ''}`, text: s.fps.state === 'ready' ? 'FPS counting on' : 'FPS counting off' }));
  const parts: (HTMLElement | null)[] = [head, el('p', { class: 'muted small', text: 'Every time you play a game with a profile: frame rate, 1% lows, CPU and GPU load and temperatures, what held it back, and whether your last change helped.' }), fpsSetupEl()];
  if (live) parts.push(perfLiveEl(live));
  const latest = new Map<string, PerfSession>();
  for (const x of s.sessions) if (!latest.has(x.profileId)) latest.set(x.profileId, x);
  if (!latest.size) {
    parts.push(el('p', { class: 'perf-empty muted', text: live ? 'The session shows up here when the game closes.' : 'Play a game that has a profile. When it closes, its session shows up here.' }));
  } else {
    parts.push(
      el(
        'div',
        { class: 'perf-list' },
        ...[...latest.values()].map((x) => {
          const m = x.summary;
          const b = m.bottleneck ? BOTTLENECK[m.bottleneck] : null;
          const cmp = compareSetups(s.sessions, x.profileId);
          const tile = el(
            'button',
            { type: 'button', class: 'perf-tile', 'data-session': x.id, 'aria-label': `${x.game} performance details` },
            artBox({ profileId: x.profileId, steamAppId: gamesSnap?.profiles.find((g) => g.id === x.profileId)?.steamAppId ?? null, name: x.game }, 'thumb'),
            el(
              'span',
              { class: 'perf-tile-main' },
              el('strong', { text: x.game }),
              el('span', { class: 'muted small', text: `${ago(new Date(x.endedAt).toISOString())} · ${playTime(m.seconds)}` }),
              b ? el('span', { class: `badge ${b.cls}`, text: b.label }) : null,
            ),
            el(
              'span',
              { class: 'perf-tile-fps' },
              el('b', { text: x.fpsTracked ? fps0(m.fpsAvg) : `${m.gpuAvg ?? '–'}%` }),
              el('span', { class: 'muted small', text: x.fpsTracked ? `fps avg · 1% low ${fps0(m.fps1Low)}` : 'GPU use' }),
              cmp?.fpsAvg ? el('span', { class: `perf-delta ${cmp.fpsAvg.pct >= 0 ? 'up' : 'down'}`, text: `${cmp.fpsAvg.pct >= 0 ? '+' : ''}${cmp.fpsAvg.pct}% since last change` }) : null,
            ),
            sparkline(x.timeline.map((t) => (x.fpsTracked ? t.fps : t.gpu))),
          );
          tile.addEventListener('click', () => void openPerfSession(x));
          return tile;
        }),
      ),
    );
  }
  box.replaceChildren(...parts.filter((p): p is HTMLElement => p !== null));
}

/** The "FPS & stats" tab in a game's Settings. */
function perfPaneFor(p: GameProfile): HTMLElement {
  const pane = el('div', { class: 'gs-pane-inner perf-pane' });
  const draw = () => {
    const mine = (perfSt?.sessions ?? []).filter((s) => s.profileId === p.id);
    const last = mine[0];
    const parts: (HTMLElement | null)[] = [fpsSetupEl()];
    if (perfSt?.live?.profileId === p.id) parts.push(el('p', { class: 'perf-live small', text: `Playing now${perfSt.live.last?.fps ? `: ${Math.round(perfSt.live.last.fps)} fps` : ''}. The full session shows here when the game closes.` }));
    if (!last) {
      parts.push(el('p', { class: 'muted', text: `No sessions yet. Play ${p.name} once and its frame rate, 1% lows and what held it back show up here, then how each change you make here affects them.` }));
    } else {
      const best = Math.max(...mine.map((s) => s.summary.fpsMax ?? 0));
      parts.push(perfCompareEl(p.id) ?? el('p', { class: 'muted small', text: 'Change a setting and play again: this tab then shows how much fps it gained or lost.' }));
      if (best > 0) parts.push(el('p', { class: 'small', text: `Highest frame rate seen: ${Math.round(best)} fps${perfSt?.refreshHz ? ` (your screen shows up to ${Math.round(perfSt.refreshHz)})` : ''}.` }));
      parts.push(el('strong', { text: `Last session (${ago(new Date(last.endedAt).toISOString())})` }), perfStatsGrid(last));
      const tips = perfTipsEl(last);
      if (tips) parts.push(el('strong', { text: 'What would help' }), tips);
      parts.push(button('Last session details…', 'small', () => {
        // Open the session only after this dialog has finished closing: its "close" event comes
        // later, and would otherwise be taken as the session dialog closing (dead buttons).
        const d = $<HTMLDialogElement>('dialog');
        d.addEventListener('close', () => window.setTimeout(() => void openPerfSession(last), 0), { once: true });
        d.close('cancel');
      }));
    }
    pane.replaceChildren(...parts.filter((x): x is HTMLElement => x !== null));
  };
  draw();
  perfPaneRefresh = draw;
  return pane;
}

function wirePerf(): void {
  // PC check reports that arrived in the background (a notification click opens the report).
  api.pc.onChanged((s) => {
    if (pcBound) renderPcCheck(s);
    if (s.open) {
      navigate('pccheck');
      void openPcReport(s.open);
    } else toast('New PC check report', 'success');
  });
  api.perf.onChanged((s) => (s.sessions === null ? applyPerfLive({ ...s, sessions: perfSt?.sessions ?? [] }) : applyPerf(s as PerfState)));
  void api.perf.state().then((r) => r.ok && applyPerf(r.data));
}

// ---------------------------------------------------------------- games ---

let gamesSnap: GamesSnapshot | null = null;
let detected: DetectedGame[] | null = null;

function applyGames(g: GamesSnapshot | null): void {
  if (!g) return;
  gamesSnap = g;
  renderGames();
  if (page === 'dashboard') {
    renderGamesWidget();
    renderBackdrop();
    if (homeEdit) layoutWidgets();
  }
}

function profileSummary(p: GameProfile): HTMLElement[] {
  const chips: HTMLElement[] = [];
  chips.push(el('span', { class: 'chip', text: `EQ: ${p.eqPresetId ? presetName(p.eqPresetId) : 'unchanged'}` }));
  if (p.rgb.enabled) {
    const sw = el('span', { class: 'sw' });
    sw.style.background = p.rgb.color;
    chips.push(el('span', { class: 'chip' }, sw, 'RGB'));
  }
  if (p.display.enabled) chips.push(el('span', { class: 'chip', text: `Screen: ${p.display.vibrance !== null ? `vibrance ${p.display.vibrance}%` : 'custom colour'}` }));
  if (p.resolution.enabled) chips.push(el('span', { class: 'chip', text: `${p.resolution.width}×${p.resolution.height}${p.resolution.stretch ? ' stretched' : ''}` }));
  if (p.powerPlan !== 'unchanged') chips.push(el('span', { class: 'chip', text: p.powerPlan === 'high' ? 'High performance' : 'Balanced' }));
  return chips;
}

// ----------------------------------------------------------------- music ---
// Spotify (or whatever shows in Windows' media overlay): now playing,
// transport, Spotify's app volume and search. Updates in place.

let mediaSnap: MediaState | null = null;
let mediaThumb: string | null = null;
let mediaTrackKey = '';
let mediaPoll: number | undefined;
let mediaTick: number | undefined;
let mediaBusyUntil = 0;
const musicViews: ((s: MediaState | null) => void)[] = [];

const ICONS = {
  prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5v14M19 5 9 12l10 7z"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 5v14M5 5l10 7-10 7z"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
  note: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5l11-2v13M9 18a3 3 0 1 1-3-3 3 3 0 0 1 3 3zm11-2a3 3 0 1 1-3-3 3 3 0 0 1 3 3z"/></svg>',
};

const mmss = (s: number | null) => (s === null ? '–:––' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);

function iconBtn(cls: string, label: string, html: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', { type: 'button', class: `mbtn ${cls}`, 'aria-label': label, title: label });
  b.innerHTML = html;
  b.addEventListener('click', onClick);
  return b;
}

async function mediaCmd(op: 'toggle' | 'next' | 'prev' | 'open'): Promise<void> {
  mediaBusyUntil = Date.now() + 1200;
  if (op === 'toggle' && mediaSnap) {
    mediaSnap = { ...mediaSnap, playing: !mediaSnap.playing }; // instant feedback
    musicViews.forEach((v) => v(mediaSnap));
  }
  const r = await api.media.command(op);
  if (!r.ok) {
    toast(r.error.message, 'error');
    return;
  }
  if (op !== 'open') window.setTimeout(() => void refreshMedia(true), op === 'toggle' ? 250 : 600);
}

/** Build a player into `host`; returns its updater. */
function musicView(host: HTMLElement, compact: boolean): (s: MediaState | null) => void {
  const art = el('div', { class: 'm-art' });
  const title = el('strong', { class: 'm-title' });
  const sub = el('span', { class: 'm-sub muted small' });
  const fill = el('span', { class: 'fill' });
  const pos = el('span', { class: 'm-time' });
  const dur = el('span', { class: 'm-time' });
  const prev = iconBtn('prev', 'Previous track', ICONS.prev, () => void mediaCmd('prev'));
  const play = iconBtn('play', 'Play / pause', ICONS.play, () => void mediaCmd('toggle'));
  const next = iconBtn('next', 'Next track', ICONS.next, () => void mediaCmd('next'));
  const vol = el('input', { type: 'range', min: 0, max: 100, step: 1, class: 'm-vol', 'aria-label': 'Spotify volume' });
  const volOut = el('span', { class: 'm-volv muted small' });
  let volTimer: number | undefined;
  vol.addEventListener('input', () => {
    mediaBusyUntil = Date.now() + 1500;
    volOut.textContent = `${vol.value}%`;
    window.clearTimeout(volTimer);
    volTimer = window.setTimeout(() => void api.media.volume(Number(vol.value)).then((r) => !r.ok && toast(r.error.message, 'warning')), 60);
  });
  const q = el('input', { type: 'text', class: 'm-q', placeholder: 'Search Spotify', 'aria-label': 'Search Spotify', maxlength: 200, spellcheck: 'false', autocomplete: 'off' });
  const form = el('form', { class: 'm-search', role: 'search' }, q, el('button', { type: 'submit', class: 'btn small', text: 'Search' }));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (q.value.trim()) void run(api.media.search(q.value), 'Opening Spotify search');
  });
  const openBtn = button('Open Spotify', 'small ghost', () => void mediaCmd('open'));
  const empty = el('div', { class: 'm-empty' }, el('p', { class: 'muted small', text: 'Nothing is playing. Start something in Spotify (or any music app) and it shows up here.' }), openBtn);
  const player = el(
    'div',
    { class: 'm-player' },
    art,
    el('div', { class: 'm-info' }, title, sub, el('div', { class: 'm-progress' }, pos, el('div', { class: 'bar' }, fill), dur)),
    el('div', { class: 'm-controls' }, prev, play, next),
  );
  const volRow = el('div', { class: 'm-volrow' }, el('span', { class: 'muted small', text: 'Volume' }), vol, volOut);
  host.replaceChildren(player, empty, ...(compact ? [] : [volRow, form]));

  return (s) => {
    const has = Boolean(s?.found && (s.title || s.artist));
    player.hidden = !has;
    empty.hidden = has;
    if (!compact) {
      volRow.hidden = !has;
    }
    if (!s || !has) return;
    title.textContent = s.title || 'Unknown track';
    sub.textContent = [s.artist, s.album].filter(Boolean).join(' · ') || (s.app ?? '');
    title.title = title.textContent;
    sub.title = sub.textContent;
    play.innerHTML = s.playing ? ICONS.pause : ICONS.play;
    play.setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
    play.title = s.playing ? 'Pause' : 'Play';
    prev.disabled = !s.canPrev;
    next.disabled = !s.canNext;
    const p = s.position ?? 0;
    pos.textContent = mmss(s.position);
    dur.textContent = mmss(s.duration);
    fill.style.width = s.duration ? `${Math.min(100, (p / s.duration) * 100)}%` : '0%';
    if (mediaThumb) {
      let img = art.querySelector('img');
      if (!img) {
        img = el('img', { alt: '' });
        art.replaceChildren(img);
      }
      if (img.src !== mediaThumb) img.src = mediaThumb;
    } else if (!art.querySelector('svg')) art.innerHTML = ICONS.note;
    if (!compact) {
      vol.disabled = s.volume === null;
      if (document.activeElement !== vol && s.volume !== null) vol.value = String(s.volume);
      volOut.textContent = s.volume === null ? 'Available while Spotify is playing' : `${vol.value}%`;
    }
  };
}

async function refreshMedia(force = false): Promise<void> {
  if (!force && Date.now() < mediaBusyUntil) return;
  const keyBefore = mediaTrackKey;
  const r = await api.media.state(false);
  if (!r.ok) return;
  let s = r.data;
  const key = `${s.title}|${s.artist}|${s.album}`;
  if (key !== keyBefore && s.found) {
    mediaTrackKey = key;
    const t = await api.media.state(true);
    if (t.ok) {
      s = t.data;
      mediaThumb = t.data.thumb;
    }
  }
  mediaSnap = s;
  musicViews.forEach((v) => v(s));
  const badge = document.getElementById('aud-music-badge');
  if (badge) {
    badge.className = `badge ${s.found && s.playing ? 'ok' : ''}`;
    badge.textContent = !s.found ? (s.spotifyRunning ? 'Spotify open' : 'Not playing') : s.playing ? (s.isSpotify ? 'Playing on Spotify' : 'Playing') : 'Paused';
  }
}

function startMediaPolling(): void {
  void refreshMedia(true);
  window.clearInterval(mediaPoll);
  mediaPoll = window.setInterval(() => {
    const visible = page === 'audio' || (page === 'dashboard' && widgetOrder().includes('music'));
    if (!visible) {
      // Stop both timers: the progress tick re-renders hidden music views every 500 ms otherwise.
      window.clearInterval(mediaPoll);
      window.clearInterval(mediaTick);
      return;
    }
    if (!document.hidden) void refreshMedia();
  }, 2000);
  // Smooth progress between polls.
  window.clearInterval(mediaTick);
  mediaTick = window.setInterval(() => {
    if (!mediaSnap?.playing || mediaSnap.position === null) return;
    mediaSnap = { ...mediaSnap, position: Math.min(mediaSnap.duration ?? Infinity, mediaSnap.position + 0.5) };
    musicViews.forEach((v) => v(mediaSnap));
  }, 500);
}

function wireMusic(): void {
  musicViews.push(musicView($('aud-music'), false), musicView($('w-music-body'), true));
}

// ----------------------------------------------------------------- watch ---

let watchTab: 'live' | 'stream' = 'live';

function openService(s: WatchService, external = s.drm): void {
  if (external) void run(api.system.open(`watch:${s.id}`), `Opening ${s.name} in your browser`);
  else openInBrowser(s.url);
}

function serviceTile(s: WatchService): HTMLElement {
  const main = el(
    'button',
    { type: 'button', class: 'svc-main', 'data-service': s.id, title: s.drm ? `${s.name} opens in your default browser` : `Watch ${s.name} here` },
    iconBox(`watch:${s.id}`, s.name, 'svc-logo'),
    el('span', { class: 'svc-text' }, el('strong', { text: s.name }), el('span', { class: 'muted small', text: s.note })),
  );
  main.addEventListener('click', () => openService(s));
  const tags = el('div', { class: 'svc-tags' }, el('span', { class: `tag ${s.free ? 'free' : 'paid'}`, text: s.free ? 'Free' : 'Subscription' }), s.region ? el('span', { class: 'tag region', text: s.region }) : null, s.drm ? el('span', { class: 'tag ext', text: 'Opens in browser' }) : null);
  const alt = s.drm ? null : button('Open in browser', 'small ghost', () => openService(s, true));
  return el('div', { class: 'svc' }, main, el('div', { class: 'svc-foot' }, tags, alt));
}

function renderWatch(): void {
  document.querySelectorAll<HTMLButtonElement>('#watch-tabs [data-tab]').forEach((b) => {
    const on = b.dataset.tab === watchTab;
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-selected', String(on));
  });
  const list = WATCH_SERVICES.filter((s) => s.kind === watchTab);
  const groups: [string, WatchService[]][] = watchTab === 'live'
    ? [['Free live channels', list.filter((s) => s.free)], ['Cable & live-TV logins', list.filter((s) => !s.free)]]
    : [['Free', list.filter((s) => s.free)], ['Subscriptions', list.filter((s) => !s.free)]];
  $('watch-body').replaceChildren(
    ...groups.map(([title, items]) => el('section', { class: 'svc-group' }, el('h2', { text: title }), el('div', { class: 'svc-grid' }, ...items.map(serviceTile)))),
  );
}

function wireWatch(): void {
  $('watch-tabs').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-tab]');
    if (!b) return;
    watchTab = b.dataset.tab as 'live' | 'stream';
    renderWatch();
  });
  $<HTMLFormElement>('watch-search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $<HTMLInputElement>('watch-search').value.trim();
    if (q) openInBrowser(whereToWatchUrl(q));
  });
}
// ---------------------------------------------------------------- guides ---

let guideCat: GuideCategory | 'all' = 'all';
let guideId = GUIDES[0]!.id;

function guideMatches(): Guide[] {
  const found = searchGuides($<HTMLInputElement>('guide-search').value);
  return guideCat === 'all' ? found : found.filter((g) => g.cat === guideCat);
}

function renderGuideCats(): void {
  const cats: (GuideCategory | 'all')[] = ['all', ...GUIDE_CATEGORIES];
  $('guide-cats').replaceChildren(
    ...cats.map((c) => {
      const b = el('button', { type: 'button', class: 'guide-chip', 'aria-pressed': String(c === guideCat), text: c === 'all' ? 'All' : c });
      b.addEventListener('click', () => {
        guideCat = c;
        renderGuideCats();
        renderGuides();
      });
      return b;
    }),
  );
}

function renderGuides(): void {
  const list = guideMatches();
  if (list.length && !list.some((g) => g.id === guideId)) guideId = list[0]!.id;
  const ul = $('guide-list');
  if (!list.length) {
    ul.replaceChildren(el('li', { class: 'muted small guide-none', text: 'No guide for that yet. Try a shorter word, like "sound" or "wifi".' }));
  } else {
    ul.replaceChildren(
      ...list.map((g) => {
        const b = el('button', { type: 'button', class: 'guide-item', 'aria-current': g.id === guideId ? 'true' : undefined, 'data-guide': g.id }, el('span', { class: 'guide-item-title', text: g.title }), el('span', { class: 'guide-item-cat', text: g.cat }));
        b.addEventListener('click', () => {
          guideId = g.id;
          renderGuides();
          if (window.matchMedia('(max-width: 900px)').matches) $('guide-view').scrollIntoView({ block: 'start' });
        });
        return el('li', {}, b);
      }),
    );
  }
  const g = list.find((x) => x.id === guideId);
  const view = $('guide-view');
  if (!g) {
    view.replaceChildren();
    view.hidden = true;
    return;
  }
  view.hidden = false;
  const copy = el('button', { type: 'button', class: 'btn small', id: 'guide-copy', text: 'Copy' });
  copy.addEventListener('click', async () => {
    if (await run(api.copy(guideText(g)))) {
      copy.textContent = 'Copied';
      window.setTimeout(() => (copy.textContent = 'Copy'), 1600);
    }
  });
  const go = g.app ? el('button', { type: 'button', class: 'btn small primary', text: g.app.label }) : null;
  if (go && g.app) {
    const a = g.app;
    go.addEventListener('click', () => (a.section ? goToSection(a.nav, a.section) : navigate(a.nav)));
  }
  view.replaceChildren(
    el('header', { class: 'guide-head' }, el('div', {}, el('p', { class: 'guide-cat', text: g.cat }), el('h2', { id: 'guide-title', text: g.title })), el('div', { class: 'guide-actions' }, copy, go)),
    el('ol', { class: 'guide-steps' }, ...g.steps.map((s) => el('li', { text: s }))),
  );
  if (g.tip) view.append(el('p', { class: 'guide-tip', text: `Tip: ${g.tip}` }));
}

function openGuide(id: string): void {
  guideId = id;
  guideCat = 'all';
  $<HTMLInputElement>('guide-search').value = '';
  renderGuideCats();
  navigate('guides');
}

function wireGuides(): void {  renderGuideCats();
  $<HTMLFormElement>('guide-search-form').addEventListener('submit', (e) => e.preventDefault());
  $('guide-search').addEventListener('input', () => renderGuides());
}
// ------------------------------------------------------ logitech scripts ---

function renderLogi(): void {
  const ghub = sysSnap?.vendors?.find((v) => v.id === 'ghub');
  const open = $<HTMLButtonElement>('logi-open');
  open.hidden = !ghub;
  open.disabled = !ghub?.canOpen;
}

function wireLogi(): void {
  $('logi-open').addEventListener('click', () => void run(api.system.open('vendor:ghub')));
  $('logi-list').replaceChildren(
    ...LOGI_SCRIPTS.map((s) => {
      const pre = el('pre', { class: 'logi-code', hidden: true }, el('code', { text: s.code }));
      const show = button('Show script', 'small', () => {
        pre.hidden = !pre.hidden;
        show.textContent = pre.hidden ? 'Show script' : 'Hide script';
      });
      const copy = button('Copy', 'small primary', async () => {
        if (await run(api.copy(s.code))) toast(`"${s.title}" copied. Paste it into G HUB's script editor.`, 'success', 3000);
      });
      return el('div', { class: 'logi-item', 'data-script': s.id }, el('div', { class: 'body' }, el('strong', { text: s.title }), el('span', { class: 'muted small', text: s.description })), el('div', { class: 'logi-actions' }, show, copy), pre);
    }),
  );
}
// ------------------------------------------------------------ game art ---

/** 'banner' = a wide picture that fills the card; 'icon' = the game's own logo on a plain backdrop. */
interface GameArtView {
  url: string;
  kind: 'banner' | 'icon';
}
const artCache = new Map<string, Promise<GameArtView | null>>();

function artFor(q: { profileId?: string | null; steamAppId?: number | null; name: string }, fresh = false): Promise<GameArtView | null> {
  const key = `${q.profileId ?? ''}|${q.steamAppId ?? ''}|${q.name.toLowerCase()}`;
  if (!fresh && artCache.has(key)) return artCache.get(key)!;
  const p = api.games.art({ profileId: q.profileId ?? null, steamAppId: q.steamAppId ?? null, name: q.name }).then((r) => (r.ok ? r.data : null));
  artCache.set(key, p);
  return p;
}

/** Picture box: shows the game's art when it arrives, a letter tile until then (or if there is none). */
function artBox(q: { profileId?: string | null; steamAppId?: number | null; name: string }, cls: string, lookup = true): HTMLElement {
  // "League of Legends" → LL: small words don't count.
  const words = q.name.replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  const main = words.filter((w) => !/^(of|the|and|a|an|to|in|on|for)$/i.test(w));
  const initials = (main.length ? main : words).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
  // Initials for small tiles; the full name for big ones (and under a logo).
  const box = el('div', { class: `game-art ${cls}`, 'aria-hidden': 'true' }, el('span', { class: 'game-initials', text: initials }), el('span', { class: 'game-title', text: q.name }));
  // a stable tint per game for the letter tile
  let h = 0;
  for (const c of q.name) h = (h * 31 + c.charCodeAt(0)) % 360;
  box.style.setProperty('--tint', String(h));
  if (!lookup) return box;
  void artFor(q).then((art) => {
    if (!art) return;
    const img = el('img', { src: art.url, alt: '', draggable: 'false' });
    img.addEventListener('load', () => {
      if (art.kind === 'icon') {
        // The game's own logo: centred on a flat backdrop in the logo's colour.
        box.classList.add('logo-art');
        const bg = logoBackdrop(img);
        if (bg) box.style.setProperty('--logo-bg', bg);
      } else if (Math.abs(img.naturalWidth / Math.max(1, img.naturalHeight) / ART_RATIO - 1) > 0.04) {
        // Not the tile's shape (a Steam header or your own picture): show all of it, never crop,
        // on a dark backdrop in the picture's own colour.
        box.classList.add('fit-whole');
        box.style.setProperty('--fit-bg', pictureBackdrop(img));
      }
      box.classList.add('has-art');
    });
    box.append(img);
  });
  return box;
}

/** Game tiles have the shape of Steam's capsule pictures (616 x 353), so those fill them exactly. */
const ART_RATIO = 616 / 353;

/** A dark flat colour from a picture's average, for the space beside a picture shown whole. */
function pictureBackdrop(img: HTMLImageElement): string {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0, 16, 16);
    const d = g.getImageData(0, 0, 16, 16).data;
    let r = 0;
    let gr = 0;
    let b = 0;
    for (let i = 0; i < d.length; i += 4) {
      r += d[i]!;
      gr += d[i + 1]!;
      b += d[i + 2]!;
    }
    const n = d.length / 4;
    const k = 0.32; // dark enough that white text and the picture stand out
    return `rgb(${Math.round((r / n) * k)} ${Math.round((gr / n) * k)} ${Math.round((b / n) * k)})`;
  } catch {
    return '#121417';
  }
}

/** A dark, flat backdrop in a logo's main colour (null if the logo has no clear colour). */
function logoBackdrop(img: HTMLImageElement): string | null {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0, 32, 32);
    const d = g.getImageData(0, 0, 32, 32).data;
    let r = 0;
    let gr = 0;
    let b = 0;
    let w = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3]! < 128) continue;
      const mx = Math.max(d[i]!, d[i + 1]!, d[i + 2]!);
      const mn = Math.min(d[i]!, d[i + 1]!, d[i + 2]!);
      const sat = mx === 0 ? 0 : (mx - mn) / mx;
      const wt = 0.05 + sat * sat; // colourful pixels decide the hue
      r += d[i]! * wt;
      gr += d[i + 1]! * wt;
      b += d[i + 2]! * wt;
      w += wt;
    }
    if (w === 0) return null;
    const [R, G, B] = [r / w / 255, gr / w / 255, b / w / 255];
    const mx = Math.max(R, G, B);
    const mn = Math.min(R, G, B);
    if (mx - mn < 0.08) return null;
    let h = mx === R ? (G - B) / (mx - mn) : mx === G ? 2 + (B - R) / (mx - mn) : 4 + (R - G) / (mx - mn);
    h = (h * 60 + 360) % 360;
    return `hsl(${Math.round(h)} 28% 13%)`;
  } catch {
    return null;
  }
}
// ------------------------------------------------------- real pictures ---

const iconCache = new Map<string, Promise<string | null>>();

function iconFor(key: string): Promise<string | null> {
  if (!iconCache.has(key)) iconCache.set(key, api.icon(key).then((r) => (r.ok ? r.data : null)));
  return iconCache.get(key)!;
}

/**
 * How a logo should sit on its tile: 'opaque' (a full square picture: fill the tile),
 * 'light' (white logo on a see-through background: dark tile) or 'dark' (light tile).
 */
function logoKind(img: HTMLImageElement): 'opaque' | 'light' | 'dark' {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 24;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0, 24, 24);
    const d = g.getImageData(0, 0, 24, 24).data;
    let lum = 0;
    let n = 0;
    let transparent = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3]! < 40) {
        transparent++;
        continue;
      }
      lum += 0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!;
      n++;
    }
    if (transparent < 30) return 'opaque';
    return n > 0 && lum / n > 200 ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

/** Logo tile: the site's or program's own icon when it arrives, letters until then (or if there is none). */
function iconBox(key: string, name: string, cls: string): HTMLElement {
  const box = artBox({ name }, `${cls} icon-art`, false);
  box.classList.add('dark-art');
  void iconFor(key).then((url) => {
    if (!url) return;
    const img = el('img', { src: url, alt: '', draggable: 'false' });
    img.addEventListener('load', () => {
      const kind = logoKind(img);
      // A small icon (a 32 px favicon) is shown at its own size, never blown up (blurry).
      const small = img.naturalWidth < 64;
      box.classList.toggle('small-art', small);
      box.classList.toggle('dark-art', kind === 'light' || (small && kind === 'opaque'));
      box.classList.toggle('opaque-art', kind === 'opaque' && !small);
      box.classList.add('has-art');
    });
    box.append(img);
  });
  return box;
}

/** Quick-link tile icon: the site's own icon, its first letter until then. */
function linkIcon(index: number, title: string): HTMLElement {
  const box = el('span', { class: 'link-initial', 'aria-hidden': 'true', text: title.slice(0, 1) });
  void iconFor(`link:${index}`).then((url) => {
    if (!url) return;
    const img = el('img', { src: url, alt: '', draggable: 'false' });
    img.addEventListener('load', () => box.replaceChildren(img));
  });
  return box;
}

/** Small program icon for list rows. */
function appIcon(key: string, name: string): HTMLElement {
  const box = el('span', { class: 'app-icon', 'aria-hidden': 'true' }, el('span', { class: 'app-initial', text: (name.match(/[A-Za-z0-9]/)?.[0] ?? '?').toUpperCase() }));
  void iconFor(key).then((url) => {
    if (!url) return;
    const img = el('img', { src: url, alt: '', draggable: 'false' });
    img.addEventListener('load', () => box.replaceChildren(img));
  });
  return box;
}

function renderGames(): void {
  const g = gamesSnap;
  if (!g || !snap) return;
  $<HTMLInputElement>('games-auto').checked = g.autoSwitch;
  const active = g.profiles.find((p) => p.id === g.activeProfileId);
  const strip = $('games-active');
  if (active) {
    strip.replaceChildren(
      el('span', { class: 'dot', 'aria-hidden': 'true' }),
      el('span', { class: 'grow' }, el('strong', { text: `${active.name} profile is active` }), g.runningGame ? ` — ${g.runningGame} is running` : ' — testing'),
      button(g.activeReason === 'manual' ? 'Stop test' : 'Restore now', 'small', () => void run(api.games.stop(), 'Settings restored').then(applyGames)),
    );
  } else strip.replaceChildren();

  const list = $('games-list');
  if (!g.profiles.length) {
    list.replaceChildren(el('article', { class: 'card' }, el('h3', { text: 'No profiles yet' }), el('p', { class: 'muted', text: 'Click "Find my games" to detect games from Steam, Epic, Ubisoft and Riot, or create one with "New profile".' })));
  } else {
    list.replaceChildren(
      ...g.profiles.map((p) => {
        const isActive = p.id === g.activeProfileId;
        const en = el('input', { type: 'checkbox', role: 'switch', class: 'switch', 'aria-label': `Enable ${p.name}` });
        en.checked = p.enabled;
        en.addEventListener('change', () => void run(api.games.save({ ...p, enabled: en.checked })).then(applyGames));
        // The picture opens the game's settings too.
        const pic = el('button', { type: 'button', class: 'profile-pic', 'aria-label': `${p.name} settings`, title: 'Settings' }, artBox({ profileId: p.id, steamAppId: p.steamAppId, name: p.name }, 'banner'));
        pic.addEventListener('click', () => void openGameSettings(p));
        const del = el('button', { type: 'button', class: 'btn small icon-btn danger-quiet', 'aria-label': `Delete the ${p.name} profile`, title: 'Delete profile' });
        del.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4"/></svg>';
        del.addEventListener('click', async () => {
          const r = await openDialog('Delete profile', [el('p', { text: `Delete the "${p.name}" profile? Graphics settings saved for it stay in the NVIDIA driver; to remove those too, use Settings → Restore defaults first.` })], [
            { label: 'Delete', kind: 'danger', value: 'ok', id: 'dialog-ok' },
            { label: 'Cancel', value: 'cancel' },
          ]);
          if (r === 'ok') applyGames(await run(api.games.remove(p.id), 'Profile deleted'));
        });
        return el(
          'article',
          { class: `card profile${isActive ? ' active' : ''}${p.enabled ? '' : ' disabled'}`, 'data-profile-id': p.id },
          pic,
          el('div', { class: 'profile-top' }, el('h3', { text: p.name, title: p.name }), isActive ? el('span', { class: 'badge ok', text: 'Active' }) : null, en),
          el('div', { class: 'exes', text: p.exes.join(', ') || 'No programs set' }),
          el('div', { class: 'chips' }, ...profileSummary(p)),
          el(
            'div',
            { class: 'actions' },
            button('Settings…', 'small primary', () => void openGameSettings(p)),
            isActive && g.activeReason === 'manual'
              ? button('Stop', 'small', () => void run(api.games.stop()).then(applyGames))
              : button('Test now', 'small', () => void run(api.games.test(p.id), `Testing "${p.name}"`).then(applyGames)),
            del,
          ),
        );
      }),
    );
  }

  const det = $('games-detected');
  if (detected) {
    det.hidden = false;
    const have = new Set(g.profiles.map((p) => p.name.toLowerCase()));
    det.replaceChildren(
      el('div', { class: 'card-head' }, el('h2', { text: `Found ${detected.length} game${detected.length === 1 ? '' : 's'}` }), button('Close', 'small', () => { detected = null; renderGames(); })),
      detected.length
        ? el('ul', { class: 'detected-list' }, ...detected.map((d) => {
            const added = have.has(d.name.toLowerCase());
            const b = button(added ? 'Added' : 'Add', `small ${added ? '' : 'primary'}`, () => void editProfile(null, d));
            b.disabled = added;
            return el('li', {}, artBox({ steamAppId: d.steamAppId ?? null, name: d.name }, 'thumb'), el('span', { class: 'grow', title: d.exes.join(', ') }, d.name), el('small', { text: d.source }), b);
          }))
        : el('p', { class: 'muted', text: 'No games found in Steam, Epic, Ubisoft or Riot folders. Use "New profile" and type the game\'s .exe name.' }),
    );
  } else det.hidden = true;
}

function newProfileDraft(d?: DetectedGame): GameProfile {
  return {
    id: '',
    name: d?.name ?? 'New game',
    exes: d?.exes ?? [],
    enabled: true,
    eqPresetId: snap?.presets.some((p) => p.id === 'builtin:footstep') ? 'builtin:footstep' : null,
    rgb: { enabled: false, color: '#5ee1ff' },
    display: { enabled: false, ...NEUTRAL_COLOR },
    powerPlan: 'unchanged',
    resolution: { ...DEFAULT_RESOLUTION },
    steamAppId: d?.steamAppId ?? null,
  };
}

/** Adding a game: just what's needed to recognise it. Everything else is in its Settings. */
async function editProfile(_existing: null, detectedGame?: DetectedGame): Promise<void> {
  const p = newProfileDraft(detectedGame);
  const name = el('input', { type: 'text', maxlength: 40, id: 'pf-name', 'aria-label': 'Game name' });
  name.value = p.name;
  const exes = el('input', { type: 'text', id: 'pf-exes', placeholder: 'Game.exe, Game-Win64-Shipping.exe', 'aria-label': 'Programs that switch this profile on' });
  exes.value = p.exes.join(', ');
  const eq = el('select', { id: 'pf-eq', 'aria-label': 'EQ preset' }, el('option', { value: '', text: "Don't change" }), ...(snap?.presets ?? []).map((x) => el('option', { value: x.id, text: x.name })));
  eq.value = p.eqPresetId ?? '';
  const body = el(
    'div',
    { class: 'editor' },
    el('label', { class: 'field' }, 'Game name', name),
    el('label', { class: 'field' }, 'EQ preset while playing', eq),
    el('label', { class: 'field full' }, detectedGame ? 'Switches on when any of these programs runs (found for you)' : "Switches on when any of these programs runs (the game's .exe; comma-separated)", exes),
    el('p', { class: 'muted small full', text: 'Next you can use the settings recommended for your PC. Graphics, colour, RGB and power plan are under the game\'s Settings any time.' }),
  );
  const r = await openDialog(detectedGame ? `Add ${detectedGame.name}` : 'New game profile', [body], [
    { label: 'Add game', kind: 'primary', value: 'ok', id: 'dialog-ok' },
    { label: 'Cancel', value: 'cancel' },
  ], name);
  if (r !== 'ok') return;
  const out = { ...p, name: name.value, exes: exes.value, eqPresetId: eq.value || null };
  const before = new Set(gamesSnap?.profiles.map((x) => x.id) ?? []);
  const s = await run(api.games.save(out), 'Profile saved');
  if (!s) return;
  applyGames(s);
  // A new game: ask whether to use the settings recommended for this PC.
  const added = s.profiles.find((x) => !before.has(x.id));
  if (added) await askRecommended(added);
}

function wireGames(): void {
  $('games-auto').addEventListener('change', (e) => void act(api.updateSettings({ autoProfiles: (e.target as HTMLInputElement).checked })).then(async () => applyGames(await run(api.games.state()))));
  $('games-new').addEventListener('click', () => void editProfile(null));
  $('games-code').addEventListener('click', () => void useShareCode());
  $('games-detect').addEventListener('click', async () => {
    const b = $<HTMLButtonElement>('games-detect');
    b.disabled = true;
    b.textContent = 'Searching…';
    try {
      const list = await run(api.games.detect());
      if (list) {
        detected = list;
        renderGames();
      }
    } finally {
      b.disabled = false;
      b.textContent = 'Find my games';
    }
  });
  api.games.onChanged((g) => applyGames(g));
}

// -------------------------------------------------------- updates/access ---

/** Launch update screen: shown while an update found at startup downloads and installs. */
function renderLaunchUpdate(u: UpdateStatus): void {
  const ov = $('updating');
  const show = u.atLaunch && (u.state === 'downloading' || u.state === 'ready');
  if (ov.hidden === show) {
    ov.hidden = !show;
    overlayOpen = Math.max(0, overlayOpen + (show ? 1 : -1));
    reportBrowserBounds();
  }
  if (!show) return;
  const pct = u.state === 'ready' ? 100 : Math.max(0, Math.min(100, u.progress ?? 0));
  $('upd-sub').textContent = u.state === 'ready' ? `Installing version ${u.version}. Deism Studio reopens in a moment.` : `Downloading version ${u.version ?? ''} (you have ${u.currentVersion}).`;
  $('upd-fill').style.width = `${pct}%`;
  $('upd-pct').textContent = u.state === 'ready' ? 'Installing…' : `${pct}%`;
  $<HTMLButtonElement>('upd-skip').hidden = u.state === 'ready';
}

function renderUpdates(u: UpdateStatus): void {
  const badge = $('upd-badge');
  const label: Record<UpdateStatus['state'], [string, string]> = {
    disabled: ['Off', ''],
    idle: ['Waiting', ''],
    checking: ['Checking…', 'accent'],
    'up-to-date': ['Up to date', 'ok'],
    available: ['Update available', 'warn'],
    downloading: ['Downloading', 'accent'],
    ready: ['Ready to install', 'warn'],
    error: ['Problem', 'bad'],
  };
  badge.className = `badge ${label[u.state][1]}`;
  badge.textContent = label[u.state][0];
  const lines: HTMLElement[] = [el('p', { class: 'muted', text: `Version ${u.currentVersion}. ${u.reason ?? 'New versions are downloaded from GitHub automatically and installed when you restart.'}` })];
  if (u.state === 'downloading') lines.push(el('p', { text: `Downloading version ${u.version ?? ''}… ${u.progress ?? 0}%` }));
  if ((u.state === 'error' || u.state === 'available') && u.error) lines.push(el('p', { class: 'dry-note', text: u.error }));
  if (u.checkedAt) lines.push(el('p', { class: 'muted small', text: `Last checked ${fmtTime(u.checkedAt)}` }));
  const actions = el('div', { class: 'actions' });
  if (u.state === 'available') {
    lines.push(el('p', { text: `Version ${u.version} is available.` }));
    actions.append(button(`Download and install ${u.version}`, 'primary', () => void api.updates.install()));
  } else if (u.state === 'ready' && u.reason) actions.append(el('span', { class: 'muted small', text: 'Starting the installer…' }));
  else if (u.state === 'ready') actions.append(button(`Restart to update to ${u.version}`, 'primary', () => void api.updates.install()));
  if (u.state !== 'ready') {
    const c = button(u.state === 'checking' ? 'Checking…' : 'Check for updates', '', () => void run(api.updates.check()).then((s) => s && renderUpdates(s)));
    c.disabled = u.state === 'disabled' || u.state === 'checking' || u.state === 'downloading';
    actions.append(c);
  }
  lines.push(actions);
  $('upd-body').replaceChildren(...lines);
  if (u.state === 'ready' && !u.reason && !u.atLaunch) toast(`Update ${u.version} is ready. Restart Deism Studio to install it.`, 'info', 8000);
}

function wireAccess(): void {
  $('access-info').textContent = accessStatus?.keyLabel ? `Unlocked on this PC with the "${accessStatus.keyLabel}" key${accessStatus.canRemember ? '. It is remembered, encrypted for your Windows account.' : '.'}` : 'Unlocked.';
  $('access-forget').addEventListener('click', async () => {
    const r = await openDialog('Forget access key', [el('p', { text: 'Remove the remembered key from this PC? Deism Studio will ask for the key again.' })], [
      { label: 'Forget key', kind: 'danger', value: 'ok', id: 'dialog-ok' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (r !== 'ok') return;
    if (await run(api.access.forget())) location.reload();
  });
}

// ----------------------------------------------------------------- audio ---
// Clicks update the screen instantly and sync in the background; the newest
// click wins, and a failed change puts the old state back. While the page is
// open, a light endpoints-only poll picks up devices as they're plugged in.

let audioSnap: AudioSnapshot | null = null;
const volTimers = new Map<string, number>();
let audioSeq = 0;
let audioBusyUntil = 0;
let audioPoll: number | undefined;
let audioSig = '';
let audioFilter: 'all' | 'output' | 'input' = 'all';

const audioSignature = (a: AudioSnapshot) => a.endpoints.map((e) => `${e.id}|${e.state}|${e.isDefault}|${e.muted}|${e.volume}|${e.name}`).join(';');

function setAudio(a: AudioSnapshot): void {
  audioSnap = a;
  audioSig = audioSignature(a);
  renderAudio();
}

async function loadAudio(rescanApps = false): Promise<void> {
  const r = await run(api.audio.state(rescanApps));
  if (r) setAudio(r);
  startAudioPoll();
}

function startAudioPoll(): void {
  window.clearInterval(audioPoll);
  audioPoll = window.setInterval(async () => {
    if (page !== 'audio') return window.clearInterval(audioPoll);
    if (document.hidden || Date.now() < audioBusyUntil) return;
    const seq = audioSeq;
    const r = await api.audio.quick();
    // Skip if the user clicked something meanwhile, or nothing changed.
    if (!r.ok || seq !== audioSeq || Date.now() < audioBusyUntil || audioSignature(r.data) === audioSig) return;
    setAudio(r.data);
  }, 3000);
}

/** Apply a change on screen now, send it, then settle on what Windows reports. */
async function audioAct(local: (e: AudioEndpoint) => AudioEndpoint | null, call: () => R<AudioSnapshot>, okMsg?: string): Promise<boolean> {
  if (!audioSnap) return false;
  const before = audioSnap;
  const seq = ++audioSeq;
  audioBusyUntil = Date.now() + 1500;
  audioSnap = { ...before, endpoints: before.endpoints.map((e) => local(e) ?? e) };
  renderAudio();
  const r = await call();
  if (seq !== audioSeq) return r.ok; // a newer click owns the screen now
  if (r.ok) {
    setAudio(r.data);
    if (okMsg) toast(okMsg, 'success', 2500);
    return true;
  }
  setAudio(before);
  toast(r.error.message, 'error');
  return false;
}

function setMuted(e: AudioEndpoint, muted: boolean): void {
  void audioAct((x) => (x.id === e.id ? { ...x, muted } : null), () => api.audio.setMute(e.id, muted));
}

function setDefaultDevice(id: string): void {
  const dev = audioSnap?.endpoints.find((e) => e.id === id);
  if (!dev || dev.isDefault) return;
  void audioAct(
    (x) => (x.flow === dev.flow ? { ...x, isDefault: x.id === id } : null),
    () => api.audio.setDefault(id),
    `${dev.name} is now your ${dev.flow === 'output' ? 'output' : 'mic'}`,
  ).then((ok) => ok && void act(api.updateSettings({ [dev.flow === 'output' ? 'preferredOutput' : 'preferredInput']: id })));
}

function setDeviceEnabled(e: AudioEndpoint, on: boolean): void {
  void audioAct((x) => (x.id === e.id ? { ...x, state: on ? 'active' : 'disabled' } : null), () => api.audio.setEnabled(e.id, on), on ? `${e.name} is turned on` : `${e.name} is turned off`);
}

const MUTE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4zM16 9l5 6M21 9l-5 6"/></svg>';
const SPK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>';
const MIC_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>';
const HP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4" height="7" rx="1.5"/><rect x="17" y="14" width="4" height="7" rx="1.5"/></svg>';

function muteButton(e: AudioEndpoint): HTMLButtonElement {
  const b = el('button', { type: 'button', class: `mute-btn${e.muted ? ' on' : ''}`, 'aria-pressed': String(e.muted === true), 'aria-label': `${e.muted ? 'Unmute' : 'Mute'} ${e.name}`, title: e.muted ? 'Unmute' : 'Mute' });
  b.innerHTML = e.muted ? MUTE_ICON : SPK_ICON;
  b.disabled = e.muted === null;
  // pointerdown, not click: reacts on press, like a hardware button.
  b.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    setMuted(e, !e.muted);
  });
  b.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      setMuted(e, !e.muted);
    }
  });
  return b;
}

function sendVolume(id: string, value: number): void {
  audioBusyUntil = Date.now() + 1500;
  window.clearTimeout(volTimers.get(id));
  volTimers.set(id, window.setTimeout(() => void api.audio.setVolume(id, value).then((r) => !r.ok && toast(r.error.message, 'error')), 40));
}

function strip(e: AudioEndpoint): HTMLElement {
  const out = el('output', { text: e.volume === null ? '—' : `${e.volume}` });
  const fader = el('input', { type: 'range', class: 'vslider', min: 0, max: 100, step: 1, 'aria-label': `${e.name} level` });
  fader.value = String(e.volume ?? 0);
  fader.disabled = e.volume === null;
  const fill = () => fader.style.setProperty('--hi', `${fader.value}%`);
  fill();
  fader.addEventListener('input', () => {
    out.textContent = fader.value;
    fill();
    e.volume = Number(fader.value);
    if (audioSnap) audioSig = audioSignature(audioSnap);
    sendVolume(e.id, Number(fader.value));
  });
  fader.addEventListener('dblclick', () => {
    fader.value = '100';
    fader.dispatchEvent(new Event('input'));
  });
  const kind = el('span', { class: 'strip-kind', 'aria-hidden': 'true' });
  kind.innerHTML = e.flow === 'input' ? MIC_ICON : HP_ICON;
  const def = el('button', {
    type: 'button',
    class: `strip-def${e.isDefault ? ' on' : ''}`,
    text: e.isDefault ? 'Default' : 'Use',
    'aria-pressed': String(e.isDefault),
    'aria-label': e.isDefault ? `${e.name} is the default ${e.flow === 'output' ? 'output' : 'mic'}` : `Use ${e.name} as the default ${e.flow === 'output' ? 'output' : 'mic'}`,
  });
  def.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    setDefaultDevice(e.id);
  });
  def.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      setDefaultDevice(e.id);
    }
  });
  const eq = e.flow === 'output' ? el('span', { class: `strip-eq${e.apoEnabled ? ' on' : ''}`, text: 'EQ', title: e.apoEnabled ? 'Equalizer APO is active on this device' : 'Equalizer APO is not enabled on this device (use its Configurator)' }) : null;
  return el(
    'div',
    { class: `strip ${e.flow}${e.isDefault ? ' default' : ''}${e.muted ? ' muted' : ''}`, 'data-endpoint': e.id },
    el('div', { class: 'strip-top' }, kind, eq),
    el('div', { class: 'strip-fader' }, fader),
    out,
    muteButton(e),
    def,
    el('span', { class: 'label', text: e.name, title: [e.name, e.adapter].filter(Boolean).join(' · ') }),
    el('span', { class: 'sub', text: e.adapter }),
  );
}

function deviceSelect(id: string, list: AudioEndpoint[]): void {
  const sel = $<HTMLSelectElement>(id);
  sel.replaceChildren(...list.map((e) => el('option', { value: e.id, text: e.adapter && !e.name.includes(e.adapter) ? `${e.name} (${e.adapter})` : e.name })));
  if (!list.length) sel.append(el('option', { value: '', text: 'None found' }));
  sel.value = list.find((e) => e.isDefault)?.id ?? '';
  sel.disabled = list.length === 0;
}

function renderAudio(): void {
  const a = audioSnap;
  if (!a) return;
  const active = a.endpoints.filter((e) => e.state === 'active');
  const outs = active.filter((e) => e.flow === 'output');
  const ins = active.filter((e) => e.flow === 'input');
  deviceSelect('aud-out-select', outs);
  deviceSelect('aud-in-select', ins);
  const defOut = outs.find((e) => e.isDefault);
  const ob = $('aud-out-badge');
  ob.className = `badge ${defOut?.apoEnabled ? 'ok' : defOut ? 'warn' : ''}`;
  ob.textContent = defOut ? (defOut.apoEnabled ? 'EQ active' : 'EQ off here') : 'No default';
  ob.title = defOut && !defOut.apoEnabled ? "Enable Equalizer APO for this device in its Configurator so Deism Studio's EQ applies to it." : '';

  // Mixer: one strip per working device; defaults first, then by hardware.
  const shown = active
    .filter((e) => audioFilter === 'all' || e.flow === audioFilter)
    .sort((x, y) => Number(y.isDefault) - Number(x.isDefault) || (x.flow === y.flow ? 0 : x.flow === 'output' ? -1 : 1) || x.adapter.localeCompare(y.adapter) || x.name.localeCompare(y.name));
  $('aud-mixer-strips').replaceChildren(...(shown.length ? shown.map(strip) : [el('p', { class: 'muted', text: a.error ?? 'No devices here. Plug one in; it shows up within a few seconds.' })]));
  document.querySelectorAll<HTMLButtonElement>('#aud-filter button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filter === audioFilter)));
  const mb = $('aud-mixer-badge');
  mb.className = 'badge';
  mb.textContent = `${active.length} device${active.length === 1 ? '' : 's'}${a.dryRun ? ' · test mode' : ''}`;
  const goxlr = active.some((e) => /goxlr/i.test(`${e.adapter} ${e.name}`));
  $('aud-mixer-note').textContent = goxlr
    ? "GoXLR channels (Game, Chat, Music, System, Sample, mics) each get a strip. These set each channel's Windows level and mute; the GoXLR's own faders, routing, mic gain and effects stay in the GoXLR App."
    : 'Any device Windows sees gets a strip: USB headsets, interfaces, mixers, Bluetooth, HDMI. Double-click a fader for 100. Windows keeps these after a restart.';

  // Devices that are turned off or unplugged.
  const other = a.endpoints.filter((e) => e.state !== 'active');
  $('aud-other-badge').textContent = other.length ? `${other.length}` : 'none';
  $('aud-other-body').replaceChildren(
    other.length
      ? el(
          'ul',
          { class: 'dev-off-list' },
          ...other
            .sort((x, y) => (x.state === y.state ? x.name.localeCompare(y.name) : x.state === 'disabled' ? -1 : 1))
            .map((e) => {
              const icon = el('span', { class: 'strip-kind', 'aria-hidden': 'true' });
              icon.innerHTML = e.flow === 'input' ? MIC_ICON : HP_ICON;
              const action =
                e.state === 'disabled'
                  ? button('Turn on', 'small primary', () => setDeviceEnabled(e, true))
                  : el('span', { class: 'badge', text: 'Unplugged' });
              return el(
                'li',
                { class: `dev-off ${e.state}`, 'data-endpoint': e.id },
                icon,
                el('div', { class: 'body' }, el('strong', { text: e.name }), el('span', { class: 'muted small', text: [e.adapter, e.state === 'disabled' ? 'turned off in Windows' : 'not connected'].filter(Boolean).join(' · ') })),
                action,
              );
            }),
        )
      : el('p', { class: 'muted', text: 'Every audio device Windows knows about is on and connected.' }),
  );

  $('aud-apps-body').replaceChildren(
    a.mixerApps.length
      ? el('ul', { class: 'rec-list' }, ...a.mixerApps.map((m) => {
          const b = button('Open', 'small', () => void run(api.system.open(`mixer:${m.id}`)));
          b.disabled = !m.canOpen;
          return el('li', { class: `rec ${m.running ? 'good' : 'info'}` }, appIcon(`mixer:${m.id}`, m.name), el('div', { class: 'body' }, el('strong', { text: m.name }), el('span', { text: m.running ? 'running' : 'installed' })), b);
        }))
      : el('p', { class: 'muted', text: 'No mixer software found (GoXLR, Voicemeeter, Wave Link, BEACN, Sonar).' }),
  );
}

function wireAudio(): void {
  $('audio-refresh').addEventListener('click', () => void loadAudio(true));
  $('aud-out-select').addEventListener('change', (e) => setDefaultDevice((e.target as HTMLSelectElement).value));
  $('aud-in-select').addEventListener('change', (e) => setDefaultDevice((e.target as HTMLSelectElement).value));
  $('aud-filter').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-filter]');
    if (!b) return;
    audioFilter = b.dataset.filter as typeof audioFilter;
    renderAudio();
  });
  $('aud-sound-settings').addEventListener('click', () => void run(api.system.open('ms-settings:sound')));
}

// --------------------------------------------------------- gaming boost ---

let boostSt: BoostStatus | null = null;

/** What Boost is doing right now, in plain words. */
function boostLines(b: BoostStatus | null): { text: string; ok: boolean }[] {
  if (!b?.on) return [];
  const out: { text: string; ok: boolean }[] = [];
  const nv: Record<BoostStatus['nvidia'], string> = {
    off: '',
    set: 'NVIDIA graphics card kept at full speed (Prefer maximum performance)',
    'needs-admin': 'NVIDIA full speed needs administrator rights: set "Power management mode" under NVIDIA settings once',
    unavailable: 'No NVIDIA driver, so the graphics card power setting is skipped',
  };
  if (b.nvidia !== 'off') out.push({ text: nv[b.nvidia], ok: b.nvidia === 'set' });
  if (b.game) {
    out.push({ text: `${b.game} is running${b.gamePriority ? ' with High CPU priority' : ''}`, ok: b.gamePriority });
    out.push({ text: b.lowered.length ? `Slowed down while you play: ${b.lowered.join(', ')}` : 'No background apps to slow down', ok: true });
  } else out.push({ text: 'Waiting for a game: it gets High CPU priority and background apps are slowed down while it runs', ok: true });
  if (b.dryRun) out.push({ text: 'Test mode: process priorities are simulated', ok: true });
  return out;
}

function renderBoost(): void {
  const on = snap?.settings.gamingBoost === true;
  for (const id of ['boost-toggle', 'dash-boost']) $<HTMLInputElement>(id).checked = on;
  document.querySelectorAll('.boost-card').forEach((c) => c.classList.toggle('on', on));
  const b = on ? boostSt : null;
  $('dash-boost-text').textContent = !on
    ? 'Windows gaming settings, full GPU speed and game priority, one switch.'
    : b?.game
      ? `On: ${b.game} has priority${b.lowered.length ? `, ${b.lowered.length} background app${b.lowered.length === 1 ? '' : 's'} slowed` : ''}.`
      : 'On: waiting for a game to start.';
  $('boost-live').replaceChildren(...boostLines(b).map((l) => el('li', { class: l.ok ? 'ok' : 'warn' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), l.text)));
  const tw = sysSnap?.tweaks ?? [];
  $('boost-list').replaceChildren(
    ...tw.map((t) => {
      const want = t.recommended ?? true;
      const ok = t.on === want;
      return el('li', { class: ok && on ? 'on' : '' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), `${want ? '' : 'No '}${t.title}`);
    }),
  );
}

async function setBoost(on: boolean): Promise<void> {
  for (const id of ['boost-toggle', 'dash-boost']) $<HTMLInputElement>(id).disabled = true;
  const r = await run(api.system.boost(on), on ? 'Gaming Boost is on' : 'Gaming Boost is off; your previous settings are back');
  for (const id of ['boost-toggle', 'dash-boost']) $<HTMLInputElement>(id).disabled = false;
  if (r) {
    sysSnap = r.system;
    applySnapshot(r.state);
    renderSystem();
  }
  const st = await api.boost.status();
  if (st.ok) boostSt = st.data;
  renderBoost();
}

function wireBoost(): void {
  for (const id of ['boost-toggle', 'dash-boost']) {
    $(id).addEventListener('change', (e) => void setBoost((e.target as HTMLInputElement).checked));
  }
  api.boost.onChanged((s) => {
    boostSt = s;
    renderBoost();
  });
  void api.boost.status().then((r) => {
    if (r.ok) {
      boostSt = r.data;
      renderBoost();
    }
  });
}

// --------------------------------------------------------------- helpers ---

function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}

/** Circular score gauge (numbers only go into the SVG). */
function scoreRing(host: HTMLElement, score: number | null, label = 'score'): void {
  const r = 42;
  const c = 2 * Math.PI * r;
  const s = score === null ? 0 : Math.max(0, Math.min(100, Math.round(score)));
  const cls = score === null ? '' : s >= 80 ? 'good' : s >= 55 ? 'warn' : 'bad';
  host.className = `${host.className.replace(/\b(good|warn|bad)\b/g, '').trim()} ${cls}`.trim();
  host.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true"><circle class="ring-bg" cx="50" cy="50" r="${r}"/><circle class="ring-fg" cx="50" cy="50" r="${r}" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - s / 100)).toFixed(1)}"/></svg>`;
  host.append(el('div', { class: 'ring-num' }, el('b', { text: score === null ? '…' : String(s) }), el('span', { text: label })));
  host.setAttribute('role', 'img');
  host.setAttribute('aria-label', score === null ? 'Score not ready' : `${label} ${s} out of 100`);
}

// ---------------------------------------------------------------- health ---

let secView: SecurityView | null = null;
/** A Defender scan is being started or is running (known even before secView has loaded). */
let scanActive = false;
let secAt = 0;
let optSnap: OptimizeSnapshot | null = null;
let deepRes: DeepCheck | null = null;
let lastUsage: UsageSample | null = null;

interface HealthIssue {
  text: string;
  sev: 'bad' | 'warn' | 'info';
  nav: string;
}

function healthReport(): { score: number | null; issues: HealthIssue[] } {
  if (!secView && !optSnap) return { score: null, issues: [] };
  let score = 100;
  const issues: HealthIssue[] = [];
  const add = (pts: number, text: string, sev: HealthIssue['sev'], nav: string) => {
    score -= pts;
    issues.push({ text, sev, nav });
  };
  const s = secView?.status;
  if (s && !s.error) {
    const otherAv = s.defender.otherAv.length > 0;
    if (s.defender.realtime === false && !otherAv) add(25, 'Real-time protection is off', 'bad', 'security');
    if ([s.firewall.domain, s.firewall.private, s.firewall.public].includes(false)) add(20, 'Firewall is off', 'bad', 'security');
    if (s.threats.some((t) => t.status === 'detected')) add(25, 'Threats need attention', 'bad', 'security');
    if ((s.defender.signatureAgeDays ?? 0) > 3 && !otherAv) add(10, 'Virus definitions are out of date', 'warn', 'security');
    if (s.uac === 'never' || s.uac === 'off') add(10, 'Admin prompts are off', 'warn', 'security');
    if (s.smartscreen === false) add(5, 'SmartScreen is off', 'warn', 'security');
    if (s.smb1) add(10, 'SMBv1 is on', 'bad', 'security');
    if ((s.lastUpdate?.ageDays ?? 0) > 45) add(8, 'Windows updates look overdue', 'warn', 'security');
  }
  if (deepRes) {
    const high = deepRes.findings.filter((f) => f.severity === 'high' && !['realtime', 'firewall', 'threats', 'smb1'].includes(f.id)).length;
    const med = deepRes.findings.filter((f) => f.severity === 'medium' && !['signatures', 'uac', 'updates'].includes(f.id)).length;
    if (high) add(Math.min(20, high * 10), `${high} serious finding${high === 1 ? '' : 's'} in the deep check`, 'bad', 'security');
    if (med) add(Math.min(10, med * 3), `${med} finding${med === 1 ? '' : 's'} to review`, 'warn', 'security');
  }
  if (optSnap?.analyzedAt) {
    const junk = optSnap.categories.filter((c) => c.safe).reduce((n, c) => n + (c.bytes ?? 0), 0);
    if (junk > 5 * 1024 ** 3) add(15, `${fmtBytes(junk)} of junk files`, 'warn', 'optimize');
    else if (junk > 1024 ** 3) add(8, `${fmtBytes(junk)} of junk files`, 'warn', 'optimize');
    else if (junk > 200 * 1024 ** 2) add(3, `${fmtBytes(junk)} of junk files`, 'info', 'optimize');
  }
  if (optSnap) {
    const on = optSnap.startup.filter((x) => x.enabled).length;
    if (on > 12) add(6, `${on} apps start with Windows`, 'warn', 'optimize');
    else if (on > 7) add(3, `${on} apps start with Windows`, 'info', 'optimize');
    const sysDrive = optSnap.drives.find((d) => d.letter.toUpperCase() === 'C:') ?? optSnap.drives[0];
    if (sysDrive && sysDrive.sizeBytes > 0 && sysDrive.freeBytes / sysDrive.sizeBytes < 0.1) add(10, `${sysDrive.letter} is almost full`, 'bad', 'optimize');
  }
  if (lastUsage && lastUsage.ramUsedBytes / lastUsage.ramTotalBytes > 0.9) add(4, 'Memory is nearly full right now', 'info', 'optimize');
  if (snap && !snap.settings.gamingBoost) issues.push({ text: 'Gaming Boost is off', sev: 'info', nav: 'system' });
  return { score: Math.max(0, score), issues };
}

async function refreshSecurity(force = false): Promise<void> {
  if (!force && secView && Date.now() - secAt < 60_000) return;
  const r = await api.security.state();
  if (r.ok) {
    secView = r.data;
    secAt = Date.now();
  }
}

async function refreshOptimize(analyze = false): Promise<void> {
  const r = analyze ? await api.optimize.analyze() : await api.optimize.state();
  if (r.ok) optSnap = r.data;
}

// ------------------------------------------------------------------ home ---

const WIDGET_NAMES: Record<WidgetId, string> = {
  health: 'PC health',
  usage: 'Live usage',
  boost: 'Gaming Boost',
  sound: 'Current sound',
  apo: 'Equalizer APO',
  storage: 'Storage',
  links: 'Quick links',
  notes: 'Notes',
  security: 'Protection',
  fans: 'Fans',
  network: 'Network',
  game: 'Game profile',
  check: 'Processing check',
  info: 'About this app',
  music: 'Music',
  games: 'Your games',
  perf: 'Performance',
  temps: 'Temperatures',
};
let homeEdit = false;
let clockTimer: number | undefined;
let usageTimer: number | undefined;
const usageHist: { cpu: number; ram: number }[] = [];
let notesTimer: number | undefined;
let homeBooted = false;

const widgetOrder = (): WidgetId[] => snap?.settings.dashWidgets ?? [...DEFAULT_WIDGETS];
const wideWidgets = (): WidgetId[] => snap?.settings.wideWidgets ?? [...DEFAULT_WIDE];

function toggleWide(id: WidgetId): void {
  if (!snap) return;
  const w = wideWidgets();
  const next = w.includes(id) ? w.filter((x) => x !== id) : [...w, id];
  snap.settings.wideWidgets = next;
  layoutWidgets();
  renderWidgets();
  void act(api.updateSettings({ wideWidgets: next }));
  window.setTimeout(() => document.querySelector<HTMLElement>(`.widget[data-widget="${id}"] .w-tools [data-wide]`)?.focus(), 30);
}

/** Profiles, the one being played (or played last) first, then the rest by name. */
function gamesByRecent(): GameProfile[] {
  const g = gamesSnap;
  if (!g) return [];
  const last = new Map<string, number>();
  for (const s of perfSt?.sessions ?? []) if (!last.has(s.profileId)) last.set(s.profileId, s.endedAt);
  const rank = (p: GameProfile) => (p.id === g.activeProfileId || p.id === perfSt?.live?.profileId ? Infinity : last.get(p.id) ?? 0);
  return [...g.profiles].sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name));
}

/** The game whose picture goes behind the greeting, or null for none. */
function backdropGame(): GameProfile | null {
  const b: HomeBackdrop = snap?.settings.homeBackdrop ?? 'game';
  if (b === 'none') return null;
  const all = gamesSnap?.profiles ?? [];
  if (b !== 'game') return all.find((p) => `game:${p.id}` === b) ?? gamesByRecent()[0] ?? null;
  return gamesByRecent()[0] ?? null;
}

let backdropShown = '';
function renderBackdrop(): void {
  const box = $('home-backdrop');
  const p = backdropGame();
  const key = p ? `${p.id}|${p.name}` : '';
  if (key === backdropShown) return;
  backdropShown = key;
  box.replaceChildren();
  box.closest('.home-hero')!.classList.remove('has-backdrop');
  if (!p) return;
  void artFor({ profileId: p.id, steamAppId: p.steamAppId, name: p.name }).then((art) => {
    // Only real key art: a logo stretched behind the greeting looks wrong.
    if (!art || art.kind !== 'banner' || backdropShown !== key) return;
    const img = el('img', { src: art.url, alt: '', draggable: 'false' });
    img.addEventListener('load', () => box.closest('.home-hero')!.classList.add('has-backdrop'));
    box.replaceChildren(img);
  });
}

/** "Playing CS2 · 240 fps" under the greeting while a game with a profile runs. */
function renderHeroLive(): void {
  const b = $<HTMLButtonElement>('home-live');
  const live = perfSt?.live;
  b.hidden = !live;
  if (!live) return;
  const l = live.last;
  const parts = [
    el('span', { class: 'dot', 'aria-hidden': 'true' }),
    el('span', { text: `Playing ${live.game}` }),
    live.fpsTracked && l?.fps ? el('b', { text: `${Math.round(l.fps)} fps` }) : null,
    l?.gpu !== null && l?.gpu !== undefined ? el('span', { class: 'muted', text: `GPU ${Math.round(l.gpu)}%` }) : null,
  ];
  b.replaceChildren(...parts.filter((x): x is HTMLElement => x !== null));
}

function renderGamesWidget(): void {
  if (!widgetOrder().includes('games')) return;
  const list = gamesByRecent();
  const wide = wideWidgets().includes('games');
  $('w-games-badge').textContent = list.length ? `${list.length} game${list.length === 1 ? '' : 's'}` : '';
  const host = $('w-games-list');
  host.classList.toggle('empty', !list.length);
  if (!list.length) {
    host.replaceChildren(el('p', { class: 'muted small', text: 'Add your games once: each gets its own settings, frame-rate tracking and picture here.' }), button('Find my games', 'small primary', () => {
      navigate('games');
      $('games-detect').click();
    }));
    return;
  }
  const playing = perfSt?.live?.profileId ?? gamesSnap?.activeProfileId ?? null;
  const last = new Map<string, PerfSession>();
  for (const s of perfSt?.sessions ?? []) if (!last.has(s.profileId)) last.set(s.profileId, s);
  host.replaceChildren(
    ...list.slice(0, wide ? 8 : 4).map((p) => {
      const s = last.get(p.id);
      const sub = p.id === playing ? 'Playing now' : s ? (s.fpsTracked && s.summary.fpsAvg ? `${fps0(s.summary.fpsAvg)} fps · ${ago(new Date(s.endedAt).toISOString())}` : `Played ${ago(new Date(s.endedAt).toISOString())}`) : 'Not played yet';
      const b = el(
        'button',
        { type: 'button', class: `w-game${p.id === playing ? ' playing' : ''}`, 'aria-label': `${p.name} settings` },
        artBox({ profileId: p.id, steamAppId: p.steamAppId, name: p.name }, 'w-game-art'),
        el('span', { class: 'w-game-name', text: p.name }),
        el('span', { class: 'w-game-sub', text: sub }),
      );
      b.addEventListener('click', () => void openGameSettings(p));
      return b;
    }),
  );
}

function renderPerfWidget(): void {
  if (!widgetOrder().includes('perf') || page !== 'dashboard') return;
  const s = perfSt;
  const badge = $('w-perf-badge');
  const body = $('w-perf-body');
  if (!s) {
    badge.textContent = '';
    body.replaceChildren(el('p', { class: 'muted small', text: 'Loading…' }));
    return;
  }
  const live = s.live;
  if (live) {
    const l = live.last;
    badge.className = 'badge accent';
    badge.textContent = 'Live';
    body.replaceChildren(
      el('div', { class: 'big-line' }, el('b', { text: live.fpsTracked && l?.fps ? `${Math.round(l.fps)} fps` : l?.gpu !== null && l?.gpu !== undefined ? `GPU ${Math.round(l.gpu)}%` : '…' }), el('span', { class: 'muted small', text: live.game })),
      el('p', { class: 'muted small', text: [l?.gpuTemp ? `GPU ${Math.round(l.gpuTemp)}°C` : null, l ? `CPU ${Math.round(l.cpu)}%` : null, s.refreshHz ? `Screen ${Math.round(s.refreshHz)} Hz` : null].filter(Boolean).join(' · ') }),
    );
    return;
  }
  const last = s.sessions[0];
  badge.className = `badge${s.fps.state === 'ready' ? ' ok' : ''}`;
  badge.textContent = s.fps.state === 'ready' ? 'FPS counting on' : 'FPS counting off';
  if (!last) {
    body.replaceChildren(el('p', { class: 'muted small', text: 'Play a game that has a profile: its frame rate, 1% lows and what held it back show up here.' }));
    if (s.fps.state !== 'ready') body.append(button('Turn on FPS counting', 'small', () => goToSection('games', 'games-perf')));
    return;
  }
  const m = last.summary;
  const cmp = compareSetups(s.sessions, last.profileId);
  const b = m.bottleneck ? BOTTLENECK[m.bottleneck] : null;
  const open = el(
    'button',
    { type: 'button', class: 'w-perf-last', 'aria-label': `${last.game} performance details` },
    el('span', { class: 'big-line' }, el('b', { text: last.fpsTracked ? `${fps0(m.fpsAvg)} fps` : `${m.gpuAvg ?? '–'}% GPU` }), el('span', { class: 'muted small', text: `${last.game} · ${ago(new Date(last.endedAt).toISOString())}` })),
    el('span', { class: 'muted small', text: [last.fpsTracked ? `1% low ${fps0(m.fps1Low)}` : null, `${playTime(m.seconds)} played`, b?.label ?? null].filter(Boolean).join(' · ') }),
    cmp?.fpsAvg ? el('span', { class: `perf-delta ${cmp.fpsAvg.pct >= 0 ? 'up' : 'down'}`, text: `${cmp.fpsAvg.pct >= 0 ? '+' : ''}${cmp.fpsAvg.pct}% since your last settings change` }) : null,
    sparkline(last.timeline.map((t) => (last.fpsTracked ? t.fps : t.gpu))),
  );
  open.addEventListener('click', () => void openPerfSession(last));
  body.replaceChildren(open);
}

/** Temperatures from the fan helper (LibreHardwareMonitor), plus the GPU reading while a game runs. */
function renderTemps(temps: { name: string; celsius: number | null }[] | null, connected: boolean): void {
  if (!widgetOrder().includes('temps')) return;
  const badge = $('w-temps-badge');
  const rows = (temps ?? []).filter((t) => t.celsius !== null && t.celsius > 0 && t.celsius < 130 && !/distance|tjmax/i.test(t.name));
  // CPU and GPU first, then the hottest of the rest.
  const score = (n: string) => (/cpu|package|tctl|tdie/i.test(n) ? 2 : /gpu/i.test(n) ? 1 : 0);
  const pick = [...rows].sort((a, b) => score(b.name) - score(a.name) || b.celsius! - a.celsius!).slice(0, 4);
  const live = perfSt?.live?.last?.gpuTemp ?? null;
  if (!pick.length && live !== null) pick.push({ name: 'Graphics card', celsius: live });
  if (!pick.length) {
    badge.textContent = connected ? 'No sensors' : '';
    $('w-temps-body').replaceChildren(el('p', { class: 'muted small', text: connected ? 'The fan helper is connected but reports no temperatures.' : 'Set up fan control once to see CPU, GPU and drive temperatures here.' }));
    if (!connected) $('w-temps-body').append(button('Set up', 'small', () => goToSection('system', 'sys-fans')));
    return;
  }
  const hottest = Math.max(...pick.map((t) => t.celsius!));
  badge.className = `badge ${hottest >= 90 ? 'bad' : hottest >= 80 ? 'warn' : 'ok'}`;
  badge.textContent = hottest >= 90 ? 'Hot' : hottest >= 80 ? 'Warm' : 'Cool';
  $('w-temps-body').replaceChildren(
    ...pick.map((t) => {
      const c = t.celsius!;
      const fill = el('span', { class: `fill ${c >= 90 ? 'bad' : c >= 80 ? 'warn' : 'ok'}` });
      fill.style.width = `${Math.min(100, Math.max(4, ((c - 20) / 80) * 100))}%`;
      return el('div', { class: 'usage-row' }, el('span', { class: 'k', text: t.name, title: t.name }), el('div', { class: 'bar' }, fill), el('b', { text: `${Math.round(c)}°C` }));
    }),
  );
}

function greeting(d = new Date()): string {
  const h = d.getHours();
  return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

function tickClock(): void {
  const d = new Date();
  const h24 = snap?.settings.clock24 === true;
  $('home-time').textContent = d.toLocaleTimeString([], { hour: h24 ? '2-digit' : 'numeric', minute: '2-digit', hour12: !h24 });
  $('home-date').textContent = d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  $('home-greet').textContent = greeting(d);
}

function renderHero(): void {
  const name = snap?.settings.userName ?? '';
  document.querySelector('#h-dashboard .hero-hello')!.textContent = name ? 'Welcome, ' : 'Welcome';
  $('home-name').textContent = name;
  $('home-name-add').hidden = Boolean(name);
  const ENG: Record<string, string> = { duckduckgo: 'DuckDuckGo', google: 'Google', bing: 'Bing', brave: 'Brave' };
  $('home-engine').textContent = ENG[snap?.settings.searchEngine ?? ''] ?? '';
  const bits: string[] = [];
  const hr = healthReport();
  if (hr.score !== null) bits.push(`Health ${hr.score}/100`);
  const s = secView?.status;
  if (s && !s.error) bits.push(s.defender.realtime === false && !s.defender.otherAv.length ? 'Real-time protection off' : 'Protected');
  if (optSnap?.analyzedAt) {
    const junk = optSnap.categories.filter((c) => c.safe).reduce((n, c) => n + (c.bytes ?? 0), 0);
    if (junk > 50 * 1024 ** 2) bits.push(`${fmtBytes(junk)} to clean`);
  }
  if (snap?.settings.gamingBoost) bits.push('Gaming Boost on');
  $('home-sub').textContent = bits.length ? bits.join(' · ') : 'Your studio is ready.';
  renderHeroLive();
  renderBackdrop();
  tickClock();
}

function layoutWidgets(): void {
  const host = $('home-widgets');
  const order = widgetOrder();
  const all = [...host.querySelectorAll<HTMLElement>(':scope > .widget')];
  const byId = new Map(all.map((w) => [w.dataset.widget as WidgetId, w]));
  for (const id of order) {
    const w = byId.get(id);
    if (w) host.append(w);
  }
  const wide = new Set(wideWidgets());
  for (const w of all) {
    const id = w.dataset.widget as WidgetId;
    w.hidden = !order.includes(id);
    if (!order.includes(id)) host.append(w);
    w.draggable = homeEdit;
    w.classList.toggle('wide', wide.has(id));
    const t = w.querySelector<HTMLElement>('.w-tools [data-wide]');
    if (t) {
      t.setAttribute('aria-pressed', String(wide.has(id)));
      t.setAttribute('aria-label', `${wide.has(id) ? 'Make normal width' : 'Make full width'}: ${WIDGET_NAMES[id]}`);
      t.title = wide.has(id) ? 'Normal width' : 'Full width';
    }
  }
  const pick = $<HTMLSelectElement>('home-backdrop-pick');
  const cur = snap?.settings.homeBackdrop ?? 'game';
  pick.replaceChildren(
    el('option', { value: 'game', text: 'The game you play (automatic)' }),
    el('option', { value: 'none', text: 'None' }),
    ...(gamesSnap?.profiles ?? []).map((p) => el('option', { value: `game:${p.id}`, text: p.name })),
  );
  pick.value = [...pick.options].some((o) => o.value === cur) ? cur : 'game';
  host.classList.toggle('editing', homeEdit);
  $('widget-tray').hidden = !homeEdit;
  $('home-customize').setAttribute('aria-pressed', String(homeEdit));
  const hidden = WIDGETS.filter((id) => !order.includes(id));
  $('widget-add').replaceChildren(
    ...(hidden.length
      ? hidden.map((id) => {
          const b = el('button', { type: 'button', class: 'chip add', 'data-add': id, text: `+ ${WIDGET_NAMES[id]}` });
          b.addEventListener('click', () => saveWidgets([...widgetOrder(), id]));
          return b;
        })
      : [el('span', { class: 'muted small', text: 'Every widget is on your home screen.' })]),
  );
  $<HTMLInputElement>('home-clock24').checked = snap?.settings.clock24 === true;
}

function saveWidgets(order: WidgetId[]): void {
  if (!snap) return;
  const added = order.filter((id) => !snap!.settings.dashWidgets.includes(id));
  snap.settings.dashWidgets = order;
  layoutWidgets();
  renderWidgets();
  // Newly added widgets load their data straight away.
  if (added.includes('fans') || added.includes('temps')) void loadFanWidget();
  if (added.includes('music')) startMediaPolling();
  if (added.includes('usage')) void pollUsage();
  if (added.includes('network') && !netSnap) void loadNetwork(false).then(renderNetWidget);
  void act(api.updateSettings({ dashWidgets: order }));
}

function moveWidget(id: WidgetId, dir: -1 | 1): void {
  const o = [...widgetOrder()];
  const i = o.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= o.length) return;
  [o[i], o[j]] = [o[j]!, o[i]!];
  saveWidgets(o);
  window.setTimeout(() => document.querySelector<HTMLElement>(`.widget[data-widget="${id}"] .w-tools [data-move="${dir}"]`)?.focus(), 30);
}

/** A clickable list row that also works from the keyboard (Tab to it, Enter or Space), keeping its look. */
function clickableRow(row: HTMLElement, onActivate: () => void): void {
  row.tabIndex = 0;
  row.setAttribute('role', 'button');
  row.addEventListener('click', onActivate);
  row.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    onActivate();
  });
}

function renderWidgets(): void {
  if (page !== 'dashboard') return;
  const on = new Set(widgetOrder());
  const hr = healthReport();
  if (on.has('health')) {
    scoreRing($('w-health-ring'), hr.score, 'health');
    const b = $('w-health-badge');
    b.className = `badge ${hr.score === null ? '' : hr.score >= 80 ? 'ok' : hr.score >= 55 ? 'warn' : 'bad'}`;
    b.textContent = hr.score === null ? 'Checking…' : hr.score >= 80 ? 'Good' : hr.score >= 55 ? 'Fair' : 'Needs work';
    $('w-health-issues').replaceChildren(
      ...(hr.issues.length
        ? hr.issues.slice(0, 4).map((i) => {
            const li = el('li', { class: i.sev }, el('span', { class: 'dot', 'aria-hidden': 'true' }), el('span', { text: i.text }));
            clickableRow(li, () => navigate(i.nav));
            return li;
          })
        : [el('li', { class: 'good' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), el('span', { text: hr.score === null ? 'Checking your PC…' : 'Everything looks good' }))]),
    );
  }
  if (on.has('security')) {
    const s = secView?.status;
    const b = $('w-security-badge');
    const rows: [string, boolean | null, string][] = s && !s.error
      ? [
          ['Real-time protection', s.defender.otherAv.length ? true : s.defender.realtime, s.defender.otherAv.length ? s.defender.otherAv[0]! : s.defender.realtime ? 'On' : 'Off'],
          ['Firewall', [s.firewall.domain, s.firewall.private, s.firewall.public].includes(false) ? false : s.firewall.public, [s.firewall.domain, s.firewall.private, s.firewall.public].includes(false) ? 'Off' : 'On'],
          ['Definitions', s.defender.signatureAgeDays === null ? null : s.defender.signatureAgeDays <= 3, s.defender.signatureAgeDays === null ? '—' : s.defender.signatureAgeDays === 0 ? 'Today' : `${s.defender.signatureAgeDays} days old`],
          ['Last quick scan', s.defender.quickScanAgeDays === null ? null : s.defender.quickScanAgeDays <= 7, s.defender.quickScanAgeDays === null ? 'Never' : s.defender.quickScanAgeDays === 0 ? 'Today' : `${s.defender.quickScanAgeDays} days ago`],
        ]
      : [];
    const bad = rows.filter((r) => r[1] === false).length;
    b.className = `badge ${!s ? '' : s.error ? 'warn' : bad ? 'bad' : 'ok'}`;
    b.textContent = !s ? 'Checking…' : s.error ? 'Unavailable' : bad ? `${bad} issue${bad === 1 ? '' : 's'}` : 'Protected';
    $('w-security-list').replaceChildren(
      ...(s?.error ? [el('li', { text: s.error })] : rows.map(([k, ok, v]) => el('li', { class: ok === null ? '' : ok ? 'good' : 'bad' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), el('span', { text: k }), el('b', { text: v })))),
    );
    // scanActive also covers a scan started before the security state (secView) has loaded.
    const scanning = scanActive || secView?.scan.running === true;
    $<HTMLButtonElement>('w-security-scan').disabled = scanning;
    $('w-security-scan').textContent = scanning ? 'Scanning…' : 'Quick scan';
  }
  if (on.has('storage')) {
    const drives = optSnap?.drives ?? [];
    $('w-storage-badge').textContent = drives.length ? `${fmtBytes(drives.reduce((n, d) => n + d.freeBytes, 0))} free` : '';
    $('w-storage-list').replaceChildren(...(drives.length ? drives.map(driveRow) : [el('p', { class: 'muted small', text: 'Reading drives…' })]));
  }
  if (on.has('notes')) {
    const ta = $<HTMLTextAreaElement>('w-notes-text');
    if (document.activeElement !== ta) ta.value = snap?.settings.notes ?? '';
  }
  if (on.has('network')) renderNetWidget();
  renderGamesWidget();
  renderPerfWidget();
  if (on.has('game')) {
    const g = gamesSnap;
    const active = g?.profiles.find((p) => p.id === g.activeProfileId);
    $('w-game-badge').className = `badge ${active ? 'accent' : ''}`;
    $('w-game-badge').textContent = active ? 'Active' : g?.autoSwitch ? 'Auto-switch on' : 'Auto-switch off';
    $('w-game-body').replaceChildren(
      active
        ? el('div', { class: 'big-line' }, el('b', { text: active.name }), el('span', { class: 'muted small', text: g!.runningGame ? `Running: ${g!.runningGame}` : 'Applied manually' }))
        : el('p', { class: 'muted small', text: g?.profiles.length ? `${g.profiles.length} profile${g.profiles.length === 1 ? '' : 's'} ready. One switches on when its game starts.` : 'No game profiles yet.' }),
    );
  }
  renderHero();
}

function driveRow(d: OptimizeSnapshot['drives'][number]): HTMLElement {
  const used = d.sizeBytes > 0 ? (d.sizeBytes - d.freeBytes) / d.sizeBytes : 0;
  const bar = el('span', { class: 'fill' });
  bar.style.width = `${Math.round(used * 100)}%`;
  return el(
    'div',
    { class: `drive ${used > 0.9 ? 'bad' : used > 0.8 ? 'warn' : ''}` },
    el('div', { class: 'drive-top' }, el('strong', { text: `${d.letter} ${d.label}`.trim() }), el('span', { class: 'muted small', text: `${fmtBytes(d.freeBytes)} free of ${fmtBytes(d.sizeBytes)}` })),
    el('div', { class: 'bar' }, bar),
  );
}

function renderNetWidget(): void {
  const n = netSnap;
  const main = n?.info?.adapters.find((a) => a.gateway) ?? n?.info?.adapters[0];
  const best = n?.pings.filter((p) => p.avgMs !== null).sort((a, b) => a.avgMs! - b.avgMs!)[0];
  $('w-network-badge').textContent = main ? (main.kind === 'wifi' ? 'Wi-Fi' : 'Ethernet') : '';
  $('w-network-body').replaceChildren(
    el(
      'div',
      { class: 'big-line' },
      el('b', { text: best ? `${Math.round(best.avgMs!)} ms` : '—' }),
      el('span', { class: 'muted small', text: best ? `to ${best.label}${best.lossPct ? ` · ${best.lossPct}% loss` : ''}` : main ? `${main.name}${main.linkMbps ? ` · ${main.linkMbps} Mbps` : ''}` : 'Not tested yet' }),
    ),
  );
}

async function pollUsage(): Promise<void> {
  if (page !== 'dashboard' || document.hidden || !widgetOrder().includes('usage')) return;
  const r = await api.system.usage();
  if (!r.ok) return;
  lastUsage = r.data;
  const ram = Math.round((r.data.ramUsedBytes / r.data.ramTotalBytes) * 100);
  usageHist.push({ cpu: r.data.cpu, ram });
  if (usageHist.length > 40) usageHist.shift();
  const row = (k: string, pct: number, v: string, cls: string) => {
    const fill = el('span', { class: `fill ${cls}` });
    fill.style.width = `${pct}%`;
    return el('div', { class: 'usage-row' }, el('span', { class: 'k', text: k }), el('div', { class: 'bar' }, fill), el('b', { text: v }));
  };
  $('w-usage-rows').replaceChildren(row('CPU', r.data.cpu, `${r.data.cpu}%`, 'cpu'), row('Memory', ram, `${fmtBytes(r.data.ramUsedBytes)} / ${fmtBytes(r.data.ramTotalBytes)}`, 'ram'));
  const up = r.data.uptimeSec;
  $('w-usage-badge').textContent = `Up ${up >= 86400 ? `${Math.floor(up / 86400)}d ` : ''}${Math.floor((up % 86400) / 3600)}h ${Math.floor((up % 3600) / 60)}m`;
  // Newest sample at the right edge; the line grows leftwards as history fills.
  const pts = (key: 'cpu' | 'ram') => usageHist.map((h, i) => `${(120 - (usageHist.length - 1 - i) * (120 / 39)).toFixed(1)},${(31 - (h[key] / 100) * 30).toFixed(1)}`).join(' ');
  document.querySelector('#w-usage-spark .cpu')!.setAttribute('points', pts('cpu'));
  document.querySelector('#w-usage-spark .ram')!.setAttribute('points', pts('ram'));
}

async function loadFanWidget(): Promise<void> {
  if (!widgetOrder().includes('fans') && !widgetOrder().includes('temps')) return;
  const r = await api.fans.state();
  if (!r.ok) return;
  const s = r.data;
  renderTemps(s.connected ? s.temps : null, s.connected);
  if (!widgetOrder().includes('fans')) return;
  const b = $('w-fans-badge');
  if (!s.connected) {
    b.className = 'badge';
    b.textContent = s.helper?.phase === 'starting' ? 'Connecting…' : 'Not connected';
    const go = button(s.helper?.autoStart ? 'Open' : 'Set up fans', 'small', () => goToSection('system', 'sys-fans'));
    $('w-fans-body').replaceChildren(el('p', { class: 'muted small', text: s.helper?.autoStart ? 'LibreHardwareMonitor starts on its own; fans appear in a few seconds.' : 'One click sets up fan control. After that fans connect on their own.' }), go);
    return;
  }
  const spinning = s.fans.filter((f) => (f.rpm ?? 0) > 0);
  const hottest = [...s.temps].filter((t) => t.celsius !== null).sort((a, c) => c.celsius! - a.celsius!)[0];
  b.className = 'badge ok';
  b.textContent = `${spinning.length}/${s.fans.length} spinning`;
  $('w-fans-body').replaceChildren(
    el('div', { class: 'big-line' }, el('b', { text: spinning.length ? `${Math.round(spinning.reduce((n, f) => n + f.rpm!, 0) / spinning.length)} RPM` : '—' }), el('span', { class: 'muted small', text: 'average' })),
    hottest ? el('p', { class: 'muted small', text: `Hottest: ${hottest.name} ${Math.round(hottest.celsius!)}°C` }) : '',
  );
}

async function loadHome(): Promise<void> {
  layoutWidgets();
  renderWidgets();
  window.clearInterval(clockTimer);
  clockTimer = window.setInterval(() => (page === 'dashboard' ? tickClock() : window.clearInterval(clockTimer)), 1000);
  window.clearInterval(usageTimer);
  let ticks = 0;
  usageTimer = window.setInterval(() => {
    if (page !== 'dashboard') return window.clearInterval(usageTimer);
    void pollUsage();
    // Temperatures and fans every 10 seconds.
    if (++ticks % 5 === 0 && !document.hidden) void loadFanWidget();
  }, 2000);
  void pollUsage();
  void loadFanWidget();
  if (widgetOrder().includes('network') && !netSnap) void loadNetwork(false).then(renderNetWidget);
  await Promise.all([refreshSecurity(), refreshOptimize(false)]);
  renderWidgets();
  // Measure junk once per session in the background so the health score is real.
  if (!homeBooted) {
    homeBooted = true;
    if (!optSnap?.analyzedAt) {
      await refreshOptimize(true);
      renderWidgets();
    }
  }
}

async function askName(): Promise<void> {
  const input = el('input', { type: 'text', id: 'name-input', maxlength: 24, placeholder: 'Your name', 'aria-label': 'Your name', autocomplete: 'off', spellcheck: 'false' });
  input.value = snap?.settings.userName ?? '';
  const r = await openDialog('What should we call you?', [el('p', { class: 'muted', text: 'Shown on your home screen. Stored only on this PC.' }), input], [
    { label: 'Save', kind: 'primary', value: 'ok', id: 'dialog-ok' },
    { label: 'Cancel', value: 'cancel' },
  ], input);
  if (r === 'ok') await act(api.updateSettings({ userName: input.value }), input.value.trim() ? `Hi, ${input.value.trim()}` : undefined);
}

function wireHome(): void {
  $<HTMLFormElement>('home-search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const i = $<HTMLInputElement>('home-search');
    if (!i.value.trim()) return;
    openInBrowser(i.value);
    i.value = '';
  });
  $('home-name-add').addEventListener('click', () => void askName());
  $('home-customize').addEventListener('click', () => {
    homeEdit = !homeEdit;
    layoutWidgets();
  });
  $('widget-done').addEventListener('click', () => {
    homeEdit = false;
    layoutWidgets();
  });
  $('widget-reset').addEventListener('click', () => {
    if (snap) snap.settings.wideWidgets = [...DEFAULT_WIDE];
    void act(api.updateSettings({ wideWidgets: [...DEFAULT_WIDE] }));
    saveWidgets([...DEFAULT_WIDGETS]);
  });
  $<HTMLSelectElement>('home-backdrop-pick').addEventListener('change', (e) => {
    const v = (e.target as HTMLSelectElement).value as HomeBackdrop;
    if (snap) snap.settings.homeBackdrop = v;
    renderBackdrop();
    void act(api.updateSettings({ homeBackdrop: v }));
  });
  $('home-live').addEventListener('click', () => goToSection('games', 'games-perf'));
  $('home-clock24').addEventListener('change', (e) => {
    const v = (e.target as HTMLInputElement).checked;
    if (snap) snap.settings.clock24 = v;
    tickClock();
    void act(api.updateSettings({ clock24: v }));
  });
  $('w-links-list').replaceChildren(
    ...QUICK_LINKS.slice(0, 8).map((q, i) => {
      const b = el('button', { type: 'button', class: 'link-tile' }, linkIcon(i, q.title), el('span', { text: q.title }));
      b.addEventListener('click', () => openInBrowser(q.url));
      return b;
    }),
  );
  const ta = $<HTMLTextAreaElement>('w-notes-text');
  let notesDirty = false;
  const saveNotes = async () => {
    window.clearTimeout(notesTimer);
    if (!notesDirty) return;
    notesDirty = false;
    const r = await api.updateSettings({ notes: ta.value });
    if (r.ok) {
      snap = { ...snap!, settings: { ...snap!.settings, notes: r.data.settings.notes } };
      $('w-notes-badge').textContent = 'Saved';
    } else {
      notesDirty = true;
      toast(r.error.message, 'error');
    }
  };
  ta.addEventListener('input', () => {
    $('w-notes-badge').textContent = 'Typing…';
    notesDirty = true;
    window.clearTimeout(notesTimer);
    notesTimer = window.setTimeout(() => void saveNotes(), 600);
  });
  // Don't lose the last words when leaving the box or closing the window right after typing.
  ta.addEventListener('blur', () => void saveNotes());
  window.addEventListener('pagehide', () => void saveNotes());
  $('w-security-scan').addEventListener('click', () => void startScan('quick'));
  $('w-network-test').addEventListener('click', async () => {
    $<HTMLButtonElement>('w-network-test').disabled = true;
    $('w-network-badge').textContent = 'Testing…';
    const r = await run(api.system.latency(null));
    $<HTMLButtonElement>('w-network-test').disabled = false;
    if (r) netSnap = r;
    renderNetWidget();
  });
  // Edit-mode tools on every widget: move, hide, drag.
  const host = $('home-widgets');
  for (const w of host.querySelectorAll<HTMLElement>(':scope > .widget')) {
    const id = w.dataset.widget as WidgetId;
    const tools = el('div', { class: 'w-tools' });
    const mk = (label: string, text: string, fn: () => void, extra: Record<string, string> = {}) => {
      const b = el('button', { type: 'button', class: 'w-tool', 'aria-label': `${label} ${WIDGET_NAMES[id]}`, title: label, text, ...extra });
      b.addEventListener('click', fn);
      return b;
    };
    tools.append(
      el('span', { class: 'w-grip', 'aria-hidden': 'true', text: WIDGET_NAMES[id] }),
      mk('Move earlier', '←', () => moveWidget(id, -1), { 'data-move': '-1' }),
      mk('Move later', '→', () => moveWidget(id, 1), { 'data-move': '1' }),
      mk('Full width', '⇔', () => toggleWide(id), { 'data-wide': id, 'aria-pressed': 'false' }),
      mk('Hide', '×', () => saveWidgets(widgetOrder().filter((x) => x !== id)), { 'data-hide': id }),
    );
    w.prepend(tools);
    w.addEventListener('dragstart', (e) => {
      if (!homeEdit) return e.preventDefault();
      e.dataTransfer?.setData('text/plain', id);
      w.classList.add('dragging');
    });
    w.addEventListener('dragend', () => w.classList.remove('dragging'));
    w.addEventListener('dragover', (e) => {
      if (!homeEdit) return;
      e.preventDefault();
      w.classList.add('drop');
    });
    w.addEventListener('dragleave', () => w.classList.remove('drop'));
    w.addEventListener('drop', (e) => {
      e.preventDefault();
      w.classList.remove('drop');
      const from = e.dataTransfer?.getData('text/plain') as WidgetId | undefined;
      if (!from || from === id) return;
      const o = widgetOrder().filter((x) => x !== from);
      const at = o.indexOf(id);
      const rect = w.getBoundingClientRect();
      o.splice(e.clientX > rect.left + rect.width / 2 ? at + 1 : at, 0, from);
      saveWidgets(o);
    });
  }
  const nameForm = $<HTMLFormElement>('set-name-form');
  nameForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $<HTMLInputElement>('set-userName').value;
    void act(api.updateSettings({ userName: v }), v.trim() ? `Hi, ${v.trim()}` : 'Name removed');
  });
}

/** Short "Welcome back, name" greeting after the intro / unlock. */
function showWelcome(name: string, firstTime: boolean): void {
  const w = $('welcome');
  $('welcome-greet').textContent = greeting();
  $('welcome-text').textContent = name ? `${firstTime ? 'Welcome' : 'Welcome back'}, ${name}` : firstTime ? 'Welcome to Deism Studio' : 'Welcome back';
  w.hidden = false;
  w.classList.remove('out');
  void w.offsetWidth;
  w.classList.add('in');
  window.setTimeout(() => w.classList.add('out'), document.body.classList.contains('reduced') ? 900 : 1900);
  window.setTimeout(() => {
    w.hidden = true;
    w.classList.remove('in', 'out');
  }, document.body.classList.contains('reduced') ? 1200 : 2500);
}

// -------------------------------------------------------------- optimize ---

const cleanSel = new Set<string>();
let cleanSelInit = false;
let optBusy = false;
/** Cancel was pressed during Optimize my PC / Clean: stop and skip the remaining steps. */
let optStop = false;

function showOptStop(on: boolean): void {
  $('opt-stop').hidden = !on;
  $('opt-clean-stop').hidden = !on;
  for (const id of ['opt-stop', 'opt-clean-stop']) {
    const b = $<HTMLButtonElement>(id);
    b.disabled = false;
    b.textContent = 'Cancel';
  }
}

async function stopOptimize(): Promise<void> {
  optStop = true;
  for (const id of ['opt-stop', 'opt-clean-stop']) {
    const b = $<HTMLButtonElement>(id);
    b.disabled = true;
    b.textContent = 'Stopping…';
  }
  await api.optimize.cancel();
}

const systemDrive = (o: OptimizeSnapshot | null) => o?.drives.find((d) => /^c:?$/i.test(d.letter)) ?? o?.drives[0] ?? null;

async function loadOptimizePage(): Promise<void> {
  if (!optSnap) await refreshOptimize(false);
  renderOptimize();
  void refreshSecurity().then(renderOptimize);
  if (!optSnap?.analyzedAt) {
    $('opt-summary').textContent = 'Analyzing your PC…';
    await refreshOptimize(true);
    renderOptimize();
  }
}

function renderOptimize(): void {
  const o = optSnap;
  if (!o) return;
  if (!cleanSelInit && o.analyzedAt) {
    cleanSelInit = true;
    for (const c of o.categories) if (c.safe) cleanSel.add(c.id);
  }
  const hr = healthReport();
  scoreRing($('opt-ring'), o.analyzedAt ? hr.score : null, 'health');
  const junk = o.categories.filter((c) => c.safe).reduce((n, c) => n + (c.bytes ?? 0), 0);
  $('opt-summary').textContent = !o.analyzedAt
    ? 'Analyzing your PC…'
    : `${fmtBytes(junk)} of safe-to-clean junk · ${o.startup.filter((s) => s.enabled).length} startup apps${o.lastClean ? ` · last clean freed ${fmtBytes(o.lastClean.freedBytes)}` : ''}${o.dryRun ? ' · test mode: nothing is deleted' : ''}`;
  $('opt-issues').replaceChildren(
    ...hr.issues.slice(0, 5).map((i) => {
      const li = el('li', { class: i.sev }, el('span', { class: 'dot', 'aria-hidden': 'true' }), el('span', { text: i.text }));
      if (i.nav !== 'optimize') clickableRow(li, () => navigate(i.nav));
      return li;
    }),
  );
  // Categories
  $('opt-cats').replaceChildren(
    ...o.categories.map((c) => {
      const box = el('input', { type: 'checkbox', 'data-cat': c.id, 'aria-label': `Clean ${c.title}` });
      box.checked = cleanSel.has(c.id);
      box.addEventListener('change', () => {
        if (box.checked) cleanSel.add(c.id);
        else cleanSel.delete(c.id);
        updateCleanTotal();
      });
      return el(
        'label',
        { class: `clean-row${c.admin ? ' admin' : ''}` },
        box,
        el('div', { class: 'body' }, el('strong', { text: c.title }, c.admin ? el('span', { class: 'tag', text: 'Admin' }) : null), el('span', { class: 'muted small', text: c.detail })),
        el('div', { class: 'size' }, el('b', { text: c.bytes === null ? (o.analyzedAt ? '—' : '…') : fmtBytes(c.bytes) }), el('span', { class: 'muted small', text: c.files === null ? '' : `${c.files.toLocaleString()} file${c.files === 1 ? '' : 's'}` })),
      );
    }),
  );
  updateCleanTotal();
  // Startup
  const on = o.startup.filter((s) => s.enabled).length;
  $('opt-startup-badge').textContent = o.startup.length ? `${on} of ${o.startup.length} on` : '';
  const machine = o.startup.some((s) => !s.canToggle);
  $('opt-startup-list').replaceChildren(
    ...(o.startup.length
      ? o.startup.map((s) => {
          const sw = el('input', { type: 'checkbox', role: 'switch', class: 'switch', 'data-startup': s.id, 'aria-label': `${s.name} starts with Windows` });
          sw.checked = s.enabled;
          sw.disabled = !s.canToggle;
          sw.addEventListener('change', async () => {
            sw.disabled = true;
            const r = await run(api.optimize.startup(s.id, sw.checked), `${s.name} ${sw.checked ? 'will start' : "won't start"} with Windows`);
            if (r) optSnap = r;
            renderOptimize();
          });
          return el(
            'div',
            { class: `startup-row${s.enabled ? '' : ' off'}` },
            appIcon(`cmd:${s.command.slice(0, 1000)}`, s.name),
            el('div', { class: 'body' }, el('strong', { text: s.name }), el('span', { class: 'muted small', text: s.command, title: s.command })),
            s.canToggle ? null : el('span', { class: 'tag', text: 'All users' }),
            sw,
          );
        })
      : [el('p', { class: 'muted small', text: o.analyzedAt ? 'Nothing starts with Windows from the usual places.' : 'Reading…' })]),
    machine ? el('div', { class: 'actions' }, button('Open Task Manager for all-user apps', 'small', () => void run(api.system.open('taskmgr')))) : '',
  );
  $('opt-drives').replaceChildren(...(o.drives.length ? o.drives.map(driveRow) : [el('p', { class: 'muted small', text: 'Reading drives…' })]));
  $<HTMLButtonElement>('opt-go').disabled = optBusy;
  $<HTMLButtonElement>('opt-analyze').disabled = optBusy;
}

function updateCleanTotal(): void {
  const o = optSnap;
  if (!o) return;
  const sel = o.categories.filter((c) => cleanSel.has(c.id));
  const total = sel.reduce((n, c) => n + (c.bytes ?? 0), 0);
  $('opt-clean-badge').textContent = o.analyzedAt ? `${fmtBytes(total)} selected` : 'Analyzing…';
  const btn = $<HTMLButtonElement>('opt-clean-btn');
  btn.disabled = optBusy || sel.length === 0 || !o.analyzedAt;
  btn.textContent = sel.length ? `Clean ${fmtBytes(total)}` : 'Clean selected';
  $('opt-clean-note').textContent = sel.some((c) => c.admin) ? 'Items marked Admin show the Windows administrator prompt.' : '';
}

async function doClean(ids: string[], confirm = true): Promise<CleanResult | null> {
  // confirm=true: a standalone Clean that owns optBusy/optStop. confirm=false: a step of optimizeAll, which owns them.
  if (confirm && optBusy) return null;
  const o = optSnap!;
  const cats = o.categories.filter((c) => ids.includes(c.id));
  if (confirm) {
    const r = await openDialog('Clean these files?', [
      el('p', { class: 'muted', text: `About ${fmtBytes(cats.reduce((n, c) => n + (c.bytes ?? 0), 0))} will be permanently deleted. Files in use are skipped.` }),
      el('ul', { class: 'plain-list' }, ...cats.map((c) => el('li', { text: `${c.title}: ${fmtBytes(c.bytes)}` }))),
    ], [
      { label: 'Clean', kind: 'primary', value: 'ok', id: 'dialog-ok' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (r !== 'ok' || optBusy) return null;
  }
  optBusy = true;
  if (confirm) optStop = false;
  renderOptimize();
  showOptStop(true);
  $('opt-clean-btn').textContent = 'Cleaning…';
  const r = await run(api.optimize.clean(ids));
  if (confirm) {
    optBusy = false;
    showOptStop(false);
  }
  if (r) optSnap = r.snapshot;
  renderOptimize();
  if (r) toast(`${r.result.cancelled ? 'Stopped. ' : ''}${r.result.dryRun ? 'Test mode: would free' : 'Freed'} ${fmtBytes(r.result.freedBytes)} (${r.result.removedFiles.toLocaleString()} files${r.result.skippedFiles ? `, ${r.result.skippedFiles} in use skipped` : ''})`, r.result.cancelled ? 'info' : 'success');
  return r?.result ?? null;
}

async function optimizeAll(): Promise<void> {
  if (!optSnap || optBusy) return;
  const boost = $<HTMLInputElement>('opt-include-boost').checked;
  const deep = $<HTMLInputElement>('opt-include-deep').checked;
  const safe = optSnap.categories.filter((c) => c.safe && !c.admin);
  const steps = [`Delete ${safe.map((c) => c.title.toLowerCase()).join(', ')} (files in use are skipped)`, 'Clear the DNS cache (fixes sites that stopped loading after a network change)', boost ? 'Turn on Gaming Boost' : null, deep ? 'Run a security check' : null].filter(Boolean) as string[];
  const ok = await openDialog('Optimize my PC', [el('p', { class: 'muted', text: 'Deism Studio will:' }), el('ul', { class: 'plain-list' }, ...steps.map((s) => el('li', { text: s })))], [
    { label: 'Optimize', kind: 'primary', value: 'ok', id: 'dialog-ok' },
    { label: 'Cancel', value: 'cancel' },
  ]);
  if (ok !== 'ok' || optBusy) return;
  optBusy = true;
  optStop = false;
  renderOptimize();
  showOptStop(true);
  const go = $('opt-go');
  go.classList.add('working');
  go.querySelector('span')!.textContent = 'Analyzing…';
  const report: string[] = [];
  await refreshOptimize(true);
  const before = systemDrive(optSnap);
  if (!optStop) {
    go.querySelector('span')!.textContent = 'Cleaning…';
    const res = await doClean(optSnap.categories.filter((c) => c.safe && !c.admin).map((c) => c.id), false);
    if (res) {
      report.push(`${res.dryRun ? 'Would free' : 'Deleted'} ${fmtBytes(res.freedBytes)} of junk (${res.removedFiles.toLocaleString()} files${res.skippedFiles ? `; ${res.skippedFiles.toLocaleString()} in use were skipped` : ''})`);
      const after = systemDrive(optSnap);
      if (before && after && !res.dryRun) report.push(`Free space on ${after.letter}: ${fmtBytes(before.freeBytes)} before, ${fmtBytes(after.freeBytes)} now`);
      // Say where the rest of the space is, so a small number doesn't look like nothing happened.
      const big = (optSnap?.categories ?? []).filter((c) => !c.safe && (c.bytes ?? 0) >= 100 * 1024 * 1024).sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
      if (big.length) report.push(`Left alone on purpose: ${big.map((c) => `${c.title.toLowerCase()} (${fmtBytes(c.bytes)})`).join(', ')}. You can clean ${big.length === 1 ? 'it' : 'them'} under Junk files.`);
    }
  }
  if (!optStop) {
    go.querySelector('span')!.textContent = 'Clearing DNS…';
    const d = await api.optimize.flushDns();
    if (d.ok && d.data) report.push(optSnap?.dryRun ? 'DNS cache: would be cleared (test mode)' : 'DNS cache cleared');
  }
  if (boost && !optStop && !snap?.settings.gamingBoost) {
    go.querySelector('span')!.textContent = 'Boosting…';
    await setBoost(true);
    if (snap?.settings.gamingBoost) report.push('Gaming Boost is on');
  }
  if (deep && !optStop) {
    go.querySelector('span')!.textContent = 'Checking security…';
    const d = await fetchDeep(true);
    if (d) {
      const serious = d.findings.filter((f) => f.severity === 'high' || f.severity === 'medium').length;
      report.push(serious ? `${serious} security finding${serious === 1 ? '' : 's'} to review` : 'No security problems found');
    }
    await refreshSecurity(true);
  }
  optBusy = false;
  showOptStop(false);
  go.classList.remove('working');
  go.querySelector('span')!.textContent = 'Optimize my PC';
  renderOptimize();
  if (optStop) report.push('Stopped early: the remaining steps were skipped.');
  const actions: DialogAction[] = [{ label: 'Done', kind: 'primary', value: 'ok', id: 'dialog-ok' }];
  if (deepRes?.findings.some((f) => f.severity === 'high' || f.severity === 'medium')) actions.push({ label: 'Review findings', value: 'sec' });
  const r = await openDialog(optStop ? 'Stopped' : 'All done', [el('ul', { class: 'plain-list done' }, ...report.map((s) => el('li', { text: s })))], actions);
  if (r === 'sec') goToSection('security', 'sec-findings');
}

function wireOptimize(): void {
  $('opt-analyze').addEventListener('click', async () => {
    optBusy = true;
    renderOptimize();
    $('opt-summary').textContent = 'Analyzing your PC…';
    await refreshOptimize(true);
    optBusy = false;
    renderOptimize();
  });
  $('opt-clean-btn').addEventListener('click', () => void doClean([...cleanSel]));
  $('opt-go').addEventListener('click', () => void optimizeAll());
  $('opt-stop').addEventListener('click', () => void stopOptimize());
  $('opt-clean-stop').addEventListener('click', () => void stopOptimize());
}

// -------------------------------------------------------------- security ---

let scanPoll: number | undefined;
let deepSeq = 0;

/** Deep check where only the newest request may update the screen (an older, slower one can't overwrite it). */
async function fetchDeep(force: boolean, quiet = false): Promise<DeepCheck | null> {
  const seq = ++deepSeq;
  const r = await api.security.deep(force);
  if (seq !== deepSeq) return null;
  if (!r.ok) {
    if (!quiet) toast(r.error.message, 'error');
    return null;
  }
  deepRes = r.data;
  return r.data;
}

const PROT: { id: ProtectionId; title: string; offWarn: string; isOn: (s: SecuritySnapshot) => boolean | null }[] = [
  { id: 'realtime', title: 'Real-time protection', offWarn: 'Microsoft Defender stops scanning files as they are opened or downloaded.', isOn: (s) => s.defender.realtime },
  { id: 'firewall', title: 'Firewall', offWarn: 'Programs and other devices on your network can connect to this PC freely.', isOn: (s) => (s.firewall.public === null ? null : Boolean(s.firewall.public && s.firewall.private && s.firewall.domain)) },
  { id: 'smartscreen', title: 'SmartScreen for apps', offWarn: 'Windows stops warning you about unrecognised apps and downloads.', isOn: (s) => s.smartscreen },
  { id: 'uac', title: 'Admin prompts (UAC)', offWarn: 'Any program you run as an administrator can change Windows without asking you. Deism Studio itself will also stop asking.', isOn: (s) => (s.uac === null ? null : s.uac !== 'never' && s.uac !== 'off') },
];

async function loadSecurityPage(force = false): Promise<void> {
  if (!secView || force) $('sec-title').textContent = 'Checking your protection…';
  await refreshSecurity(force);
  renderSecurity();
  if (secView?.scan.running) watchScan();
  void loadHunt();
  if (!deepRes) {
    if (await fetchDeep(false, true)) renderSecurity();
  }
}

function tile(label: string, value: string, state: 'good' | 'warn' | 'bad' | '', sub = '', action: HTMLElement | null = null): HTMLElement {
  return el('div', { class: `sec-tile ${state}` }, el('span', { class: 'k', text: label }), el('b', { text: value }), sub ? el('span', { class: 'muted small', text: sub }) : null, action);
}

function renderSecurity(): void {
  const v = secView;
  if (!v) return;
  const s = v.status;
  const hr = healthReport();
  const problems = (deepRes?.findings ?? []).filter((f) => f.severity === 'high' || f.severity === 'medium');
  const shield = $('sec-shield');
  // Until the deep check is back, don't claim "protected" and then flip to a warning a few seconds later.
  const basicOff = s.defender.realtime === false && !s.defender.otherAv.length;
  const bad = s.error ? 'warn' : !deepRes ? (basicOff ? 'bad' : '') : problems.some((f) => f.severity === 'high') ? 'bad' : problems.length ? 'warn' : 'good';
  const cls = `shield ${bad}`.trim();
  if (shield.getAttribute('class') !== cls) shield.setAttribute('class', cls);
  const heroCls = `card sec-hero ${bad}`.trim();
  if ($('sec-hero').className !== heroCls) $('sec-hero').className = heroCls;
  $('sec-title').textContent = s.error
    ? 'Windows security status is unavailable'
    : bad === ''
      ? 'Checking your protection…'
      : bad === 'good'
        ? "You're protected"
        : !deepRes
          ? 'Real-time protection is off'
          : `${problems.length || 'Some'} thing${problems.length === 1 ? '' : 's'} need${problems.length === 1 ? 's' : ''} attention`;
  $('sec-summary').textContent = s.error ?? `${s.defender.otherAv.length ? `${s.defender.otherAv.join(', ')} is your antivirus. ` : ''}Checked ${new Date(s.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${hr.score !== null ? ` · PC health ${hr.score}/100` : ''}${s.dryRun ? ' · test mode: changes and scans are simulated' : ''}`;
  const drift = $('sec-drift');
  drift.hidden = v.drift.length === 0;
  if (v.drift.length) {
    const names = v.drift.map((d) => PROT.find((p) => p.id === d)!.title.toLowerCase());
    const b = button('Apply my choices again', 'small', async () => {
      for (const id of v.drift) {
        const r = await run(api.security.set(id, s.choices[id]!));
        if (r) secView = r;
      }
      renderSecurity();
    });
    drift.replaceChildren(el('span', { text: `Windows changed ${names.join(', ')} back since you chose otherwise.` }), b);
  }
  // Tiles
  const fwOn = [s.firewall.domain, s.firewall.private, s.firewall.public];
  const age = (d: number | null, never = 'Never') => (d === null ? never : d === 0 ? 'Today' : d === 1 ? 'Yesterday' : `${d} days ago`);
  $('sec-tiles').replaceChildren(
    tile('Antivirus', s.defender.otherAv.length ? s.defender.otherAv[0]! : s.defender.realtime === null ? '—' : s.defender.realtime ? 'On' : 'Off', s.defender.otherAv.length ? 'good' : s.defender.realtime ? 'good' : s.defender.realtime === false ? 'bad' : '', s.defender.otherAv.length ? 'Registered with Windows' : `Microsoft Defender · definitions ${age(s.defender.signatureAgeDays, 'unknown').toLowerCase()}`),
    tile('Firewall', fwOn.includes(false) ? 'Off' : fwOn.includes(null) ? '—' : 'On', fwOn.includes(false) ? 'bad' : fwOn.includes(null) ? '' : 'good', fwOn.includes(false) ? `Off for ${(['domain', 'private', 'public'] as const).filter((k) => s.firewall[k] === false).join(', ')}` : 'All networks'),
    tile('Admin prompts', { default: 'On', always: 'Always ask', never: 'Off', off: 'Disabled', custom: 'Custom' }[s.uac ?? 'custom'] ?? '—', s.uac === 'never' || s.uac === 'off' ? 'warn' : s.uac ? 'good' : '', 'User Account Control'),
    tile('SmartScreen', s.smartscreen === null ? '—' : s.smartscreen ? 'On' : 'Off', s.smartscreen === false ? 'warn' : s.smartscreen ? 'good' : '', 'Warns about unknown apps'),
    tile('Tamper Protection', s.defender.tamperProtected === null ? '—' : s.defender.tamperProtected ? 'On' : 'Off', s.defender.tamperProtected ? 'good' : s.defender.tamperProtected === false ? 'warn' : '', 'Stops apps changing Defender'),
    tile('Secure Boot', s.secureBoot === null ? '—' : s.secureBoot ? 'On' : 'Off', s.secureBoot ? 'good' : s.secureBoot === false ? 'warn' : '', 'Set in BIOS/UEFI'),
    tile('Windows Update', s.lastUpdate ? age(s.lastUpdate.ageDays) : '—', s.lastUpdate?.ageDays == null ? '' : s.lastUpdate.ageDays > 45 ? 'warn' : 'good', s.lastUpdate ? `Newest: ${s.lastUpdate.id}` : '', button('Open', 'small ghost', () => void run(api.security.open('update')))),
    tile('Last quick scan', age(s.defender.quickScanAgeDays), s.defender.quickScanAgeDays === null ? 'warn' : s.defender.quickScanAgeDays > 14 ? 'warn' : 'good', s.defender.fullScanAgeDays === null ? 'No full scan yet' : `Full scan ${age(s.defender.fullScanAgeDays).toLowerCase()}`),
  );
  // Scan state
  renderScan(v.scan);
  // Findings
  const fl = $('sec-findings-list');
  const fb = $('sec-findings-badge');
  if (!deepRes) {
    fb.className = 'badge';
    fb.textContent = 'Checking…';
    fl.replaceChildren(el('li', { class: 'muted small', text: 'Running a deep check of programs, startup entries and settings…' }));
  } else {
    const n = deepRes.findings.filter((f) => f.severity !== 'info').length;
    fb.className = `badge ${deepRes.findings.some((f) => f.severity === 'high') ? 'bad' : n ? 'warn' : 'ok'}`;
    fb.textContent = n ? `${n} to review` : 'All clear';
    fl.replaceChildren(
      ...(deepRes.findings.length
        ? deepRes.findings.map((f) => {
            const fix = f.fix ? button(f.fix === 'remove-threats' ? 'Remove' : f.fix === 'update-signatures' ? 'Update' : 'Fix', 'small primary', () => void runFix(f.fix!)) : null;
            return el('li', { class: `finding ${f.severity}` }, el('span', { class: 'sev', text: f.severity }), el('div', { class: 'body' }, el('strong', { text: f.title }), el('span', { class: 'muted small', text: f.detail })), fix);
          })
        : [el('li', { class: 'finding good' }, el('span', { class: 'sev', text: 'ok' }), el('div', { class: 'body' }, el('strong', { text: 'Nothing suspicious found' }), el('span', { class: 'muted small', text: `${deepRes.processesChecked} running programs and ${deepRes.startupChecked} startup entries checked.` })))]),
      el('li', { class: 'muted small foot', text: `Checked ${new Date(deepRes.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}: ${deepRes.processesChecked} programs, ${deepRes.startupChecked} startup entries, hosts file, proxy and Windows settings.` }),
    );
  }
  // Threats
  $('sec-threats-badge').textContent = s.threats.length ? `${s.threats.length}` : 'None';
  $('sec-threats-list').replaceChildren(
    s.threats.length
      ? el('ul', { class: 'threat-list' }, ...s.threats.map((t) => el('li', { class: t.status === 'detected' ? 'bad' : '' }, el('strong', { text: t.name }), el('span', { class: 'muted small', text: [t.severity, t.status, t.detected ? new Date(t.detected).toLocaleDateString() : null, t.path].filter(Boolean).join(' · ') }))))
      : el('p', { class: 'muted small', text: 'Microsoft Defender has no threats on record for this PC.' }),
  );
  // Protection switches
  const allow = snap?.settings.allowSystemChanges === true;
  let reduced = false;
  $('sec-prot-list').replaceChildren(
    ...PROT.map((p) => {
      const on = p.isOn(s);
      if (on === false) reduced = true;
      const sw = el('input', { type: 'checkbox', role: 'switch', class: 'switch', id: `prot-${p.id}`, 'aria-label': p.title });
      sw.checked = on !== false;
      sw.disabled = on === null || !allow || (p.id === 'realtime' && s.defender.otherAv.length > 0);
      sw.addEventListener('change', () => void setProtection(p.id, sw.checked, sw));
      const chosenOff = s.choices[p.id] === false;
      return el(
        'div',
        { class: `prot-row${on === false ? ' off' : ''}` },
        el('div', { class: 'body' }, el('strong', { text: p.title }), el('span', { class: 'muted small', text: on === false ? (chosenOff ? 'Off: you turned this off' : 'Off') : on === null ? 'Unavailable on this PC' : p.id === 'realtime' && s.defender.otherAv.length ? `Managed by ${s.defender.otherAv[0]}` : 'On' })),
        sw,
      );
    }),
  );
  $('sec-prot-badge').hidden = !reduced;
  $('sec-tamper-note').textContent = !allow
    ? 'Turn on "Allow changes to this PC" on the System page to use these switches.'
    : s.defender.tamperProtected
      ? 'Tamper Protection is on, so Windows blocks every app (including this one) from turning real-time protection off. To allow it, turn Tamper Protection off in Windows Security → Virus & threat protection settings.'
      : 'Windows may turn real-time protection back on by itself after a while or a restart; "Keep my choices" handles that.';
  $<HTMLInputElement>('set-keepSecurityChoices').checked = snap?.settings.keepSecurityChoices === true;
  $<HTMLInputElement>('set-skipSecurityConfirm').checked = snap?.settings.skipSecurityConfirm === true;
}

async function setProtection(id: ProtectionId, on: boolean, sw: HTMLInputElement): Promise<void> {
  const p = PROT.find((x) => x.id === id)!;
  const s = secView?.status;
  if (!on && id === 'realtime' && s?.defender.tamperProtected) {
    sw.checked = true;
    const r = await openDialog('Tamper Protection is on', [
      el('p', { text: 'Windows protects Microsoft Defender from being turned off by apps, including Deism Studio. This is on purpose and Deism Studio does not work around it.' }),
      el('p', { class: 'muted', text: 'To allow it: Windows Security → Virus & threat protection → Manage settings → turn Tamper Protection off. Then come back and flip this switch again.' }),
    ], [
      { label: 'Open Windows Security', kind: 'primary', value: 'open', id: 'dialog-ok' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (r === 'open') void run(api.security.open('virus'));
    return;
  }
  if (!on && !snap?.settings.skipSecurityConfirm) {
    const dont = el('input', { type: 'checkbox', id: 'sec-dont-ask' });
    const r = await openDialog(`Turn off ${p.title.toLowerCase()}?`, [
      el('p', { text: p.offWarn }),
      el('p', { class: 'muted small', text: 'Windows shows its administrator prompt next. You can turn it back on here at any time.' }),
      el('label', { class: 'check-row' }, dont, el('span', { text: "Don't ask me again" })),
    ], [
      { label: 'Turn off', kind: 'danger', value: 'ok', id: 'dialog-ok' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (r !== 'ok') {
      sw.checked = true;
      return;
    }
    if (dont.checked) void act(api.updateSettings({ skipSecurityConfirm: true }));
  }
  sw.disabled = true;
  const r = await run(api.security.set(id, on), `${p.title} is ${on ? 'on' : 'off'}`);
  if (r) {
    secView = r;
    secAt = Date.now();
  }
  deepRes = null;
  renderSecurity();
  void fetchDeep(true, true).then((d) => d && renderSecurity());
}

async function runFix(id: FixId): Promise<void> {
  const r = await run(api.security.fix(id), 'Fixed');
  if (r) {
    secView = r;
    secAt = Date.now();
    // Show the fixed state now; the deep re-check can take a while.
    deepRes = deepRes ? { ...deepRes, findings: deepRes.findings.filter((f) => f.fix !== id) } : deepRes;
  }
  renderSecurity();
  void fetchDeep(true, true).then((d) => d && renderSecurity());
}

function renderScan(st: ScanState): void {
  const box = $('sec-scan-status');
  const badge = $('sec-scan-badge');
  for (const id of ['sec-quick', 'sec-full', 'sec-custom']) $<HTMLButtonElement>(id).disabled = st.running;
  if (!st.kind) {
    box.hidden = true;
    badge.textContent = '';
    return;
  }
  box.hidden = false;
  const name = { quick: 'Quick scan', full: 'Full scan', custom: 'Folder scan', deep: 'Deep check' }[st.kind];
  if (st.running) {
    const secs = Math.round((Date.now() - Date.parse(st.startedAt!)) / 1000);
    badge.className = 'badge accent';
    badge.textContent = 'Scanning';
    const cancel = button('Cancel', 'small', async () => {
      const r = await run(api.security.cancelScan());
      if (r) renderScan(r);
    });
    box.className = 'scan-status running';
    box.replaceChildren(el('span', { class: 'spinner', 'aria-hidden': 'true' }), el('div', { class: 'body' }, el('strong', { text: `${name} running…` }), el('span', { class: 'muted small', text: `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} elapsed${st.target ? ` · ${st.target}` : ''}. Microsoft Defender is doing the scan; you can keep using the app.` })), cancel);
  } else {
    badge.className = `badge ${st.ok ? (st.threatsFound ? 'bad' : 'ok') : 'warn'}`;
    badge.textContent = st.ok ? (st.threatsFound ? 'Threats found' : 'Clean') : 'Stopped';
    box.className = `scan-status ${st.ok ? (st.threatsFound ? 'bad' : 'good') : 'warn'}`;
    box.replaceChildren(el('div', { class: 'body' }, el('strong', { text: `${name}: ${st.result ?? ''}` }), el('span', { class: 'muted small', text: st.finishedAt ? `Finished ${new Date(st.finishedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${st.target ? ` · ${st.target}` : ''}` : '' })));
  }
}

function watchScan(): void {
  window.clearInterval(scanPoll);
  scanPoll = window.setInterval(async () => {
    const r = await api.security.scanState();
    if (!r.ok) return;
    scanActive = r.data.running;
    if (secView) secView = { ...secView, scan: r.data };
    if (page === 'security') renderScan(r.data);
    if (page === 'dashboard') renderWidgets();
    if (!r.data.running) {
      window.clearInterval(scanPoll);
      toast(`${r.data.kind === 'full' ? 'Full' : r.data.kind === 'custom' ? 'Folder' : 'Quick'} scan: ${r.data.result ?? 'finished'}`, r.data.ok ? (r.data.threatsFound ? 'warning' : 'success') : 'warning');
      await refreshSecurity(true);
      if (page === 'security') renderSecurity();
      if (page === 'dashboard') renderWidgets();
    }
  }, 1000);
}

async function startScan(kind: 'quick' | 'full' | 'custom'): Promise<void> {
  if (scanActive) return;
  scanActive = true;
  if (page === 'dashboard') renderWidgets();
  const r = await run(api.security.scan(kind));
  scanActive = r?.running === true;
  if (!r) {
    if (page === 'dashboard') renderWidgets();
    return;
  }
  if (secView) secView = { ...secView, scan: r };
  if (page === 'security') renderScan(r);
  if (page === 'dashboard') renderWidgets();
  if (r.running) watchScan();
}

function wireSecurity(): void {
  $('sec-refresh').addEventListener('click', async () => {
    deepRes = null;
    await loadSecurityPage(true);
  });
  $('sec-quick').addEventListener('click', () => void startScan('quick'));
  $('sec-full').addEventListener('click', () => void startScan('full'));
  $('sec-custom').addEventListener('click', () => void startScan('custom'));
  $('sec-deep').addEventListener('click', async () => {
    const b = $<HTMLButtonElement>('sec-deep');
    b.disabled = true;
    b.classList.add('working');
    const d = await fetchDeep(true);
    b.disabled = false;
    b.classList.remove('working');
    if (d) {
      toast(d.findings.filter((f) => f.severity !== 'info').length ? 'Deep check finished: see Findings' : 'Deep check: nothing suspicious found', 'success');
    }
    renderSecurity();
  });
  $('sec-update').addEventListener('click', async () => {
    const b = $<HTMLButtonElement>('sec-update');
    b.disabled = true;
    b.textContent = 'Updating…';
    await runFix('update-signatures');
    b.disabled = false;
    b.textContent = 'Update virus definitions';
  });
  $('sec-open-defender').addEventListener('click', () => void run(api.security.open('threats')));
  for (const k of ['keepSecurityChoices', 'skipSecurityConfirm'] as const) {
    $<HTMLInputElement>(`set-${k}`).addEventListener('change', (e) => void act(api.updateSettings({ [k]: (e.target as HTMLInputElement).checked })));
  }
}

// ----------------------------------------------------------- threat hunt ---

let huntSt: HuntState | null = null;
let quarantine: QuarantineItem[] = [];

async function loadHunt(): Promise<void> {
  const [h, q] = await Promise.all([api.hunt.state(), api.hunt.quarantined()]);
  if (h.ok) huntSt = h.data;
  if (q.ok) quarantine = q.data;
  renderHunt();
}

function huntRow(f: HuntFinding): HTMLElement {
  const meta = [f.where, f.source ? `downloaded from ${f.source}` : null, f.signer ? `signed by ${f.signer}` : null, f.sizeBytes !== null ? fmtBytes(f.sizeBytes) : null, f.modified ? `changed ${fmtTime(f.modified)}` : null].filter(Boolean).join(' · ');
  const scan = button('Scan with Defender', 'small', async () => {
    const r = await run(api.hunt.scan(f.id), 'Microsoft Defender is scanning it');
    if (r) {
      if (secView) secView = { ...secView, scan: r };
      renderScan(r);
      watchScan();
    }
  });
  const acts: HTMLElement[] = /^[a-z]:\\/i.test(f.path) ? [scan, button('Show', 'small', () => void run(api.hunt.reveal(f.id)))] : [];
  if (f.kind === 'file') {
    acts.push(button('Quarantine', 'small danger', async () => {
      const ok = await openDialog(`Quarantine ${f.name}?`, [
        el('p', { text: `It moves out of ${f.where} into Deism Studio's quarantine folder and is renamed so it can't run. You can put it back from the Quarantine list.` }),
        el('p', { class: 'muted small', text: 'If it belongs to an app you use, that app may stop working until you put it back.' }),
      ], [{ label: 'Quarantine', kind: 'danger', value: 'ok', id: 'dialog-ok' }, { label: 'Cancel', value: 'cancel' }]);
      if (ok !== 'ok') return;
      const r = await run(api.hunt.quarantine(f.id), `${f.name} quarantined`);
      if (r) {
        huntSt = r.hunt;
        quarantine = r.quarantine;
        renderHunt();
      }
    }));
  } else if (f.kind === 'task') {
    acts.push(button('Open Task Scheduler', 'small', () => void run(api.system.open('taskschd'))));
  } else if (f.kind === 'startup') {
    acts.push(button('Startup apps', 'small', () => goToSection('optimize', 'opt-startup')));
  }
  acts.push(button("It's fine", 'small ghost', async () => {
    const r = await run(api.hunt.dismiss(f.id));
    if (r) {
      huntSt = r;
      renderHunt();
    }
  }));
  return el(
    'li',
    { class: `finding hunt ${f.severity}`, 'data-hunt': f.id },
    el('span', { class: 'sev', text: f.severity }),
    el(
      'div',
      { class: 'body' },
      el('strong', { text: f.name }),
      el('span', { class: 'muted small mono', text: f.kind === 'file' ? f.path : (f.command ?? f.path) }),
      el('ul', { class: 'reasons' }, ...f.reasons.map((r) => el('li', { text: r }))),
      el('span', { class: 'muted small', text: meta }),
      el('div', { class: 'row-actions' }, ...acts),
    ),
  );
}

function renderHunt(): void {
  const s = huntSt;
  const badge = $('hunt-badge');
  const status = $('hunt-status');
  const go = $<HTMLButtonElement>('hunt-go');
  const list = $('hunt-list');
  if (!s) return;
  go.textContent = s.running ? 'Stop' : s.finishedAt ? 'Hunt again' : 'Hunt for hidden threats';
  go.classList.toggle('primary', !s.running);
  if (s.running) {
    badge.className = 'badge accent';
    badge.textContent = 'Hunting…';
    status.hidden = false;
    status.replaceChildren(el('span', { class: 'spinner', 'aria-hidden': 'true' }), el('span', { text: `${s.phase}${s.filesChecked ? ` · ${s.filesChecked.toLocaleString()} files looked at` : ''}` }));
  } else if (s.finishedAt) {
    const high = s.findings.filter((f) => f.severity === 'high').length;
    badge.className = `badge ${high ? 'bad' : s.findings.length ? 'warn' : 'ok'}`;
    badge.textContent = s.error ? 'Failed' : s.findings.length ? `${s.findings.length} to review` : 'Nothing found';
    status.hidden = false;
    status.replaceChildren(
      el('span', {
        text: s.error
          ? `The hunt stopped: ${s.error}`
          : `Looked at ${s.filesChecked.toLocaleString()} files${s.tasksChecked ? ` and ${s.tasksChecked} scheduled tasks` : ''}. ${s.findings.length ? 'Review each item: scan it with Microsoft Defender, quarantine it, or mark it as fine.' : 'No hidden or disguised programs found.'}${s.dryRun ? ' (Test mode: only a test folder was searched.)' : ''}`,
      }),
    );
  } else {
    badge.className = 'badge';
    badge.textContent = 'Not run';
    status.hidden = true;
  }
  list.replaceChildren(...s.findings.map(huntRow));
  // What was covered, and Deism Studio's own parts shown as safe.
  const areas = $('hunt-areas');
  areas.hidden = s.running || !s.finishedAt || !(s.areas ?? []).length;
  areas.replaceChildren(...(s.areas ?? []).map((a) => el('li', {}, el('b', { text: a.count.toLocaleString() }), el('span', { text: a.label }))));
  const trusted = s.trusted ?? [];
  const safe = $<HTMLDetailsElement>('hunt-safe');
  safe.hidden = s.running || !s.finishedAt || !trusted.length;
  $('hunt-safe-title').textContent = `Recognised as safe (${trusted.length})`;
  $('hunt-safe-list').replaceChildren(
    ...trusted.map((t) => el('li', {}, el('span', { class: 'ok-mark', 'aria-hidden': 'true', text: '✓' }), el('div', {}, el('strong', { text: t.name }), el('span', { class: 'muted small', text: t.why }), el('span', { class: 'muted small mono', text: t.path })))),
  );
  // Quarantine
  $('quarantine-card').hidden = quarantine.length === 0;
  $('quarantine-badge').textContent = `${quarantine.length} file${quarantine.length === 1 ? '' : 's'}`;
  $('quarantine-list').replaceChildren(
    ...quarantine.map((q) =>
      el(
        'li',
        { class: 'finding', 'data-quarantine': q.id },
        el('span', { class: 'sev', text: 'held' }),
        el('div', { class: 'body' }, el('strong', { text: q.name }), el('span', { class: 'muted small mono', text: q.originalPath }), el('span', { class: 'muted small', text: `${fmtBytes(q.sizeBytes)} · quarantined ${fmtTime(q.quarantinedAt)}` })),
        el(
          'div',
          { class: 'row-actions' },
          button('Put back', 'small', async () => {
            const r = await run(api.hunt.restore(q.id), `${q.name} put back`);
            if (r) {
              quarantine = r;
              renderHunt();
            }
          }),
          button('Delete', 'small danger', async () => {
            const ok = await openDialog(`Delete ${q.name} for good?`, [el('p', { text: 'This can\'t be undone.' })], [{ label: 'Delete', kind: 'danger', value: 'ok', id: 'dialog-ok' }, { label: 'Cancel', value: 'cancel' }]);
            if (ok !== 'ok') return;
            const r = await run(api.hunt.purge(q.id), 'Deleted');
            if (r) {
              quarantine = r;
              renderHunt();
            }
          }),
        ),
      ),
    ),
  );
}

async function offlineScan(): Promise<void> {
  if (snap?.settings.allowSystemChanges !== true) {
    toast('Turn on "Allow changes to this PC" on the System page to run an offline scan.', 'error');
    return;
  }
  const ok = await openDialog('Run a Microsoft Defender Offline scan?', [
    el('p', { text: 'Your PC restarts and Microsoft Defender scans it before Windows starts, so malware that hides while Windows runs (rootkits) can\'t hide. It takes about 15 minutes, then Windows starts again by itself.' }),
    el('p', { text: 'Save anything you have open first. Windows asks for permission, and the restart follows within a minute.' }),
    el('p', { class: 'muted small', text: 'Results appear in Threat history on this page (and in Windows Security → Protection history).' }),
  ], [{ label: 'Restart and scan', kind: 'primary', value: 'ok', id: 'dialog-ok' }, { label: 'Cancel', value: 'cancel' }]);
  if (ok !== 'ok') return;
  const r = await run(api.security.fix('offline-scan'));
  if (r) toast(r.status.dryRun ? 'Test mode: the offline scan was simulated' : 'Offline scan scheduled: your PC will restart shortly', 'success');
}

function wireHunt(): void {
  const go = $<HTMLButtonElement>('hunt-go');
  go.addEventListener('click', async () => {
    // A double-click must not start (or start then cancel) the hunt twice.
    if (go.disabled) return;
    go.disabled = true;
    try {
      const r = await run(huntSt?.running ? api.hunt.cancel() : api.hunt.start());
      if (r) {
        huntSt = r;
        renderHunt();
      }
    } finally {
      go.disabled = false;
    }
  });
  api.hunt.onChanged((s) => {
    const wasRunning = huntSt?.running;
    huntSt = s;
    if (page === 'security') renderHunt();
    if (wasRunning && !s.running && !s.error) {
      const high = s.findings.filter((f) => f.severity === 'high').length;
      toast(s.findings.length ? `Threat hunt: ${s.findings.length} item${s.findings.length === 1 ? '' : 's'} to review${high ? ` (${high} high)` : ''}` : 'Threat hunt: nothing hidden found', s.findings.length ? 'warning' : 'success');
    }
  });
  $('sec-offline').addEventListener('click', () => void offlineScan());
}

// ------------------------------------------------- app updates + big files ---

let appList: AppUpdate[] | null = null;
let appsDry = false;
const upgrading = new Set<string>();

async function checkApps(): Promise<void> {
  const b = $<HTMLButtonElement>('apps-check');
  b.disabled = true;
  $('apps-badge').textContent = 'Checking…';
  const r = await run(api.apps.updates());
  b.disabled = false;
  if (r) {
    appList = r.apps;
    appsDry = r.dryRun;
  }
  renderApps();
}

async function upgradeApp(a: AppUpdate): Promise<boolean> {
  upgrading.add(a.id);
  renderApps();
  const r = await run(api.apps.upgrade(a.id), appsDry ? `Test mode: ${a.name} update simulated` : `${a.name} updated to ${a.available}`);
  upgrading.delete(a.id);
  if (r) appList = r.apps;
  renderApps();
  return Boolean(r);
}

function renderApps(): void {
  const badge = $('apps-badge');
  const list = $('apps-list');
  if (!appList) return;
  badge.className = `badge ${appList.length ? 'warn' : 'ok'}`;
  badge.textContent = appList.length ? `${appList.length} update${appList.length === 1 ? '' : 's'}` : 'All up to date';
  const rows: HTMLElement[] = appList.map((a) => {
    const busy = upgrading.has(a.id);
    const btn = button(busy ? 'Updating…' : 'Update', 'small', () => void upgradeApp(a));
    btn.disabled = upgrading.size > 0;
    return el('li', { class: 'finding app-row', 'data-app': a.id }, el('div', { class: 'body' }, el('strong', { text: a.name }), el('span', { class: 'muted small', text: `${a.current} → ${a.available}` })), btn);
  });
  if (appList.length > 1) {
    const all = button(upgrading.size ? 'Updating…' : 'Update all', 'small primary', async () => {
      for (const a of [...(appList ?? [])]) if (!(await upgradeApp(a))) break;
    });
    all.disabled = upgrading.size > 0;
    rows.unshift(el('li', { class: 'foot' }, all));
  }
  list.replaceChildren(...rows);
}

let bigList: BigFile[] | null = null;

async function findBig(): Promise<void> {
  const b = $<HTMLButtonElement>('big-check');
  b.disabled = true;
  $('big-badge').textContent = 'Looking…';
  const r = await run(api.files.big());
  b.disabled = false;
  if (r) bigList = r.files;
  renderBig();
}

function renderBig(): void {
  if (!bigList) return;
  const total = bigList.reduce((n, f) => n + f.sizeBytes, 0);
  $('big-badge').className = 'badge';
  $('big-badge').textContent = bigList.length ? `${fmtBytes(total)} in ${bigList.length}` : 'None over 100 MB';
  $('big-list').replaceChildren(
    ...bigList.map((f) =>
      el(
        'li',
        { class: 'finding big-row', 'data-big': f.id },
        el('b', { class: 'big-size', text: fmtBytes(f.sizeBytes) }),
        el('div', { class: 'body' }, el('strong', { text: f.name }), el('span', { class: 'muted small', text: `${f.folder} · ${fmtTime(f.modified)}` })),
        el(
          'div',
          { class: 'row-actions' },
          button('Show', 'small', () => void run(api.files.reveal(f.id))),
          removeBigButton(f),
        ),
      ),
    ),
  );
}

function removeBigButton(f: BigFile): HTMLButtonElement {
  const b = button('Remove', 'small', async () => {
    // Disabled while pending: a second click would try to trash a file that is already gone.
    if (b.disabled) return;
    b.disabled = true;
    const r = await run(api.files.trash(f.id), `${f.name} moved to the Recycle Bin`);
    if (r) {
      bigList = r.files;
      renderBig();
    } else b.disabled = false;
  });
  return b;
}

function wireExtras(): void {
  $('apps-check').addEventListener('click', () => void checkApps());
  $('big-check').addEventListener('click', () => void findBig());
}

// ------------------------------------------------------------ speed test ---

let speedState: SpeedState | null = null;
let linkRes: LinkReport | null = null;
const GAUGE_LEN = 80 * 1.5 * Math.PI; // 270° arc, r = 80
const live: { down: number | null; up: number | null; ping: number | null } = { down: null, up: null, ping: null };

function gauge(value: number | null, unit: 'Mbps' | 'ms', phase: string): void {
  const arc = $('sp-arc');
  const frac = value === null ? 0 : unit === 'Mbps' ? Math.log10(1 + value) / Math.log10(1001) : Math.min(1, value / 200);
  arc.setAttribute('stroke-dasharray', GAUGE_LEN.toFixed(1));
  arc.setAttribute('stroke-dashoffset', (GAUGE_LEN * (1 - Math.max(0, Math.min(1, frac)))).toFixed(1));
  $('sp-gauge').dataset.phase = phase.toLowerCase();
  $('sp-phase').textContent = phase;
  $('sp-value').textContent = value === null ? '—' : value >= 100 ? String(Math.round(value)) : value.toFixed(1);
  $('sp-unit').textContent = unit;
}

const fmtNum = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v >= 100 ? String(Math.round(v)) : v.toFixed(1));

function renderSpeedResult(r: SpeedResult | null): void {
  $('sp-down').textContent = fmtNum(r?.downMbps);
  $('sp-up').textContent = fmtNum(r?.upMbps);
  $('sp-ping').textContent = fmtNum(r?.pingMs);
  $('sp-jitter').textContent = fmtNum(r?.jitterMs);
  $('sp-loaded').textContent = fmtNum(r?.loadedPingMs);
  scoreRing($('sp-ring'), r ? r.score : null, 'score');
  if (!r) return;
  const g = $('sp-grade');
  g.textContent = r.grade;
  g.className = `grade-${r.grade.replace('+', 'p')}`;
  const bloat = r.loadedPingMs === null ? 0 : r.loadedPingMs - r.pingMs;
  $('sp-verdict').textContent = r.score >= 80 ? 'Excellent connection.' : r.score >= 65 ? 'Good connection.' : r.score >= 50 ? 'OK, with some weak spots.' : 'This connection is struggling.';
  if (bloat > 80) $('sp-verdict').textContent += ` Ping rises by ${Math.round(bloat)} ms when the line is busy (bufferbloat): enable SQM / QoS on your router if it has it.`;
  $('sp-goodfor').replaceChildren(...(r.goodFor.length ? r.goodFor.map((x) => el('span', { class: 'chip good', text: `✓ ${x}` })) : [el('span', { class: 'chip', text: 'Basic browsing' })]));
  const s = r.server;
  $('sp-server').textContent = `${new Date(r.finishedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}${s?.isp ? ` · ${s.isp}` : ''}${s?.city || s?.colo ? ` · server ${[s.city, s.colo].filter(Boolean).join(' / ')}` : ''}`;
}

function renderSpeedHistory(): void {
  const h = speedState?.history ?? [];
  $('sp-hist-badge').textContent = h.length ? `${h.length} test${h.length === 1 ? '' : 's'}` : '';
  if (!h.length) return;
  const maxDown = Math.max(...h.map((x) => x.downMbps), 1);
  $('sp-history').replaceChildren(
    el('div', { class: 'hist-row head' }, el('span', { text: 'When' }), el('span', { text: 'Down' }), el('span', { text: 'Up' }), el('span', { text: 'Ping' }), el('span', { text: 'Score' })),
    ...h.slice(0, 10).map((r) => {
      const bar = el('span', { class: 'hist-bar' });
      bar.style.width = `${Math.max(4, (r.downMbps / maxDown) * 100)}%`;
      return el(
        'div',
        { class: 'hist-row' },
        el('span', { class: 'muted small', text: new Date(r.finishedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }),
        el('span', { class: 'hist-down' }, bar, el('b', { text: fmtNum(r.downMbps) })),
        el('span', { text: fmtNum(r.upMbps) }),
        el('span', { text: `${fmtNum(r.pingMs)} ms` }),
        el('span', { class: `hist-grade grade-${r.grade.replace('+', 'p')}`, text: `${r.grade} · ${r.score}` }),
      );
    }),
  );
}

function setSpeedRunning(on: boolean): void {
  $<HTMLButtonElement>('sp-start').disabled = on;
  $('sp-start').classList.toggle('working', on);
  $('sp-start').querySelector('span')!.textContent = on ? 'Testing…' : speedState?.last ? 'Test again' : 'Start test';
  $('sp-cancel').hidden = !on;
  document.querySelector('.speed-hero')!.classList.toggle('running', on);
}

async function loadSpeed(): Promise<void> {
  const r = await api.speed.state();
  if (!r.ok) return;
  speedState = r.data;
  setSpeedRunning(r.data.running);
  if (!r.data.running) {
    renderSpeedResult(r.data.last);
    gauge(r.data.last?.downMbps ?? null, 'Mbps', r.data.last ? 'Download' : 'Ready');
  }
  renderSpeedHistory();
}

function onSpeedProgress(p: SpeedProgress): void {
  if (p.phase === 'done') {
    void (async () => {
      const r = await api.speed.state();
      if (!r.ok) {
        setSpeedRunning(false);
        restoreSpeedView();
        return;
      }
      speedState = r.data;
      setSpeedRunning(false);
      if (r.data.error || !r.data.last) {
        if (r.data.error) toast(r.data.error, 'warning');
        restoreSpeedView();
      } else {
        renderSpeedResult(r.data.last);
        gauge(r.data.last.downMbps, 'Mbps', 'Download');
        toast(`Speed test: ${fmtNum(r.data.last.downMbps)} down / ${fmtNum(r.data.last.upMbps)} up · score ${r.data.last.score}`, 'success');
      }
      renderSpeedHistory();
    })();
    return;
  }
  if (p.phase === 'latency') {
    live.ping = p.pingMs ?? null;
    gauge(live.ping, 'ms', 'Ping');
    $('sp-ping').textContent = fmtNum(live.ping);
  } else {
    const v = p.mbps ?? null;
    gauge(v, 'Mbps', p.phase === 'download' ? 'Download' : 'Upload');
    $(p.phase === 'download' ? 'sp-down' : 'sp-up').textContent = fmtNum(v);
    if (p.phase === 'download' && p.pingMs) $('sp-loaded').textContent = fmtNum(p.pingMs);
  }
}

async function startSpeed(): Promise<void> {
  for (const id of ['sp-down', 'sp-up', 'sp-ping', 'sp-jitter', 'sp-loaded']) $(id).textContent = '—';
  scoreRing($('sp-ring'), null, 'score');
  $('sp-grade').textContent = '…';
  $('sp-verdict').textContent = 'Testing…';
  $('sp-goodfor').replaceChildren();
  gauge(null, 'ms', 'Ping');
  setSpeedRunning(true);
  const r = await run(api.speed.start());
  if (!r) {
    setSpeedRunning(false);
    restoreSpeedView();
  }
}

/** After a failed or cancelled test: put back the previous result (or the empty state) instead of leaving "Testing…". */
function restoreSpeedView(): void {
  const last = speedState?.last ?? null;
  renderSpeedResult(last);
  if (!last) {
    $('sp-grade').textContent = '—';
    $('sp-grade').className = '';
    $('sp-verdict').textContent = 'Run a test to get your score.';
  }
  gauge(last?.downMbps ?? null, 'Mbps', last ? 'Download' : 'Ready');
}

// ----- Ethernet & Wi-Fi check: live view while it runs, then the report -----

/** While the check runs: elapsed time, steps, and each ping drawn as it comes back. */
let linkLive: { started: number; phase: LinkProgress['phase']; total: number; net: boolean; router: (number | null)[]; internet: (number | null)[]; timer: number } | null = null;
const LINK_SECONDS = 21;

function pingBars(series: (number | null)[], total: number, label: string, cls = ''): HTMLElement {
  const got = series.filter((v): v is number => v !== null);
  const top = Math.max(5, ...got) * 1.15;
  const bars = Array.from({ length: total }, (_, i) => {
    const v = series[i];
    if (i >= series.length) return el('span', { class: 'pb wait' });
    if (v === null || v === undefined) return el('span', { class: 'pb lost', title: `Ping ${i + 1}: no reply` });
    const b = el('span', { class: 'pb', title: `Ping ${i + 1}: ${v} ms` });
    b.style.height = `${Math.max(6, (v / top) * 100)}%`;
    return b;
  });
  const avg = got.length ? Math.round((got.reduce((a, b) => a + b, 0) / got.length) * 10) / 10 : null;
  const lost = series.filter((v) => v === null).length;
  return el(
    'div',
    { class: `ping-chart ${cls}`, role: 'img', 'aria-label': `${label}: ${series.length} of ${total} pings, ${avg === null ? 'no replies' : `average ${avg} ms`}, ${lost} lost` },
    el('div', { class: 'ping-chart-head' }, el('strong', { text: label }), el('span', { class: 'muted small', text: series.length ? `${avg === null ? '—' : `${avg} ms`} · ${lost} lost · ${series.length}/${total}` : 'Waiting…' })),
    el('div', { class: 'ping-bars', 'aria-hidden': 'true' }, ...bars),
  );
}

function renderLinkLive(): void {
  const L = linkLive;
  if (!L) return;
  const elapsed = (Date.now() - L.started) / 1000;
  const pingFrac = L.total ? (L.router.length + L.internet.length) / (L.total * (L.net ? 2 : 1)) : 0;
  const frac = L.phase === 'adapters' ? Math.min(0.08, elapsed / LINK_SECONDS) : L.phase === 'dns' ? 0.95 : L.phase === 'done' ? 1 : Math.max(0.08, Math.min(0.94, Math.max(pingFrac, elapsed / LINK_SECONDS)));
  const step = (key: string, title: string, state: 'done' | 'now' | 'wait', note: string) =>
    el('li', { class: `lk-step ${state}`, 'data-step': key }, el('span', { class: 'lk-step-dot', 'aria-hidden': 'true' }), el('span', { text: title }), el('span', { class: 'muted small', text: note }));
  const order: LinkProgress['phase'][] = ['adapters', 'pings', 'dns', 'done'];
  const at = order.indexOf(L.phase);
  const st = (p: LinkProgress['phase']) => (order.indexOf(p) < at ? 'done' : order.indexOf(p) === at ? 'now' : 'wait');
  const bar = el('div', { class: 'lk-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(frac * 100), 'aria-label': 'Connection check progress' }, el('i'));
  (bar.firstElementChild as HTMLElement).style.width = `${(frac * 100).toFixed(1)}%`;
  $('lk-body').replaceChildren(
    el(
      'div',
      { class: 'lk-live', 'aria-live': 'polite' },
      el('div', { class: 'lk-live-head' }, el('span', { class: 'lk-pulse', 'aria-hidden': 'true' }), el('strong', { text: 'Checking your connection' }), el('span', { class: 'muted small lk-elapsed', text: `${Math.floor(elapsed)} s of about ${LINK_SECONDS} s` })),
      bar,
      el(
        'ol',
        { class: 'lk-steps' },
        step('adapters', 'Reading your network adapters', st('adapters'), 'link speed, duplex, errors, driver, power saving'),
        step('pings', L.net ? 'Pinging your router and the internet' : 'Pinging your router', st('pings'), L.net ? `${L.router.length}/${L.total} router · ${L.internet.length}/${L.total} internet` : `${L.router.length}/${L.total}`),
        L.net ? step('dns', 'Timing name lookups (DNS)', st('dns'), 'five well-known sites') : null,
      ),
      el('div', { class: 'lk-charts' }, pingBars(L.router, L.total, 'Your router'), L.net ? pingBars(L.internet, L.total, 'Internet (Cloudflare)', 'net') : null),
    ),
  );
}

function onLinkProgress(p: LinkProgress): void {
  const L = linkLive;
  if (!L) return;
  L.phase = p.phase;
  if (p.total) L.total = p.total;
  if (p.internet !== undefined) L.net = p.internet;
  if (p.phase === 'pings' && p.target && p.index !== undefined) {
    const arr = p.target === 'router' ? L.router : L.internet;
    arr[p.index] = p.ms ?? null;
  }
  renderLinkLive();
}

function wifiBars(pct: number | null): HTMLElement {
  const n = pct === null ? 0 : pct >= 80 ? 4 : pct >= 60 ? 3 : pct >= 40 ? 2 : 1;
  return el('span', { class: 'wifi-bars', 'aria-label': `Signal ${pct ?? '—'}%` }, ...[1, 2, 3, 4].map((i) => el('i', { class: i <= n ? 'on' : '' })));
}

function renderLink(): void {
  const rep = linkRes;
  const body = $('lk-body');
  const badge = $('lk-badge');
  if (!rep) return;
  const list = rep.adapters;
  if (!list.length) {
    badge.className = 'badge warn';
    badge.textContent = 'No connection';
    body.replaceChildren(el('p', { class: 'muted', text: 'No connected network adapter was found.' }));
    return;
  }
  const all = [...list.flatMap((a) => a.checks), ...rep.checks];
  const worst = all.reduce((w, c) => (c.level === 'bad' ? 'bad' : c.level === 'warn' && w !== 'bad' ? 'warn' : w), 'good' as string);
  badge.className = `badge ${worst === 'bad' ? 'bad' : worst === 'warn' ? 'warn' : 'ok'}`;
  badge.textContent = worst === 'bad' ? 'Problems found' : worst === 'warn' ? 'Could be better' : 'Healthy';
  const main = list.find((a) => a.gatewayPing) ?? list[0]!;
  const gp = main.gatewayPing;
  const net = rep.internet;
  const ring = el('div', { class: 'score-ring sm' });
  scoreRing(ring, rep.score, 'health');
  const verdict = worst === 'bad' ? 'Something is hurting your connection. See the red items below.' : worst === 'warn' ? 'Works, with a few things that could be better.' : 'Your connection looks healthy for gaming.';
  const tile = (k: string, v: string, u: string, sub: string, cls = '') => el('div', { class: `lk-tile ${cls}` }, el('span', { class: 'k', text: k }), el('div', { class: 'v' }, el('b', { text: v }), el('span', { class: 'u', text: u })), el('span', { class: 'muted small', text: sub }));
  const speedOf = (a: LinkDiag) => (a.kind === 'wifi' && a.wifi?.rxMbps ? a.wifi.rxMbps : a.linkMbps);
  const sp = speedOf(main);
  const tiles = el(
    'div',
    { class: 'lk-tiles' },
    tile(main.kind === 'wifi' ? 'Wi-Fi rate' : 'Link', sp === null ? '—' : sp >= 1000 ? String(sp / 1000) : String(sp), sp !== null && sp >= 1000 ? 'Gbps' : 'Mbps', main.kind === 'wifi' ? `${main.wifi?.band ?? ''}${main.wifi?.signalPct != null ? ` · signal ${main.wifi.signalPct}%` : ''}` : main.fullDuplex === false ? 'half duplex' : 'full duplex'),
    tile('Router', gp?.avgMs != null ? String(gp.avgMs) : '—', 'ms', gp ? `${gp.jitterMs ?? 0} ms jitter · ${gp.lossPct}% loss` : 'no gateway', gp && gp.lossPct > 0 ? 'warn' : ''),
    tile('Internet', net?.avgMs != null ? String(net.avgMs) : '—', 'ms', net ? `${net.jitterMs ?? 0} ms jitter · ${net.lossPct}% loss` : rep.skipped ? 'skipped in test mode' : 'not checked', net && net.lossPct > 0 ? 'warn' : ''),
    tile('DNS', rep.dns?.ms != null ? String(rep.dns.ms) : '—', 'ms', rep.dns ? `median of ${rep.dns.lookups} lookups` : rep.skipped ? 'skipped in test mode' : 'not checked', rep.dns && rep.dns.ms !== null && rep.dns.ms > 120 ? 'warn' : ''),
  );
  const charts = el('div', { class: 'lk-charts' }, gp?.series ? pingBars(gp.series, Math.max(gp.series.length, 1), 'Your router') : null, net?.series ? pingBars(net.series, Math.max(net.series.length, 1), 'Internet (Cloudflare)', 'net') : null);
  const checkList = (checks: LinkDiag['checks']) => el('ul', { class: 'check-list' }, ...checks.map((c) => el('li', { class: c.level }, el('span', { class: 'dot', 'aria-hidden': 'true' }), el('div', {}, el('strong', { text: c.title }), el('span', { class: 'muted small', text: c.detail })))));
  const cards = list.map((a) => {
    const d = a.details;
    const row = (k: string, v: string | Node | null) => (v === null || v === '' ? null : el('div', { class: 'lk-dl-row' }, el('dt', { text: k }), el('dd', {}, v)));
    const dl = el(
      'dl',
      { class: 'lk-dl' },
      ...([
        row('Adapter', a.description),
        row('Driver', [a.driver, d?.driverProvider, d?.driverDate].filter(Boolean).join(' · ')),
        a.kind === 'wifi' && a.wifi ? row('Signal', el('span', { class: 'lk-sig' }, wifiBars(a.wifi.signalPct), ` ${a.wifi.signalPct ?? '—'}%`)) : null,
        a.kind === 'wifi' && a.wifi ? row('Band', [a.wifi.band, a.wifi.channel ? `channel ${a.wifi.channel}` : null, a.wifi.radio].filter(Boolean).join(' · ')) : null,
        a.kind === 'wifi' && a.wifi ? row('Rate', `${a.wifi.rxMbps ?? '—'} down / ${a.wifi.txMbps ?? '—'} up Mbps`) : null,
        a.kind === 'wifi' && a.wifi?.security ? row('Security', a.wifi.security) : null,
        a.kind === 'ethernet' ? row('Duplex', a.fullDuplex === null ? '—' : a.fullDuplex ? 'Full' : 'Half') : null,
        d ? row('MTU', d.mtu === null ? '—' : String(d.mtu)) : null,
        d ? row('IP address', d.dhcp === null ? '—' : d.dhcp ? 'Automatic (DHCP)' : 'Set by hand') : null,
        d?.dns.length ? row('DNS servers', d.dns.map((s) => `${s.name} (${s.ip})`).join(', ')) : null,
        d ? row('Power saving', d.powerSaving === null ? 'Not reported' : d.powerSaving ? 'Windows may turn it off' : 'Off') : null,
        d ? row('Traffic', `${d.packets.toLocaleString()} packets · ${d.errors} error${d.errors === 1 ? '' : 's'} · ${d.discarded} dropped`) : null,
      ] as (HTMLElement | null)[]).filter((n): n is HTMLElement => n !== null),
    );
    const settings = d?.settings.length
      ? el('details', { class: 'lk-settings' }, el('summary', { text: `Adapter settings (${d.settings.length})` }), el('dl', { class: 'lk-dl' }, ...d.settings.map((s) => el('div', { class: 'lk-dl-row' }, el('dt', { text: s.name }), el('dd', { text: s.value || '—' })))))
      : null;
    return el(
      'div',
      { class: 'link-card' },
      el(
        'div',
        { class: 'link-top' },
        el('span', { class: `link-kind ${a.kind}`, text: a.kind === 'wifi' ? 'Wi-Fi' : 'Ethernet' }),
        el('div', { class: 'body' }, el('strong', { text: a.wifi?.ssid ?? a.name }), el('span', { class: 'muted small', text: a.description })),
        el('div', { class: 'link-nums' }, el('b', { text: speedOf(a) ? (speedOf(a)! >= 1000 ? `${speedOf(a)! / 1000} Gbps` : `${speedOf(a)} Mbps`) : '—' }), el('span', { class: 'muted small', text: a.score !== undefined ? `health ${a.score}` : 'link' })),
      ),
      dl,
      settings,
      checkList(a.checks),
    );
  });
  body.replaceChildren(
    ...([
      el('div', { class: 'lk-summary' }, ring, el('div', {}, el('strong', { text: verdict }), el('span', { class: 'muted small', text: `Checked ${new Date(rep.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` }))),
      tiles,
      charts,
      rep.checks.length ? el('div', { class: 'lk-net-checks' }, el('h3', { text: 'Beyond your router' }), checkList(rep.checks)) : null,
      ...cards,
      rep.skipped ? el('p', { class: 'muted small', text: rep.skipped }) : null,
    ] as (HTMLElement | null)[]).filter((n): n is HTMLElement => n !== null),
  );
}

async function runLinkCheck(): Promise<void> {
  const b = $<HTMLButtonElement>('lk-run');
  if (linkLive) return;
  b.disabled = true;
  b.textContent = 'Checking…';
  $('lk-badge').className = 'badge accent';
  $('lk-badge').textContent = 'Checking…';
  linkLive = { started: Date.now(), phase: 'adapters', total: 20, net: true, router: [], internet: [], timer: 0 };
  linkLive.timer = window.setInterval(renderLinkLive, 500);
  renderLinkLive();
  const r = await run(api.speed.link());
  window.clearInterval(linkLive.timer);
  linkLive = null;
  b.disabled = false;
  b.textContent = 'Check again';
  if (r) linkRes = r;
  if (linkRes) renderLink();
  else {
    $('lk-badge').className = 'badge';
    $('lk-badge').textContent = 'Not checked';
    $('lk-body').replaceChildren(el('p', { class: 'muted small', text: 'The check didn\'t finish. Try again.' }));
  }
}

function wireNetworkPage(): void {
  $('sp-start').addEventListener('click', () => void startSpeed());
  $('sp-cancel').addEventListener('click', () => void run(api.speed.cancel()));
  api.speed.onProgress(onSpeedProgress);
  api.speed.onLink(onLinkProgress);
  $('lk-run').addEventListener('click', () => void runLinkCheck());
}

// ------------------------------------------------------- browser + AI ---

let aiState: AiState | null = null;
let aiLiveTimer: number | undefined;
let startClock: number | undefined;
let tokenShown = false;

function tickStartClock(): void {
  if (page !== 'browser') return window.clearInterval(startClock);
  const d = new Date();
  $('br-start-time').textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: snap?.settings.clock24 !== true });
  $('br-start-date').textContent = `${greeting(d)}${snap?.settings.userName ? `, ${snap.settings.userName}` : ''} · ${d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}`;
}

function startBrowserClock(): void {
  tickStartClock();
  window.clearInterval(startClock);
  startClock = window.setInterval(tickStartClock, 1000);
}

async function loadAi(): Promise<void> {
  const r = await api.ai.state();
  if (r.ok) aiState = r.data;
  renderAi();
}

function renderAi(): void {
  const on = snap?.settings.aiBridge === true;
  const s = aiState;
  $<HTMLInputElement>('set-aiBridge').checked = on;
  $('br-ai').classList.toggle('on', on && Boolean(s?.running));
  $('ai-conn').classList.toggle('off', !on);
  const st = $('ai-status');
  if (!on) {
    st.className = 'ai-status';
    st.textContent = 'Off. Turn on "Allow AI control" to connect an assistant.';
  } else if (s?.error) {
    st.className = 'ai-status bad';
    st.textContent = s.error;
  } else if (s?.running) {
    st.className = 'ai-status good';
    st.textContent = 'Ready: your AI can connect now.';
  } else {
    st.className = 'ai-status';
    st.textContent = 'Starting…';
  }
  $('ai-url').textContent = s?.url ?? '';
  if (!tokenShown) $('ai-token').textContent = s?.tokenHint ?? '';
  $('ai-reveal').textContent = tokenShown ? 'Hide' : 'Show';
  const log = s?.recent ?? [];
  $('ai-log').replaceChildren(...(log.length ? log.slice(0, 20).map(aiLogRow) : [el('li', { class: 'muted small', text: 'Nothing yet.' })]));
}

function aiLogRow(a: AiActivity): HTMLElement {
  return el('li', { class: a.ok ? '' : 'bad' }, el('span', { class: 'ai-t', text: new Date(a.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }) }), el('b', { text: a.tool.replace('browser_', '') }), el('span', { class: 'muted small', text: a.detail }));
}

function onAiActivity(a: AiActivity): void {
  if (aiState) aiState = { ...aiState, recent: [a, ...aiState.recent].slice(0, 30), active: true };
  const list = $('ai-log');
  if (list.firstElementChild?.classList.contains('muted')) list.replaceChildren();
  list.prepend(aiLogRow(a));
  while (list.children.length > 20) list.lastElementChild?.remove();
  const bar = $('ai-live');
  const wasHidden = bar.hidden;
  bar.hidden = false;
  $('ai-live-last').textContent = `${a.tool.replace('browser_', '')}: ${a.detail}`;
  $('br-ai').classList.add('busy');
  if (wasHidden) reportBrowserBounds();
  window.clearTimeout(aiLiveTimer);
  aiLiveTimer = window.setTimeout(() => {
    bar.hidden = true;
    $('br-ai').classList.remove('busy');
    reportBrowserBounds();
  }, 6000);
}

function toggleAiPanel(open?: boolean): void {
  const p = $('ai-panel');
  p.hidden = open === undefined ? !p.hidden : !open;
  $('br-ai').setAttribute('aria-pressed', String(!p.hidden));
  if (!p.hidden) void loadAi();
  window.setTimeout(reportBrowserBounds, 30);
}

function wireAi(): void {
  $('br-ai').addEventListener('click', () => toggleAiPanel());
  $('ai-close').addEventListener('click', () => toggleAiPanel(false));
  $('set-aiBridge').addEventListener('change', async (e) => {
    const on = (e.target as HTMLInputElement).checked;
    await act(api.updateSettings({ aiBridge: on }), on ? 'AI control is on' : 'AI control is off');
    window.setTimeout(() => void loadAi(), 300);
  });
  $('ai-stop').addEventListener('click', async () => {
    await act(api.updateSettings({ aiBridge: false }), 'AI control stopped');
    $('ai-live').hidden = true;
    reportBrowserBounds();
    void loadAi();
  });
  document.querySelectorAll<HTMLButtonElement>('[data-ai-copy]').forEach((b) =>
    b.addEventListener('click', async () => {
      const ok = await run(api.ai.copy(b.dataset.aiCopy!));
      if (ok) toast(b.dataset.aiCopy === 'claude' ? 'Copied. Paste it into a terminal and press Enter.' : 'Copied', 'success', 2500);
    }),
  );
  $('ai-reveal').addEventListener('click', async () => {
    tokenShown = !tokenShown;
    if (tokenShown) {
      const t = await run(api.ai.reveal());
      if (t) $('ai-token').textContent = t;
      else tokenShown = false;
    }
    renderAi();
  });
  $('ai-regen').addEventListener('click', async () => {
    const r = await openDialog('Make a new token?', [el('p', { class: 'muted', text: 'Any AI connected with the old token stops working until you give it the new setup command.' })], [
      { label: 'New token', kind: 'primary', value: 'ok', id: 'dialog-ok' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (r !== 'ok') return;
    const s = await run(api.ai.regenerate(), 'New token made');
    if (s) aiState = s;
    tokenShown = false;
    renderAi();
  });
  api.ai.onActivity((a) => onAiActivity(a as AiActivity));
}

// ----------------------------------------------------------------- boot ---

async function boot(): Promise<void> {
  wireWindowControls();
  // An update found at launch shows its screen even over the intro and lock screen.
  api.updates.onChanged(renderLaunchUpdate);
  void api.updates.status().then((u) => u.ok && renderLaunchUpdate(u.data));
  $('upd-skip').addEventListener('click', () => void api.updates.skip().then((r) => r.ok && renderLaunchUpdate(r.data)));
  // Look (accent/background/motion) is cached so the intro and lock screen match before unlock.
  const look = cachedLook();
  document.body.dataset.accent = look.accent;
  const reduced = look.reduced || osReduced.matches;
  document.body.classList.toggle('reduced', reduced);
  bg = startBackground($<HTMLCanvasElement>('bg'), look.background, reduced);
  const st = await api.access.status();
  accessStatus = st.ok ? st.data : null;
  await playIntro($('intro'), look.intro && !reduced, { waitForKey: look.title && !accessStatus?.testMode });
  if (!accessStatus?.unlocked) await showLock();
  buildNavGroups();
  document.querySelectorAll<HTMLElement>('[data-nav]').forEach((b) => b.addEventListener('click', () => navigate(b.dataset.nav!)));
  wireNetwork();
  wireAudio();
  wireFans();
  wireBios();
  wireHunt();
  wireCrashes();
  wireNvidia();
  wireAlerts();
  wireExtras();
  wireHome();
  wireOptimize();
  wireSecurity();
  wireNetworkPage();
  wireAi();
  wireLogi();
  wireWatch();
  wireGuides();
  wireMusic();
  wireBoost();
  buildEqualizer();
  wireCurveDrag();
  wirePresets();
  wireSettings();
  wireCheck();
  wireBrowser();
  wirePalette();
  wireShortcuts();
  wireSystem();
  wireGames();
  wirePerf();
  wireDma();
  wireAccess();
  api.updates.onChanged(renderUpdates);
  void api.updates.status().then((u) => u.ok && renderUpdates(u.data));
  $('eq-undo').addEventListener('click', undo);
  $('eq-redo').addEventListener('click', redo);
  $('ab-a').addEventListener('click', () => switchAb('A'));
  $('ab-b').addEventListener('click', () => switchAb('B'));
  renderAb();
  const bs = await api.browser.state();
  if (bs.ok) br = bs.data;
  new ResizeObserver(() => drawMainCurve()).observe($('eq-curve'));
  api.onStateChanged((s) => applySnapshot(s, { keepLocalCurve: sendSeq !== ackSeq }));
  const r = await api.getState();
  if (!r.ok) {
    toast(`Could not load state: ${r.error.message}`, 'error');
    return;
  }
  applySnapshot(r.data);
  // 0.1.13: the moving contour-line background is no longer the default. Move people who
  // never changed it to the still grain once; anyone can pick it again in Settings.
  try {
    if (!localStorage.getItem('ds-look-v2')) {
      localStorage.setItem('ds-look-v2', '1');
      if (r.data.settings.background === 'topo') await act(api.updateSettings({ background: 'grain' }));
    }
    // 0.1.14: the plain, solid look is the default. Move people still on an earlier default once.
    if (!localStorage.getItem('ds-look-v3')) {
      localStorage.setItem('ds-look-v3', '1');
      const bg = r.data.settings.background;
      if (bg === 'grain' || bg === 'topo') await act(api.updateSettings({ background: 'static' }));
    }
  } catch {
    /* storage unavailable */
  }
  if (pendingName.trim() && !r.data.settings.userName) await act(api.updateSettings({ userName: pendingName }));
  const g = await api.games.state();
  if (g.ok) gamesSnap = g.data;
  navigate('dashboard');
  if (snap?.settings.onboarded) showWelcome(snap.settings.userName, lockShown);
  const onboarding = runOnboarding(); // shows synchronously on first run
  document.body.dataset.ready = 'true';
  await onboarding;
}

void boot();
