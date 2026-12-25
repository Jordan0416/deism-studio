/**
 * IPC contract: channel names and request validators. The main process runs
 * every incoming payload through these before acting on it.
 */
import { type FanCurve, cleanCurve } from './fancurve';
import { type LightingConfig, cleanLighting } from './lighting';
import { ValidationError, parseCurve, type EqCurve } from './eq';
import { isPresetId, isUserPresetId, sanitizePresetName } from './presets';
import { cleanOverlayItems, isOverlayCorner } from './overlay';
import { MAX_URL_INPUT, SEARCH_ENGINES, type SearchEngine } from './browser-url';
import { ACCENTS, type Accent, BACKGROUNDS, type BackgroundStyle, BOOLEAN_SETTINGS, type FixId, type FolderKind, type ProtectionId, type Settings, type TweakId, TWEAK_IDS, WIDGETS, type WidgetId, isHomeBackdrop } from './types';

export const IPC = {
  getState: 'ds:get-state',
  updateCurve: 'ds:update-curve',
  setBypass: 'ds:set-bypass',
  resetCurve: 'ds:reset-curve',
  applyPreset: 'ds:apply-preset',
  savePreset: 'ds:save-preset',
  overwritePreset: 'ds:overwrite-preset',
  renamePreset: 'ds:rename-preset',
  deletePreset: 'ds:delete-preset',
  importPresets: 'ds:import-presets',
  exportPresets: 'ds:export-presets',
  updateSettings: 'ds:update-settings',
  refreshStatus: 'ds:refresh-status',
  previewConnect: 'ds:preview-connect',
  connect: 'ds:connect',
  previewDisconnect: 'ds:preview-disconnect',
  disconnect: 'ds:disconnect',
  applyNow: 'ds:apply-now',
  openFolder: 'ds:open-folder',
  measure: 'ds:measure',
  probeElevation: 'ds:probe-elevation',
  cyclePreset: 'ds:cycle-preset',
  browserState: 'ds:browser-state',
  browserNewTab: 'ds:browser-new-tab',
  browserCloseTab: 'ds:browser-close-tab',
  browserActivate: 'ds:browser-activate',
  browserNavigate: 'ds:browser-navigate',
  browserAction: 'ds:browser-action',
  browserBounds: 'ds:browser-bounds',
  browserClearData: 'ds:browser-clear-data',
  // main -> renderer
  browserChanged: 'ds:browser-changed',
  shortcut: 'ds:shortcut',
  // access gate (allowed while locked)
  accessStatus: 'ds:access-status',
  accessUnlock: 'ds:access-unlock',
  accessForget: 'ds:access-forget',
  // window chrome (allowed while locked)
  windowAction: 'ds:window-action',
  windowChanged: 'ds:window-changed',
  // updates
  updateStatus: 'ds:update-status',
  updateCheck: 'ds:update-check',
  updateInstall: 'ds:update-install',
  updateChanged: 'ds:update-changed',
  // system
  systemState: 'ds:system-state',
  systemRefreshSpecs: 'ds:system-refresh-specs',
  systemSetTweak: 'ds:system-set-tweak',
  systemRestoreTweaks: 'ds:system-restore-tweaks',
  systemSetColor: 'ds:system-set-color',
  systemResetColor: 'ds:system-reset-color',
  systemRgbConnect: 'ds:system-rgb-connect',
  systemRgbSet: 'ds:system-rgb-set',
  systemRgbRestore: 'ds:system-rgb-restore',
  systemRgbLighting: 'ds:system-rgb-lighting',
  systemRgbInstall: 'ds:system-rgb-install',
  systemRgbStart: 'ds:system-rgb-start',
  systemOpen: 'ds:system-open',
  systemBoost: 'ds:system-boost',
  audioState: 'ds:audio-state',
  audioSetVolume: 'ds:audio-set-volume',
  audioSetMute: 'ds:audio-set-mute',
  audioSetDefault: 'ds:audio-set-default',
  audioQuick: 'ds:audio-quick',
  audioSetEnabled: 'ds:audio-set-enabled',
  fansState: 'ds:fans-state',
  fansSet: 'ds:fans-set',
  fansCurve: 'ds:fans-curve',
  fansPreset: 'ds:fans-preset',
  fansSetup: 'ds:fans-setup',
  huntState: 'ds:hunt-state',
  huntStart: 'ds:hunt-start',
  huntCancel: 'ds:hunt-cancel',
  huntDismiss: 'ds:hunt-dismiss',
  huntScan: 'ds:hunt-scan',
  huntReveal: 'ds:hunt-reveal',
  huntQuarantine: 'ds:hunt-quarantine',
  quarantineList: 'ds:quarantine-list',
  quarantineRestore: 'ds:quarantine-restore',
  quarantinePurge: 'ds:quarantine-purge',
  bigFiles: 'ds:big-files',
  bigFileReveal: 'ds:big-file-reveal',
  bigFileTrash: 'ds:big-file-trash',
  appUpdates: 'ds:app-updates',
  appUpgrade: 'ds:app-upgrade',
  huntChanged: 'ds:hunt-changed',
  firmwareState: 'ds:firmware-state',
  firmwareRestart: 'ds:firmware-restart',
  securityState: 'ds:security-state',
  securitySet: 'ds:security-set',
  securityFix: 'ds:security-fix',
  securityScan: 'ds:security-scan',
  securityScanState: 'ds:security-scan-state',
  securityScanCancel: 'ds:security-scan-cancel',
  securityDeep: 'ds:security-deep',
  securityOpen: 'ds:security-open',
  optimizeState: 'ds:optimize-state',
  optimizeAnalyze: 'ds:optimize-analyze',
  optimizeClean: 'ds:optimize-clean',
  optimizeCancel: 'ds:optimize-cancel',
  optimizeDns: 'ds:optimize-dns',
  optimizeStartup: 'ds:optimize-startup',
  systemUsage: 'ds:system-usage',
  speedState: 'ds:speed-state',
  speedStart: 'ds:speed-start',
  speedCancel: 'ds:speed-cancel',
  speedProgress: 'ds:speed-progress',
  linkProgress: 'ds:link-progress',
  linkDiag: 'ds:link-diag',
  pcState: 'ds:pc-state',
  pcSetRelay: 'ds:pc-set-relay',
  pcTestRelay: 'ds:pc-test-relay',
  pcCreate: 'ds:pc-create',
  pcDeleteCheck: 'ds:pc-delete-check',
  pcCopy: 'ds:pc-copy',
  pcSaveFile: 'ds:pc-save-file',
  pcImport: 'ds:pc-import',
  pcSync: 'ds:pc-sync',
  pcReport: 'ds:pc-report',
  pcDmaPage: 'ds:pc-dma-page',
  pcDmaStart: 'ds:pc-dma-start',
  pcDmaScan: 'ds:pc-dma-scan',
  pcDeleteReport: 'ds:pc-delete-report',
  pcOpen: 'ds:pc-open',
  pcChanged: 'ds:pc-changed',
  copyText: 'ds:copy-text',
  updateSkip: 'ds:update-skip',
  mediaState: 'ds:media-state',
  mediaCommand: 'ds:media-command',
  mediaVolume: 'ds:media-volume',
  mediaSearch: 'ds:media-search',
  gamesArt: 'ds:games-art',
  gamesArtPick: 'ds:games-art-pick',
  aiState: 'ds:ai-state',
  aiReveal: 'ds:ai-reveal',
  aiRegenerate: 'ds:ai-regenerate',
  aiCopy: 'ds:ai-copy',
  aiActivity: 'ds:ai-activity',
  systemNetwork: 'ds:system-network',
  systemLatency: 'ds:system-latency',
  // games
  gamesState: 'ds:games-state',
  gamesDetect: 'ds:games-detect',
  gamesScreenModes: 'ds:games-screen-modes',
  gamesSave: 'ds:games-save',
  gamesDelete: 'ds:games-delete',
  gamesTest: 'ds:games-test',
  gamesStop: 'ds:games-stop',
  gamesChanged: 'ds:games-changed',
  // crashes, graphics, notifications
  crashReport: 'ds:crash-report',
  nvState: 'ds:nv-state',
  nvGlobalApply: 'ds:nv-global-apply',
  gameTune: 'ds:game-tune',
  gameTuneApply: 'ds:game-tune-apply',
  alertsState: 'ds:alerts-state',
  alertsRefresh: 'ds:alerts-refresh',
  alertsRead: 'ds:alerts-read',
  alertsDismiss: 'ds:alerts-dismiss',
  alertsClear: 'ds:alerts-clear',
  alertsReport: 'ds:alerts-report',
  alertsChanged: 'ds:alerts-changed',
  alertsOpen: 'ds:alerts-open',
  // game setups, share codes, Boost status
  gameLibrary: 'ds:game-library',
  gameApplySetup: 'ds:game-apply-setup',
  gameShare: 'ds:game-share',
  gameCodePreview: 'ds:game-code-preview',
  gameCodeApply: 'ds:game-code-apply',
  boostStatus: 'ds:boost-status',
  boostChanged: 'ds:boost-changed',
  fansHelper: 'ds:fans-helper',
  // game performance (fps, CPU/GPU load) per play session
  perfState: 'ds:perf-state',
  perfEnableFps: 'ds:perf-enable-fps',
  perfRemove: 'ds:perf-remove',
  perfChanged: 'ds:perf-changed',
  // in-game overlay
  overlayPreview: 'ds:overlay-preview',
  overlayUpdate: 'ds:overlay-update',
  // real pictures (site icons, program icons)
  icon: 'ds:icon',
  // main -> renderer
  stateChanged: 'ds:state-changed',
} as const;

