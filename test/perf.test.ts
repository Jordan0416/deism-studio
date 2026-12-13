/**
 * Game performance: frame-time maths, bottleneck and tips, "did my change help",
 * parsing nvidia-smi / PresentMon output, and the session tracker with fake sources.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FrameHistogram, type PerfSample, type PerfSession, bottleneckOf, compareSetups, downsample, parseNvidiaSmi, perfTips, presentMonColumns, presentMonFrame, summarize } from '../src/shared/perf';
import { type FpsBackend, type FrameSource, PerfTracker } from '../src/main/system/perf';

const tmp = mkdtempSync(path.join(tmpdir(), 'deism-perf-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const sample = (t: number, fps: number | null, gpu: number | null, cpu = 40): PerfSample => ({ t, fps, cpu, gpu, gpuTemp: 70, cpuTemp: 65, gpuClock: 2700, gpuPower: 250 });

describe('frame maths', () => {
  it('average and 1% low come from real frame times', () => {
    const h = new FrameHistogram();
    for (let i = 0; i < 990; i++) h.add(5); // 200 fps
    for (let i = 0; i < 10; i++) h.add(20); // 10 slow frames (50 fps)
    const s = summarize([sample(0, 200, 99), sample(2000, 190, 98)], h, 120, null, 240);
    expect(s.frameTimeMs).toBeCloseTo(5.15, 1);
    expect(s.fpsAvg).toBeCloseTo(194.2, 0);
    expect(s.fps1Low).toBe(50);
    expect(s.fpsMax).toBe(200);
    expect(s.bottleneck).toBe('gpu');
  });

  it('ignores impossible frame times and works without fps', () => {
    const h = new FrameHistogram();
    h.add(-1);
    h.add(0);
    h.add(99999);
    expect(h.count).toBe(0);
    expect(h.slowestAvg(1)).toBeNull();
    h.add(10);
    h.add(30);
    expect(h.slowestAvg(50)).toBe(30);
    expect(h.percentile(50)).toBe(10);
    const s = summarize([sample(0, null, 60), sample(2000, null, 64)], null, 60, null, null);
    expect(s.fpsAvg).toBeNull();
    expect(s.fps1Low).toBeNull();
    expect(s.gpuAvg).toBe(62);
    expect(s.bottleneck).toBe('cpu');
  });

  it('bottlenecks: cap first, then GPU load', () => {
    expect(bottleneckOf({ fpsAvg: 160, gpuAvg: 60, cpuMax: 50, capFps: 162, refreshHz: 165 })).toBe('capped');
    expect(bottleneckOf({ fpsAvg: 160, gpuAvg: 97, cpuMax: 50, capFps: null, refreshHz: 165 })).toBe('gpu');
    expect(bottleneckOf({ fpsAvg: 160, gpuAvg: 85, cpuMax: 50, capFps: null, refreshHz: 165 })).toBe('balanced');
    expect(bottleneckOf({ fpsAvg: null, gpuAvg: null, cpuMax: 50, capFps: null, refreshHz: null })).toBeNull();
    // V-Sync / an in-game cap at the refresh rate, graphics card half busy: capped, not CPU limited.
    expect(bottleneckOf({ fpsAvg: 143.8, gpuAvg: 50, cpuMax: 40, capFps: null, refreshHz: 144 })).toBe('capped');
    expect(bottleneckOf({ fpsAvg: 90, gpuAvg: 50, cpuMax: 95, capFps: null, refreshHz: 144 })).toBe('cpu');
  });

  it('a capped tip without a known cap says what the limit likely was', () => {
    const s = summarize([{ t: 0, fps: 144, cpu: 30, gpu: 50, gpuTemp: null, cpuTemp: null, gpuClock: null, gpuPower: null }], null, 60, null, 144);
    expect(s.bottleneck).toBe('capped');
    expect(s.capFps).toBeNull();
    const tip = perfTips(s, { refreshHz: 144, capFps: s.capFps ?? null, fpsTracked: true }).join(' ');
    expect(tip).toContain('refresh rate with V-Sync');
    expect(tip).not.toContain('null');
  });

  it('downsampling keeps the shape and the length bound', () => {
    const xs = Array.from({ length: 1000 }, (_, i) => sample(i * 1000, i % 2 ? 100 : 200, 90));
    const d = downsample(xs, 100);
    expect(d).toHaveLength(100);
    expect(d[0]!.fps).toBe(150);
    expect(downsample(xs.slice(0, 10), 100)).toHaveLength(10);
  });
});

describe('tips', () => {
  const base = summarize([sample(0, 300, 70), sample(2000, 300, 72)], null, 600, null, 144);
  it('says what was measured and what to do', () => {
    const t = perfTips({ ...base, fps1Low: 90, gpuTempMax: 88 }, { refreshHz: 144, capFps: null, fpsTracked: true });
    expect(t.join(' ')).toMatch(/CPU \(or the game engine\) was the limit/);
    expect(t.join(' ')).toMatch(/Stutter/);
    expect(t.join(' ')).toMatch(/cap at 141 fps/);
    expect(t.join(' ')).toMatch(/88°C/);
  });
  it('asks for FPS counting when frames were not measured', () => {
    expect(perfTips(base, { refreshHz: null, capFps: null, fpsTracked: false })[0]).toMatch(/Turn on FPS counting/);
  });
});

describe('did my change help', () => {
  const sess = (id: string, key: string, start: number, fps: number, low: number, seconds = 600): PerfSession => ({
    id, profileId: 'game:aaaaaaaa', game: 'CS2', exe: 'cs2.exe', startedAt: start, endedAt: start + seconds * 1000, setupKey: key, setupLabel: key, fpsTracked: true,
    summary: { ...summarize([sample(0, fps, 90)], null, seconds, null, null), fpsAvg: fps, fps1Low: low }, timeline: [],
  });
  it('compares the newest settings with the ones before, weighted by play time', () => {
    const c = compareSetups([sess('a', 'new', 400, 220, 150), sess('b', 'new', 300, 200, 140, 1200), sess('c', 'old', 200, 180, 100), sess('d', 'older', 100, 100, 50)], 'game:aaaaaaaa');
    expect(c?.fpsAvg).toEqual({ before: 180, now: 207, pct: 15 });
    expect(c?.fps1Low?.before).toBe(100);
    expect(c?.beforeLabel).toBe('old');
  });
  it('needs two different setups with real play', () => {
    expect(compareSetups([sess('a', 'new', 400, 220, 150), sess('b', 'new', 300, 200, 140)], 'game:aaaaaaaa')).toBeNull();
    expect(compareSetups([sess('a', 'new', 400, 220, 150), sess('c', 'old', 200, 180, 100, 30)], 'game:aaaaaaaa')).toBeNull();
  });
});

describe('parsing', () => {
  it('nvidia-smi', () => {
    expect(parseNvidiaSmi('93, 73, 2715, 292.01')).toEqual({ gpu: 93, gpuTemp: 73, gpuClock: 2715, gpuPower: 292.01 });
    expect(parseNvidiaSmi('[N/A], 40, 210, [N/A]')).toEqual({ gpu: null, gpuTemp: 40, gpuClock: 210, gpuPower: null });
    expect(parseNvidiaSmi('garbage')).toBeNull();
  });
  it('PresentMon 2.x and 1.x columns', () => {
    const c2 = presentMonColumns('Application,ProcessID,SwapChainAddress,PresentRuntime,SyncInterval,PresentFlags,AllowsTearing,PresentMode,FrameType,CPUStartTime,FrameTime,CPUBusy')!;
    expect(presentMonFrame('cs2.exe,1,0x1,DXGI,0,0,1,Hardware: Independent Flip,Application,1.0,6.944,3.1', c2)).toBeCloseTo(6.944);
    const c1 = presentMonColumns('Application,ProcessID,MsBetweenPresents')!;
    expect(presentMonFrame('x.exe,1,16.7', c1)).toBeCloseTo(16.7);
    expect(presentMonColumns('a,b,c')).toBeNull();
    expect(presentMonFrame('x.exe,1,NA', c1)).toBeNull();
  });
});

describe('session tracker', () => {
  it('records a session while the game runs, with fps from frame times, and saves it', async () => {
    let playing = true;
    let onFrame: ((ms: number) => void) | null = null;
    const frames: FrameSource = { start: (_e, f) => ((onFrame = f), { stop: () => (onFrame = null) }) };
    const fps: FpsBackend = { state: async () => ({ state: 'ready', detail: '' }), enable: async () => ({ state: 'ready', detail: '' }), frames: () => frames };
    let changes = 0;
    const file = path.join(tmp, 'perf.json');
    const t = new PerfTracker({
      current: () => (playing ? { profileId: 'game:aaaaaaaa', game: 'CS2', exe: 'cs2.exe' } : null),
      gpu: async () => ({ gpu: 98, gpuTemp: 71, gpuClock: 2700, gpuPower: 300 }),
      cpuTemp: () => 66,
      setup: async () => ({ key: 'k1', label: 'Competitive', capFps: null }),
      refreshHz: async () => 240,
      fps,
      file,
      onChange: () => changes++,
      minSeconds: 0,
    });
    await t.load();
    await t.tick(); // starts
    expect(t.state().live?.game).toBe('CS2');
    for (let i = 0; i < 3; i++) {
      for (let f = 0; f < 200; f++) onFrame!(4); // 250 fps
      await new Promise((r) => setTimeout(r, 30));
      await t.tick();
    }
    playing = false;
    await t.tick(); // ends
    const s = t.state();
    expect(s.live).toBeNull();
    expect(s.sessions).toHaveLength(1);
    expect(s.sessions[0]!.fpsTracked).toBe(true);
    expect(s.sessions[0]!.summary.fpsAvg).toBe(250);
    expect(s.sessions[0]!.summary.gpuAvg).toBe(98);
    expect(s.sessions[0]!.summary.bottleneck).toBe('gpu');
    expect(changes).toBeGreaterThan(2);
    // kept on disk
    const again = new PerfTracker({ ...{ current: () => null, gpu: async () => null, cpuTemp: () => null, setup: async () => ({ key: '', label: '', capFps: null }), refreshHz: async () => null, fps, file, onChange: () => undefined } });
    await again.load();
    expect(again.state().sessions[0]!.setupLabel).toBe('Competitive');
    expect((await again.remove(s.sessions[0]!.id)).sessions).toHaveLength(0);
  });
});