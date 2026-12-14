/**
 * Game performance tracking. While a profiled game runs, every 2 seconds:
 *  - frame rate from Intel PresentMon (real frame times, if FPS counting is on),
 *  - CPU use (Windows' own counters via Node), GPU use / temperature / clock / power
 *    (nvidia-smi, part of the NVIDIA driver), CPU temperature (from the fan helper).
 * When the game closes the session is summarised (average fps, 1% lows, what limited
 * it, tips) and kept, so sessions with different settings can be compared.
 *
 * FPS counting: PresentMon (Intel, MIT licence) is downloaded from its GitHub release
 * and checked against a pinned SHA-256. Reading frame times needs Windows' "Performance
 * Log Users" group; turning it on adds this account to that group with one
 * administrator prompt (takes effect at the next sign-in). Nothing else is changed.
 * Test mode uses made-up frames and GPU numbers and never downloads or elevates.
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { type FpsSetupState, FrameHistogram, type PerfLive, type PerfSample, type PerfSession, type PerfState, downsample, parseNvidiaSmi, presentMonColumns, presentMonFrame, summarize } from '../../shared/perf';

export const PRESENTMON_PINNED = {
  version: '2.6.1',
  url: 'https://github.com/GameTechDev/PresentMon/releases/download/v2.6.1/PresentMon-2.6.1-x64.exe',
  file: 'PresentMon-2.6.1-x64.exe',
  sha256: '809c339627136cb618b1c702a330045614d90bed42a9a4c74f0d817d8142845a',
};
/** Windows' "Performance Log Users" group (same SID in every language). */
const PERF_LOG_USERS = 'S-1-5-32-559';
const TICK_MS = 2000;
const MIN_SESSION_S = 20;
const KEEP_SESSIONS = 200;

export interface GpuReading {
  gpu: number | null;
  gpuTemp: number | null;
  gpuClock: number | null;
  gpuPower: number | null;
}

/** Streams frame times (ms) for one program until stopped. */
export interface FrameSource {
  start(exe: string, onFrame: (ms: number) => void, onEnd: (error: string | null) => void): { stop(): void };
}

export interface FpsBackend {
  state(): Promise<FpsSetupState>;
  enable(): Promise<FpsSetupState>;
  frames(): FrameSource | null;
}

export interface PerfDeps {
  /** The game being played right now (a profile switched on by its program), or null. */
  current(): { profileId: string; game: string; exe: string } | null;
  gpu(): Promise<GpuReading | null>;
  cpuTemp(): number | null;
  /** Settings in force for the game: fingerprint, short words, and its frame cap (null = none). */
  setup(profileId: string): Promise<{ key: string; label: string; capFps: number | null }>;
  refreshHz(): Promise<number | null>;
  fps: FpsBackend;
  file: string;
  onChange(): void;
  tickMs?: number;
  /** Shorter sessions are dropped (a quick launch and quit). */
  minSeconds?: number;
}

// --------------------------------------------------------------- sources ---

/** GPU numbers from nvidia-smi (comes with the NVIDIA driver; no admin rights needed). */
export function nvidiaSmiGpu(): Promise<GpuReading | null> {
  return new Promise((resolve) => {
    execFile('nvidia-smi.exe', ['--query-gpu=utilization.gpu,temperature.gpu,clocks.gr,power.draw', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 4000 }, (err, out) => {
      if (err) return resolve(null);
      resolve(parseNvidiaSmi(String(out).split(/\r?\n/)[0] ?? ''));
    });
  });
}

/** CPU use across all cores since the previous call. */
export function cpuMeter(): () => number {
  let prev = os.cpus().map((c) => ({ ...c.times }));
  return () => {
    const now = os.cpus().map((c) => ({ ...c.times }));
    let idle = 0;
    let total = 0;
    now.forEach((t, i) => {
      const p = prev[i] ?? t;
      const d = (k: keyof typeof t) => t[k] - p[k];
      idle += d('idle');
      total += d('idle') + d('user') + d('sys') + d('nice') + d('irq');
    });
    prev = now;
    return total > 0 ? Math.round((1 - idle / total) * 1000) / 10 : 0;
  };
}