export function vAlertId(v: unknown): string {
  if (typeof v !== 'string' || !/^[a-z]{2,10}:[\w:.\-]{1,120}$/i.test(v)) throw new ValidationError('Unknown notification');
  return v;
}

export function vAlertIds(v: unknown): string[] | 'all' {
  if (v === 'all') return 'all';
  if (!Array.isArray(v) || v.length > 200) throw new ValidationError('Unknown notifications');
  return v.map(vAlertId);
}

/** An error the renderer caught, for the notification center. */
export function vAlertReport(v: unknown): { where: string; message: string } {
  const o = obj(v, 'report');
  onlyKeys(o, ['where', 'message'], 'report');
  if (typeof o.message !== 'string' || typeof o.where !== 'string') throw new ValidationError('Bad report');
  return { where: o.where.replace(/[^\w .:/-]/g, '').slice(0, 60), message: o.message.slice(0, 500) };
}

export function vGameTuneApply(v: unknown): { id: string; nvidia: unknown; cpu: unknown } {
  const o = obj(v, 'request');
  onlyKeys(o, ['id', 'nvidia', 'cpu'], 'graphics');
  return { id: vProfileId(o.id), nvidia: o.nvidia ?? {}, cpu: 'cpu' in o ? o.cpu : undefined };
}

