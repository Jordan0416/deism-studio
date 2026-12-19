/**
 * Crash analyzer (why the PC restarted / blue-screened), NVIDIA per-game and
 * global settings (dry-run driver, no real NVAPI), the notification center,
 * and the new Windows tweaks against the dry-run backend.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AlertCenter, alertId } from '../src/main/alerts';
import { DryRunBackend } from '../src/main/system/backend';
import { CrashService, parseCrashJson, sampleCrashData } from '../src/main/system/crashes';
import { DryRunDrs, GraphicsService, type NvJob, parseJob, runJob } from '../src/main/system/nvidia';
import { SystemService } from '../src/main/system/service';
import { analyzeCrashes, codeHex, crashAlerts, lastAliveFrom6008, moduleHint, parseBugcheckText, stopInfo, type CrashContext, type RawCrashData } from '../src/shared/crash';
import { NV_SETTINGS, nvValueLabel, vCpuPriority, vNvChange } from '../src/shared/nvidia';
import type { AlertDraft, GameProfile } from '../src/shared/types';
import { vAlertId } from '../src/shared/ipc';

const dir = mkdtempSync(path.join(tmpdir(), 'deism-insight-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const NOW = Date.parse('2026-12-07T12:00:00Z');
const intel14: CrashContext = { cpuName: 'Intel(R) Core(TM) i9-14900K', microcode: '129', gpuNames: ['NVIDIA GeForce RTX 4080'], memoryBelowRated: true };
const plain: CrashContext = { cpuName: 'AMD Ryzen 7 7800X3D 8-Core Processor', microcode: null, gpuNames: ['NVIDIA GeForce RTX 4070'], memoryBelowRated: false };

// --------------------------------------------------------------- crashes ---

describe('crash analyzer', () => {
  it('pairs Kernel-Power 41 with 6008 and BugCheck 1001 and names the stop code', () => {
    const r = analyzeCrashes(sampleCrashData(NOW), intel14, NOW, 90, true);
    expect(r.counts).toMatchObject({ bluescreens: 1, suddenRestarts: 2, forcedOff: 0, gpuResets: 1, appCrashes: 2, cleanShutdowns: 24 });
    const bsod = r.events.find((e) => e.kind === 'bluescreen')!;
    expect(bsod.code).toBe('0x000000D1');
    expect(bsod.title).toContain('DRIVER_IRQL_NOT_LESS_OR_EQUAL');
    expect(r.events.filter((e) => e.kind === 'sudden-restart')).toHaveLength(2);
    // Newest first.
    const times = r.events.map((e) => Date.parse(e.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(r.dumps).toEqual({ enabled: true, autoReboot: true });
    expect(r.dryRun).toBe(true);
  });

  it('blames an Intel 13th/14th Gen CPU with old microcode first, with BIOS steps', () => {
    const r = analyzeCrashes(sampleCrashData(NOW), intel14, NOW, 90, false);
    expect(r.verdict.level).toBe('bad');
    expect(r.causes[0]!.cause).toBe('cpu');
    expect(r.causes[0]!.steps.join(' ')).toMatch(/BIOS/);
    expect(r.causes.some((c) => c.cause === 'power')).toBe(true);
    expect(r.causes.some((c) => c.label === 'A driver')).toBe(true); // the 0xD1 blue screen
    expect(r.verdict.title).toBe('Your PC crashed 3 times in 90 days: most likely CPU instability (Intel 13th/14th Gen)');
  });

  it('only sudden restarts: says so plainly', () => {
    const raw = sampleCrashData(NOW);
    raw.events = raw.events.filter((e) => e.id === 41 && e.v[0] === '0' || e.id === 6008);
    const r = analyzeCrashes(raw, plain, NOW, 90, false);
    expect(r.verdict.title).toBe('Your PC restarted without warning 2 times in 90 days');
    expect(r.causes[0]!.cause).toBe('power');
  });

  it('does not blame the CPU on other processors', () => {
    const r = analyzeCrashes(sampleCrashData(NOW), plain, NOW, 90, false);
    expect(r.causes.find((c) => c.cause === 'cpu' && /13th|14th/.test(c.why))).toBeUndefined();
    expect(r.causes.length).toBeGreaterThan(0);
  });

  it('a held power button counts as "turned off", not as a crash', () => {
    const t = new Date(NOW - 86_400_000).toISOString();
    const raw: RawCrashData = {
      events: [{ t, log: 'System', id: 41, p: 'Microsoft-Windows-Kernel-Power', v: ['0', '0', '0', '0', '0', '0', '132000000000000000', '0', '0', 'False', '0', '0', 'False', '0', '0', 'True'], m: '' }],
      cleanShutdowns: 3,
      dumpEnabled: 0,
      autoReboot: 1,
    };
    const r = analyzeCrashes(raw, plain, NOW, 90, false);
    expect(r.counts.forcedOff).toBe(1);
    expect(r.counts.suddenRestarts).toBe(0);
    expect(r.counts.bluescreens).toBe(0);
    expect(r.dumps.enabled).toBe(false);
  });

  it('no records = all good', () => {
    const r = analyzeCrashes({ events: [], cleanShutdowns: 10, dumpEnabled: 7, autoReboot: 1 }, plain, NOW, 90, false);
    expect(r.verdict.level).toBe('ok');
    expect(r.causes).toEqual([]);
    expect(crashAlerts(r, NOW)).toEqual([]);
  });

  it('ignores records older than the window', () => {
    const old = new Date(NOW - 200 * 86_400_000).toISOString();
    const raw: RawCrashData = { events: [{ t: old, log: 'System', id: 41, p: 'Microsoft-Windows-Kernel-Power', v: ['0'], m: '' }], cleanShutdowns: 0, dumpEnabled: null, autoReboot: null };
    expect(analyzeCrashes(raw, plain, NOW, 90, false).counts.suddenRestarts).toBe(0);
  });

  it('helpers: stop codes, bugcheck text, 6008 time, module hints', () => {
    expect(codeHex(0xd1)).toBe('0x000000D1');
    expect(stopInfo(0x124).cause).toBe('cpu');
    expect(stopInfo(0x12345).name).toMatch(/Stop code/);
    expect(parseBugcheckText('0x0000009f (0x0000000000000003, 0x0)')).toBe(0x9f);
    expect(parseBugcheckText('no code')).toBeNull();
    // SYSTEMTIME local (16 bytes) then UTC (16 bytes): 2026-12-05 22:02:00 UTC.
    const st = (y: number, mo: number, d: number, h: number, mi: number) => [y, mo, 6, d, h, mi, 0, 0].flatMap((n) => [n & 255, n >> 8]);
    const bytes = [...st(2026, 12, 5, 23, 2), ...st(2026, 12, 5, 22, 2)].join(' '); // as the read script prints them
    expect(lastAliveFrom6008(bytes)).toBe('2026-12-05T22:02:00.000Z');
    expect(lastAliveFrom6008('zz')).toBeNull();
    expect(moduleHint('nvwgf2umx.dll')).toMatch(/NVIDIA/);
    expect(moduleHint('totally-unknown.dll')).toBeNull();
  });

  it('turns recent crashes into notifications that link to the card', () => {
    const r = analyzeCrashes(sampleCrashData(NOW), intel14, NOW, 90, false);
    const a = crashAlerts(r, NOW);
    expect(a.length).toBeGreaterThan(0);
    expect(a.every((x) => x.id.startsWith('crash:') && x.action?.section === 'sys-crash')).toBe(true);
    expect(a.find((x) => x.id.startsWith('crash:sudden-restart'))!.level).toBe('bad');
    expect(new Set(a.map((x) => x.id)).size).toBe(a.length);
  });

  it('parses what the read script prints, tolerating single values and junk', () => {
    const raw = parseCrashJson(JSON.stringify({ events: { t: '2026-12-01T10:00:00Z', log: 'System', id: 41, p: 'Kernel-Power', v: '0', m: 'x' }, cleanShutdowns: 5, dumpEnabled: 7, autoReboot: 'x' }));
    expect(raw.events).toHaveLength(1);
    expect(raw.events[0]!.v).toEqual(['0']);
    expect(raw.autoReboot).toBeNull();
    expect(parseCrashJson(JSON.stringify({ events: [{ t: 1, log: 'System', id: 41 }, { t: 'x', log: 'Security', id: 1 }] })).events).toEqual([]);
  });

  it('CrashService caches, refreshes, and explains a failed read', async () => {
    let reads = 0;
    const ok = new CrashService({ read: async () => (reads++, sampleCrashData()), context: async () => intel14, dryRun: true });
    await ok.report();
    await ok.report();
    expect(reads).toBe(1);
    await ok.report(true);
    expect(reads).toBe(2);
    const bad = new CrashService({ read: async () => { throw new Error('access denied'); }, context: async () => plain, dryRun: false });
    const r = await bad.report();
    expect(r.verdict.title).toBe('Could not read the crash records');
    expect(r.error).toBe('access denied');
  });
});

// ---------------------------------------------------------------- NVIDIA ---

const profile = (exes: string[], name = 'Test game'): GameProfile => ({
  id: 'p1',
  name,
  exes,
  enabled: true,
  eqPresetId: null,
  rgb: { enabled: false, color: '#5ee1ff' },
  display: { enabled: false, brightness: 0, contrast: 0, gamma: 100, temperature: 0, vibrance: 50, hue: null },
  powerPlan: 'unchanged',
  resolution: { enabled: false, width: 1440, height: 1080, stretch: true },
  steamAppId: null,
});

describe('NVIDIA settings', () => {
  it('validates changes: known keys, listed values, fps range', () => {
    expect(vNvChange({ maxFps: 141, lowLatency: 1, vsync: null })).toEqual({ maxFps: 141, lowLatency: 1, vsync: null });
    expect(vNvChange({ maxFps: 0 })).toEqual({ maxFps: 0 });
    expect(() => vNvChange({ maxFps: 5 })).toThrow(/between 20 and 1000/);
    expect(() => vNvChange({ lowLatency: 2 })).toThrow(/invalid/);
    expect(() => vNvChange({ sharpen: 1 })).toThrow(/Unknown/);
    expect(() => vNvChange([])).toThrow();
    expect(() => vNvChange({ power: 1.5 })).toThrow();
    expect(vNvChange({ textureQuality: 0xfffffff6 })).toEqual({ textureQuality: 0xfffffff6 });
    expect(vCpuPriority('high')).toBe('high');
    expect(() => vCpuPriority('realtime')).toThrow();
    expect(nvValueLabel('maxFps', 0)).toBe('Off');
    expect(nvValueLabel('maxFps', 141)).toBe('141 fps');
    expect(nvValueLabel('vsync', 0x08416747)).toBe('Off');
    expect(nvValueLabel('power', null)).toBe('Not set');
    expect(NV_SETTINGS.map((s) => s.key)).toEqual(['maxFps', 'lowLatency', 'power', 'vsync', 'gsync', 'dlssPreset', 'textureQuality', 'aniso', 'anisoOpt', 'negLod', 'fxaa', 'threaded', 'refresh']);
  });

  it('per-game: uses NVIDIA\'s own profile when it has one, or creates ours; reset removes the value', async () => {
    const drs = new DryRunDrs();
    const g = new GraphicsService(drs, { elevate: async () => { throw new Error('must not elevate in test mode'); } });
    const cs = profile(['cs2.exe'], 'CS2');
    expect((await g.gameView(cs)).nvidia.profileName).toBe('Counter-strike 2');
    const v = await g.applyGame(cs, { maxFps: 237, lowLatency: 1 }, 'high');
    expect(v.nvidia.values.find((x) => x.key === 'maxFps')!.value).toBe(237);
    expect(v.cpuPriority).toBe('high');
    const back = await g.applyGame(cs, { maxFps: null }, null);
    expect(back.nvidia.values.find((x) => x.key === 'maxFps')!.value).toBeNull();
    expect(back.nvidia.values.find((x) => x.key === 'lowLatency')!.value).toBe(1);
    expect(back.cpuPriority).toBeNull();

    const other = profile(['mygame.exe'], 'My Game');
    expect((await g.gameView(other)).nvidia.profileName).toBeNull();
    expect((await g.applyGame(other, { power: 1 }, undefined)).nvidia.profileName).toBe('Deism Studio - My Game');
    expect(drs.applied.map((a) => a.target)).toEqual(['cs2.exe', 'cs2.exe', 'mygame.exe']);
  });

  it('global settings change the base profile; games see them as the global value', async () => {
    const g = new GraphicsService(new DryRunDrs(), { elevate: async () => undefined });
    const s = await g.applyGlobal({ refresh: 1, vsync: 0x08416747 });
    expect(s.global.find((x) => x.key === 'refresh')!.value).toBe(1);
    expect((await g.gameView(profile(['cs2.exe']))).nvidia.global.find((x) => x.key === 'vsync')!.value).toBe(0x08416747);
  });

  it('refuses games without a program name, and explains a missing driver', async () => {
    const g = new GraphicsService(new DryRunDrs({ available: false }), { elevate: async () => undefined });
    await expect(g.applyGame(profile([]), { power: 1 }, undefined)).rejects.toThrow(/program name/);
    expect(g.state()).toMatchObject({ available: false, reason: expect.stringMatching(/No NVIDIA/) });
    await expect(g.applyGlobal({ power: 1 })).rejects.toThrow(/No NVIDIA/);
    const v = await g.gameView(profile(['cs2.exe']));
    expect(v.nvidia.available).toBe(false);
  });

  it('elevated job file: validated, bad program names rejected', async () => {
    const job = parseJob({ nvidia: [{ target: { exes: ['cs2.exe', '..\\evil.exe', 'x'], label: 'CS2<script>' }, change: { power: 1 } }], cpu: [{ exe: 'cs2.exe', priority: 'above' }] });
    expect(job.nvidia[0]!.target).toEqual({ exes: ['cs2.exe'], label: 'CS2script' });
    expect(() => parseJob({ cpu: [{ exe: 'C:\\Windows\\x.exe', priority: 'high' }] })).toThrow(/program name/);
    expect(() => parseJob({ nvidia: [{ target: { exes: null }, change: { maxFps: 3 } }] })).toThrow();
    const drs = new DryRunDrs();
    const cpu: string[] = [];
    expect(await runJob(job as NvJob, drs, async (e, p) => void cpu.push(`${e}=${p}`))).toBe(0);
    expect(cpu).toEqual(['cs2.exe=above']);
  });
});

// --------------------------------------------------------- notifications ---

describe('notification center', () => {
  const draft = (id: string, level: AlertDraft['level'] = 'warn'): AlertDraft => ({ id, level, source: 'system', title: id, detail: '', action: null });

  it('collects from sources, keeps a failing source\'s items, and announces only new ones', async () => {
    const file = path.join(dir, 'alerts.json');
    let fail = false;
    let list = [draft('sys:a'), draft('crash:x', 'bad')];
    const fresh: string[][] = [];
    const changes: number[] = [];
    const c = new AlertCenter(file, {
      sources: [
        { name: 'one', collect: async () => { if (fail) throw new Error('down'); return list; } },
        { name: 'two', collect: async () => [draft('todo:bios', 'info')] },
      ],
      onChange: (s) => changes.push(s.unread),
      onNew: (a) => fresh.push(a.map((x) => x.id)),
    });
    await c.load();
    let s = await c.refresh();
    expect(s.items.map((a) => a.id)).toEqual(['crash:x', 'sys:a', 'todo:bios']); // bad first
    expect(s.unread).toBe(3);
    expect(fresh).toEqual([['sys:a', 'crash:x', 'todo:bios']]);
    fail = true;
    s = await c.refresh();
    expect(s.items).toHaveLength(3);
    expect(fresh).toHaveLength(1); // nothing new
    fail = false;
    list = [draft('sys:a')];
    s = await c.refresh();
    expect(s.items.map((a) => a.id)).toEqual(['sys:a', 'todo:bios']);
    expect(changes.length).toBeGreaterThanOrEqual(3);
  });

  it('read and dismissed survive a restart', async () => {
    const file = path.join(dir, 'alerts2.json');
    const make = () => new AlertCenter(file, { sources: [{ name: 's', collect: async () => [draft('sys:a'), draft('sys:b')] }], onChange: () => undefined });
    const a = make();
    await a.load();
    await a.refresh();
    await a.markRead(['sys:a']);
    await a.dismiss('sys:b');
    const b = make();
    await b.load();
    const s = await b.refresh();
    expect(s.items.map((x) => [x.id, x.read])).toEqual([['sys:a', true]]);
    expect(s.unread).toBe(0);
    expect(JSON.parse(readFileSync(file, 'utf8')).dismissed).toContain('sys:b');
    await b.clearAll();
    expect(b.state().items).toEqual([]);
  });

  it('app errors are grouped, counted, and come back unread when they repeat', async () => {
    const c = new AlertCenter(path.join(dir, 'alerts3.json'), { sources: [], onChange: () => undefined });
    c.pushError('graphics', 'boom');
    c.pushError('graphics', 'boom');
    let s = c.state();
    expect(s.items).toHaveLength(1);
    expect(s.items[0]!.count).toBe(2);
    expect(s.items[0]!.id).toMatch(/^app:[0-9a-f]{12}$/);
    await c.markRead('all');
    expect(c.state().unread).toBe(0);
    c.pushError('graphics', 'boom');
    s = c.state();
    expect(s.unread).toBe(1);
    expect(s.items[0]!.count).toBe(3);
  });

  it('ids are made safe so the screen can send them back', () => {
    expect(alertId('crash:bluescreen:abc def/..')).toBe('crash:bluescreen:abc_def_..');
    expect(alertId('weird prefix!:x')).toBe('misc:x');
    for (const id of [alertId('crash:bluescreen:abc def/..'), alertId('hunt:C:\\Users\\x\\a.exe')]) expect(vAlertId(id)).toBe(id);
    expect(() => vAlertId('../../etc')).toThrow();
  });
});

// ---------------------------------------------------------------- tweaks ---

function service(file: string, backend: DryRunBackend) {
  return new SystemService(backend, file, {
    allow: () => true,
    collectSpecs: async () => { throw new Error('unused'); },
    rgbFactory: () => { throw new Error('no rgb'); },
    processes: async () => [],
    installed: async () => [],
    network: async () => ({ adapters: [], wifi: null, collectedAt: '' }),
    latency: async () => { throw new Error('unused'); },
  });
}

describe('PC tweaks', () => {
  it('lists gaming and Windows groups, with sign-in tweaks marked', async () => {
    const svc = service(path.join(dir, 'tw1.json'), new DryRunBackend(null, {}));
    await svc.load();
    const t = await svc.tweaks();
    expect(t.length).toBeGreaterThanOrEqual(13);
    expect(t.filter((x) => x.group === 'gaming').length).toBeGreaterThan(3);
    expect(t.filter((x) => x.group === 'windows').length).toBeGreaterThan(3);
    expect(t.find((x) => x.id === 'webSearch')!.applies).toBe('signin');
    expect(t.find((x) => x.id === 'gameMode')!.applies).toBe('now');
  });

  it('startup delay: off writes 0, on deletes the value (Windows default)', async () => {
    const b = new DryRunBackend(null, {});
    const svc = service(path.join(dir, 'tw2.json'), b);
    await svc.load();
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Serialize';
    await svc.setTweak('startupDelay', false);
    expect(await b.regGetDword(key, 'StartupDelayInMSec')).toBe(0);
    expect((await svc.tweaks()).find((x) => x.id === 'startupDelay')!.on).toBe(false);
    await svc.setTweak('startupDelay', true);
    expect(await b.regGetDword(key, 'StartupDelayInMSec')).toBeNull();
    expect((await svc.tweaks()).find((x) => x.id === 'startupDelay')!.on).toBe(true);
  });

  it('accessibility shortcuts, tips and ads, file extensions read back after a change', async () => {
    const b = new DryRunBackend(null, {});
    const svc = service(path.join(dir, 'tw3.json'), b);
    await svc.load();
    for (const [id, on] of [['accessibilityKeys', false], ['tipsAds', false], ['fileExtensions', true], ['backgroundApps', false], ['fullscreenOptim', false]] as const) {
      await svc.setTweak(id, on);
      expect((await svc.tweaks()).find((x) => x.id === id)!.on).toBe(on);
    }
    expect(await b.getAccessKeys()).toBe(false);
  });
});
