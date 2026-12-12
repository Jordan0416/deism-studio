import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type EqCurve, cloneCurve, flatCurve } from '../src/shared/eq';
import { isIdentityRamp } from '../src/shared/system';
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

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'deism-games-'));
  running = ['explorer.exe'];
  store = new Store(dir);
  await store.load();
  backend = new DryRunBackend(null, { displays: [{ device: 'D1', name: 'Display 1', primary: true, width: 1920, height: 1080, refreshHz: 240, maxRefreshHz: 240 }], vibrance: [{ cur: 0, max: 63 }], hue: [0] });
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