export function vApplySetup(v: unknown): { id: string; setup: string } {
  const o = obj(v, 'request');
  onlyKeys(o, ['id', 'setup'], 'setup');
  if (typeof o.setup !== 'string' || !/^[a-z]{1,20}$/.test(o.setup)) throw new ValidationError('Unknown setup');
  return { id: vProfileId(o.id), setup: o.setup };
}

function obj(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ValidationError(`${what} must be an object`);
  return v as Record<string, unknown>;
}

function onlyKeys(o: Record<string, unknown>, allowed: string[], what: string): void {
  for (const k of Object.keys(o)) {
    if (!allowed.includes(k)) throw new ValidationError(`${what}: unexpected field "${k}"`);
  }
}

export function vNone(v: unknown): void {
  if (v !== undefined && v !== null) throw new ValidationError('This request takes no arguments');
}

export function vCurve(v: unknown): EqCurve {
  return parseCurve(v);
}

export function vBool(v: unknown, what = 'value'): boolean {
  if (typeof v !== 'boolean') throw new ValidationError(`${what} must be true or false`);
  return v;
}

export function vPresetId(v: unknown): string {
  if (!isPresetId(v)) throw new ValidationError('Unknown preset id');
  return v;
}

export function vUserPresetId(v: unknown): string {
  if (!isUserPresetId(v)) throw new ValidationError('Only your own presets can be changed');
  return v;
}

export function vSavePreset(v: unknown): { name: string } {
  const o = obj(v, 'request');
  onlyKeys(o, ['name'], 'save preset');
  return { name: sanitizePresetName(o.name) };
}

export function vRenamePreset(v: unknown): { id: string; name: string } {
  const o = obj(v, 'request');
  onlyKeys(o, ['id', 'name'], 'rename preset');
  return { id: vUserPresetId(o.id), name: sanitizePresetName(o.name) };
}

