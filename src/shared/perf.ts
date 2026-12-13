/**
 * Game performance: what a play session looked like (frame rate, 1% lows, CPU and
 * GPU load and temperatures), what limited it, honest tips, and how it compares
 * with sessions played with different settings. Pure: no I/O, unit-tested.
 *
 * Frame rate comes from Intel PresentMon (real frame times). Without it, sessions
 * still record CPU/GPU load and temperatures, and every fps number is null.
 */

export interface PerfSample {
  /** ms since the session started */
  t: number;
  fps: number | null;
  /** CPU use, all cores, 0-100 */
  cpu: number;
  gpu: number | null;
  gpuTemp: number | null;
  cpuTemp: number | null;
  gpuClock: number | null;
  gpuPower: number | null;
}

export type Bottleneck = 'gpu' | 'cpu' | 'capped' | 'balanced';

export interface PerfSummary {
  seconds: number;
  fpsAvg: number | null;
  /** 1% low: the frame rate of the slowest 1% of frames (stutter shows here). */
  fps1Low: number | null;
  /** The best one-second-ish frame rate seen. */
  fpsMax: number | null;
  frameTimeMs: number | null;
  cpuAvg: number;
  cpuMax: number;
  gpuAvg: number | null;
  gpuMax: number | null;
  gpuTempMax: number | null;
  cpuTempMax: number | null;
  gpuClockAvg: number | null;
  gpuPowerAvg: number | null;
  bottleneck: Bottleneck | null;
  /** The frame-rate cap set for the game during the session (older sessions: missing). */
  capFps?: number | null;
}

export interface PerfSession {
  id: string;
  profileId: string;
  game: string;
  exe: string;
  startedAt: number;
  endedAt: number;
  /** Fingerprint of the settings in force (NVIDIA values, CPU priority, power plan, Gaming Boost). */
  setupKey: string;
  /** Short words for those settings, e.g. "Competitive setup, Gaming Boost on". */
  setupLabel: string;
  fpsTracked: boolean;
  summary: PerfSummary;
  timeline: PerfSample[];
}

export interface PerfLive {
  profileId: string;
  game: string;
  startedAt: number;
  fpsTracked: boolean;
  last: PerfSample | null;
}

export interface FpsSetupState {
  /** 'ready' = frame rates are measured; 'needs-signin' = permission granted, takes effect after signing out and in. */
  state: 'ready' | 'off' | 'needs-signin' | 'unsupported';
  detail: string;
}

export interface PerfState {
  live: PerfLive | null;
  sessions: PerfSession[];
  fps: FpsSetupState;
  /** Highest refresh rate of the screens, if known (for "max fps" advice). */
  refreshHz: number | null;
}

// ------------------------------------------------------------- frame times ---

/** Frame-time histogram: 0.1 ms buckets up to 250 ms (fixed memory for hours of play). */
export class FrameHistogram {
  private readonly buckets = new Uint32Array(2501);
  count = 0;
  totalMs = 0;
  add(ms: number): void {
    if (!(ms > 0) || ms > 5000) return;
    this.buckets[Math.min(2500, Math.round(ms * 10))]!++;
    this.count++;
    this.totalMs += ms;
  }
  /** Frame time at a percentile (0-100), e.g. 99 → the 1% slowest frames start here. */
  percentile(p: number): number | null {
    if (!this.count) return null;
    const target = Math.ceil((p / 100) * this.count);
    let seen = 0;
    for (let i = 0; i < this.buckets.length; i++) {
      seen += this.buckets[i]!;
      if (seen >= target) return Math.max(0.1, i / 10);
    }
    return 250;
  }
  /** Average frame time of the slowest pct% of frames (what "1% low" means in most benchmarks). */
  slowestAvg(pct: number): number | null {
    if (!this.count) return null;
    let want = Math.max(1, Math.ceil((pct / 100) * this.count));
    let sum = 0;
    let n = 0;
    for (let i = this.buckets.length - 1; i >= 0 && want > 0; i--) {
      const take = Math.min(this.buckets[i]!, want);
      sum += take * (i / 10);
      n += take;
      want -= take;
    }
    return n ? Math.max(0.1, sum / n) : null;
  }
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const max = (xs: number[]) => (xs.length ? Math.max(...xs) : null);
const nums = (xs: (number | null)[]) => xs.filter((x): x is number => x !== null && Number.isFinite(x));
const r1 = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);

/** What held the frame rate back. */
export function bottleneckOf(s: { fpsAvg: number | null; gpuAvg: number | null; cpuMax: number; capFps: number | null; refreshHz: number | null }): Bottleneck | null {
  if (s.fpsAvg !== null && s.capFps && s.capFps > 0 && s.fpsAvg >= s.capFps * 0.95) return 'capped';
  if (s.gpuAvg === null) return null;
  if (s.gpuAvg >= 93) return 'gpu';
  if (s.gpuAvg < 80) {
    // At the screen's refresh rate with the graphics card not busy: V-Sync or the game's own
    // cap held it there, not the CPU.
    if (s.fpsAvg !== null && s.refreshHz && s.fpsAvg >= s.refreshHz * 0.95 && s.fpsAvg <= s.refreshHz * 1.03) return 'capped';
    return 'cpu';
  }
  return 'balanced';
}

