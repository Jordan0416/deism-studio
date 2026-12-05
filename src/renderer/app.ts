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
import { QUICK_LINKS, displayHost, resolveAddress } from '../shared/browser-url';
import type { AccessStatus } from '../shared/access';
import { type BackgroundControl, playIntro, startBackground } from './fx';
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
  type IpcResult,
  BACKGROUNDS,
  type BackgroundStyle,
  NEUTRAL_COLOR,
  type NetworkSnapshot,
  type SystemSnapshot,
  type TweakId,
  type UpdateStatus,
  type FanSnapshot,
} from '../shared/types';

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
  updates: { status(): R<UpdateStatus>; check(): R<UpdateStatus>; install(): R<boolean>; onChanged(cb: (s: UpdateStatus) => void): () => void };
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
    open(target: string): R<boolean>;
    network(refresh: boolean): R<NetworkSnapshot>;
    boost(on: boolean): R<{ system: SystemSnapshot; state: AppSnapshot }>;
    latency(host: string | null): R<NetworkSnapshot>;
  };
  audio: {
    state(rescan?: boolean): R<AudioSnapshot>;
    quick(): R<AudioSnapshot>;
    setEnabled(id: string, on: boolean): R<AudioSnapshot>;
    setVolume(id: string, value: number): R<boolean>;
    setMute(id: string, muted: boolean): R<AudioSnapshot>;
    setDefault(id: string): R<AudioSnapshot>;
  };
  fans: { state(): R<FanSnapshot>; set(id: string, percent: number | null): R<FanSnapshot>; preset(name: string): R<FanSnapshot> };
  games: {
    state(): R<GamesSnapshot>;
    detect(): R<DetectedGame[]>;
    save(p: unknown): R<GamesSnapshot>;
    remove(id: string): R<GamesSnapshot>;
    test(id: string): R<GamesSnapshot>;
    stop(): R<GamesSnapshot>;
    onChanged(cb: (s: GamesSnapshot) => void): () => void;
  };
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
  onStateChanged(cb: (s: AppSnapshot) => void): () => void;
}

declare global {
  interface Window {
    deism: Api;
  }
}

const api = window.deism;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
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

function toast(message: string, kind: 'info' | 'success' | 'error' | 'warning' = 'info', ms = 4500): void {
  const t = el('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status', text: message });
  const host = $('toasts');
  host.append(t);
  while (host.children.length > 3) host.firstElementChild?.remove();
  window.setTimeout(() => t.remove(), kind === 'error' ? Math.max(ms, 7000) : ms);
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
    localStorage.setItem('ds-look', JSON.stringify({ accent, background, reduced, intro }));
  } catch {
    /* storage unavailable */
  }
}