class PresentMonFrames implements FrameSource {
  constructor(private readonly exe: string) {}
  start(target: string, onFrame: (ms: number) => void, onEnd: (error: string | null) => void): { stop(): void } {
    let p: ChildProcess | null = null;
    let cols: ReturnType<typeof presentMonColumns> = null;
    let buf = '';
    let err = '';
    let ended = false;
    const end = (e: string | null) => {
      if (ended) return;
      ended = true;
      onEnd(e);
    };
    try {
      p = spawn(this.exe, ['--process_name', target, '--output_stdout', '--no_console_stats', '--session_name', 'DeismStudioFps', '--stop_existing_session', '--terminate_on_proc_exit', '--v2_metrics', '--no_track_input'], { windowsHide: true });
    } catch (e) {
      end((e as Error).message);
      return { stop: () => undefined };
    }
    p.stdout?.setEncoding('utf8');
    p.stdout?.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        if (!cols) {
          cols = presentMonColumns(line);
          continue;
        }
        const ms = presentMonFrame(line, cols);
        if (ms !== null) onFrame(ms);
      }
      if (buf.length > 100_000) buf = '';
    });
    p.stderr?.setEncoding('utf8');
    p.stderr?.on('data', (d: string) => (err = (err + d).slice(-2000)));
    p.on('error', (e) => end(e.message));
    p.on('exit', (code) => end(code ? (/access|denied|privilege|elevat/i.test(err) ? 'needs-permission' : err.trim().split(/\r?\n/).pop() || `PresentMon exited (${code})`) : null));
    return {
      stop: () => {
        try {
          p?.kill();
        } catch {
          /* already gone */
        }
      },
    };
  }
}

/** Real FPS counting with PresentMon. */
export class PresentMonFps implements FpsBackend {
  private granted = false;
  constructor(
    private readonly dir: string,
    private readonly elevate: (script: string) => Promise<unknown>,
    private readonly fetcher: (url: string) => Promise<{ ok: boolean; arrayBuffer(): Promise<ArrayBuffer> }> = (u) => fetch(u, { signal: AbortSignal.timeout(60_000) }),
  ) {}

  private get exe(): string {
    return path.join(this.dir, PRESENTMON_PINNED.file);
  }

  private async exeOk(): Promise<boolean> {
    try {
      const b = await fs.readFile(this.exe);
      return createHash('sha256').update(b).digest('hex') === PRESENTMON_PINNED.sha256;
    } catch {
      return false;
    }
  }

  /** Is this sign-in already in Performance Log Users (or elevated)? */
  private inGroup(): Promise<boolean> {
    return new Promise((resolve) => {
      execFile('whoami.exe', ['/groups', '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 5000 }, (err, out) => {
        if (err) return resolve(false);
        const lines = String(out).split(/\r?\n/);
        resolve(lines.some((l) => (l.includes(PERF_LOG_USERS) || l.includes('S-1-16-12288')) && !/deny only/i.test(l)));
      });
    });
  }

  async state(): Promise<FpsSetupState> {
    const have = await this.exeOk();
    const group = await this.inGroup();
    if (have && group) return { state: 'ready', detail: `Frame rates are measured with Intel PresentMon ${PRESENTMON_PINNED.version}.` };
    const marker = await fs.stat(path.join(this.dir, 'fps-granted')).then(() => true, () => false);
    if (have && (this.granted || marker)) return { state: 'needs-signin', detail: 'Permission is set. Sign out of Windows and back in once (or restart), then frame rates are measured.' };
    return { state: 'off', detail: 'Measures real frame rates and 1% lows while you play. Needs one administrator prompt.' };
  }