export function vExportPresets(v: unknown): { ids: string[] } {
  const o = obj(v, 'request');
  onlyKeys(o, ['ids'], 'export presets');
  if (!Array.isArray(o.ids) || o.ids.length === 0 || o.ids.length > 300) {
    throw new ValidationError('Choose at least one preset to export');
  }
  return { ids: o.ids.map(vPresetId) };
}

/** Ranges as [from, to] code points, built at runtime so the source stays plain ASCII. */
const rangeClass = (ranges: [number, number][]) => new RegExp(`[${ranges.map(([a, b]) => `\\u${a.toString(16).padStart(4, '0')}-\\u${b.toString(16).padStart(4, '0')}`).join('')}]`, 'g');
// Control characters, zero-width and bidirectional overrides, line/paragraph separators.
const NAME_STRIP = rangeClass([[0x0, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x2028, 0x202e], [0x2066, 0x2069], [0xfeff, 0xfeff]]);
const NOTES_STRIP = rangeClass([[0x0, 0x8], [0xb, 0xc], [0xe, 0x1f], [0x7f, 0x7f], [0x202a, 0x202e], [0x2066, 0x2069]]);

/** Display name: trimmed, no control characters, at most 24 characters. */
export function cleanName(v: string): string {
  return [...v.replace(NAME_STRIP, '').replace(/\s+/g, ' ').trim()].slice(0, 24).join('');
}

export function cleanNotes(v: string): string {
  return v.replace(NOTES_STRIP, '').slice(0, 5000);
}
export function cleanWidgets(v: unknown[]): WidgetId[] {
  const out: WidgetId[] = [];
  for (const w of v) if (WIDGETS.includes(w as WidgetId) && !out.includes(w as WidgetId)) out.push(w as WidgetId);
  return out;
}

export function vSettingsPatch(v: unknown): Partial<Settings> {
  const o = obj(v, 'settings');
  onlyKeys(o, [...BOOLEAN_SETTINGS, 'accent', 'searchEngine', 'background', 'motion', 'preferredOutput', 'preferredInput', 'userName', 'dashWidgets', 'wideWidgets', 'homeBackdrop', 'notes', 'overlayCorner', 'overlayItems'], 'settings');
  const out: Partial<Settings> = {};
  if ('userName' in o) {
    if (typeof o.userName !== 'string' || o.userName.length > 200) throw new ValidationError('Name must be text');
    out.userName = cleanName(o.userName);
  }
  if ('notes' in o) {
    if (typeof o.notes !== 'string' || o.notes.length > 20_000) throw new ValidationError('Notes are too long');
    out.notes = cleanNotes(o.notes);
  }
  if ('dashWidgets' in o) {
    if (!Array.isArray(o.dashWidgets) || o.dashWidgets.length > 40) throw new ValidationError('Unknown widgets');
    out.dashWidgets = cleanWidgets(o.dashWidgets);
  }
  if ('wideWidgets' in o) {
    if (!Array.isArray(o.wideWidgets) || o.wideWidgets.length > 40) throw new ValidationError('Unknown widgets');
    out.wideWidgets = cleanWidgets(o.wideWidgets);
  }
  if ('overlayCorner' in o) {
    if (!isOverlayCorner(o.overlayCorner)) throw new ValidationError('Unknown corner');
    out.overlayCorner = o.overlayCorner;
  }
  if ('overlayItems' in o) {
    if (!Array.isArray(o.overlayItems) || o.overlayItems.length > 20) throw new ValidationError('Unknown overlay items');
    out.overlayItems = cleanOverlayItems(o.overlayItems);
  }
  if ('homeBackdrop' in o) {
    if (!isHomeBackdrop(o.homeBackdrop)) throw new ValidationError('Unknown backdrop');
    out.homeBackdrop = o.homeBackdrop;
  }
  for (const k of ['preferredOutput', 'preferredInput'] as const) {
    if (!(k in o)) continue;
    if (o[k] !== null && !isEndpointIdShared(o[k])) throw new ValidationError('Unknown audio device');
    out[k] = o[k] as string | null;
  }
  if ('background' in o) {
    if (!BACKGROUNDS.includes(o.background as BackgroundStyle)) throw new ValidationError('Unknown background');
    out.background = o.background as BackgroundStyle;
  }
  if ('motion' in o) {
    if (o.motion !== 'full' && o.motion !== 'reduced') throw new ValidationError('Unknown motion setting');
    out.motion = o.motion;
  }
  for (const k of BOOLEAN_SETTINGS) {
    if (k in o) out[k] = vBool(o[k], k);
  }
  if ('accent' in o) {
    if (!ACCENTS.includes(o.accent as Accent)) throw new ValidationError('Unknown accent colour');
    out.accent = o.accent as Accent;
  }
  if ('searchEngine' in o) {
    if (!SEARCH_ENGINES.includes(o.searchEngine as SearchEngine)) throw new ValidationError('Unknown search engine');
    out.searchEngine = o.searchEngine as SearchEngine;
  }
  return out;
}

