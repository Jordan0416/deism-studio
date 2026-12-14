/**
 * Fans and temperatures via LibreHardwareMonitor's built-in web server
 * (Options > Remote Web Server, default http://127.0.0.1:8085). Deism Studio
 * installs no driver itself: LibreHardwareMonitor does the hardware access.
 *
 *  - GET /data.json                                  sensor tree
 *  - GET /Sensor?action=Set&id=<sensorId>&value=<%>  set a fan control
 *  - GET /Sensor?action=Set&id=<sensorId>&value=null  hand control back (auto); older
 *    LHM versions used action=ResetToDefault, which is tried if that fails
 */
import * as fs from 'node:fs/promises';
import { request } from 'node:http';
import * as path from 'node:path';
import { type FanCurve, cleanCurve, curveStep } from '../../shared/fancurve';
import type { FanSnapshot } from '../../shared/types';
import type { LhmManager } from './lhm';

interface Node {
  Text?: string;
  Value?: string;
  Type?: string;
  SensorId?: string;
  ImageURL?: string;
  Children?: Node[];
}

/** Parse "1,234 RPM", "1.234 RPM", "45.5 °C", "60,0 %" regardless of locale. */
export function numberFrom(v: string | undefined): number | null {
  if (!v) return null;
  const m = /-?[\d.,]+/.exec(v);
  if (!m) return null;
  let s = m[0];
  const lastSep = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  if (lastSep >= 0) {
    const decimals = s.length - lastSep - 1;
    // "1,234" / "1.234" with exactly 3 trailing digits and an RPM unit is a thousands separator.
    const thousands = decimals === 3 && /rpm/i.test(v);
    const int = s.slice(0, lastSep).replace(/[.,]/g, '');
    s = thousands ? int + s.slice(lastSep + 1) : `${int}.${s.slice(lastSep + 1)}`;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** A temperature in °C, also when LibreHardwareMonitor is set to show °F ("113.0 °F"). */
export function celsiusFrom(v: string | undefined): number | null {
  const n = numberFrom(v);
  if (n === null || !/°\s*f/i.test(v ?? '')) return n;
  return Math.round(((n - 32) / 1.8) * 10) / 10;
}

/** Turn LibreHardwareMonitor's tree into fans (paired with their controls) and temperatures. */
export function parseLhm(root: Node): Pick<FanSnapshot, 'fans' | 'temps'> {
  const fans: FanSnapshot['fans'] = [];
  const temps: FanSnapshot['temps'] = [];
  const controls = new Map<string, { id: string; percent: number | null }>();
  const walk = (n: Node, hardware: string, group: string, depth: number) => {
    const text = (n.Text ?? '').trim();
    const isSensor = typeof n.SensorId === 'string' && n.SensorId.startsWith('/');
    if (isSensor) {
      const kind = (n.Type ?? group).toLowerCase();
      const id = n.SensorId!;
      if (kind.startsWith('fan') || /rpm/i.test(n.Value ?? '')) fans.push({ id, name: text, hardware, rpm: numberFrom(n.Value), controlId: null, percent: null });
      else if (kind.startsWith('control')) controls.set(id, { id, percent: numberFrom(n.Value) });
      else if (kind.startsWith('temp') || /°\s*[cf]/i.test(n.Value ?? '')) temps.push({ id, name: text, hardware, celsius: celsiusFrom(n.Value) });
      return;
    }
    const nextHardware = depth >= 2 && n.ImageURL && !/(fan|temperature|control|load|clock|voltage|power|data|factor|level|throughput|smalldata)\.png$/i.test(n.ImageURL) ? text : hardware;
    for (const c of n.Children ?? []) walk(c, nextHardware, depth >= 2 ? text : group, depth + 1);
  };
  walk(root, '', '', 0);
  // Pair fan N with control N on the same chip: /lpc/nct6798d/fan/0 <-> /lpc/nct6798d/control/0
  for (const f of fans) {
    const ctl = controls.get(f.id.replace(/\/fan\/(\d+)$/, '/control/$1'));
    if (ctl) {
      f.controlId = ctl.id;
      f.percent = ctl.percent;
      controls.delete(ctl.id);
    }
  }
  // Controls without a readable fan (e.g. a pump) still get a row.
  for (const c of controls.values()) fans.push({ id: c.id, name: 'Fan control', hardware: '', rpm: null, controlId: c.id, percent: c.percent });
  return { fans, temps };
}

function get(path: string, port: number, timeoutMs = 2000): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () =>
        res.statusCode && res.statusCode < 400
          ? resolve(body)
          : reject(new Error(res.statusCode === 401 ? 'LibreHardwareMonitor asks for a password (its web server sign-in is on). Deism Studio turns it off on its own (or press Set up fans).' : `LibreHardwareMonitor answered ${res.statusCode}`)),
      );
    });
    req.on('timeout', () => req.destroy(new Error('LibreHardwareMonitor did not answer')));
    req.on('error', reject);
    req.end();
  });
}

