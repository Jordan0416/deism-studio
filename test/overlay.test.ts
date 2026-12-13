/**
 * In-game overlay: what it shows, where it goes, and when the window is shown
 * (with a fake window: no Electron, nothing on screen).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { OverlayManager, type OverlayWindow } from '../src/main/overlay';
import { cleanOverlayItems, clockText, overlayBounds, overlayView, previewLive, songText, type OverlayView, type Rect } from '../src/shared/overlay';
import type { PerfLive } from '../src/shared/perf';
import { vSettingsPatch } from '../src/shared/ipc';
import { sanitizeData } from '../src/main/store';
import { DEFAULT_SETTINGS, type MediaState, type Settings } from '../src/shared/types';

const live = (o: Partial<PerfLive['last'] & object> = {}, fpsTracked = true, startedAt = 1): PerfLive => ({
  profileId: 'game:abc12345',
  game: 'Rainbow Six Siege',
  startedAt,
  fpsTracked,
  last: { t: 0, fps: 143.6, cpu: 41.2, gpu: 97, gpuTemp: 71, cpuTemp: 64, gpuClock: null, gpuPower: null, ...o },
});
const song = (o: Partial<MediaState> = {}): MediaState => ({ found: true, app: 'Spotify', isSpotify: true, spotifyRunning: true, title: 'Song', artist: 'Band', album: '', playing: true, canNext: true, canPrev: true, position: null, duration: null, volume: null, thumb: null, ...o });
const base = { media: null, items: ['fps', 'cpu', 'gpu', 'temps'] as const, corner: 'top-left' as const, accent: 'rgb(46 140 255)', clock24: true, now: new Date(2026, 11, 13, 21, 5) };

describe('what the overlay shows', () => {
  it('fps, load and temperatures, rounded, with warnings when hot', () => {
    const v = overlayView({ ...base, live: live() });
    expect(v.game).toBe('Rainbow Six Siege');
    expect(v.rows.map((r) => [r.id, r.value, r.extra, r.level])).toEqual([
      ['fps', '144', null, 'ok'],
      ['cpu', '41%', '64°C', 'ok'],
      ['gpu', '97%', '71°C', 'ok'],
    ]);
    const hot = overlayView({ ...base, live: live({ cpuTemp: 96, gpuTemp: 82 }) });
    expect(hot.rows.find((r) => r.id === 'cpu')!.level).toBe('hot');
    expect(hot.rows.find((r) => r.id === 'gpu')!.level).toBe('warn');
  });
  it('only the chosen items; temperatures alone; FPS counting off', () => {
    expect(overlayView({ ...base, items: ['fps'], live: live() }).rows.map((r) => r.id)).toEqual(['fps']);
    const temps = overlayView({ ...base, items: ['temps'], live: live() });
    expect(temps.rows.map((r) => [r.id, r.value, r.extra])).toEqual([['cpu', '64°C', null], ['gpu', '71°C', null]]);
    const off = overlayView({ ...base, live: live({ fps: null }, false) });
    expect(off.rows[0]).toMatchObject({ id: 'fps', value: '–', extra: 'off' });
    // No GPU numbers (not NVIDIA): no GPU row rather than an empty one.
    expect(overlayView({ ...base, live: live({ gpu: null, gpuTemp: null }) }).rows.map((r) => r.id)).toEqual(['fps', 'cpu']);
  });
  it('clock and the song playing, as plain one-line text', () => {
    expect(clockText(new Date(2026, 0, 1, 21, 5), true)).toBe('21:05');
    expect(clockText(new Date(2026, 0, 1, 0, 7), false)).toBe('12:07 AM');
    expect(clockText(new Date(2026, 0, 1, 13, 30), false)).toBe('1:30 PM');
    const v = overlayView({ ...base, items: ['clock', 'music'], live: null, media: song() });
    expect(v.rows.map((r) => r.value)).toEqual(['21:05', 'Song · Band']);
    expect(songText(song({ playing: false }))).toBeNull();
    expect(songText(song({ title: 'A‮B\nC', artist: '' }))).toBe('A B C');
    expect(songText(song({ title: 'x'.repeat(80) }))!.length).toBe(48);
  });
  it('a preview has believable numbers', () => {
    expect(overlayView({ ...base, live: previewLive() }).rows).toHaveLength(3);
  });
  it('keeps known items once, in display order', () => {
    expect(cleanOverlayItems(['music', 'fps', 'fps', 'nope', 3])).toEqual(['fps', 'music']);
  });
});

describe('where the overlay goes', () => {
  const screen = { x: 0, y: 0, width: 2560, height: 1440 };
  it('each corner, 16 px in', () => {
    expect(overlayBounds(screen, 'top-left')).toEqual({ x: 16, y: 16, width: 340, height: 220 });
    expect(overlayBounds(screen, 'top-right')).toEqual({ x: 2204, y: 16, width: 340, height: 220 });
    expect(overlayBounds(screen, 'bottom-left')).toEqual({ x: 16, y: 1204, width: 340, height: 220 });
    expect(overlayBounds(screen, 'bottom-right')).toEqual({ x: 2204, y: 1204, width: 340, height: 220 });
  });
  it('on a second screen to the left, and never bigger than the screen', () => {
    expect(overlayBounds({ x: -1920, y: 0, width: 1920, height: 1080 }, 'top-right')).toEqual({ x: -356, y: 16, width: 340, height: 220 });
    expect(overlayBounds({ x: 0, y: 0, width: 200, height: 100 }, 'top-left')).toEqual({ x: 16, y: 16, width: 168, height: 68 });
  });
});

describe('overlay settings', () => {
  it('are on by default, checked when changed, and cleaned when loaded', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ overlay: true, overlayCorner: 'top-left', overlayItems: ['fps', 'cpu', 'gpu', 'temps'] });
    expect(vSettingsPatch({ overlay: false, overlayCorner: 'bottom-right', overlayItems: ['clock', 'fps'] })).toEqual({ overlay: false, overlayCorner: 'bottom-right', overlayItems: ['fps', 'clock'] });
    expect(() => vSettingsPatch({ overlayCorner: 'middle' })).toThrow();
    expect(() => vSettingsPatch({ overlayItems: 'fps' })).toThrow();
    const d = sanitizeData({ version: 1, settings: { overlay: false, overlayCorner: 'nowhere', overlayItems: ['music', 'bad'] } }, []);
    expect(d.settings).toMatchObject({ overlay: false, overlayCorner: 'top-left', overlayItems: ['music'] });
  });
});

class FakeWindow implements OverlayWindow {
  shown = false;
  destroyed = false;
  bounds: Rect;
  sent: OverlayView[] = [];
  tops = 0;
  constructor(b: Rect) {
    this.bounds = b;
  }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.shown; }
  showInactive() { this.shown = true; }
  hide() { this.shown = false; }
  destroy() { this.destroyed = true; this.shown = false; }
  getBounds() { return this.bounds; }
  setBounds(r: Rect) { this.bounds = r; }
  setAlwaysOnTop() {}
  moveTop() { this.tops++; }
  send(v: OverlayView) { this.sent.push(v); }
}

describe('when the overlay window shows', () => {
  let mgr: OverlayManager | null = null;
  afterEach(() => mgr?.close());

  function setup() {
    const st = {
      settings: { ...DEFAULT_SETTINGS, overlayItems: [...DEFAULT_SETTINGS.overlayItems] } as Settings,
      live: null as PerfLive | null,
      allowed: true,
      focused: false,
      now: 1_000_000,
      wins: [] as FakeWindow[],
      mediaCalls: 0,
    };
    mgr = new OverlayManager({
      settings: () => st.settings,
      live: () => st.live,
      media: async () => (st.mediaCalls++, song()),
      allowed: () => st.allowed,
      appFocused: () => st.focused,
      screenFor: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      create: (b) => {
        const w = new FakeWindow(b);
        st.wins.push(w);
        return w;
      },
      now: () => st.now,
    });
    const win = () => st.wins.at(-1)!;
    return { st, mgr, win };
  }

  it('only while a game is being tracked, and not over Deism Studio itself', () => {
    const { st, mgr, win } = setup();
    mgr.refresh();
    expect(st.wins).toHaveLength(0); // no game: no window is even made
    st.live = live();
    mgr.refresh();
    expect(mgr.visible).toBe(true);
    expect(win().sent.at(-1)!.rows[0]).toMatchObject({ id: 'fps', value: '144' });
    st.focused = true;
    mgr.refresh();
    expect(mgr.visible).toBe(false);
    st.focused = false;
    st.live = null;
    mgr.refresh();
    expect(mgr.visible).toBe(false);
    expect(st.wins).toHaveLength(1); // the window is reused
  });

  it('not when it is switched off or the app is locked', () => {
    const { st, mgr } = setup();
    st.live = live();
    st.settings.overlay = false;
    mgr.refresh();
    expect(mgr.visible).toBe(false);
    st.settings.overlay = true;
    st.allowed = false;
    mgr.refresh();
    expect(mgr.visible).toBe(false);
  });

  it('the hotkey hides it for this game, with a short note; the next game shows it again', () => {
    const { st, mgr, win } = setup();
    st.live = live();
    mgr.refresh();
    mgr.toggle();
    expect(mgr.visible).toBe(true); // just the note for a moment
    expect(win().sent.at(-1)).toMatchObject({ rows: [], note: expect.stringMatching(/hidden.*Ctrl\+Alt\+O/) });
    st.now += 3000;
    mgr.refresh();
    expect(mgr.visible).toBe(false);
    mgr.toggle();
    expect(mgr.visible).toBe(true);
    expect(win().sent.at(-1)!.rows.length).toBeGreaterThan(0);
    mgr.toggle(); // hidden again...
    st.now += 3000;
    st.live = live({}, true, 2); // ...until a new game session starts
    mgr.refresh();
    expect(mgr.visible).toBe(true);
    expect(win().sent.at(-1)!.rows.length).toBeGreaterThan(0);
  });

  it('the hotkey without a game says when it appears', () => {
    const { st, mgr, win } = setup();
    mgr.toggle();
    expect(win().sent.at(-1)!.note).toMatch(/No game running/);
    st.now += 3000;
    mgr.refresh();
    expect(mgr.visible).toBe(false);
  });

  it('a preview shows sample numbers for a few seconds, even over the app', () => {
    const { st, mgr, win } = setup();
    st.focused = true;
    mgr.preview();
    expect(mgr.visible).toBe(true);
    expect(win().sent.at(-1)).toMatchObject({ game: 'Preview', note: expect.stringMatching(/Preview/) });
    st.now += 9000;
    mgr.refresh();
    expect(mgr.visible).toBe(false);
  });

  it('moves with the corner setting, sends only changes, stays on top, reads music only when asked', async () => {
    const { st, mgr, win } = setup();
    st.live = live();
    mgr.refresh();
    expect(win().bounds).toMatchObject({ x: 16, y: 16 });
    const sends = win().sent.length;
    mgr.refresh();
    expect(win().sent.length).toBe(sends); // nothing changed, nothing sent
    st.settings.overlayCorner = 'bottom-right';
    mgr.refresh();
    expect(win().bounds).toMatchObject({ x: 1920 - 16 - 340, y: 1080 - 16 - 220 });
    expect(win().sent.at(-1)!.corner).toBe('bottom-right');
    expect(st.mediaCalls).toBe(0);
    st.settings.overlayItems = ['fps', 'music'];
    mgr.refresh();
    await new Promise((r) => setTimeout(r, 0));
    st.now += 1000;
    mgr.refresh();
    expect(st.mediaCalls).toBe(1);
    expect(win().sent.at(-1)!.rows.map((r) => r.value)).toContain('Song · Band');
    const tops = win().tops;
    st.now += 3000;
    mgr.refresh();
    expect(win().tops).toBe(tops + 1);
  });
});
