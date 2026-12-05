import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ValidationError, flatCurve } from '../src/shared/eq';
import { Controller } from '../src/main/controller';
import { Store } from '../src/main/store';
import { type Env, STOCK_CONFIG, makeAdapter, makeEnv } from './helpers';

let env: Env;
let ctrl: Controller;

beforeEach(async () => {
  env = makeEnv();
  const store = new Store(env.userData);
  await store.load();
  ctrl = new Controller(store, makeAdapter(env), { appVersion: 'test', dataDir: env.userData, backupDir: env.backupDir, testOverrideDir: env.configDir });
});
afterEach(() => env.cleanup());

async function connectCtrl() {
  const pv = await ctrl.previewConnect();
  return ctrl.connect(pv.token, false);
}

describe('controller', () => {
  it('starts flat and disconnected, and editing never touches Equalizer APO while disconnected', async () => {
    const s = await ctrl.getState();
    expect(s.apo.kind).toBe('disconnected');
    expect(s.activePresetId).toBe('builtin:flat');
    await ctrl.updateCurve({ ...flatCurve(), bands: [6, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
    await ctrl.setBypass(true);
    expect(readFileSync(env.configFile).equals(STOCK_CONFIG)).toBe(true);
    expect(existsSync(env.ownedDir)).toBe(false);
  });

  it('reports headroom and effective preamp', async () => {
    const s = await ctrl.updateCurve({ preamp: -1, bands: [0, 0, 0, 0, 0, 0, 3.5, 0, 0, 0], highPass: { enabled: false, frequency: 25 } });
    expect(s.derived).toEqual({ headroomDb: 3.5, effectivePreampDb: -4.5, peakGainDb: -1 });
    expect(s.activePresetModified).toBe(true);
  });

  it('live-applies to the generated file only after an explicit connect', async () => {
    const s = await connectCtrl();
    expect(s.apo.kind).toBe('connected');
    const cfg = readFileSync(env.configFile);
    await ctrl.updateCurve({ ...flatCurve(), bands: [0, 0, 0, 0, 0, 0, 0, 2, 0, 0] });
    expect(readFileSync(env.generatedFile, 'latin1')).toContain('4000 2.0');
    expect(readFileSync(env.generatedFile, 'latin1')).toContain('Preamp: -2.0 dB');
    expect(readFileSync(env.configFile).equals(cfg)).toBe(true);
  });

  it('bypass really removes our filters from the generated file, and un-bypass restores them', async () => {
    await ctrl.applyPreset('builtin:footstep');
    await connectCtrl();
    expect(readFileSync(env.generatedFile, 'latin1')).toContain('Filter: ON HP Fc 25 Hz');
    const s = await ctrl.setBypass(true);
    expect(s.apo.bypassActive).toBe(true);
    const text = readFileSync(env.generatedFile, 'latin1');
    expect(text.split('\r\n').filter((l) => l && !l.startsWith('#'))).toEqual([]);
    await ctrl.setBypass(false);
    expect(readFileSync(env.generatedFile, 'latin1')).toContain('GraphicEQ:');
  });

  it('with live apply off, changes stay pending until Apply now', async () => {
    await ctrl.updateSettings({ liveApply: false });
    await connectCtrl();
    const s = await ctrl.updateCurve({ ...flatCurve(), preamp: -3 });
    expect(s.apo.inSync).toBe(false);
    expect(readFileSync(env.generatedFile, 'latin1')).toContain('Preamp: 0.0 dB');
    const s2 = await ctrl.applyNow(false);
    expect(s2.apo.inSync).toBe(true);
    expect(readFileSync(env.generatedFile, 'latin1')).toContain('Preamp: -3.0 dB');
  });

  it('disconnect restores config.txt', async () => {
    await connectCtrl();
    const pv = await ctrl.previewDisconnect();
    const s = await ctrl.disconnect(pv.token, false);
    expect(s.apo.kind).toBe('disconnected');
    expect(readFileSync(env.configFile).equals(STOCK_CONFIG)).toBe(true);
  });

  it('saves, renames, updates and deletes user presets; built-ins are protected', async () => {
    await ctrl.updateCurve({ ...flatCurve(), bands: [1, 2, 3, 0, 0, 0, 0, 0, 0, 0] });
    let s = await ctrl.savePreset('Night');
    const night = s.presets.find((p) => p.name === 'Night')!;
    expect(s.activePresetId).toBe(night.id);
    expect(() => ctrl.savePreset('night')).toThrow(ValidationError);
    expect(() => ctrl.savePreset('Flat')).toThrow(ValidationError);
    s = await ctrl.renamePreset(night.id, 'Late Night');
    expect(s.presets.some((p) => p.name === 'Late Night')).toBe(true);
    await ctrl.updateCurve({ ...flatCurve(), bands: [5, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
    s = await ctrl.overwritePreset(night.id);
    expect(s.presets.find((p) => p.id === night.id)!.curve.bands[0]).toBe(5);
    expect(() => ctrl.deletePreset('builtin:flat')).toThrow(ValidationError);
    s = await ctrl.deletePreset(night.id);
    expect(s.presets.some((p) => p.id === night.id)).toBe(false);
    expect(s.activePresetId).toBeNull();
  });

  it('reset returns to flat', async () => {
    await ctrl.applyPreset('builtin:music');
    const s = await ctrl.resetCurve();
    expect(s.curve).toEqual(flatCurve());
    expect(s.activePresetId).toBe('builtin:flat');
  });

  it('exports and re-imports presets, de-duplicating names', async () => {
    await ctrl.savePreset('Mine');
    const id = (await ctrl.getState()).presets.find((p) => p.name === 'Mine')!.id;
    const text = ctrl.exportPresetText([id, 'builtin:voice']);
    const r = await ctrl.importPresetText(text);
    expect(r.imported).toBe(2);
    const names = r.snapshot.presets.map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(['Mine', 'Mine (2)', 'Voice', 'Voice (2)']));
    await expect(ctrl.importPresetText('{"format":"deism-studio-presets","version":1,"presets":[{"name":"x","bands":"loud"}]}')).rejects.toThrow(ValidationError);
  });

  it('uninstall cleanup removes only owned changes and is safe when not connected', async () => {
    expect(await ctrl.uninstallCleanup()).toMatch(/nothing to clean up/);
    await connectCtrl();
    expect(await ctrl.uninstallCleanup()).toMatch(/Removed/);
    expect(readFileSync(env.configFile).equals(STOCK_CONFIG)).toBe(true);
    expect(existsSync(env.ownedDir)).toBe(false);
  });
});