// ----- system / games / window --------------------------------------------

export function vSetTweak(v: unknown): { id: TweakId; on: boolean } {
  const o = obj(v, 'request');
  onlyKeys(o, ['id', 'on'], 'tweak');
  if (!(TWEAK_IDS as readonly string[]).includes(o.id as string)) throw new ValidationError('Unknown setting');
  return { id: o.id as TweakId, on: vBool(o.on, 'on') };
}

export function vHexColor(v: unknown): string {
  const o = obj(v, 'request');
  onlyKeys(o, ['color'], 'rgb');
  if (typeof o.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(o.color)) throw new ValidationError('Colour must look like #RRGGBB');
  return o.color.toLowerCase();
}

/** Windows Settings pages / web pages the renderer may ask main to open, plus detected vendor apps ("vendor:<id>"). */
export const OPEN_TARGETS = ['ms-settings:display-advanced', 'ms-settings:display-advancedgraphics', 'ms-settings:gaming-gamemode', 'ms-settings:sound', 'openrgb-site', 'equalizerapo-site', 'lhm-site', 'taskmgr', 'taskschd', 'eventvwr', 'reliability', 'mdsched'] as const;
export type OpenTarget = (typeof OPEN_TARGETS)[number] | `vendor:${string}` | `mixer:${string}` | `watch:${string}`;

export function vOpenTarget(v: unknown): OpenTarget {
  if (OPEN_TARGETS.includes(v as (typeof OPEN_TARGETS)[number])) return v as OpenTarget;
  if (typeof v === 'string' && /^(vendor|mixer|watch):[a-z0-9-]{1,30}$/.test(v)) return v as OpenTarget;
  throw new ValidationError('That cannot be opened');
}

const ENDPOINT_RE = /^\{0\.0\.[01]\.00000000\}\.\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/;
export function isEndpointIdShared(v: unknown): v is string {
  return typeof v === 'string' && ENDPOINT_RE.test(v);
}

export function vEndpoint(v: unknown): string {
  if (!isEndpointIdShared(v)) throw new ValidationError('Unknown audio device');
  return v;
}

export function vAudioVolume(v: unknown): { id: string; value: number } {
  const o = obj(v, 'request');
  onlyKeys(o, ['id', 'value'], 'volume');
  if (typeof o.value !== 'number' || !Number.isFinite(o.value)) throw new ValidationError('Volume must be a number');
  return { id: vEndpoint(o.id), value: Math.round(Math.min(100, Math.max(0, o.value))) };
}

export function vAudioMute(v: unknown): { id: string; muted: boolean } {
  const o = obj(v, 'request');
  onlyKeys(o, ['id', 'muted'], 'mute');
  return { id: vEndpoint(o.id), muted: vBool(o.muted, 'muted') };
}

export function vFanCurve(v: unknown): { id: string; curve: FanCurve | null } {
  const o = obj(v, 'request');
  onlyKeys(o, ['id', 'curve'], 'fan curve');
  if (typeof o.id !== 'string' || !/^\/[A-Za-z0-9/_\-{}.]{1,120}\/control\/\d+$/.test(o.id)) throw new ValidationError('Unknown fan control');
  if (o.curve === null) return { id: o.id, curve: null };
  const c = cleanCurve(o.curve);
  if (!c) throw new ValidationError('That fan curve isn\'t valid: 2 to 8 points, temperatures rising, and a temperature sensor to follow.');
  return { id: o.id, curve: c };
}

export function vLighting(v: unknown): LightingConfig {
  const o = obj(v, 'request');
  onlyKeys(o, ['active', 'effect', 'color', 'color2', 'speed', 'brightness', 'devices'], 'lighting');
  const l = cleanLighting(o);
  if (!l || JSON.stringify(o).length > 64_000) throw new ValidationError('Those lighting settings aren\'t valid.');
  return l;
}

