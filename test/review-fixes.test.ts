/**
 * Fixes from a code review: overlay placement, CPU model and sensor rules,
 * temperatures in Fahrenheit, safe EQ comment text, calibration ramps and
 * settings that can't be read.
 */
import { promises as realFs } from 'node:fs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isCpuTempSensor, isIntelRaptor } from '../src/shared/crash';
import { serializeApo, sanitizeCommentText } from '../src/shared/eq';
import { isGameExe, overlayArea } from '../src/shared/overlay';
import { buildGammaRamp } from '../src/shared/system';
import { NEUTRAL_COLOR } from '../src/shared/types';
import { celsiusFrom, parseLhm } from '../src/main/system/fans';
import { isCalibrationRamp } from '../src/main/system/service';
import { Store } from '../src/main/store';
import { flatCurve } from '../src/shared/eq';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'deism-fix-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('overlay placement', () => {
  const display = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  it('uses the whole screen for a borderless game and the work area otherwise', () => {
    expect(overlayArea(display, { x: 0, y: 0, width: 1920, height: 1080 })).toEqual(display.bounds);
    expect(overlayArea(display, { x: 100, y: 100, width: 1280, height: 720 })).toEqual(display.workArea);
    expect(overlayArea(display, null)).toEqual(display.workArea);
  });
  it('knows the game window by its program file, ignoring case', () => {
    expect(isGameExe('RainbowSix.exe', ['rainbowsix.exe', 'RainbowSix_Vulkan.exe'])).toBe(true);
    expect(isGameExe('Discord.exe', ['rainbowsix.exe'])).toBe(false);
    expect(isGameExe(null, ['rainbowsix.exe'])).toBe(false);
  });
});

describe('CPU rules', () => {
  it('matches 13th/14th Gen desktop chips on the affected die, not laptops', () => {
    for (const c of ['Intel(R) Core(TM) i9-14900K', 'i7-13700KF', 'i9-13900KS', 'i5-13600K', 'i5-14600KF', 'i7-14700', 'i5-13500', 'i9-14900T']) expect(isIntelRaptor(c)).toBe(true);
    for (const c of ['i9-13980HX', 'i7-13700H', 'i5-1340P', 'i5-13400F', 'i5-12600K', 'AMD Ryzen 7 7800X3D', null]) expect(isIntelRaptor(c)).toBe(false);
  });
  it('treats "Distance to TjMax" as not a temperature', () => {
    expect(isCpuTempSensor({ hardware: 'Intel Core i9-14900K', name: 'CPU Package' })).toBe(true);
    expect(isCpuTempSensor({ hardware: 'Intel Core i9-14900K', name: 'CPU Core #1 Distance to TjMax' })).toBe(false);
    expect(isCpuTempSensor({ hardware: 'AMD Ryzen 7 7800X3D', name: 'Core (Tctl/Tdie)' })).toBe(true);
  });
});

describe('temperatures in Fahrenheit', () => {
  it('converts °F readings to °C', () => {
    expect(celsiusFrom('113.0 °F')).toBe(45);
    expect(celsiusFrom('45,5 °C')).toBe(45.5);
    expect(celsiusFrom(undefined)).toBeNull();
    const t = parseLhm({ Children: [{ Text: 'PC', Children: [{ Text: 'CPU', ImageURL: 'images_icon/cpu.png', Children: [{ Text: 'Temperatures', Children: [{ Text: 'CPU Package', SensorId: '/intelcpu/0/temperature/0', Type: 'Temperature', Value: '140.0 °F' }] }] }] }] });
    expect(t.temps[0]!.celsius).toBe(60);
  });
});

describe('EQ file comment text', () => {
  it('cannot add lines through characters that lose their high byte', () => {
    const name = 'xĊFilter:ON PK Fc 3000 Hz Gain 20 dB';
    const text = serializeApo(flatCurve(), { autoHeadroom: true, bypass: false, presetName: name });
    const bytes = Buffer.from(text, 'latin1').toString('latin1');
    expect(bytes.split('\r\n').filter((l) => l.startsWith('Filter:'))).toHaveLength(0);
    expect(bytes).toBe(text); // round-trips, so the file shows as in sync
  });
  it('keeps names readable', () => {
    expect(sanitizeCommentText('Tom’s “bass” — v2')).toBe('Tom\'s "bass" - v2');
    expect(sanitizeCommentText('Café 日本')).toBe('Caf? ??');
  });
});

describe('screen calibration ramps', () => {
  it('accepts a near-neutral rising ramp and refuses a strong colour', () => {
    const cal = buildGammaRamp(NEUTRAL_COLOR);
    for (let i = 0; i < 256; i++) cal[256 + i] = Math.min(65535, Math.round(i * 257 * 0.97)); // slightly less green
    expect(isCalibrationRamp(cal)).toBe(true);
    expect(isCalibrationRamp(buildGammaRamp({ ...NEUTRAL_COLOR, brightness: 40 }))).toBe(false);
    expect(isCalibrationRamp(new Uint16Array(10))).toBe(false);
  });
});

describe('settings that cannot be read', () => {
  it('uses defaults but never overwrites the saved file', async () => {
    const file = path.join(dir, 'settings.json');
    writeFileSync(file, JSON.stringify({ version: 1, settings: { onboarded: true } }));
    const busy = async (): Promise<never> => {
      throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
    };
    const locked = { ...realFs, readFile: busy as unknown as typeof realFs.readFile };
    const store = new Store(dir, locked);
    const notices = await store.load();
    expect(notices[0]!.level).toBe('error');
    await store.update((d) => {
      d.settings.notes = 'changed';
    });
    expect(JSON.parse(readFileSync(file, 'utf8')).settings.onboarded).toBe(true);
    expect(store.get().settings.notes).toBe('changed'); // works for this session
  }, 15_000);
});
