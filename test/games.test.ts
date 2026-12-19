import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type EqCurve, cloneCurve, flatCurve } from '../src/shared/eq';
import { DEFAULT_RESOLUTION, aspectLabel, isIdentityRamp, parseGameProfile, parseResolution, screenModeList } from '../src/shared/system';
import { GameManager } from '../src/main/games/manager';
import { DryRunBackend, POWER_BALANCED, POWER_HIGH } from '../src/main/system/backend';
import { SystemService } from '../src/main/system/service';
import { Store } from '../src/main/store';

let dir: string;
let running: string[];
let store: Store;
let backend: DryRunBackend;
let svc: SystemService;
let eq: { curve: EqCurve; activePresetId: string | null; applied: string[] };
let mgr: GameManager;
/** What a 1080p 240 Hz screen offers (some modes twice, as drivers list them). */
const MODES = [
  { width: 1920, height: 1080, hz: 60 },
  { width: 1920, height: 1080, hz: 240 },
  { width: 1440, height: 1080, hz: 144 },
  { width: 1440, height: 1080, hz: 240 },
  { width: 1280, height: 960, hz: 240 },
  { width: 640, height: 400, hz: 60 },
];

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'deism-games-'));
  running = ['explorer.exe'];
  store = new Store(dir);
  await store.load();
  backend = new DryRunBackend(null, { displays: [{ device: 'D1', name: 'Display 1', primary: true, width: 1920, height: 1080, refreshHz: 240, maxRefreshHz: 240 }], vibrance: [{ cur: 0, max: 63 }], hue: [0], modes: MODES });
  svc = new SystemService(backend, path.join(dir, 's.json'), {
    allow: () => store.get().settings.allowSystemChanges,
    collectSpecs: async () => { throw new Error('unused'); },
    rgbFactory: () => { throw new Error('unused'); },
    processes: async () => running,
    installed: async () => [],
    network: async () => ({ adapters: [], wifi: null, collectedAt: '' }),
    latency: async () => { throw new Error('unused'); },
  });
  eq = { curve: flatCurve(), activePresetId: 'builtin:flat', applied: [] };
  mgr = new GameManager(
    store,
    {
      eqState: () => ({ curve: cloneCurve(eq.curve), activePresetId: eq.activePresetId }),
      applyPreset: async (id) => { eq.applied.push(id); eq.activePresetId = id; },
      restoreEq: async (c, id) => { eq.curve = c; eq.activePresetId = id; },
    },
    svc,
    { processes: async () => running, detect: async () => [], onChange: () => undefined },
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const profile = {
  name: 'Valorant',
  exes: ['VALORANT-Win64-Shipping.exe'],
  eqPresetId: 'builtin:footstep',
  rgb: { enabled: false, color: '#ff0000' },
  display: { enabled: true, brightness: 0, contrast: 10, gamma: 100, temperature: 0, vibrance: 80 },
  powerPlan: 'high',
};

describe('game profiles', () => {
  it('applies a profile when its game starts and restores everything when it closes', async () => {
    await store.update((d) => (d.settings.allowSystemChanges = true));
    await mgr.save(profile);
    await mgr.poll();
    expect(mgr.snapshot().activeProfileId).toBeNull();

    running.push('VALORANT-Win64-Shipping.exe');
    await mgr.poll();
    const snap = mgr.snapshot();
    expect(snap.activeProfileId).toMatch(/^game:/);
    expect(snap.runningGame).toBe('VALORANT-Win64-Shipping.exe');
    expect(eq.activePresetId).toBe('builtin:footstep');
    expect(backend.writes).toContain(`power ${POWER_HIGH}`);
    expect(backend.getVibrance()![0]!.cur).toBe(38);
    expect(isIdentityRamp(backend.getRamp('D1')!)).toBe(false);

    running.pop();
    await mgr.poll();
    expect(mgr.snapshot().activeProfileId).toBeNull();
    expect(eq.activePresetId).toBe('builtin:flat');
    expect((await backend.powerPlans()).find((p) => p.active)!.guid).toBe(POWER_BALANCED);
    expect(isIdentityRamp(backend.getRamp('D1')!)).toBe(true);
    expect(backend.getVibrance()![0]!.cur).toBe(0);
  });

  it('NVIDIA colour (vibrance and hue) is applied when the game starts and put back when it closes', async () => {
    await store.update((d) => (d.settings.allowSystemChanges = true));
    await mgr.save({ ...profile, display: { enabled: true, brightness: 5, contrast: 0, gamma: 100, temperature: 0, vibrance: 100, hue: 20 } });
    running.push('VALORANT-Win64-Shipping.exe');
    await mgr.poll();
    expect(backend.getVibrance()![0]!.cur).toBe(63);
    expect(backend.getHue()).toEqual([20]);
    running.pop();
    await mgr.poll();
    expect(backend.getVibrance()![0]!.cur).toBe(0);
    expect(backend.getHue()).toEqual([0]);
    expect(isIdentityRamp(backend.getRamp('D1')!)).toBe(true);
  });

  it('older profiles without a hue leave the hue alone', async () => {
    await store.update((d) => (d.settings.allowSystemChanges = true));
    const saved = await mgr.save(profile); // no hue field, as saved by 0.1.9
    expect(saved.display.hue).toBeNull();
    running.push('VALORANT-Win64-Shipping.exe');
    await mgr.poll();
    expect(backend.writes.some((w) => w.startsWith('hue 0'))).toBe(true); // re-sent the original, not changed
    expect(backend.getHue()).toEqual([0]);
  });

  it('only switches EQ when system changes are not allowed', async () => {
    await mgr.save(profile);
    running.push('valorant-win64-shipping.exe'); // case-insensitive match
    await mgr.poll();
    expect(eq.activePresetId).toBe('builtin:footstep');
    expect(backend.writes).toEqual([]);
    expect(mgr.takeNotice()?.message).toContain('skipped');
  });

  it('respects auto-switch off, disabled profiles, and manual test/stop', async () => {
    const saved = await mgr.save({ ...profile, enabled: false });
    running.push('VALORANT-Win64-Shipping.exe');
    await mgr.poll();
    expect(mgr.snapshot().activeProfileId).toBeNull();
    await mgr.test(saved.id);
    expect(mgr.snapshot()).toMatchObject({ activeProfileId: saved.id, activeReason: 'manual' });
    await mgr.poll(); // manual test is not overridden by the watcher
    expect(mgr.snapshot().activeReason).toBe('manual');
    await mgr.stop();
    expect(eq.activePresetId).toBe('builtin:flat');
    await store.update((d) => (d.settings.autoProfiles = false));
    await mgr.save({ ...saved, enabled: true });
    await mgr.poll();
    expect(mgr.snapshot().activeProfileId).toBeNull();
  });

  it('persists profiles and deletes them', async () => {
    const p = await mgr.save(profile);
    const reloaded = new Store(dir);
    await reloaded.load();
    expect(reloaded.get().gameProfiles.map((x) => x.name)).toEqual(['Valorant']);
    await mgr.remove(p.id);
    expect(store.get().gameProfiles).toEqual([]);
  });
});

describe('resolution while playing (stretched)', () => {
  const stretched = { ...profile, display: { enabled: false, brightness: 0, contrast: 0, gamma: 100, temperature: 0, vibrance: null }, resolution: { enabled: true, width: 1440, height: 1080, stretch: true } };

  it('switches the main screen when the game starts, at its highest refresh rate, and back when it closes', async () => {
    await store.update((d) => (d.settings.allowSystemChanges = true));
    await mgr.save(stretched);
    running.push('VALORANT-Win64-Shipping.exe');
    await mgr.poll();
    expect(backend.screen.get('D1')).toEqual({ width: 1440, height: 1080, hz: 240, stretch: true });
    expect(mgr.takeNotice()?.level).toBe('info');
    running.pop();
    await mgr.poll();
    expect(backend.screen.size).toBe(0);
    expect(backend.writes.at(-1)).toBe('screen D1 reset');
  });

  it('changes the resolution before the colour, and puts it back before the colour', async () => {
    await store.update((d) => (d.settings.allowSystemChanges = true));
    await mgr.save({ ...stretched, display: { enabled: true, brightness: 0, contrast: 10, gamma: 100, temperature: 0, vibrance: null } });
    running.push('VALORANT-Win64-Shipping.exe');
    await mgr.poll();
    const on = backend.writes.findIndex((w) => w.startsWith('screen D1 1440x1080'));
    expect(on).toBeGreaterThanOrEqual(0);
    expect(backend.writes.findIndex((w) => w === 'ramp D1')).toBeGreaterThan(on);
    const before = backend.writes.length;
    running.pop();
    await mgr.poll();
    const after = backend.writes.slice(before);
    expect(after.indexOf('screen D1 reset')).toBeGreaterThanOrEqual(0);
    expect(after.indexOf('ramp D1')).toBeGreaterThan(after.indexOf('screen D1 reset'));
  });

  it('re-applies the saved screen colour after the change when the profile sets no colour', async () => {
    await store.update((d) => (d.settings.allowSystemChanges = true));
    svc.applyColor({ brightness: 0, contrast: 20, gamma: 100, temperature: 0, vibrance: null, hue: null }, true);
    await mgr.save(stretched);
    const before = backend.writes.length;
    running.push('VALORANT-Win64-Shipping.exe');
    await mgr.poll();
    const w = backend.writes.slice(before);
    expect(w.indexOf('ramp D1')).toBeGreaterThan(w.findIndex((x) => x.startsWith('screen D1 1440x1080')));
  });

  it('a resolution the screen does not offer is skipped with a note; the rest of the profile still applies', async () => {
    await store.update((d) => (d.settings.allowSystemChanges = true));
    await mgr.save({ ...stretched, resolution: { enabled: true, width: 1280, height: 1024, stretch: true } });
    running.push('VALORANT-Win64-Shipping.exe');
    await mgr.poll();
    expect(backend.screen.size).toBe(0);
    expect(backend.writes.some((w) => w.startsWith('screen'))).toBe(false);
    expect(eq.activePresetId).toBe('builtin:footstep');
    const n = mgr.takeNotice()!;
    expect(n.level).toBe('warning');
    expect(n.message).toContain("doesn't offer 1280×1024");
    expect(n.message).toContain('custom resolution');
  });

  it('is skipped when system changes are not allowed', async () => {
    await mgr.save(stretched);
    running.push('VALORANT-Win64-Shipping.exe');
    await mgr.poll();
    expect(backend.writes.some((w) => w.startsWith('screen'))).toBe(false);
    expect(mgr.takeNotice()?.message).toContain('Resolution, screen colour, RGB and power plan were skipped');
  });

  it('says so when the driver would not stretch a 4:3 picture', async () => {
    await store.update((d) => (d.settings.allowSystemChanges = true));
    backend.setScreenMode = (device, m) => {
      backend.screen.set(device, { ...m, stretch: false });
      return { code: 0, stretched: false };
    };
    await mgr.save(stretched);
    running.push('VALORANT-Win64-Shipping.exe');
    await mgr.poll();
    expect(mgr.takeNotice()?.message).toContain('black bars');
  });

  it('a refused mode is put back and reported', async () => {
    await store.update((d) => (d.settings.allowSystemChanges = true));
    backend.setScreenMode = () => ({ code: -2, stretched: false });
    await mgr.save(stretched);
    running.push('VALORANT-Win64-Shipping.exe');
    await mgr.poll();
    expect(backend.writes).toContain('screen D1 reset');
    expect(mgr.takeNotice()?.message).toContain('Windows refused 1440×1080');
  });

  it('after a crash mid-game, the next start puts the screen back (even with system changes off)', async () => {
    await store.update((d) => (d.settings.allowSystemChanges = true));
    await mgr.save(stretched);
    running.push('VALORANT-Win64-Shipping.exe');
    await mgr.poll();
    await svc.flush();
    // Deism Studio "crashed" here: no deactivate. A fresh start reads the state file.
    const b2 = new DryRunBackend(null, { displays: [{ device: 'D1', name: 'Display 1', primary: true, width: 1440, height: 1080, refreshHz: 240, maxRefreshHz: 240 }], modes: MODES });
    const svc2 = new SystemService(b2, path.join(dir, 's.json'), {
      allow: () => false,
      collectSpecs: async () => { throw new Error('unused'); },
      rgbFactory: () => { throw new Error('unused'); },
      processes: async () => [],
      installed: async () => [],
      network: async () => ({ adapters: [], wifi: null, collectedAt: '' }),
      latency: async () => { throw new Error('unused'); },
    });
    await svc2.load();
    await svc2.startup(false);
    expect(b2.writes).toEqual(['screen D1 reset']);
    await svc2.flush();
    // Only once: the next start has nothing to put back.
    const b3 = new DryRunBackend(null, {});
    const svc3 = new SystemService(b3, path.join(dir, 's.json'), { ...{ allow: () => false, collectSpecs: async () => { throw new Error('unused'); }, rgbFactory: () => { throw new Error('unused'); }, processes: async () => [], installed: async () => [], network: async () => ({ adapters: [], wifi: null, collectedAt: '' }), latency: async () => { throw new Error('unused'); } } });
    await svc3.load();
    await svc3.startup(false);
    expect(b3.writes).toEqual([]);
  });

  it('lists the main screen modes once each, largest first, without tiny ones', () => {
    const s = mgr.screenModes();
    expect(s.display).toBe('Display 1');
    expect(s.current).toEqual({ width: 1920, height: 1080, hz: 240 });
    expect(s.modes).toEqual([
      { width: 1920, height: 1080, maxHz: 240 },
      { width: 1440, height: 1080, maxHz: 240 },
      { width: 1280, height: 960, maxHz: 240 },
    ]);
    expect(s.dryRun).toBe(true);
  });
});

describe('resolution settings', () => {
  it('checks saved values and keeps older profiles working', () => {
    expect(parseResolution(undefined)).toEqual(DEFAULT_RESOLUTION);
    expect(parseResolution({ enabled: true, width: 1440, height: 1080, stretch: false })).toEqual({ enabled: true, width: 1440, height: 1080, stretch: false });
    // Nonsense sizes fall back to the default and switch it off.
    expect(parseResolution({ enabled: true, width: 1e9, height: 1080 })).toEqual({ ...DEFAULT_RESOLUTION, enabled: false });
    expect(parseResolution({ enabled: true, width: 1440.5, height: 1080 }).enabled).toBe(false);
    expect(parseResolution({ enabled: 'yes', width: 1280, height: 960 })).toEqual({ enabled: false, width: 1280, height: 960, stretch: true });
    const old = parseGameProfile({ name: 'Old', exes: ['a.exe'], display: {}, rgb: {} }, 'game:abcdef12');
    expect(old.resolution).toEqual(DEFAULT_RESOLUTION);
  });

  it('names aspect ratios', () => {
    expect(aspectLabel(1440, 1080)).toBe('4:3');
    expect(aspectLabel(1920, 1080)).toBe('16:9');
    expect(aspectLabel(1280, 1024)).toBe('5:4');
    expect(aspectLabel(1680, 1050)).toBe('16:10');
    expect(aspectLabel(1728, 1080)).toBe('16:10');
    expect(aspectLabel(1600, 1080)).toBe('40:27');
    expect(screenModeList([])).toEqual([]);
  });
});