export function vFanSet(v: unknown): { id: string; percent: number | null } {
  const o = obj(v, 'request');
  onlyKeys(o, ['id', 'percent'], 'fan');
  if (typeof o.id !== 'string' || !/^\/[A-Za-z0-9/_\-{}.]{1,120}\/control\/\d+$/.test(o.id)) throw new ValidationError('Unknown fan control');
  if (o.percent === null) return { id: o.id, percent: null };
  if (typeof o.percent !== 'number' || !Number.isFinite(o.percent)) throw new ValidationError('Fan speed must be a number');
  return { id: o.id, percent: Math.round(Math.min(100, Math.max(0, o.percent))) };
}

export function vFanPreset(v: unknown): 'quiet' | 'balanced' | 'performance' | 'auto' {
  if (v === 'quiet' || v === 'balanced' || v === 'performance' || v === 'auto') return v;
  throw new ValidationError('Unknown fan preset');
}

export function vRestartTarget(v: unknown): 'firmware' | 'advanced' {
  if (v === 'firmware' || v === 'advanced') return v;
  throw new ValidationError('Unknown restart option');
}

export function vLatency(v: unknown): { host: string | null } {
  const o = obj(v, 'request');
  onlyKeys(o, ['host'], 'latency');
  if (o.host === null || o.host === undefined || o.host === '') return { host: null };
  const h = typeof o.host === 'string' ? o.host.trim().toLowerCase() : '';
  const ipv4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  const host = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  if (!ipv4.test(h) && !host.test(h)) throw new ValidationError('Enter an IP address or a host name like example.com');
  return { host: h };
}

/** Delete one performance session, or all of them (optionally for one game). */
export function vPerfRemove(v: unknown): { id: string; profileId?: string } {
  const o = (v ?? {}) as { id?: unknown; profileId?: unknown };
  if (typeof o.id !== 'string' || !(o.id === 'all' || /^[a-f0-9]{12}$/.test(o.id))) throw new ValidationError('Invalid session id');
  if (o.profileId !== undefined) return { id: o.id, profileId: vGameId(o.profileId) };
  return { id: o.id };
}

export function vGameId(v: unknown): string {
  if (typeof v !== 'string' || !/^game:[a-f0-9]{8,32}$/.test(v)) throw new ValidationError('Invalid profile id');
  return v;
}

export function vWindowAction(v: unknown): 'minimize' | 'maximize' | 'close' {
  if (v === 'minimize' || v === 'maximize' || v === 'close') return v;
  throw new ValidationError('Unknown window action');
}

// ----- browser ---------------------------------------------------------

export function vTabId(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new ValidationError('Invalid tab id');
  return v;
}

export function vNewTab(v: unknown): { input: string | null } {
  if (v === undefined || v === null) return { input: null };
  const o = obj(v, 'request');
  onlyKeys(o, ['input'], 'new tab');
  if (o.input === undefined || o.input === null) return { input: null };
  if (typeof o.input !== 'string' || o.input.length > MAX_URL_INPUT) throw new ValidationError('Address is too long');
  return { input: o.input };
}

export function vNavigate(v: unknown): { id: number; input: string } {
  const o = obj(v, 'request');
  onlyKeys(o, ['id', 'input'], 'navigate');
  if (typeof o.input !== 'string' || o.input.length > MAX_URL_INPUT) throw new ValidationError('Address is too long');
  return { id: vTabId(o.id), input: o.input };
}

export function vTabAction(v: unknown): { id: number; action: 'back' | 'forward' | 'reload' | 'stop' } {
  const o = obj(v, 'request');
  onlyKeys(o, ['id', 'action'], 'tab action');
  if (o.action !== 'back' && o.action !== 'forward' && o.action !== 'reload' && o.action !== 'stop') {
    throw new ValidationError('Unknown tab action');
  }
  return { id: vTabId(o.id), action: o.action };
}

