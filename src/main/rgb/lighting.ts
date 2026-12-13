/**
 * Runs the lighting effects: works out each LED's colour (shared/lighting.ts)
 * and sends it to OpenRGB. Static colours are written once; animated effects
 * at 30 frames a second (Temperature twice a second), and only devices whose
 * colours changed are sent. Each device is switched to its custom/direct mode
 * once per start, not on every frame.
 */
import { type LightTarget, type LightingConfig, type Rgb, frameFor, isAnimated } from '../../shared/lighting';

export interface LightClient {
  readonly connected: boolean;
  setColors(device: number, colors: Rgb[], customMode?: boolean): void;
}

export interface LightDeviceInfo extends LightTarget {
  index: number;
}

export class LightingEngine {
  private timer: NodeJS.Timeout | null = null;
  private cfg: LightingConfig | null = null;
  private sent = new Map<number, string>();
  private custom: Set<number> = new Set();
  private temp: number | null = null;
  private tempAt = 0;
  private tempBusy = false;
  /** Frames written since the last start (for tests and the status line). */
  frames = 0;

  constructor(
    private readonly o: {
      client: () => LightClient | null;
      devices: () => LightDeviceInfo[];
      cpuTemp?: () => Promise<number | null>;
      now?: () => number;
      /** Frames per second for animated effects. */
      fps?: number;
    },
  ) {}

  get running(): boolean {
    return this.cfg !== null;
  }

  /**
   * Show `cfg` now and keep animating it if it moves. `keepMode`: the devices are already in
   * custom mode from the run being replaced (an edit), so don't switch them again (dragging a
   * slider would otherwise re-send it to every device several times a second).
   */
  start(cfg: LightingConfig, keepMode = false): void {
    const custom = keepMode ? this.custom : new Set<number>();
    this.stop();
    this.cfg = cfg;
    this.sent.clear();
    this.custom = custom;
    this.frames = 0;
    this.tick();
    if (isAnimated(cfg.effect)) {
      const every = cfg.effect === 'temperature' ? 500 : Math.round(1000 / (this.o.fps ?? 30));
      this.timer = setInterval(() => this.tick(), every);
      this.timer.unref?.();
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.cfg = null;
  }

  /** Write one frame. Returns how many devices were written. */
  tick(): number {
    const cfg = this.cfg;
    const c = this.o.client();
    if (!cfg) return 0;
    if (!c?.connected) {
      this.stop();
      return 0;
    }
    if (cfg.effect === 'temperature') this.refreshTemp();
    const t = (this.o.now ?? Date.now)();
    let n = 0;
    for (const d of this.o.devices()) {
      const colors = frameFor(cfg, d, t, this.temp);
      if (!colors) continue;
      const sig = colors.map((x) => x.join(',')).join(';');
      if (this.sent.get(d.index) === sig) continue;
      try {
        c.setColors(d.index, colors, !this.custom.has(d.index));
      } catch {
        this.stop(); // connection lost: the service reconnects and starts again
        return n;
      }
      this.custom.add(d.index);
      this.sent.set(d.index, sig);
      n++;
    }
    if (n) this.frames++;
    return n;
  }

  private refreshTemp(): void {
    const get = this.o.cpuTemp;
    if (!get || this.tempBusy || Date.now() - this.tempAt < 2000) return;
    this.tempBusy = true;
    get()
      .then((v) => {
        this.temp = v;
      })
      .catch(() => undefined)
      .finally(() => {
        this.tempAt = Date.now();
        this.tempBusy = false;
      });
  }

  /** For tests: set the temperature the Temperature effect uses. */
  setTemp(v: number | null): void {
    this.temp = v;
    this.tempAt = Date.now();
  }
}