  async enable(): Promise<FpsSetupState> {
    await fs.mkdir(this.dir, { recursive: true });
    if (!(await this.exeOk())) {
      const r = await this.fetcher(PRESENTMON_PINNED.url);
      if (!r.ok) throw new Error('PresentMon could not be downloaded. Check the internet connection and try again.');
      const b = Buffer.from(await r.arrayBuffer());
      if (createHash('sha256').update(b).digest('hex') !== PRESENTMON_PINNED.sha256) throw new Error('The PresentMon download did not match its known fingerprint, so it was not used.');
      await fs.writeFile(this.exe, b);
    }
    if (!(await this.inGroup())) {
      const user = `${process.env.USERDOMAIN ?? os.hostname()}\\${os.userInfo().username}`;
      if (/['"`$\r\n]/.test(user)) throw new Error('This Windows account name is not supported for FPS counting.');
      await this.elevate(
        [
          "$ErrorActionPreference = 'Stop'",
          '$res = Join-Path $PSScriptRoot "result.json"',
          'try {',
          `  $g = Get-LocalGroup -SID '${PERF_LOG_USERS}'`,
          `  $m = Get-LocalGroupMember -Group $g | Where-Object { $_.Name -eq '${user}' }`,
          `  if (-not $m) { Add-LocalGroupMember -Group $g -Member '${user}' }`,
          '  @{ ok = $true } | ConvertTo-Json | Set-Content -Path $res -Encoding UTF8',
          '} catch { @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json | Set-Content -Path $res -Encoding UTF8 }',
        ].join('\r\n'),
      );
      this.granted = true;
      await fs.writeFile(path.join(this.dir, 'fps-granted'), new Date().toISOString());
    }
    return this.state();
  }

  frames(): FrameSource | null {
    return new PresentMonFrames(this.exe);
  }
}

/** Test mode: a steady ~150 fps with small dips, no download, no prompt. */
export class DryRunFps implements FpsBackend {
  private on = true;
  async state(): Promise<FpsSetupState> {
    return this.on ? { state: 'ready', detail: 'Test mode: frame rates are simulated.' } : { state: 'off', detail: 'Test mode.' };
  }
  async enable(): Promise<FpsSetupState> {
    this.on = true;
    return this.state();
  }
  frames(): FrameSource {
    return {
      start: (_exe, onFrame) => {
        let n = 0;
        const t = setInterval(() => {
          for (let i = 0; i < 30; i++) onFrame(++n % 97 === 0 ? 14 : 6.4 + Math.random() * 0.6);
        }, 200);
        t.unref?.();
        return { stop: () => clearInterval(t) };
      },
    };
  }
}

export async function dryRunGpu(): Promise<GpuReading> {
  return { gpu: 96 + Math.random() * 3, gpuTemp: 66 + Math.random() * 4, gpuClock: 2700, gpuPower: 280 };
}

// --------------------------------------------------------------- tracker ---

interface Running {
  id: string;
  profileId: string;
  game: string;
  exe: string;
  startedAt: number;
  setup: { key: string; label: string; capFps: number | null };
  samples: PerfSample[];
  hist: FrameHistogram;
  windowFrames: number;
  windowStart: number;
  fpsTracked: boolean;
  frames: { stop(): void } | null;
}

export class PerfTracker {
  private sessions: PerfSession[] = [];
  private run: Running | null = null;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private ending: Promise<void> | null = null;
  /** Goes up whenever the session list changes (so live ticks needn't resend it). */
  rev = 0;
  private readonly cpu = cpuMeter();
  private fpsState: FpsSetupState = { state: 'off', detail: '' };
  private refresh: number | null = null;

  constructor(private readonly d: PerfDeps) {}

  async load(): Promise<void> {
    try {
      const j = JSON.parse(await fs.readFile(this.d.file, 'utf8')) as { sessions?: unknown };
      if (Array.isArray(j.sessions)) this.sessions = (j.sessions as PerfSession[]).filter((s) => s && typeof s.id === 'string' && s.summary).slice(0, KEEP_SESSIONS);
      this.rev++;
    } catch {
      /* first run */
    }
    this.fpsState = await this.d.fps.state().catch(() => this.fpsState);
    // The refresh rate needs a hardware scan (seconds): fill it in later, never hold up opening the app.
    void this.d.refreshHz().then(
      (hz) => {
        if (hz === this.refresh) return;
        this.refresh = hz;
        this.d.onChange();
      },
      () => undefined,
    );
  }

  start(): void {
    this.stop();
    this.timer = setInterval(() => void this.tick(), this.d.tickMs ?? TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  state(): PerfState {
    const r = this.run;
    const live: PerfLive | null = r ? { profileId: r.profileId, game: r.game, startedAt: r.startedAt, fpsTracked: r.fpsTracked, last: r.samples[r.samples.length - 1] ?? null } : null;
    return { live, sessions: this.sessions, fps: this.fpsState, refreshHz: this.refresh };
  }

  async enableFps(): Promise<PerfState> {
    this.fpsState = await this.d.fps.enable();
    this.d.onChange();
    return this.state();
  }

  async refreshFps(): Promise<PerfState> {
    this.fpsState = await this.d.fps.state().catch(() => this.fpsState);
    return this.state();
  }

  async remove(id: string | 'all', profileId?: string): Promise<PerfState> {
    this.sessions = id === 'all' ? this.sessions.filter((s) => profileId !== undefined && s.profileId !== profileId) : this.sessions.filter((s) => s.id !== id);
    this.rev++;
    await this.save();
    return this.state();
  }

  /** One sampling tick (public for tests). */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const cur = this.d.current();
      if (this.run && (!cur || cur.profileId !== this.run.profileId)) await this.finish();
      if (cur && !this.run) await this.begin(cur);
      const cpu = this.cpu();
      const r = this.run;
      if (!r) return;
      const gpu = await this.d.gpu().catch(() => null);
      const now = Date.now();
      const secs = (now - r.windowStart) / 1000;
      const fps = r.fpsTracked && secs > 0.5 ? Math.round((r.windowFrames / secs) * 10) / 10 : null;
      r.windowFrames = 0;
      r.windowStart = now;
      r.samples.push({ t: now - r.startedAt, fps: fps && fps > 0 ? fps : null, cpu, gpu: gpu?.gpu ?? null, gpuTemp: gpu?.gpuTemp ?? null, cpuTemp: this.d.cpuTemp(), gpuClock: gpu?.gpuClock ?? null, gpuPower: gpu?.gpuPower ?? null });
      if (r.samples.length > 21_600) r.samples = downsample(r.samples, 10_800); // 12 h of play stays bounded
      this.d.onChange();
    } finally {
      this.busy = false;
    }
  }

  private async begin(cur: { profileId: string; game: string; exe: string }): Promise<void> {
    const setup = await this.d.setup(cur.profileId).catch(() => ({ key: 'unknown', label: 'Unknown settings', capFps: null }));
    this.fpsState = await this.d.fps.state().catch(() => this.fpsState);
    const now = Date.now();
    const r: Running = { id: randomBytes(6).toString('hex'), profileId: cur.profileId, game: cur.game, exe: cur.exe, startedAt: now, setup, samples: [], hist: new FrameHistogram(), windowFrames: 0, windowStart: now, fpsTracked: false, frames: null };
    const src = this.fpsState.state === 'ready' ? this.d.fps.frames() : null;
    if (src) {
      r.fpsTracked = true;
      r.frames = src.start(cur.exe, (ms) => {
        r.hist.add(ms);
        r.windowFrames++;
      }, (error) => {
        if (error && r.hist.count === 0) {
          r.fpsTracked = false;
          if (error === 'needs-permission') this.fpsState = { state: 'needs-signin', detail: 'Windows did not allow reading frame times yet. Sign out and back in once, then it works.' };
        }
      });
    }
    this.run = r;
    this.d.onChange();
  }

  private async finish(): Promise<void> {
    const r = this.run;
    if (!r) return;
    this.run = null;
    r.frames?.stop();
    const seconds = (Date.now() - r.startedAt) / 1000;
    if (seconds >= (this.d.minSeconds ?? MIN_SESSION_S) && r.samples.length >= 3) {
      const fpsTracked = r.fpsTracked && r.hist.count > 0;
      const session: PerfSession = {
        id: r.id,
        profileId: r.profileId,
        game: r.game,
        exe: r.exe,
        startedAt: r.startedAt,
        endedAt: Date.now(),
        setupKey: r.setup.key,
        setupLabel: r.setup.label,
        fpsTracked,
        summary: summarize(r.samples, fpsTracked ? r.hist : null, seconds, r.setup.capFps, this.refresh),
        timeline: downsample(r.samples),
      };
      this.sessions = [session, ...this.sessions].slice(0, KEEP_SESSIONS);
      this.rev++;
      await this.save();
    }
    this.d.onChange();
  }

  /** Ends a session now (app closing): stops sampling so no new session starts, and waits
   *  for the save, even when asked twice (before-quit and will-quit). */
  flush(): Promise<void> {
    this.stop();
    this.ending ??= (async () => {
      while (this.busy) await new Promise((r) => setTimeout(r, 20));
      await this.finish();
    })();
    return this.ending;
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.d.file), { recursive: true });
    const tmp = `${this.d.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ v: 1, sessions: this.sessions }));
    await fs.rename(tmp, this.d.file);
  }
}

/** Fingerprint of the settings that affect performance. */
export function setupFingerprint(parts: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12);
}