const SENSOR_ID = /^\/[A-Za-z0-9/_\-{}.]{1,120}$/;
const isControlId = (id: string) => SENSOR_ID.test(id) && /\/control\/\d+$/.test(id);

export interface FanOptions {
  /** Where chosen fan speeds are saved (re-applied after a restart). */
  file?: string;
  /** False = remember choices but never send them to the hardware (test mode without a fake server). */
  writes?: boolean;
  /** False = never contact LibreHardwareMonitor at all, as if it weren't running (test mode without a fake server, so tests never see this PC's real fans). */
  reads?: boolean;
  /** The "Allow changes to this PC" switch. */
  allow?: () => boolean;
  /** Starts LibreHardwareMonitor on its own when fans aren't connected. */
  helper?: LhmManager;
}

/**
 * LibreHardwareMonitor forgets manual fan speeds when it (or the PC) restarts,
 * so the speeds the user picks are saved here and put back automatically.
 */
export class FanController {
  private ticking: Promise<number> | null = null;
  private chosen: Record<string, number> = {};
  /** Fans that follow a temperature (control id → curve). A fan has a fixed speed or a curve, never both. */
  private curves: Record<string, FanCurve> = {};
  /** What each curve last sent, for hysteresis. */
  private curveOut = new Map<string, { percent: number; tempC: number }>();
  private wasConnected = false;
  private saving: Promise<void> = Promise.resolve();

  constructor(
    /** A fixed port, or a function (the port can change when fan setup picks a free one). */
    private readonly portOf: number | (() => number) = 8085,
    private readonly opts: FanOptions = {},
  ) {}

  private get port(): number {
    return typeof this.portOf === 'function' ? this.portOf() : this.portOf;
  }

  async load(): Promise<void> {
    if (!this.opts.file) return;
    try {
      const o = JSON.parse(await fs.readFile(this.opts.file, 'utf8')) as { chosen?: Record<string, unknown>; curves?: Record<string, unknown> };
      for (const [id, v] of Object.entries(o.curves ?? {})) {
        const c = cleanCurve(v);
        if (isControlId(id) && c) this.curves[id] = c;
      }
      for (const [id, v] of Object.entries(o.chosen ?? {})) {
        if (isControlId(id) && typeof v === 'number' && Number.isFinite(v)) this.chosen[id] = Math.round(Math.min(100, Math.max(0, v)));
      }
    } catch {
      /* first run */
    }
  }

  /** The saved curves (control id → curve). */
  get savedCurves(): Record<string, FanCurve> {
    return Object.fromEntries(Object.entries(this.curves).map(([k, c]) => [k, { sensorId: c.sensorId, points: c.points.map((p) => [p[0], p[1]] as [number, number]) }]));
  }

  /** The saved speeds (control id → percent). */
  get saved(): Record<string, number> {
    return { ...this.chosen };
  }

