/**
 * In-game overlay window: see-through, always on top, clicks pass through it,
 * never takes focus. Nothing is injected into the game (see shared/overlay.ts).
 *
 * Shown while a game is being tracked (and the overlay is on), for a few
 * seconds as a preview, or briefly with a note after the hotkey.
 */
import type { PerfLive } from '../shared/perf';
import { OVERLAY_ACCENTS, OVERLAY_HOTKEY_LABEL, type OverlayView, type Rect, overlayBounds, overlayView, previewLive } from '../shared/overlay';
import type { MediaState, Settings } from '../shared/types';

/** The bits of an Electron BrowserWindow the overlay uses (a fake one in unit tests). */
export interface OverlayWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  showInactive(): void;
  hide(): void;
  destroy(): void;
  getBounds(): Rect;
  setBounds(r: Rect): void;
  setAlwaysOnTop(on: boolean, level: 'screen-saver'): void;
  moveTop(): void;
  send(view: OverlayView): void;
}

export interface OverlayDeps {
  settings: () => Settings;
  live: () => PerfLive | null;
  media: () => Promise<MediaState | null>;
  /** False while the app is locked. */
  allowed: () => boolean;
  /** True while Deism Studio's own window is in front (no overlay over the app itself). */
  appFocused: () => boolean;
  /** The screen to use: the one the game is on (Electron screen bounds, in DIPs). */
  screenFor: () => Rect;
  create: (bounds: Rect) => OverlayWindow;
  now?: () => number;
}

const PREVIEW_MS = 8000;
const NOTE_MS = 2500;
const MEDIA_MS = 5000;
const TOP_MS = 3000;

export class OverlayManager {
  private win: OverlayWindow | null = null;
  /** Hidden with the hotkey, for the current game session. */
  private hidden = false;
  private session: number | null = null;
  private previewUntil = 0;
  private note: { text: string; until: number } | null = null;
  private media: MediaState | null = null;
  private mediaAt = 0;
  private mediaBusy = false;
  private topAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private last = '';

  constructor(private readonly d: OverlayDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /** Show the overlay with made-up numbers for a few seconds (works without a game). */
  preview(): void {
    this.previewUntil = this.now() + PREVIEW_MS;
    this.refresh();
  }

  /** The hotkey: hide or show it during a game; without a game, say when it appears. */
  toggle(): void {
    const s = this.d.settings();
    if (!s.overlay) return;
    if (this.d.live()) {
      this.hidden = !this.hidden;
      this.note = { text: this.hidden ? `Overlay hidden. ${OVERLAY_HOTKEY_LABEL} shows it again.` : 'Overlay shown.', until: this.now() + NOTE_MS };
    } else {
      this.note = { text: 'No game running: the overlay appears when one starts.', until: this.now() + NOTE_MS };
    }
    this.refresh();
  }

  get visible(): boolean {
    return Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
  }

  /** Recompute what to show (perf ticks, settings changes, the timer). */
  refresh(): void {
    const now = this.now();
    const s = this.d.settings();
    const live = this.d.live();
    if (live && live.startedAt !== this.session) {
      this.session = live.startedAt;
      this.hidden = false; // a new game starts with the overlay shown
    }
    if (this.note && this.note.until <= now) this.note = null;
    const allowed = this.d.allowed();
    const preview = allowed && this.previewUntil > now;
    const inGame = allowed && s.overlay && Boolean(live) && !this.hidden && !this.d.appFocused();
    const noteOnly = allowed && s.overlay && this.note !== null && !this.d.appFocused();
    if (!preview && !inGame && !noteOnly) return this.hide();

    const view = overlayView({
      live: preview ? previewLive(now) : inGame ? live : null,
      media: this.media,
      items: s.overlayItems,
      corner: s.overlayCorner,
      accent: OVERLAY_ACCENTS[s.accent] ?? OVERLAY_ACCENTS.cyan!,
      clock24: s.clock24,
      now: new Date(now),
      note: preview ? `Preview. Over a game it updates every second; ${OVERLAY_HOTKEY_LABEL} hides it.` : (this.note?.text ?? null),
    });
    // Hidden with the hotkey: only the note shows.
    if (!preview && !inGame) view.rows = [];
    this.show(view, s);
    if (s.overlayItems.includes('music')) this.pollMedia(now);
  }

  private show(view: OverlayView, s: Settings): void {
    const bounds = overlayBounds(this.d.screenFor(), s.overlayCorner);
    if (!this.win || this.win.isDestroyed()) {
      this.win = this.d.create(bounds);
      this.last = '';
    } else {
      const b = this.win.getBounds();
      if (b.x !== bounds.x || b.y !== bounds.y || b.width !== bounds.width || b.height !== bounds.height) this.win.setBounds(bounds);
    }
    const key = JSON.stringify(view);
    if (key !== this.last) {
      this.last = key;
      this.win.send(view);
    }
    const now = this.now();
    if (!this.win.isVisible()) {
      this.win.showInactive();
      this.topAt = 0;
    }
    // Games sometimes put themselves on top: stay above them.
    if (now - this.topAt >= TOP_MS) {
      this.topAt = now;
      this.win.setAlwaysOnTop(true, 'screen-saver');
      this.win.moveTop();
    }
    if (!this.timer) {
      this.timer = setInterval(() => this.refresh(), 1000);
      this.timer.unref?.();
    }
  }

  private hide(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) this.win.hide();
  }

  private pollMedia(now: number): void {
    if (this.mediaBusy || now - this.mediaAt < MEDIA_MS) return;
    this.mediaBusy = true;
    this.mediaAt = now;
    void this.d
      .media()
      .then(
        (m) => {
          this.media = m;
        },
        () => {
          this.media = null;
        },
      )
      .finally(() => {
        this.mediaBusy = false;
      });
  }

  close(): void {
    this.hide();
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}