function cachedLook(): { accent: Accent; background: BackgroundStyle; reduced: boolean; intro: boolean } {
  try {
    const o = JSON.parse(localStorage.getItem('ds-look') ?? '{}');
    return {
      accent: ACCENTS.includes(o.accent) ? o.accent : 'cyan',
      background: BACKGROUNDS.includes(o.background) ? o.background : 'topo',
      reduced: o.reduced === true,
      intro: o.intro !== false,
    };
  } catch {
    return { accent: 'cyan', background: 'topo', reduced: false, intro: true };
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
  if (to === 'browser') renderBrowser();
  if (to === 'system') {
    void loadSystem();
    void loadNetwork(false);
    void loadFans();
  }
  if (to === 'games') renderGames();
  if (to === 'audio') void loadAudio();
  document.querySelectorAll('.nav-group').forEach((g) => g.classList.toggle('open', (g as HTMLElement).dataset.group === to || g.classList.contains('pinned')));
  $('content').scrollTop = 0;
  reportBrowserBounds();
}
let drawTimer: number | undefined;

/** Sidebar dropdowns: sections inside each page. */
const NAV_SECTIONS: Record<string, [string, string][]> = {
  dashboard: [['Equalizer APO', 'h-conn'], ['Current sound', 'h-sound'], ['Processing check', 'h-check']],
  audio: [['Devices', 'aud-devices'], ['Mixer', 'aud-mixer'], ['Off & unplugged', 'aud-other'], ['Mixer apps', 'aud-apps']],
  games: [['Profiles', 'games-list'], ['Find my games', 'games-detect']],
  system: [['Gaming Boost', 'sys-boost'], ['Overview', 'sys-overview'], ['Performance', 'sys-performance'], ['Display', 'sys-display'], ['Lighting', 'sys-lighting'], ['Fans', 'sys-fans'], ['Fan & RGB apps', 'sys-apps'], ['Network', 'sys-network']],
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
  if (pageName === 'system' && id === 'sys-network') void loadNetwork(false);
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
  btn.disabled = !s.liveToolsAvailable || s.apo.kind === 'not-installed';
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
  $<HTMLSelectElement>('set-searchEngine').value = s.searchEngine;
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

function openDialog(title: string, body: Node[], actions: DialogAction[], initialFocus?: HTMLElement): Promise<string> {
  const dlg = $<HTMLDialogElement>('dialog');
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

const BOOL_SETTINGS = ['autoHeadroom', 'liveApply', 'curveIncludesPreamp', 'globalHotkeys', 'closeToTray', 'allowSystemChanges', 'introAnimation'] as const;
const BG_NAMES: Record<BackgroundStyle, string> = { topo: 'Topographic', dots: 'Dot matrix', ridges: 'Ridgelines', grain: 'Grain', static: 'Still' };
const ACCENT_NAMES: Record<Accent, string> = { cyan: 'Cyan', violet: 'Violet', mint: 'Mint', amber: 'Amber' };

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

function wireCheck(): void {
  $('check-device').addEventListener('change', (e) => {
    chosenDevice = (e.target as HTMLSelectElement).value;
  });
  $('btn-measure').addEventListener('click', async () => {
    const b = $<HTMLButtonElement>('btn-measure');
    b.disabled = true;
    b.textContent = 'Measuring…';
    try {
      await act(api.measure($<HTMLSelectElement>('check-device').value || null), 'Measurement complete');
    } finally {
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
    ...QUICK_LINKS.map((q) => {
      const b = el('button', { type: 'button', class: 'quick-link' }, el('strong', { text: q.title }), el('span', { text: q.note }));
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

const PAGES = ['dashboard', 'equalizer', 'presets', 'audio', 'games', 'system', 'browser', 'settings'] as const;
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
    hint: `Ctrl ${i + 1}`,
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

function openPalette(): void {
  const d = $<HTMLDialogElement>('palette');
  if (d.open || $<HTMLDialogElement>('dialog').open) return;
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
    if ($<HTMLDialogElement>('dialog').open || $<HTMLDialogElement>('palette').open) return;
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

function showLock(): Promise<void> {
  const lock = $('lock');
  const card = $('lock-form');
  const form = $<HTMLFormElement>('lock-form');
  const input = $<HTMLInputElement>('lock-input');
  const err = $('lock-error');
  const bar = $('lock-progress');
  lock.hidden = false;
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
        form.removeEventListener('submit', onSubmit);
        lock.classList.add('success');
        window.setTimeout(() => {
          lock.hidden = true;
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
      overlayOpen = Math.max(0, overlayOpen - 1);
      reportBrowserBounds();
      resolve();
    };
    skip.onclick = () => void finish();

    const step0 = () => {
      show(0, [
        el('p', { class: 'eyebrow', text: 'First-time setup' }),
        el('h1', { id: 'onb-title', text: 'Welcome to Deism Studio' }),
        el('p', { class: 'muted', text: "Let's scan this PC and set things up for you. It takes a few seconds and nothing changes until you choose." }),
        el('div', { class: 'chips' }, ...['Equalizer', 'Game profiles', 'Screen colour', 'RGB', 'Network', 'PC tuning'].map((t) => el('span', { class: 'chip', text: t }))),
      ]);
      next.textContent = 'Get started';
      next.onclick = () => void stepDevices();
    };

    const stepDevices = async () => {
      show(1, [el('h1', { id: 'onb-title', text: 'Your headphones and mic' }), el('p', { class: 'muted', text: 'Reading your audio devices…' })]);
      next.disabled = true;
      const ar = await api.audio.state();
      const eps = ar.ok ? ar.data.endpoints : [];
      const label = (e: AudioEndpoint) => `${e.name}${e.adapter ? ` (${e.adapter})` : ''}${e.flow === 'output' && e.apoEnabled ? ' · EQ ready' : ''}`;
      const select = (flow: 'output' | 'input', id: string) => {
        const list = eps.filter((e) => e.flow === flow);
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
            const r = await api.games.save({ name: gm.name, exes: gm.exes, enabled: true, eqPresetId: null, rgb: { enabled: false, color: '#5ee1ff' }, display: { enabled: false, ...NEUTRAL_COLOR }, powerPlan: 'unchanged' });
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

  // Tweaks
  $('sys-tweaks').replaceChildren(
    ...s.tweaks.map((t) => {
      const sw = el('input', { type: 'checkbox', role: 'switch', class: 'switch', 'aria-label': t.title, 'data-tweak': t.id });
      sw.checked = t.on === true;
      sw.disabled = !allow || !t.available || t.on === null;
      sw.addEventListener('change', () => void run(api.system.setTweak(t.id, sw.checked), `${t.title}: ${sw.checked ? 'on' : 'off'}`).then((r) => (r ? applySys(r) : renderSystem())));
      const rec = t.recommended === null ? el('span', { class: 'badge', text: 'Optional' }) : el('span', { class: `badge ${t.on === t.recommended ? 'ok' : 'accent'}`, text: `Recommended ${t.recommended ? 'on' : 'off'}` });
      const note = t.original !== null && t.original !== t.on ? ` · Changed by Deism Studio (was ${t.original ? 'on' : 'off'})` : '';
      return el('div', { class: 'tweak' }, el('div', { class: 'body' }, el('strong', { text: t.title }), el('span', { text: `${t.description}${t.available ? '' : ' Not available on this PC.'}${note}` })), rec, sw);
    }),
  );
  ($('sys-restore') as HTMLButtonElement).disabled = !allow || !s.tweaks.some((t) => t.original !== null);

  // Specs
  renderSpecs(s);
  renderColorControls(s);
  renderRgb(s);
  renderFans(s);
  renderBoost();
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

const COLOR_FIELDS: { key: keyof Omit<DisplayColor, 'vibrance'>; label: string; min: number; max: number; fmt: (v: number) => string }[] = [
  { key: 'brightness', label: 'Brightness', min: -50, max: 50, fmt: (v) => `${v > 0 ? '+' : ''}${v}` },
  { key: 'contrast', label: 'Contrast', min: -50, max: 50, fmt: (v) => `${v > 0 ? '+' : ''}${v}` },
  { key: 'gamma', label: 'Gamma', min: 50, max: 200, fmt: (v) => (v / 100).toFixed(2) },
  { key: 'temperature', label: 'Warm ↔ Cool', min: -50, max: 50, fmt: (v) => (v === 0 ? '0' : v < 0 ? `warm ${-v}` : `cool ${v}`) },
];

function colorSliders(c: DisplayColor, vibranceSupported: boolean, disabled: boolean, onInput: (c: DisplayColor) => void): HTMLElement[] {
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
  if (vibranceSupported) {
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

function renderRgb(s: SystemSnapshot): void {
  const rgb = s.rgb;
  const badge = $('rgb-badge');
  badge.className = `badge ${rgb.connected ? 'ok' : ''}`;
  badge.textContent = rgb.connected ? `OpenRGB · ${rgb.devices.length} device${rgb.devices.length === 1 ? '' : 's'}` : 'Not connected';
  const body: HTMLElement[] = [];
  if (!rgb.connected) {
    body.push(
      el('p', { class: 'muted small', text: 'Deism Studio controls RGB (including Lian Li fan lighting) through OpenRGB, a free open-source app. Install it, open it, and enable "SDK Server" (port 6742). Close L-Connect 3 while using OpenRGB, since both talk to the same fan hub.' }),
      el('div', { class: 'actions' }, button('Connect to OpenRGB', 'primary', () => void run(api.system.rgbConnect()).then(applySys), 'rgb-connect'), button('Get OpenRGB', '', () => void run(api.system.open('openrgb-site')))),
    );
    if (rgb.error) body.push(el('p', { class: 'dry-note', text: rgb.error }));
  } else {
    body.push(el('div', { class: 'chips' }, ...rgb.devices.map((d) => el('span', { class: 'chip', text: `${d.name} · ${d.type} · ${d.leds} LEDs` }))));
    const picker = el('input', { type: 'color', value: '#5ee1ff', 'aria-label': 'RGB colour' });
    picker.value = '#5ee1ff';
    const apply = (hex: string) => void run(api.system.rgbSet(hex), `Lighting set to ${hex}`).then(applySys);
    const sw = el('div', { class: 'swatches' }, ...RGB_SWATCHES.map((hex) => {
      const b = el('button', { type: 'button', 'aria-label': `Set lighting to ${hex}`, title: hex });
      b.style.background = hex;
      b.disabled = !s.allowChanges;
      b.addEventListener('click', () => apply(hex));
      return b;
    }));
    const applyBtn = button('Apply colour', 'primary small', () => apply(picker.value));
    applyBtn.disabled = !s.allowChanges;
    body.push(el('div', { class: 'rgb-row' }, picker, applyBtn, button('Restore previous colours', 'small', () => void run(api.system.rgbRestore()).then(applySys))), sw);
  }
  $('rgb-body').replaceChildren(...body);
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
      el('span', { class: 'lvl', 'aria-hidden': 'true' }),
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

function fanCard(f: FanSnapshot['fans'][number], allow: boolean): HTMLElement {
  const icon = el('span', { class: 'fan-icon', 'aria-hidden': 'true' });
  icon.innerHTML = FAN_ICON;
  const st = fanStatus(f);
  const kids: (Node | null)[] = [
    el('div', { class: 'fan-head' }, icon, el('div', { class: 'body' }, el('strong', { class: 'fan-name', text: f.name || 'Fan' }), el('span', { class: 'muted small', text: f.hardware })), el('span', { class: `fan-status ${st.cls}`, text: st.text })),
    el('div', { class: 'fan-rpm' }, el('b', { text: f.rpm === null ? '—' : `${Math.round(f.rpm)}` }), el('span', { text: 'RPM' })),
  ];
  if (f.controlId) {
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
      auto.setAttribute('aria-pressed', 'false');
      setFan(ctl, Number(range.value));
    });
    const auto = button('Auto', 'small', () => {
      out.textContent = 'Auto';
      auto.setAttribute('aria-pressed', 'true');
      auto.parentElement?.classList.add('auto');
      setFan(ctl, null);
    });
    auto.disabled = !allow;
    auto.title = 'Hand this fan back to the motherboard / BIOS curve';
    auto.setAttribute('aria-pressed', String(f.percent === null));
    kids.push(el('div', { class: `fan-ctl${f.percent === null ? ' auto' : ''}` }, range, out, auto));
  } else {
    kids.push(el('p', { class: 'muted small', text: 'Speed shown only: this fan has no controllable header (it may be on a hub or the PSU).' }));
  }
  const card = el('div', { class: `fan-card ${st.cls}`, 'data-fan': f.id }, ...kids);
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
    const dl = button('Get LibreHardwareMonitor', 'primary', () => void run(api.system.open('lhm-site')));
    const retry = button('Check again', '', () => void loadFans());
    body.replaceChildren(...[
      el('p', { text: 'Deism Studio reads and sets fan speeds through LibreHardwareMonitor, a free open-source hardware monitor. It does the hardware access, so Deism Studio needs no driver of its own.' }),
      el(
        'ol',
        { class: 'steps' },
        el('li', { text: 'Download LibreHardwareMonitor and unzip it anywhere.' }),
        el('li', { text: 'Run LibreHardwareMonitor.exe as administrator (needed to read the fan chip).' }),
        el('li', { text: 'In its menu: Options → Remote Web Server → Run (port 8085). Also tick Run On Windows Startup and Start Minimized if you want fans here every time.' }),
        el('li', { text: 'Come back here: your fans appear within a couple of seconds.' }),
      ),
      el('div', { class: 'row-actions' }, dl, retry),
      el('p', { class: 'muted small', text: 'Fans on a USB fan hub (Lian Li UNI FAN / L-Connect, Corsair iCUE, NZXT CAM) are driven by the hub, not the motherboard, so only their own app can set them. Some kernel anti-cheats (e.g. Riot Vanguard) block hardware monitors while they run.' }),
      s.error ? el('p', { class: 'muted small', text: `Status: ${s.error}` }) : null,
    ].filter((n) => n !== null));
    return;
  }
  const controllable = s.fans.filter((f) => f.controlId).length;
  const spinning = s.fans.filter((f) => (f.rpm ?? 0) > 0).length;
  badge.className = `badge ${s.fans.length ? 'ok' : 'warn'}`;
  badge.textContent = s.fans.length ? `${spinning}/${s.fans.length} spinning · ${controllable} adjustable` : 'No fans reported';
  const ids = s.fans.map((f) => f.id).join('|') + `#${allow}`;
  if (ids === fanIds && body.querySelector('.fan-grid')) {
    for (const f of s.fans) {
      const card = body.querySelector<HTMLElement>(`.fan-card[data-fan="${CSS.escape(f.id)}"]`);
      if (!card) continue;
      const st = fanStatus(f);
      card.className = `fan-card ${st.cls}`;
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
      card.querySelector('.fan-ctl .btn')?.setAttribute('aria-pressed', String(f.percent === null));
    }
  } else {
    fanIds = ids;
    body.replaceChildren(...[
      s.fans.length
        ? el('div', { class: 'fan-grid' }, ...s.fans.map((f) => fanCard(f, allow)))
        : el('p', { class: 'muted', text: 'LibreHardwareMonitor is running but reports no fans. Run it as administrator, or your fans may be on a USB hub (see Fan & RGB apps below).' }),
      allow ? null : el('p', { class: 'muted small', text: 'Turn on "Allow changes to this PC" above to adjust fan speeds.' }),
      el('div', { class: 'temp-row', id: 'fan-temps' }),
    ].filter((n) => n !== null));
  }
  const hot = (c: number | null) => (c === null ? '' : c >= 85 ? 'bad' : c >= 70 ? 'warn' : 'ok');
  const temps = [...s.temps].filter((t) => t.celsius !== null).sort((a, b) => (b.celsius ?? 0) - (a.celsius ?? 0)).slice(0, 12);
  document.getElementById('fan-temps')?.replaceChildren(
    ...temps.map((t) => el('span', { class: `temp-chip ${hot(t.celsius)}`, title: t.hardware }, el('span', { text: t.name }), el('b', { text: `${Math.round(t.celsius!)}°C` }))),
  );
}

function wireFans(): void {
  $('fan-presets').addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-preset]');
    if (!b) return;
    fanBusyUntil = Date.now() + 2500;
    const r = await run(api.fans.preset(b.dataset.preset!), `Fans set to ${b.textContent}`);
    if (r) renderFanLive(r);
  });
}

// ---------------------------------------------------------------- network ---

let netSnap: NetworkSnapshot | null = null;

async function loadNetwork(refresh: boolean): Promise<void> {
  if (netSnap && !refresh) return renderNetwork();
  $('net-badge').textContent = 'Scanning…';
  const r = await run(api.system.network(refresh));
  if (r) {
    netSnap = r;
    renderNetwork();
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

// ---------------------------------------------------------------- games ---

let gamesSnap: GamesSnapshot | null = null;
let detected: DetectedGame[] | null = null;

function applyGames(g: GamesSnapshot | null): void {
  if (!g) return;
  gamesSnap = g;
  renderGames();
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
  if (p.powerPlan !== 'unchanged') chips.push(el('span', { class: 'chip', text: p.powerPlan === 'high' ? 'High performance' : 'Balanced' }));
  return chips;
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
        return el(
          'article',
          { class: `card profile${isActive ? ' active' : ''}${p.enabled ? '' : ' disabled'}`, 'data-profile-id': p.id },
          el('div', { class: 'profile-top' }, el('h3', { text: p.name, title: p.name }), isActive ? el('span', { class: 'badge ok', text: 'Active' }) : null, en),
          el('div', { class: 'exes', text: p.exes.join(', ') || 'No programs set' }),
          el('div', { class: 'chips' }, ...profileSummary(p)),
          el(
            'div',
            { class: 'actions' },
            button('Edit…', 'small', () => void editProfile(p)),
            isActive && g.activeReason === 'manual'
              ? button('Stop', 'small', () => void run(api.games.stop()).then(applyGames))
              : button('Test now', 'small primary', () => void run(api.games.test(p.id), `Testing "${p.name}"`).then(applyGames)),
            button('Delete…', 'small danger', async () => {
              const r = await openDialog('Delete profile', [el('p', { text: `Delete the "${p.name}" profile?` })], [
                { label: 'Delete', kind: 'danger', value: 'ok', id: 'dialog-ok' },
                { label: 'Cancel', value: 'cancel' },
              ]);
              if (r === 'ok') applyGames(await run(api.games.remove(p.id), 'Profile deleted'));
            }),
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
            return el('li', {}, el('span', { class: 'grow', title: d.exes.join(', ') }, d.name), el('small', { text: d.source }), b);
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
  };
}

async function editProfile(existing: GameProfile | null, detectedGame?: DetectedGame): Promise<void> {
  const p: GameProfile = existing ? { ...existing, rgb: { ...existing.rgb }, display: { ...existing.display } } : newProfileDraft(detectedGame);
  const name = el('input', { type: 'text', maxlength: 40, id: 'pf-name', 'aria-label': 'Profile name' });
  name.value = p.name;
  const exes = el('input', { type: 'text', id: 'pf-exes', placeholder: 'Game.exe, Game-Win64-Shipping.exe', 'aria-label': 'Programs that activate this profile' });
  exes.value = p.exes.join(', ');
  const eq = el('select', { id: 'pf-eq', 'aria-label': 'EQ preset' }, el('option', { value: '', text: "Don't change" }), ...(snap?.presets ?? []).map((x) => el('option', { value: x.id, text: x.name })));
  eq.value = p.eqPresetId ?? '';
  const power = el('select', { id: 'pf-power', 'aria-label': 'Power plan' }, el('option', { value: 'unchanged', text: "Don't change" }), el('option', { value: 'high', text: 'High performance' }), el('option', { value: 'balanced', text: 'Balanced' }));
  power.value = p.powerPlan;
  const rgbOn = el('input', { type: 'checkbox', role: 'switch', class: 'switch', id: 'pf-rgb-on', 'aria-label': 'Change RGB colour' });
  rgbOn.checked = p.rgb.enabled;
  const rgbColor = el('input', { type: 'color', id: 'pf-rgb', 'aria-label': 'RGB colour' });
  rgbColor.value = p.rgb.color;
  const dispOn = el('input', { type: 'checkbox', role: 'switch', class: 'switch', id: 'pf-disp-on', 'aria-label': 'Change screen colour' });
  dispOn.checked = p.display.enabled;
  const color: DisplayColor = { brightness: p.display.brightness, contrast: p.display.contrast, gamma: p.display.gamma, temperature: p.display.temperature, vibrance: p.display.vibrance };
  const enabled = el('input', { type: 'checkbox', role: 'switch', class: 'switch', id: 'pf-enabled', 'aria-label': 'Profile enabled' });
  enabled.checked = p.enabled;
  const body = el(
    'div',
    { class: 'editor' },
    el('label', { class: 'field' }, 'Name', name),
    el('label', { class: 'field' }, 'EQ preset', eq),
    el('label', { class: 'field full' }, 'Activates when any of these programs runs (comma-separated)', exes),
    el('fieldset', {}, el('legend', { text: 'RGB lighting' }), el('label', { class: 'switch-row' }, rgbOn, 'Set colour'), el('div', { class: 'rgb-row' }, rgbColor, el('span', { class: 'muted small', text: 'Needs OpenRGB connected' }))),
    el('fieldset', {}, el('legend', { text: 'Power' }), el('label', { class: 'field' }, 'Power plan while playing', power), el('label', { class: 'switch-row' }, enabled, 'Profile enabled')),
    el('fieldset', { class: 'full' }, el('legend', { text: 'Screen colour' }), el('label', { class: 'switch-row' }, dispOn, 'Change screen colour while playing'), ...colorSliders(color, sysSnap?.vibranceSupported ?? true, false, () => undefined)),
  );
  const note = snap?.settings.allowSystemChanges ? [] : [el('p', { class: 'dry-note', text: 'Screen colour, RGB and power plan only apply when "Allow changes" is on (System page).' })];
  const r = await openDialog(existing ? `Edit "${existing.name}"` : 'New game profile', [body, ...note], [
    { label: 'Save profile', kind: 'primary', value: 'ok', id: 'dialog-ok' },
    { label: 'Cancel', value: 'cancel' },
  ], name);
  if (r !== 'ok') return;
  const out = {
    ...(existing ? { id: existing.id } : {}),
    name: name.value,
    exes: exes.value,
    enabled: enabled.checked,
    eqPresetId: eq.value || null,
    rgb: { enabled: rgbOn.checked, color: rgbColor.value },
    display: { enabled: dispOn.checked, ...color },
    powerPlan: power.value,
  };
  const s = await run(api.games.save(out), 'Profile saved');
  if (s) applyGames(s);
}

function wireGames(): void {
  $('games-auto').addEventListener('change', (e) => void act(api.updateSettings({ autoProfiles: (e.target as HTMLInputElement).checked })).then(async () => applyGames(await run(api.games.state()))));
  $('games-new').addEventListener('click', () => void editProfile(null));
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

function renderUpdates(u: UpdateStatus): void {
  const badge = $('upd-badge');
  const label: Record<UpdateStatus['state'], [string, string]> = {
    disabled: ['Off', ''],
    idle: ['Waiting', ''],
    checking: ['Checking…', 'accent'],
    'up-to-date': ['Up to date', 'ok'],
    downloading: ['Downloading', 'accent'],
    ready: ['Ready to install', 'warn'],
    error: ['Problem', 'bad'],
  };
  badge.className = `badge ${label[u.state][1]}`;
  badge.textContent = label[u.state][0];
  const lines: HTMLElement[] = [el('p', { class: 'muted', text: `Version ${u.currentVersion}. ${u.reason ?? 'New versions are downloaded from GitHub automatically and installed when you restart.'}` })];
  if (u.state === 'downloading') lines.push(el('p', { text: `Downloading version ${u.version ?? ''}… ${u.progress ?? 0}%` }));
  if (u.state === 'error' && u.error) lines.push(el('p', { class: 'dry-note', text: u.error }));
  if (u.checkedAt) lines.push(el('p', { class: 'muted small', text: `Last checked ${fmtTime(u.checkedAt)}` }));
  const actions = el('div', { class: 'actions' });
  if (u.state === 'ready') actions.append(button(`Restart to update to ${u.version}`, 'primary', () => void api.updates.install()));
  else {
    const c = button('Check for updates', '', () => void run(api.updates.check()).then((s) => s && renderUpdates(s)));
    c.disabled = u.state === 'disabled' || u.state === 'checking';
    actions.append(c);
  }
  lines.push(actions);
  $('upd-body').replaceChildren(...lines);
  if (u.state === 'ready') toast(`Update ${u.version} is ready. Restart Deism Studio to install it.`, 'info', 8000);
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
          return el('li', { class: `rec ${m.running ? 'good' : 'info'}` }, el('span', { class: 'lvl', 'aria-hidden': 'true' }), el('div', { class: 'body' }, el('strong', { text: m.name }), el('span', { text: m.running ? 'running' : 'installed' })), b);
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

function renderBoost(): void {
  const on = snap?.settings.gamingBoost === true;
  for (const id of ['boost-toggle', 'dash-boost']) $<HTMLInputElement>(id).checked = on;
  document.querySelectorAll('.boost-card').forEach((c) => c.classList.toggle('on', on));
  $('dash-boost-text').textContent = on ? 'On: every recommended gaming setting is applied and kept on.' : 'Every recommended gaming setting, one switch.';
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
  renderBoost();
}

function wireBoost(): void {
  for (const id of ['boost-toggle', 'dash-boost']) {
    $(id).addEventListener('change', (e) => void setBoost((e.target as HTMLInputElement).checked));
  }
}

// ----------------------------------------------------------------- boot ---

async function boot(): Promise<void> {
  wireWindowControls();
  // Look (accent/background/motion) is cached so the intro and lock screen match before unlock.
  const look = cachedLook();
  document.body.dataset.accent = look.accent;
  const reduced = look.reduced || osReduced.matches;
  document.body.classList.toggle('reduced', reduced);
  bg = startBackground($<HTMLCanvasElement>('bg'), look.background, reduced);
  const st = await api.access.status();
  accessStatus = st.ok ? st.data : null;
  await playIntro($('intro'), look.intro && !reduced);
  if (!accessStatus?.unlocked) await showLock();
  buildNavGroups();
  document.querySelectorAll<HTMLElement>('[data-nav]').forEach((b) => b.addEventListener('click', () => navigate(b.dataset.nav!)));
  wireNetwork();
  wireAudio();
  wireFans();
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
  const g = await api.games.state();
  if (g.ok) gamesSnap = g.data;
  navigate('dashboard');
  const onboarding = runOnboarding(); // shows synchronously on first run
  document.body.dataset.ready = 'true';
  await onboarding;
}

void boot();