  private save(): Promise<void> {
    const file = this.opts.file;
    if (!file) return Promise.resolve();
    const body = JSON.stringify(Object.keys(this.curves).length ? { chosen: this.chosen, curves: this.curves } : { chosen: this.chosen }, null, 2);
    this.saving = this.saving
      .catch(() => undefined)
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        await fs.writeFile(tmp, body);
        await fs.rename(tmp, file);
      });
    return this.saving;
  }

  async snapshot(): Promise<FanSnapshot> {
    try {
      if (this.opts.reads === false) throw new Error('did not answer');
      const data = JSON.parse(await get('/data.json', this.port)) as Node;
      this.opts.helper?.connected();
      const snap: FanSnapshot = { source: 'LibreHardwareMonitor', connected: true, error: null, checkedAt: new Date().toISOString(), ...parseLhm(data), saved: this.saved, curves: this.savedCurves, helper: this.opts.helper?.status() };
      // LibreHardwareMonitor just came back (started, or restarted): put the saved speeds back.
      if (!this.wasConnected) {
        this.wasConnected = true;
        if ((await this.reapply(snap)) > 0) return this.snapshot();
      }
      return snap;
    } catch (e) {
      this.wasConnected = false;
      // Set up before: start LibreHardwareMonitor again (no prompt; at most once a minute).
      if (this.opts.helper) await this.opts.helper.kick().catch(() => false);
      return {
        source: null,
        connected: false,
        error: e instanceof Error && /ECONNREFUSED|did not answer/.test(e.message) ? 'LibreHardwareMonitor is not running with its web server on.' : e instanceof Error ? e.message : String(e),
        checkedAt: new Date().toISOString(),
        fans: [],
        temps: [],
        saved: this.saved,
        curves: this.savedCurves,
        helper: this.opts.helper?.status(),
      };
    }
  }

  /** Send one control to the hardware (no saving). */
  private async write(controlId: string, percent: number | null): Promise<void> {
    if (this.opts.writes === false) return;
    const id = encodeURIComponent(controlId);
    if (percent === null) {
      try {
        await get(`/Sensor?action=Set&id=${id}&value=null`, this.port);
      } catch {
        await get(`/Sensor?action=ResetToDefault&id=${id}`, this.port);
      }
    }
    else await get(`/Sensor?action=Set&id=${id}&value=${Math.round(Math.min(100, Math.max(0, percent)))}`, this.port);
  }

  /** Set a fan control to a percentage (saved), or `null` to hand it back to automatic control (forgotten). */
  async set(controlId: string, percent: number | null): Promise<void> {
    if (!isControlId(controlId)) throw new Error('Unknown fan control');
    // Drop the curve first, so a curve update already under way can't write after this.
    const oldCurve = this.curves[controlId];
    delete this.curves[controlId];
    this.curveOut.delete(controlId);
    try {
      await this.write(controlId, percent);
    } catch (e) {
      // Not changed: the curve keeps driving the fan (it would otherwise sit at its last speed).
      if (oldCurve && !this.curves[controlId]) this.curves[controlId] = oldCurve;
      throw e;
    }
    if (percent === null) delete this.chosen[controlId];
    else this.chosen[controlId] = Math.round(Math.min(100, Math.max(0, percent)));
    await this.save();
  }

  /** Make a fan follow a temperature curve (saved), or `null` to stop and hand it back to automatic control. */
  async setCurve(controlId: string, curve: FanCurve | null): Promise<void> {
    if (!isControlId(controlId)) throw new Error('Unknown fan control');
    this.curveOut.delete(controlId);
    if (!curve) {
      const oldCurve = this.curves[controlId];
      delete this.curves[controlId];
      try {
        await this.write(controlId, null);
      } catch (e) {
        if (oldCurve && !this.curves[controlId]) this.curves[controlId] = oldCurve;
        throw e;
      }
    } else {
      const c = cleanCurve(curve);
      if (!c) throw new Error('That fan curve isn\'t valid');
      this.curves[controlId] = c;
      delete this.chosen[controlId];
    }
    await this.save();
    if (curve) await this.tickCurves();
  }

  /**
   * Stop driving curve fans and hand them back to automatic control, because the app
   * is closing, locked, or changes to the PC were turned off. Otherwise a fan would stay
   * at the curve's last speed (LibreHardwareMonitor keeps it). The curves stay saved and
   * take over again on the next tick that is allowed to run.
   */
  async releaseCurves(): Promise<void> {
    while (this.ticking) await this.ticking.catch(() => 0);
    const ids = Object.keys(this.curves);
    this.curveOut.clear();
    if (this.opts.writes === false) return;
    await Promise.all(ids.map((id) => this.write(id, null).catch(() => undefined)));
  }

  /**
   * Drive every fan that has a curve from its temperature. Called every few
   * seconds while curves exist. Returns how many fans were changed.
   */
  async tickCurves(current?: FanSnapshot): Promise<number> {
    // One run at a time: an overlapping run could write a curve's speed after the user picked Auto.
    while (this.ticking) await this.ticking.catch(() => 0);
    const run = this.runCurves(current);
    this.ticking = run;
    try {
      return await run;
    } finally {
      if (this.ticking === run) this.ticking = null;
    }
  }

  private async runCurves(current?: FanSnapshot): Promise<number> {
    if (!Object.keys(this.curves).length || this.opts.writes === false || (this.opts.allow && !this.opts.allow())) return 0;
    const snap = current ?? (await this.snapshot());
    if (!snap.connected) return 0;
    let n = 0;
    for (const [ctl, curve] of Object.entries(this.curves)) {
      const t = snap.temps.find((x) => x.id === curve.sensorId)?.celsius;
      if (t === null || t === undefined) continue; // sensor gone: leave the fan where it is
      const prev = this.curveOut.get(ctl) ?? null;
      const next = curveStep(prev, curve.points, t);
      const fan = snap.fans.find((f) => f.controlId === ctl);
      if (prev && prev.percent === next.percent && fan?.percent !== null && fan?.percent !== undefined && Math.abs(fan.percent - next.percent) <= 2) {
        this.curveOut.set(ctl, next);
        continue;
      }
      // The curve may have been replaced (Auto, a fixed speed) while this run was waiting.
      if (this.curves[ctl] !== curve) continue;
      try {
        await this.write(ctl, next.percent);
        this.curveOut.set(ctl, next);
        n++;
      } catch {
        /* next tick */
      }
    }
    return n;
  }

  /**
   * Put saved speeds back where the hardware no longer matches them (after
   * LibreHardwareMonitor or the PC restarted). Returns how many were set.
   */
  async reapply(current?: FanSnapshot): Promise<number> {
    if (!Object.keys(this.chosen).length || this.opts.writes === false || (this.opts.allow && !this.opts.allow())) return 0;
    const snap = current ?? (await this.snapshot());
    if (!snap.connected) return 0;
    let n = 0;
    for (const f of snap.fans) {
      const want = f.controlId ? this.chosen[f.controlId] : undefined;
      if (want === undefined || (f.percent !== null && Math.abs(f.percent - want) <= 2)) continue;
      try {
        await this.write(f.controlId!, want);
        n++;
      } catch {
        /* try again on the next check */
      }
    }
    return n;
  }
}

export const FAN_PRESETS: Record<string, number | null> = { quiet: 35, balanced: 55, performance: 85, auto: null };
