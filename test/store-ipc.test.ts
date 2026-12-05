import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ValidationError } from '../src/shared/eq';
import {
  vApplyNow,
  vConnect,
  vCurve,
  vExportPresets,
  vFolder,
  vNone,
  vPresetId,
  vRenamePreset,
  vSavePreset,
  vSettingsPatch,
  vUserPresetId,
} from '../src/shared/ipc';
import { parseRegQuery, locateApo } from '../src/main/apo/locate';
import { Store, defaultData } from '../src/main/store';
import { type Env, makeEnv } from './helpers';

let env: Env;
beforeEach(() => {
  env = makeEnv();
  mkdirSync(env.userData, { recursive: true });
});
afterEach(() => env.cleanup());

describe('persistent store', () => {
  it('starts with flat EQ, no bypass, auto headroom on', async () => {
    const s = new Store(env.userData);
    expect(await s.load()).toEqual([]);
    const d = s.get();
    expect(d.curve.bands.every((b) => b === 0)).toBe(true);
    expect(d.curve.preamp).toBe(0);
    expect(d.bypass).toBe(false);
    expect(d.settings.autoHeadroom).toBe(true);
  });

  it('persists and reloads', async () => {
    const s = new Store(env.userData);
    await s.load();
    await s.update((d) => {
      d.curve.bands[3] = 4.5;
      d.bypass = true;
      d.settings.liveApply = false;
      d.userPresets.push({ id: 'user:0123456789abcdef', name: 'Mine', builtIn: false, description: '', curve: d.curve });
      d.activePresetId = 'user:0123456789abcdef';
    });
    const s2 = new Store(env.userData);
    await s2.load();
    const d = s2.get();
    expect(d.curve.bands[3]).toBe(4.5);
    expect(d.bypass).toBe(true);
    expect(d.settings.liveApply).toBe(false);
    expect(d.userPresets.map((p) => p.name)).toEqual(['Mine']);
    expect(d.activePresetId).toBe('user:0123456789abcdef');
  });

  it('sets aside a corrupt settings file instead of crashing', async () => {
    writeFileSync(path.join(env.userData, 'settings.json'), '{ not json');
    const s = new Store(env.userData);
    const notices = await s.load();
    expect(notices[0]!.level).toBe('warning');
    expect(s.get()).toEqual(defaultData());
    expect(readdirSync(env.userData).some((n) => n.startsWith('settings.corrupt-'))).toBe(true);
  });

  it('drops invalid fields and keeps the valid ones', async () => {
    writeFileSync(
      path.join(env.userData, 'settings.json'),
      JSON.stringify({
        version: 1,
        curve: { preamp: 'loud', bands: [], highPass: {} },
        bypass: 'yes',
        activePresetId: 'user:ffffffffffffffff',
        userPresets: [
          { id: 'user:aaaaaaaaaaaaaaaa', name: 'Good', curve: { preamp: 0, bands: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1], highPass: { enabled: false, frequency: 25 } } },
          { id: '../../etc', name: 'Bad', curve: {} },
          { id: 'user:bbbbbbbbbbbbbbbb', name: 'Clamped', curve: { preamp: 0, bands: [99, 0, 0, 0, 0, 0, 0, 0, 0, 0], highPass: { enabled: false, frequency: 25 } } },
        ],
        settings: { autoHeadroom: false, liveApply: 'maybe' },
      }),
    );
    const s = new Store(env.userData);
    const notices = await s.load();
    const d = s.get();
    expect(d.curve).toEqual(defaultData().curve);
    expect(d.bypass).toBe(false);
    expect(d.activePresetId).toBeNull();
    expect(d.userPresets.map((p) => p.name)).toEqual(['Good', 'Clamped']);
    expect(d.userPresets[1]!.curve.bands[0]).toBe(20);
    expect(d.settings.autoHeadroom).toBe(false);
    expect(d.settings.liveApply).toBe(true);
    expect(notices.length).toBe(1);
  });

  it('writes atomically (no temp files remain)', async () => {
    const s = new Store(env.userData);
    await s.load();
    await Promise.all([1, 2, 3, 4, 5].map((n) => s.update((d) => (d.curve.preamp = -n))));
    expect(readdirSync(env.userData).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    expect(JSON.parse(readFileSync(path.join(env.userData, 'settings.json'), 'utf8')).curve.preamp).toBe(-5);
  });
});

describe('IPC request validation', () => {
  const bad = <T>(fn: (v: unknown) => T, v: unknown) => expect(() => fn(v)).toThrow(ValidationError);

  it('rejects malformed curves', () => {
    bad(vCurve, { preamp: 0 });
    bad(vCurve, 'curve');
  });
  it('rejects arguments on no-arg channels', () => {
    bad(vNone, { x: 1 });
    expect(() => vNone(undefined)).not.toThrow();
  });
  it('accepts only known preset ids', () => {
    expect(vPresetId('builtin:flat')).toBe('builtin:flat');
    bad(vPresetId, 'builtin:nope');
    bad(vPresetId, '../settings');
    bad(vPresetId, 'user:XYZ');
    bad(vUserPresetId, 'builtin:flat');
  });
  it('validates preset requests strictly', () => {
    expect(vSavePreset({ name: ' A ' })).toEqual({ name: 'A' });
    bad(vSavePreset, { name: 'A', extra: 1 });
    bad(vRenamePreset, { id: 'builtin:flat', name: 'Renamed' });
    bad(vExportPresets, { ids: [] });
    bad(vExportPresets, { ids: ['C:\\Windows\\win.ini'] });
  });
  it('validates settings patches', () => {
    expect(vSettingsPatch({ liveApply: false })).toEqual({ liveApply: false });
    bad(vSettingsPatch, { liveApply: 'false' });
    bad(vSettingsPatch, { apoPath: 'C:\\' });
  });
  it('validates connect tokens and flags', () => {
    expect(vConnect({ token: 'a'.repeat(32) })).toEqual({ token: 'a'.repeat(32), elevate: false });
    bad(vConnect, { token: 'a'.repeat(31) });
    bad(vConnect, { token: 'a'.repeat(32), elevate: 'yes' });
    bad(vConnect, { token: 'a'.repeat(32), cmd: 'calc.exe' });
    expect(vApplyNow({})).toEqual({ force: false });
  });
  it('only opens named app folders, never arbitrary paths', () => {
    expect(vFolder('backups')).toBe('backups');
    bad(vFolder, 'C:\\Windows');
  });
});

describe('Equalizer APO location', () => {
  it('parses reg.exe output', () => {
    const out = '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\EqualizerAPO\r\n    ConfigPath    REG_SZ    C:\\Program Files\\EqualizerAPO\\config\r\n\r\n';
    expect(parseRegQuery(out)).toBe('C:\\Program Files\\EqualizerAPO\\config');
    expect(parseRegQuery('ERROR: not found')).toBeNull();
  });
  it('honours the test override and returns null for a missing folder', async () => {
    expect(await locateApo({ DEISM_STUDIO_APO_CONFIG_DIR: env.configDir }, async () => null)).toEqual({ configDir: env.configDir, source: 'override' });
    expect(await locateApo({ DEISM_STUDIO_APO_CONFIG_DIR: path.join(env.root, 'missing') }, async () => null)).toBeNull();
  });
  it('returns null when neither registry nor default folder exists', async () => {
    expect(await locateApo({ ProgramW6432: path.join(env.root, 'nowhere') }, async () => null)).toBeNull();
    expect(existsSync(path.join(env.root, 'nowhere'))).toBe(false);
  });
});