export function summarize(samples: PerfSample[], frames: FrameHistogram | null, seconds: number, capFps: number | null, refreshHz: number | null): PerfSummary {
  const fps = nums(samples.map((s) => s.fps));
  const gpu = nums(samples.map((s) => s.gpu));
  const cpu = samples.map((s) => s.cpu);
  const ft = frames && frames.count ? frames.totalMs / frames.count : null;
  const slow1 = frames ? frames.slowestAvg(1) : null;
  const fpsAvg = ft ? 1000 / ft : avg(fps);
  const summary: PerfSummary = {
    seconds: Math.round(seconds),
    fpsAvg: r1(fpsAvg),
    fps1Low: r1(slow1 ? Math.min(1000 / slow1, fpsAvg ?? Infinity) : null),
    fpsMax: r1(max(fps)),
    frameTimeMs: r1(ft),
    cpuAvg: Math.round(avg(cpu) ?? 0),
    cpuMax: Math.round(max(cpu) ?? 0),
    gpuAvg: gpu.length ? Math.round(avg(gpu)!) : null,
    gpuMax: gpu.length ? Math.round(max(gpu)!) : null,
    gpuTempMax: max(nums(samples.map((s) => s.gpuTemp))),
    cpuTempMax: max(nums(samples.map((s) => s.cpuTemp))),
    gpuClockAvg: (() => {
      const c = nums(samples.map((s) => s.gpuClock));
      return c.length ? Math.round(avg(c)!) : null;
    })(),
    gpuPowerAvg: (() => {
      const c = nums(samples.map((s) => s.gpuPower));
      return c.length ? Math.round(avg(c)!) : null;
    })(),
    bottleneck: null,
  };
  summary.bottleneck = bottleneckOf({ fpsAvg: summary.fpsAvg, gpuAvg: summary.gpuAvg, cpuMax: summary.cpuMax, capFps, refreshHz });
  summary.capFps = capFps && capFps > 0 ? capFps : null;
  return summary;
}

/** Keep a timeline short enough to store and draw (averages neighbouring samples). */
export function downsample(samples: PerfSample[], maxPoints = 240): PerfSample[] {
  if (samples.length <= maxPoints) return samples;
  const per = samples.length / maxPoints;
  const out: PerfSample[] = [];
  for (let i = 0; i < maxPoints; i++) {
    const chunk = samples.slice(Math.floor(i * per), Math.max(Math.floor((i + 1) * per), Math.floor(i * per) + 1));
    const a = (f: (s: PerfSample) => number | null) => {
      const v = nums(chunk.map(f));
      return v.length ? Math.round(avg(v)! * 10) / 10 : null;
    };
    out.push({ t: chunk[0]!.t, fps: a((s) => s.fps), cpu: a((s) => s.cpu) ?? 0, gpu: a((s) => s.gpu), gpuTemp: a((s) => s.gpuTemp), cpuTemp: a((s) => s.cpuTemp), gpuClock: a((s) => s.gpuClock), gpuPower: a((s) => s.gpuPower) });
  }
  return out;
}