export function vBounds(v: unknown): { x: number; y: number; width: number; height: number; visible: boolean } {
  const o = obj(v, 'bounds');
  onlyKeys(o, ['x', 'y', 'width', 'height', 'visible'], 'bounds');
  const n = (k: string) => {
    const x = o[k];
    if (typeof x !== 'number' || !Number.isFinite(x)) throw new ValidationError(`bounds.${k} must be a number`);
    return Math.round(Math.min(Math.max(x, 0), 20000));
  };
  return { x: n('x'), y: n('y'), width: n('width'), height: n('height'), visible: vBool(o.visible, 'visible') };
}

const TOKEN_RE = /^[a-f0-9]{32}$/;

export function vConnect(v: unknown): { token: string; elevate: boolean } {
  const o = obj(v, 'request');
  onlyKeys(o, ['token', 'elevate'], 'connect');
  if (typeof o.token !== 'string' || !TOKEN_RE.test(o.token)) throw new ValidationError('Invalid preview token');
  return { token: o.token, elevate: o.elevate === undefined ? false : vBool(o.elevate, 'elevate') };
}

export function vApplyNow(v: unknown): { force: boolean } {
  const o = obj(v, 'request');
  onlyKeys(o, ['force'], 'apply');
  return { force: o.force === undefined ? false : vBool(o.force, 'force') };
}

const DEVICE_GUID_RE = /^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i;

export function vMeasure(v: unknown): { deviceGuid: string | null } {
  const o = obj(v, 'request');
  onlyKeys(o, ['deviceGuid'], 'measure');
  if (o.deviceGuid === null || o.deviceGuid === undefined) return { deviceGuid: null };
  if (typeof o.deviceGuid !== 'string' || !DEVICE_GUID_RE.test(o.deviceGuid)) throw new ValidationError('Invalid device id');
  return { deviceGuid: o.deviceGuid };
}

export function vFolder(v: unknown): FolderKind {
  if (v === 'data' || v === 'backups' || v === 'apoConfig') return v;
  throw new ValidationError('Unknown folder');
}

export const PROTECTIONS: readonly ProtectionId[] = ['realtime', 'firewall', 'smartscreen', 'uac'];
export const FIXES: readonly FixId[] = ['firewall-on', 'realtime-on', 'rdp-off', 'smb1-off', 'uac-default', 'smartscreen-on', 'update-signatures', 'proxy-off', 'remove-threats', 'offline-scan'];

/** Ids the main process hands out for hunt findings and quarantine items. */
export function vHexId(v: unknown): string {
  if (typeof v !== 'string' || !/^[0-9a-f]{16}$/.test(v)) throw new ValidationError('Unknown item');
  return v;
}

export function vProtectionSet(v: unknown): { id: ProtectionId; on: boolean } {
  const o = obj(v, 'request');
  onlyKeys(o, ['id', 'on'], 'protection');
  if (!PROTECTIONS.includes(o.id as ProtectionId)) throw new ValidationError('Unknown security setting');
  return { id: o.id as ProtectionId, on: vBool(o.on, 'on') };
}

export function vFix(v: unknown): FixId {
  if (!FIXES.includes(v as FixId)) throw new ValidationError('Unknown fix');
  return v as FixId;
}

export function vScanKind(v: unknown): 'quick' | 'full' | 'custom' {
  if (v === 'quick' || v === 'full' || v === 'custom') return v;
  throw new ValidationError('Unknown scan type');
}

/** Cleanup categories are fixed ids; the renderer never sends paths. */
export function vCleanIds(v: unknown): string[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > 40) throw new ValidationError('Choose what to clean');
  const out: string[] = [];
  for (const id of v) {
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(id)) throw new ValidationError('Unknown cleanup category');
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

export function vStartupToggle(v: unknown): { id: string; enabled: boolean } {
  const o = obj(v, 'request');
  onlyKeys(o, ['id', 'enabled'], 'startup');
  if (typeof o.id !== 'string' || !/^[a-z-]{4,20}:[0-9a-f]{16}$/.test(o.id)) throw new ValidationError('Unknown startup item');
  return { id: o.id, enabled: vBool(o.enabled, 'enabled') };
}

export const SECURITY_PAGES = ['threats', 'virus', 'firewall', 'apps', 'update'] as const;
export function vSecurityPage(v: unknown): (typeof SECURITY_PAGES)[number] {
  if (SECURITY_PAGES.includes(v as (typeof SECURITY_PAGES)[number])) return v as (typeof SECURITY_PAGES)[number];
  throw new ValidationError('Unknown page');
}
export function vAiCopy(v: unknown): 'claude' | 'json' | 'url' | 'token' {
  if (v === 'claude' || v === 'json' || v === 'url' || v === 'token') return v;
  throw new ValidationError('Unknown item');
}

export function vArtQuery(v: unknown): { profileId: string | null; steamAppId: number | null; name: string } {
  const o = obj(v, 'request');
  onlyKeys(o, ['profileId', 'steamAppId', 'name'], 'art');
  const profileId = typeof o.profileId === 'string' && /^game:[a-f0-9]{8,32}$/.test(o.profileId) ? o.profileId : null;
  const steamAppId = typeof o.steamAppId === 'number' && Number.isInteger(o.steamAppId) && o.steamAppId > 0 && o.steamAppId < 100_000_000 ? o.steamAppId : null;
  if (typeof o.name !== 'string' || !o.name.trim() || o.name.length > 120) throw new ValidationError('Game name is required');
  return { profileId, steamAppId, name: o.name.trim() };
}

/**
 * Icon keys. Sites: `watch:<service id>` or `link:<quick link index>` (URLs come
 * from the app's own lists). Programs: `vendor:<id>`, `mixer:<id>` (paths from
 * detection) or `cmd:<startup command>` (an .exe that must exist).
 */
export function vIconKey(v: unknown): string {
  if (typeof v === 'string' && (/^(watch|vendor|mixer):[a-z0-9-]{1,40}$/.test(v) || /^link:\d{1,2}$/.test(v) || (/^cmd:/.test(v) && v.length <= 1100 && !/[\0\r\n]/.test(v)))) return v;
  throw new ValidationError('Unknown picture');
}

export function vProfileId(v: unknown): string {
  if (typeof v === 'string' && /^game:[a-f0-9]{8,32}$/.test(v)) return v;
  throw new ValidationError('Unknown profile');
}
export function vCopyText(v: unknown): string {
  if (typeof v !== 'string' || !v || v.length > 50_000) throw new ValidationError('Nothing to copy');
  return v;
}

export function vMediaCommand(v: unknown): 'toggle' | 'next' | 'prev' | 'open' {
  if (v === 'toggle' || v === 'next' || v === 'prev' || v === 'open') return v;
  throw new ValidationError('Unknown command');
}

export function vSearchText(v: unknown): string {
  if (typeof v !== 'string' || !v.trim() || v.length > 200) throw new ValidationError('Type something to search for');
  return v.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
}

export function vAudioVolumeOnly(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ValidationError('Volume must be a number');
  return Math.round(Math.min(100, Math.max(0, v)));
}

// ----- PC check -----------------------------------------------------------
export const PC_LINKS = {
  cloudflare: 'https://dash.cloudflare.com/sign-up/workers-and-pages',
  githubRepo: 'https://github.com/new',
  githubToken: 'https://github.com/settings/personal-access-tokens/new',
} as const;
export type PcLink = keyof typeof PC_LINKS;
export function vPcLink(v: unknown): PcLink {
  if (typeof v === 'string' && Object.hasOwn(PC_LINKS, v)) return v as PcLink;
  throw new ValidationError('Unknown link');
}
export function vPcCheckId(v: unknown): string {
  if (typeof v !== 'string' || !/^[0-9a-f]{32}$/.test(v)) throw new ValidationError('Unknown check');
  return v;
}
export function vPcReportId(v: unknown): string {
  if (typeof v !== 'string' || !/^[0-9a-z-]{1,40}$/.test(v)) throw new ValidationError('Unknown report');
  return v;
}
export function vPcText(v: unknown, max: number, what: string): string {
  if (typeof v !== 'string' || v.length > max) throw new ValidationError(`${what} is too long`);
  return v;
}
export type PcCopy = { what: 'secret' } | { what: 'relay' } | { what: 'link'; id: string };
export function vPcCopy(v: unknown): PcCopy {
  if (!v || typeof v !== 'object') throw new ValidationError('Nothing to copy');
  const o = v as Record<string, unknown>;
  if (o.what === 'secret' || o.what === 'relay') { onlyKeys(o, ['what'], 'copy'); return { what: o.what }; }
  if (o.what === 'link') { onlyKeys(o, ['what', 'id'], 'copy'); return { what: 'link', id: vPcCheckId(o.id) }; }
  throw new ValidationError('Nothing to copy');
}