/** Plain-words advice from a session. Each tip says what was measured and what to do. */
export function perfTips(s: PerfSummary, ctx: { refreshHz: number | null; capFps: number | null; fpsTracked: boolean }): string[] {
  const tips: string[] = [];
  if (!ctx.fpsTracked) tips.push('Turn on FPS counting to see frame rates, 1% lows and how much each change helps.');
  if (s.bottleneck === 'gpu') {
    tips.push(`Your graphics card was the limit (busy ${s.gpuAvg}% of the time). For more fps, lower the game's resolution scale or use DLSS/FSR Quality, then shadows and effects. "Low latency mode: On" cuts input lag in this case.`);
  } else if (s.bottleneck === 'cpu') {
    tips.push(`Your CPU (or the game engine) was the limit: the graphics card was only ${s.gpuAvg}% busy. Close browsers and launchers, turn on Gaming Boost, and lower CPU-heavy settings like view distance and crowd density. Raising graphics quality is almost free here.`);
  } else if (s.bottleneck === 'capped') {
    tips.push(`${ctx.capFps ? `The frame rate sat at your ${ctx.capFps} fps cap` : 'The frame rate sat at a limit (your screen\'s refresh rate with V-Sync, or the game\'s own cap)'}, so the PC had headroom.${ctx.refreshHz && ctx.capFps && ctx.capFps < ctx.refreshHz - 5 ? ` Your screen does ${Math.round(ctx.refreshHz)} Hz: a cap of ${Math.round(ctx.refreshHz) - 3} fps would use all of it.` : ''}`);
  }
  if (ctx.fpsTracked && s.fpsAvg && s.fps1Low && s.fps1Low < s.fpsAvg * 0.5) {
    tips.push(`Stutter: the slowest 1% of frames ran at ${Math.round(s.fps1Low)} fps against ${Math.round(s.fpsAvg)} on average. Usual causes are shaders compiling (better after a few matches), background apps, or memory running out.`);
  }
  if (ctx.fpsTracked && s.fpsAvg && ctx.refreshHz && !ctx.capFps && s.fpsAvg > ctx.refreshHz * 1.15) {
    tips.push(`You averaged ${Math.round(s.fpsAvg)} fps on a ${Math.round(ctx.refreshHz)} Hz screen. A cap at ${Math.round(ctx.refreshHz) - 3} fps (Graphics → Max frame rate) keeps G-SYNC working and evens out frame times; for the lowest lag in shooters, leave it uncapped.`);
  }
  if (s.gpuTempMax !== null && s.gpuTempMax >= 84) tips.push(`The graphics card reached ${Math.round(s.gpuTempMax)}°C, where it starts slowing itself down. Clean the dust filters, give the case more airflow, or raise the fan curve.`);
  if (s.cpuTempMax !== null && s.cpuTempMax >= 95) tips.push(`The CPU reached ${Math.round(s.cpuTempMax)}°C, its limit. It is losing speed to heat: check the cooler and its fan speed.`);
  return tips;
}

export interface PerfCompare {
  /** Sessions with the current settings vs. the ones before the last change. */
  nowLabel: string;
  beforeLabel: string;
  fpsAvg: { before: number; now: number; pct: number } | null;
  fps1Low: { before: number; now: number; pct: number } | null;
}

/**
 * "Did my change help?": the newest settings vs. the settings used just before, for one game.
 * Only sessions of at least a minute with frame rates count, so a menu check doesn't skew it.
 */
export function compareSetups(sessions: PerfSession[], profileId: string): PerfCompare | null {
  const ok = sessions.filter((s) => s.profileId === profileId && s.fpsTracked && s.summary.fpsAvg !== null && s.summary.seconds >= 60).sort((a, b) => b.startedAt - a.startedAt);
  if (ok.length < 2) return null;
  const nowKey = ok[0]!.setupKey;
  const now = ok.filter((s) => s.setupKey === nowKey);
  const before = ok.find((s) => s.setupKey !== nowKey);
  if (!before) return null;
  const prev = ok.filter((s) => s.setupKey === before.setupKey);
  const weighted = (xs: PerfSession[], f: (s: PerfSummary) => number | null) => {
    let w = 0;
    let t = 0;
    for (const x of xs) {
      const v = f(x.summary);
      if (v === null) continue;
      w += x.summary.seconds;
      t += v * x.summary.seconds;
    }
    return w ? t / w : null;
  };
  const pair = (f: (s: PerfSummary) => number | null) => {
    const a = weighted(prev, f);
    const b = weighted(now, f);
    return a && b ? { before: Math.round(a), now: Math.round(b), pct: Math.round(((b - a) / a) * 100) } : null;
  };
  return { nowLabel: ok[0]!.setupLabel, beforeLabel: before.setupLabel, fpsAvg: pair((s) => s.fpsAvg), fps1Low: pair((s) => s.fps1Low) };
}

// --------------------------------------------------------------- parsing ---

/** One line of `nvidia-smi --query-gpu=utilization.gpu,temperature.gpu,clocks.gr,power.draw --format=csv,noheader,nounits`. */
export function parseNvidiaSmi(line: string): { gpu: number | null; gpuTemp: number | null; gpuClock: number | null; gpuPower: number | null } | null {
  const parts = line.split(',').map((x) => x.trim());
  if (parts.length < 4) return null;
  const n = (s: string | undefined) => {
    const v = Number(s);
    return s && Number.isFinite(v) ? v : null;
  };
  const r = { gpu: n(parts[0]), gpuTemp: n(parts[1]), gpuClock: n(parts[2]), gpuPower: n(parts[3]) };
  return r.gpu === null && r.gpuTemp === null ? null : r;
}

/** PresentMon CSV: finds the frame-time column in the header (2.x "FrameTime", 1.x "MsBetweenPresents"). */
export function presentMonColumns(header: string): { frame: number; app: number } | null {
  const cols = header.split(',').map((c) => c.trim());
  let frame = cols.indexOf('FrameTime');
  if (frame < 0) frame = cols.indexOf('MsBetweenPresents');
  const app = cols.indexOf('Application');
  return frame < 0 ? null : { frame, app };
}

export function presentMonFrame(line: string, cols: { frame: number }): number | null {
  const v = Number(line.split(',')[cols.frame]);
  return Number.isFinite(v) && v > 0 ? v : null;
}
